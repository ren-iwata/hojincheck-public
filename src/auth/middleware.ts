// APIキー認証＋レート制限＋使用量計測のHonoミドルウェア（REQ-009/010・NFR-004/005）
import type { Context, MiddlewareHandler } from "hono";
import { ERROR_STATUS, err } from "../core/envelope";
import type { Env } from "../env";
import {
  deferGuardWork,
  type GuardMetric,
  hardenLimits,
  isHardened,
  trackAndDefend,
} from "../ops/guard";
import { loadGuardConfig } from "../ops/guard_config";
import { findKeyByHash, hashApiKey, KEY_PREFIX, limitsForTier } from "./keys";
import { jstDateString } from "./rate-limiter";
import { recordUsage } from "./usage";

export interface AuthVariables {
  keyId: string;
  tier: string;
}

type AuthContext = Context<{ Bindings: Env; Variables: AuthVariables }>;

function extractKey(authorization: string | undefined, xApiKey: string | undefined): string | null {
  if (authorization?.startsWith("Bearer ")) return authorization.slice("Bearer ".length).trim();
  if (xApiKey) return xApiKey.trim();
  return null;
}

/**
 * APIキー認証＋レート制限＋使用量計測を実施する。
 * 成功時は keyId/tier と残ヘッダをセットして null を返す。失敗時はエラー Response を返す。
 * ミドルウェア（apiKeyAuth）と、MCP のメソッド別ゲート（/mcp の tools/call のみ認証）から共用する。
 */
export async function authenticateRequest(c: AuthContext): Promise<Response | null> {
  const nowMs = Date.now();
  const key = extractKey(c.req.header("Authorization"), c.req.header("X-Api-Key"));
  if (!key || !key.startsWith(KEY_PREFIX)) {
    reportGuardMetric(c, "auth_error", nowMs);
    return c.json(
      err(
        "UNAUTHORIZED",
        "APIキーが必要です（Authorization: Bearer hjc_live_... または X-Api-Key ヘッダ）",
        false,
      ),
      ERROR_STATUS.UNAUTHORIZED,
    );
  }

  const record = await findKeyByHash(c.env.DB, await hashApiKey(key));
  if (!record || record.disabled) {
    reportGuardMetric(c, "auth_error", nowMs);
    return c.json(err("UNAUTHORIZED", "APIキーが無効です", false), ERROR_STATUS.UNAUTHORIZED);
  }

  // 自動防御=段階①強化中は全ティアの制限を縮小する（T-403・ランタイム判定＝再デプロイ不要）。
  // 縮小の強度は設定（KV `guard:config`）由来。設定読込は強化中のみ（通常経路のKV読込を増やさない）。
  const hardened = await isHardened(c.env, nowMs);
  const limits = hardened
    ? hardenLimits(limitsForTier(record.tier), await loadGuardConfig(c.env.CACHE))
    : limitsForTier(record.tier);
  const stub = c.env.RATE_LIMITER.get(c.env.RATE_LIMITER.idFromName(record.id));
  const verdict = await stub.consume(limits, nowMs);
  if (!verdict.allowed) {
    reportGuardMetric(c, "rate_limited", nowMs);
    const retryAfter = verdict.retryAfterSeconds ?? 60;
    c.header("Retry-After", String(retryAfter));
    c.header("X-RateLimit-Remaining-Day", String(verdict.remainingDay));
    const scope =
      verdict.reason === "daily"
        ? `1日${limits.daily}リクエスト`
        : `分間${limits.burstPerMin}リクエスト`;
    const hardenedNote = hardened
      ? "（現在、異常検知により一時的にレート制限を強化しています）"
      : "";
    return c.json(
      err(
        "RATE_LIMITED",
        `レート制限を超過しました（${scope}）${hardenedNote}。${retryAfter}秒後に再試行してください`,
        true,
      ),
      ERROR_STATUS.RATE_LIMITED,
    );
  }

  reportGuardMetric(c, "calls", nowMs);
  await recordUsage(c.env.DB, record.id, jstDateString(nowMs));
  c.set("keyId", record.id);
  c.set("tier", record.tier);
  c.header("X-RateLimit-Remaining-Day", String(verdict.remainingDay));
  return null;
}

/** 異常検知の計数・判定を応答から切り離して実行（応答遅延を増やさない。T-403） */
function reportGuardMetric(c: AuthContext, metric: GuardMetric, nowMs: number): void {
  deferGuardWork(c, trackAndDefend(c.env, metric, nowMs));
}

export function apiKeyAuth(): MiddlewareHandler<{ Bindings: Env; Variables: AuthVariables }> {
  return async (c, next) => {
    const errorResponse = await authenticateRequest(c);
    if (errorResponse) return errorResponse;
    await next();
  };
}
