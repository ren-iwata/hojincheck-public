// A2A（Agent2Agent）プロトコル JSON-RPC バインディング（T-406）。
// 準拠: A2A v1.0（仕様の正 = a2a-protocol.org / a2aproject/A2A specification/a2a.proto）。
// エンドポイント = POST /a2a/v1（index.ts で配線）。
//
// 設計（主要な(仮)決定）:
//   - 全メソッド認証必須（既存APIキー体系を流用。discovery面は公開の Agent Card が担う）。
//   - SendMessage は常に直接 Message 応答（タスクを生成・保持しない＝サーバー側に対話状態を
//     持たない。拘束1「個人事業主データの全永続層不保存」とも整合）。
//   - よって GetTask/CancelTask は常に TaskNotFoundError、ListTasks は常に空リストを返す。
//   - streaming / pushNotifications / extendedAgentCard は未宣言（capabilities=false）につき
//     該当メソッドは仕様所定のエラーコードで拒否する（実装なき表明の禁止=P-019と対）。
//   - 業務エラー（UPSTREAM_UNAVAILABLE 等）はプロトコルエラーにせず、共通エラーエンベロープを
//     data パートに載せた Message で返す（出典・retryable・コードを構造のまま透過）。
//     INVALID_ARGUMENT は JSON-RPC InvalidParamsError(-32602)、INTERNAL は InternalError(-32603)。

import { z } from "zod";
import { SourceCache } from "../core/cache";
import { type ErrEnvelope, ToolError, toErrEnvelope } from "../core/envelope";
import { TOOLS } from "../core/registry";
import type { Env } from "../env";

/** 準拠する A2A プロトコルバージョン（major.minor。Agent Card と A2A-Version 検査の正） */
export const A2A_PROTOCOL_VERSION = "1.0";

/** JSON-RPC エンドポイントパス（Agent Card の supportedInterfaces と一致させる） */
export const A2A_ENDPOINT_PATH = "/a2a/v1";

// JSON-RPC 2.0 標準＋A2A固有エラーコード（仕様 §5.4/§9.5）
export const A2A_ERROR = {
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
  TASK_NOT_FOUND: -32001,
  PUSH_NOT_SUPPORTED: -32003,
  UNSUPPORTED_OPERATION: -32004,
  CONTENT_TYPE_NOT_SUPPORTED: -32005,
  EXTENDED_CARD_NOT_CONFIGURED: -32007,
  VERSION_NOT_SUPPORTED: -32009,
} as const;

type JsonRpcId = string | number | null;

interface RpcOutcome {
  /** HTTPステータス（JSON-RPCバインディングでは原則200。プロトコル外の異常時のみ非200） */
  status: 200;
  body: Record<string, unknown>;
  /** INTERNAL 発生時に true（呼び出し元で server_error 計数に使う） */
  serverError?: boolean;
}

function rpcResult(id: JsonRpcId, result: unknown): RpcOutcome {
  return { status: 200, body: { jsonrpc: "2.0", id, result } };
}

function rpcError(id: JsonRpcId, code: number, message: string, serverError = false): RpcOutcome {
  return { status: 200, body: { jsonrpc: "2.0", id, error: { code, message } }, serverError };
}

// --- A2A Message 構築 -------------------------------------------------------

interface A2aPart {
  text?: string;
  raw?: string;
  url?: string;
  data?: unknown;
  mediaType?: string;
}

interface A2aMessage {
  messageId: string;
  contextId?: string;
  role: string;
  parts: A2aPart[];
}

/** エージェント応答 Message（共通エンベロープを application/json の data パートで返す） */
function agentMessage(envelope: unknown, contextId: string): A2aMessage {
  return {
    messageId: crypto.randomUUID(),
    contextId,
    role: "ROLE_AGENT",
    parts: [{ data: envelope, mediaType: "application/json" }],
  };
}

/**
 * ツール実行時エラーの A2A への写像（単体テスト用にエクスポート）:
 *   INVALID_ARGUMENT → InvalidParamsError(-32602) ／ INTERNAL → InternalError(-32603・計数対象)
 *   それ以外（UPSTREAM_* 等の業務状態）→ エラーエンベロープを載せた直接 Message（ok:false 透過）
 */
