// A2A（Agent2Agent）JSON-RPC バインディングの自己テスト（T-406・A2A v1.0）
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { toolErrorOutcome } from "../src/a2a/server";
import { issueApiKey } from "../src/auth/keys";
import { ToolError } from "../src/core/envelope";

const BASE = "http://test.local";
const RPC = `${BASE}/a2a/v1`;

async function newKey(): Promise<string> {
  const { plaintext } = await issueApiKey(env.DB, { label: "a2a-test" });
  return plaintext;
}

function rpcCall(
  key: string | null,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json", ...extraHeaders };
  if (key) headers.Authorization = `Bearer ${key}`;
  return SELF.fetch(RPC, {
    method: "POST",
    headers,
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
}

function sendMessagePayload(parts: unknown[], id: number | string = 1, contextId?: string) {
  return {
    jsonrpc: "2.0",
    id,
    method: "SendMessage",
    params: {
      message: {
        messageId: "m-test-1",
        role: "ROLE_USER",
        ...(contextId ? { contextId } : {}),
        parts,
      },
    },
  };
}

const CAL_INVOCATION = {
  skill: "jp_calendar",
  params: { op: "is_business_day", date: "2026-01-01" },
};

interface RpcBody {
  jsonrpc: string;
  id: unknown;
  result?: {
    message?: {
      messageId: string;
      contextId?: string;
      role: string;
      parts: { data?: unknown; mediaType?: string }[];
    };
    tasks?: unknown[];
    nextPageToken?: string;
    totalSize?: number;
  };
  error?: { code: number; message: string };
}

describe("A2A 認証・トランスポート境界", () => {
  it("キーなしは401＋WWW-Authenticate（認証チャレンジ・全メソッド認証必須）", async () => {
    const res = await rpcCall(null, sendMessagePayload([{ data: CAL_INVOCATION }]));
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain("Bearer");
    const body = (await res.json()) as { ok: boolean; error: { code: string } };
    expect(body.error.code).toBe("UNAUTHORIZED");
  });

  it("GET /a2a/v1 は405（JSON-RPCバインディングはPOSTのみ）", async () => {
    const res = await SELF.fetch(RPC);
    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe("POST");
  });

  it("不正JSONは-32700（JSONParseError）", async () => {
    const key = await newKey();
    const res = await rpcCall(key, "{not json");
    expect(res.status).toBe(200);
    const body = (await res.json()) as RpcBody;
    expect(body.error?.code).toBe(-32700);
  });

  it("バッチ配列は-32600（非対応）／jsonrpc欠落も-32600", async () => {
    const key = await newKey();
    const batch = await rpcCall(key, [sendMessagePayload([{ data: CAL_INVOCATION }])]);
    expect(((await batch.json()) as RpcBody).error?.code).toBe(-32600);
    const noVersion = await rpcCall(key, { id: 1, method: "SendMessage", params: {} });
    expect(((await noVersion.json()) as RpcBody).error?.code).toBe(-32600);
  });

  it("A2A-Version: 非対応版は-32009・対応版1.0は通る（§3.2.6）", async () => {
    const key = await newKey();
    const bad = await rpcCall(key, sendMessagePayload([{ data: CAL_INVOCATION }]), {
      "A2A-Version": "0.3",
    });
    expect(((await bad.json()) as RpcBody).error?.code).toBe(-32009);
    const good = await rpcCall(key, sendMessagePayload([{ data: CAL_INVOCATION }]), {
      "A2A-Version": "1.0",
    });
    const goodBody = (await good.json()) as RpcBody;
    expect(goodBody.error).toBeUndefined();
    expect(goodBody.result?.message).toBeDefined();
  });

  it("未知メソッドは-32601", async () => {
    const key = await newKey();
    const res = await rpcCall(key, { jsonrpc: "2.0", id: 9, method: "NoSuchMethod" });
    expect(((await res.json()) as RpcBody).error?.code).toBe(-32601);
  });
});

describe("A2A SendMessage（直接Message応答・エンベロープ透過）", () => {
  it("dataパートのスキル呼出→ROLE_AGENTの直接Message＋エンベロープ（出典・取得日時・notices）", async () => {
    const key = await newKey();
    const res = await rpcCall(key, sendMessagePayload([{ data: CAL_INVOCATION }], 1, "ctx-abc"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as RpcBody;
    expect(body.jsonrpc).toBe("2.0");
    expect(body.id).toBe(1);
    const msg = body.result?.message;
    expect(msg?.role).toBe("ROLE_AGENT");
    expect(msg?.contextId).toBe("ctx-abc"); // クライアントのcontextIdを維持
    expect(msg?.messageId).toBeTruthy();
    const part = msg?.parts[0];
    expect(part?.mediaType).toBe("application/json");
    const envelope = part?.data as {
      ok: boolean;
      result: { is_business_day: boolean };
      sources: { name: string; url: string; retrieved_at: string }[];
      notices: string[];
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.result.is_business_day).toBe(false); // 元日
    expect(envelope.sources.length).toBeGreaterThan(0);
    expect(envelope.sources[0]?.retrieved_at).toBeTruthy();
    expect(envelope.notices.length).toBeGreaterThan(0);
  });

  it("contextId未指定ならサーバーが生成して返す", async () => {
    const key = await newKey();
    const res = await rpcCall(key, sendMessagePayload([{ data: CAL_INVOCATION }]));
    const body = (await res.json()) as RpcBody;
    expect(body.result?.message?.contextId).toMatch(/[0-9a-f-]{36}/);
  });

  it("JSONを内容とするtextパートでも呼び出せる（利便フォールバック）", async () => {
    const key = await newKey();
    const res = await rpcCall(
      key,
      sendMessagePayload([{ text: JSON.stringify(CAL_INVOCATION), mediaType: "text/plain" }]),
    );
    const body = (await res.json()) as RpcBody;
    const data = body.result?.message?.parts[0]?.data as { ok: boolean } | undefined;
    expect(data?.ok).toBe(true);
  });

  it("未知スキルは-32602（利用可能スキル名を列挙）", async () => {
    const key = await newKey();
    const res = await rpcCall(
      key,
      sendMessagePayload([{ data: { skill: "no_such_tool", params: {} } }]),
    );
    const body = (await res.json()) as RpcBody;
    expect(body.error?.code).toBe(-32602);
    expect(body.error?.message).toContain("jp_calendar");
  });

  it("入力スキーマ違反は-32602（zod検証・詳細つき）", async () => {
    const key = await newKey();
    const res = await rpcCall(
      key,
      sendMessagePayload([{ data: { skill: "jp_calendar", params: { op: "bogus_op" } } }]),
    );
    const body = (await res.json()) as RpcBody;
    expect(body.error?.code).toBe(-32602);
    expect(body.error?.message).toContain("jp_calendar");
  });

  it("ツール内の入力業務エラー（チェックディジット不正）も-32602へ写像", async () => {
    const key = await newKey();
    const res = await rpcCall(
      key,
      sendMessagePayload([
        { data: { skill: "verify_company", params: { corporate_number: "1234567890123" } } },
      ]),
    );
    const body = (await res.json()) as RpcBody;
    expect(body.error?.code).toBe(-32602);
  });

  it("message.parts欠落は-32602／非JSONテキストのみ・ファイルパートのみは-32005", async () => {
    const key = await newKey();
    const noParts = await rpcCall(key, {
      jsonrpc: "2.0",
      id: 1,
      method: "SendMessage",
      params: { message: { messageId: "m", role: "ROLE_USER", parts: [] } },
    });
    expect(((await noParts.json()) as RpcBody).error?.code).toBe(-32602);
    const textOnly = await rpcCall(key, sendMessagePayload([{ text: "こんにちは" }]));
    expect(((await textOnly.json()) as RpcBody).error?.code).toBe(-32005);
    const fileOnly = await rpcCall(
      key,
      sendMessagePayload([{ raw: "AAAA", mediaType: "image/png" }]),
    );
    expect(((await fileOnly.json()) as RpcBody).error?.code).toBe(-32005);
  });

  it("acceptedOutputModesがapplication/jsonを含まない場合は-32005", async () => {
    const key = await newKey();
    const payload = {
      jsonrpc: "2.0",
      id: 1,
      method: "SendMessage",
      params: {
        message: { messageId: "m", role: "ROLE_USER", parts: [{ data: CAL_INVOCATION }] },
        configuration: { acceptedOutputModes: ["image/png"] },
      },
    };
    const res = await rpcCall(key, payload);
    expect(((await res.json()) as RpcBody).error?.code).toBe(-32005);
  });
});

describe("A2A タスク系・能力外メソッド（タスク不生成・capabilities未宣言の一貫性）", () => {
  it("GetTask/CancelTaskは常に-32001（タスクを発行しない実装）", async () => {
    const key = await newKey();
    for (const method of ["GetTask", "CancelTask"]) {
      const res = await rpcCall(key, { jsonrpc: "2.0", id: 2, method, params: { id: "t-x" } });
      expect(((await res.json()) as RpcBody).error?.code).toBe(-32001);
    }
  });

  it("ListTasksは常に空リスト（nextPageToken=空文字必須・§3.1.4）", async () => {
    const key = await newKey();
    const res = await rpcCall(key, { jsonrpc: "2.0", id: 3, method: "ListTasks", params: {} });
    const body = (await res.json()) as RpcBody;
    expect(body.result?.tasks).toEqual([]);
    expect(body.result?.nextPageToken).toBe("");
    expect(body.result?.totalSize).toBe(0);
  });

  it("streaming系は-32004（capabilities.streaming=false と一致）", async () => {
    const key = await newKey();
    for (const method of ["SendStreamingMessage", "SubscribeToTask"]) {
      const res = await rpcCall(key, { jsonrpc: "2.0", id: 4, method, params: {} });
      expect(((await res.json()) as RpcBody).error?.code).toBe(-32004);
    }
  });

  it("push notification系4メソッドは-32003・GetExtendedAgentCardは-32007", async () => {
    const key = await newKey();
    for (const method of [
      "CreateTaskPushNotificationConfig",
      "GetTaskPushNotificationConfig",
      "ListTaskPushNotificationConfigs",
      "DeleteTaskPushNotificationConfig",
    ]) {
      const res = await rpcCall(key, { jsonrpc: "2.0", id: 5, method, params: {} });
      expect(((await res.json()) as RpcBody).error?.code).toBe(-32003);
    }
    const ext = await rpcCall(key, { jsonrpc: "2.0", id: 6, method: "GetExtendedAgentCard" });
    expect(((await ext.json()) as RpcBody).error?.code).toBe(-32007);
  });
});

describe("A2A ツールエラー写像（単体・toolErrorOutcome）", () => {
  it("UPSTREAM_UNAVAILABLE等の業務エラーはエラーエンベロープ入り直接Message（ok:false透過）", () => {
    const outcome = toolErrorOutcome(
      7,
      new ToolError("UPSTREAM_UNAVAILABLE", "上流未接続", true),
      "ctx-1",
    );
    expect(outcome.serverError).toBeFalsy();
    const result = outcome.body.result as {
      message: { role: string; contextId: string; parts: { data: unknown }[] };
    };
    expect(result.message.role).toBe("ROLE_AGENT");
    expect(result.message.contextId).toBe("ctx-1");
    const envelope = result.message.parts[0]?.data as {
      ok: boolean;
      error: { code: string; retryable: boolean };
    };
    expect(envelope.ok).toBe(false);
    expect(envelope.error.code).toBe("UPSTREAM_UNAVAILABLE");
    expect(envelope.error.retryable).toBe(true);
  });

  it("INTERNALと未知例外は-32603（server_error計数対象）", () => {
    const internal = toolErrorOutcome(8, new ToolError("INTERNAL", "壊れた", false), "ctx");
    expect((internal.body.error as { code: number }).code).toBe(-32603);
    expect(internal.serverError).toBe(true);
    const unknown = toolErrorOutcome(8, new Error("boom"), "ctx");
    expect((unknown.body.error as { code: number }).code).toBe(-32603);
    expect(unknown.serverError).toBe(true);
  });
});

describe("A2A Agent Card（/.well-known/agent-card.json・公開）", () => {
  interface Card {
    name: string;
    description: string;
    supportedInterfaces: { url: string; protocolBinding: string; protocolVersion: string }[];
    version: string;
    capabilities: { streaming: boolean; pushNotifications: boolean; extendedAgentCard: boolean };
    securitySchemes: Record<string, Record<string, { name?: string; scheme?: string }>>;
    securityRequirements: unknown[];
    defaultInputModes: string[];
    defaultOutputModes: string[];
    skills: { id: string; name: string; description: string; tags: string[]; examples: string[] }[];
  }

  async function fetchCard(): Promise<{ res: Response; card: Card }> {
    const res = await SELF.fetch(`${BASE}/.well-known/agent-card.json`);
    return { res, card: (await res.json()) as Card };
  }

  it("認証不要で200・application/json・キャッシュヘッダ（§8.6）", async () => {
    const { res } = await fetchCard();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("application/json");
    expect(res.headers.get("Cache-Control")).toContain("max-age");
    expect(res.headers.get("ETag")).toBeTruthy();
  });

  it("必須フィールド充足＋supportedInterfacesがリクエストオリジンの/a2a/v1を指す", async () => {
    const { card } = await fetchCard();
    expect(card.name).toBe("HojinCheck");
    expect(card.description).toContain("hojin = 法人");
    expect(card.version).toBeTruthy();
    expect(card.defaultInputModes).toEqual(["application/json"]);
    expect(card.defaultOutputModes).toEqual(["application/json"]);
    expect(card.supportedInterfaces).toHaveLength(1);
    expect(card.supportedInterfaces[0]).toEqual({
      url: `${BASE}/a2a/v1`,
      protocolBinding: "JSONRPC",
      protocolVersion: "1.0",
    });
  });

  it("capabilitiesは実装済みのみ宣言＝streaming/push/extendedCard全てfalse（P-019）", async () => {
    const { card } = await fetchCard();
    expect(card.capabilities).toEqual({
      streaming: false,
      pushNotifications: false,
      extendedAgentCard: false,
    });
  });

  it("securitySchemesは既存キー体系（X-Api-Key＋Bearer）を宣言し、要求も対で列挙", async () => {
    const { card } = await fetchCard();
    expect(card.securitySchemes.apiKey?.apiKeySecurityScheme?.name).toBe("X-Api-Key");
    expect(card.securitySchemes.bearer?.httpAuthSecurityScheme?.scheme).toBe("Bearer");
    expect(card.securityRequirements.length).toBe(2);
  });

  it("6ツール=6スキル（id一致・必須フィールド・呼出例つき）", async () => {
    const { card } = await fetchCard();
    expect(card.skills.map((s) => s.id).sort()).toEqual(
      [
        "get_company_profile",
        "jp_calendar",
        "normalize_address",
        "resolve_company",
        "verify_company",
        "verify_invoice_number",
      ].sort(),
    );
    for (const s of card.skills) {
      expect(s.name).toBeTruthy();
      expect(s.description).toBeTruthy();
      expect(s.tags.length).toBeGreaterThan(0);
      expect(s.examples[0]).toContain(`"skill":"${s.id}"`);
    }
  });

  it("未接続3ツールは状態明示（裁定1）・稼働3ツールはLive表記", async () => {
    const { card } = await fetchCard();
    const byId = new Map(card.skills.map((s) => [s.id, s.description]));
    for (const id of ["resolve_company", "verify_company", "verify_invoice_number"]) {
      expect(byId.get(id)).toContain("UPSTREAM_UNAVAILABLE");
      expect(byId.get(id)).toMatch(/awaiting|review/);
    }
    expect(byId.get("get_company_profile")).toContain("Live");
    expect(byId.get("normalize_address")).toContain("Live");
    expect(byId.get("jp_calendar")).toContain("Live");
  });

  it("verify_invoice_numberは確認応答限定・逆引き/名簿化禁止を明記（P-018・拘束1）", async () => {
    const { card } = await fetchCard();
    const desc = card.skills.find((s) => s.id === "verify_invoice_number")?.description ?? "";
    expect(desc).toContain("no name-based search");
    expect(desc).toContain("no reverse lookup");
    expect(desc).toContain("no list/roster building");
    expect(desc).toContain("never cached or stored");
  });

  it("カードにシークレット・キー平文を含まない", async () => {
    const res = await SELF.fetch(`${BASE}/.well-known/agent-card.json`);
    const text = await res.text();
    expect(text).not.toContain("hjc_live_"); // キー平文の接頭辞
    expect(text).not.toMatch(/GBIZINFO_API_TOKEN|API_TOKEN=|secret_/i);
  });
});