export function toolErrorOutcome(id: JsonRpcId, e: unknown, contextId: string): RpcOutcome {
  const envelope: ErrEnvelope = toErrEnvelope(e);
  if (e instanceof ToolError) {
    if (e.code === "INVALID_ARGUMENT") {
      return rpcError(id, A2A_ERROR.INVALID_PARAMS, e.message);
    }
    if (e.code !== "INTERNAL") {
      return rpcResult(id, { message: agentMessage(envelope, contextId) });
    }
  }
  return rpcError(id, A2A_ERROR.INTERNAL, envelope.error.message, true);
}

// --- SendMessage 入力の解釈 -------------------------------------------------

interface SkillInvocation {
  skill: string;
  params: Record<string, unknown>;
}

/**
 * Message の parts からスキル呼び出し {skill, params} を取り出す。
 * 第一候補 = data パート（application/json）。利便のため、JSONとして解釈できる text パートも受ける。
 * 見つからない場合は理由コードを返す（呼び出し元でエラー応答へ写像）。
 */
function extractInvocation(
  parts: unknown,
): { ok: true; inv: SkillInvocation } | { ok: false; reason: "no_parts" | "unsupported" } {
  if (!Array.isArray(parts) || parts.length === 0) return { ok: false, reason: "no_parts" };
  const candidates: unknown[] = [];
  let sawContent = false;
  for (const p of parts) {
    if (!p || typeof p !== "object") continue;
    const part = p as A2aPart;
    if (part.data !== undefined) {
      sawContent = true;
      candidates.push(part.data);
    } else if (typeof part.text === "string") {
      sawContent = true;
      try {
        candidates.push(JSON.parse(part.text));
      } catch {
        // JSONでないテキストは解釈対象外（宣言 inputModes は application/json のみ）
      }
    } else if (part.raw !== undefined || part.url !== undefined) {
      sawContent = true; // ファイルパートは非対応
    }
  }
  for (const cand of candidates) {
    if (cand && typeof cand === "object" && !Array.isArray(cand)) {
      const obj = cand as Record<string, unknown>;
      if (typeof obj.skill === "string") {
        const params =
          obj.params && typeof obj.params === "object" && !Array.isArray(obj.params)
            ? (obj.params as Record<string, unknown>)
            : {};
        return { ok: true, inv: { skill: obj.skill, params } };
      }
    }
  }
  return { ok: false, reason: sawContent ? "unsupported" : "no_parts" };
}

const SKILL_FORMAT_HINT =
  'expected a data part (application/json) of the form {"skill": "<skill id>", "params": {...}}';

// --- メソッド実装 -----------------------------------------------------------

async function sendMessage(
  env: Env,
  id: JsonRpcId,
  params: unknown,
  keyId?: string,
): Promise<RpcOutcome> {
  const p = (params ?? {}) as Record<string, unknown>;
  const message = p.message as Record<string, unknown> | undefined;
  if (!message || typeof message !== "object") {
    return rpcError(id, A2A_ERROR.INVALID_PARAMS, "message is required");
  }
  // acceptedOutputModes が明示され、かつ application/json を含まない場合は提供不能
  const config = p.configuration as Record<string, unknown> | undefined;
  const accepted = config?.acceptedOutputModes;
  if (
    Array.isArray(accepted) &&
    accepted.length > 0 &&
    !accepted.some((m) => m === "application/json" || m === "*/*" || m === "application/*")
  ) {
    return rpcError(
      id,
      A2A_ERROR.CONTENT_TYPE_NOT_SUPPORTED,
      "this agent only produces application/json output",
    );
  }
  const extracted = extractInvocation(message.parts);
  if (!extracted.ok) {
    if (extracted.reason === "no_parts") {
      return rpcError(
        id,
        A2A_ERROR.INVALID_PARAMS,
        `message.parts is required; ${SKILL_FORMAT_HINT}`,
      );
    }
    return rpcError(
      id,
      A2A_ERROR.CONTENT_TYPE_NOT_SUPPORTED,
      `no usable application/json part found; ${SKILL_FORMAT_HINT}`,
    );
  }
  const contextId =
    typeof message.contextId === "string" && message.contextId !== ""
      ? message.contextId
      : crypto.randomUUID();
  const tool = TOOLS.find((t) => t.name === extracted.inv.skill);
  if (!tool) {
    return rpcError(
      id,
      A2A_ERROR.INVALID_PARAMS,
      `unknown skill: ${extracted.inv.skill} (available: ${TOOLS.map((t) => t.name).join(", ")})`,
    );
  }
  const parsed = z.object(tool.inputShape).safeParse(extracted.inv.params);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    return rpcError(
      id,
      A2A_ERROR.INVALID_PARAMS,
      `invalid params for skill ${tool.name}: ${detail}`,
    );
  }
  try {
    const envelope = await tool.handler(parsed.data as never, {
      env,
      cache: new SourceCache(env.CACHE),
      now: new Date(),
      keyId,
    });
    return rpcResult(id, { message: agentMessage(envelope, contextId) });
  } catch (e) {
    return toolErrorOutcome(id, e, contextId);
  }
}

function listTasks(id: JsonRpcId, params: unknown): RpcOutcome {
  // タスクを生成・保持しない実装のため常に空（認証済みクライアントに可視なタスク=0件）
  const p = (params ?? {}) as Record<string, unknown>;
  const requested = typeof p.pageSize === "number" ? p.pageSize : 50;
  const pageSize = Math.max(1, Math.min(100, Math.trunc(requested)));
  return rpcResult(id, { tasks: [], nextPageToken: "", pageSize, totalSize: 0 });
}

// --- エントリポイント -------------------------------------------------------

/**
 * A2A JSON-RPC リクエストを処理する（認証済み前提。index.ts が authenticateRequest 通過後に呼ぶ）。
 * 戻り値の serverError=true は呼び出し元で guard の server_error 計数に接続する。
 */
export async function handleA2ARpc(
  env: Env,
  rawBody: unknown,
  a2aVersionHeader: string | undefined,
  keyId?: string,
): Promise<RpcOutcome> {
  // A2A-Version サービスパラメータ（仕様 §3.2.6）: 明示され、かつ非対応版なら拒否
  if (a2aVersionHeader !== undefined && a2aVersionHeader.trim() !== A2A_PROTOCOL_VERSION) {
    return rpcError(
      null,
      A2A_ERROR.VERSION_NOT_SUPPORTED,
      `unsupported A2A protocol version: ${a2aVersionHeader.trim()} (supported: ${A2A_PROTOCOL_VERSION})`,
    );
  }
  if (rawBody === undefined) {
    return rpcError(null, A2A_ERROR.PARSE, "Invalid JSON payload");
  }
  if (Array.isArray(rawBody)) {
    return rpcError(null, A2A_ERROR.INVALID_REQUEST, "batch requests are not supported");
  }
  if (!rawBody || typeof rawBody !== "object") {
    return rpcError(null, A2A_ERROR.INVALID_REQUEST, "Request payload validation error");
  }
  const req = rawBody as Record<string, unknown>;
  const id: JsonRpcId =
    typeof req.id === "string" || typeof req.id === "number" ? (req.id as JsonRpcId) : null;
  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    return rpcError(id, A2A_ERROR.INVALID_REQUEST, "Request payload validation error");
  }

  switch (req.method) {
    case "SendMessage":
      return sendMessage(env, id, req.params, keyId);
    case "GetTask":
    case "CancelTask":
      // 直接 Message 応答のみでタスクを発行しないため、参照可能なタスクは存在しない
      return rpcError(id, A2A_ERROR.TASK_NOT_FOUND, "Task not found");
    case "ListTasks":
      return listTasks(id, req.params);
    case "SendStreamingMessage":
    case "SubscribeToTask":
      return rpcError(
        id,
        A2A_ERROR.UNSUPPORTED_OPERATION,
        "streaming is not supported by this agent (capabilities.streaming=false)",
      );
    case "CreateTaskPushNotificationConfig":
    case "GetTaskPushNotificationConfig":
    case "ListTaskPushNotificationConfigs":
    case "DeleteTaskPushNotificationConfig":
      return rpcError(
        id,
        A2A_ERROR.PUSH_NOT_SUPPORTED,
        "push notifications are not supported by this agent (capabilities.pushNotifications=false)",
      );
    case "GetExtendedAgentCard":
      return rpcError(
        id,
        A2A_ERROR.EXTENDED_CARD_NOT_CONFIGURED,
        "an extended agent card is not configured (capabilities.extendedAgentCard=false)",
      );
    default:
      return rpcError(id, A2A_ERROR.METHOD_NOT_FOUND, `Method not found: ${req.method}`);
  }
}
