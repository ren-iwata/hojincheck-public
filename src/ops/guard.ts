// 異常検知＋自動防御（T-403・受注裁定「人間の即応を前提にしない設計」・D-067）
//
// 検知: リクエスト経路の6指標を固定10分窓でカウントする。カウンタは RateLimiterDO を
//       `guard:{metric}` 名で共用（強整合な原子カウンタ。KVカウンタは last-write-wins で
//       増分が失われるため不採用）。計数・判定は waitUntil で行い応答遅延を増やさない。
// 防御: 段階応答（KVフラグのランタイム判定＝再デプロイ不要）。
//       段階① guard:hardened      = 全ティアのレート制限半減＋申込ガード強化（30分・再発で延長）
//       段階② guard:signup_closed = SIGNUP自動閉鎖（24時間・再発で延長。①を内包）
//       ②への到達は (a) close しきい値の直接超過、(b) 強化中に別窓で harden しきい値へ再到達
//       （=異常の持続）のエスカレーション、の2経路。
// 記録: 発動・延長はその場で D1 guard_events へ記帳（記帳失敗でも防御は成立＝KVフラグが先）。
//       実効解除は until 経過（リクエスト経路は until で判定）。解除イベントの記帳は
//       週次/月次Cronのスイープ（releaseExpiredGuards）で行う。KV TTL はスイープが先に
//       走れるよう余裕を持たせる。
// しきい値は全て安全側(仮)＝D-067。緩和方向の変更は現場(仮)決定禁止（発令が必要）。

import type { TierLimits } from "../auth/keys";
import type { RateLimiterDO } from "../auth/rate-limiter";
import { DEFAULT_GUARD_CONFIG, type GuardConfig, loadGuardConfig } from "./guard_config";

export type GuardEnv = {
  CACHE: KVNamespace;
  DB: D1Database;
  RATE_LIMITER: DurableObjectNamespace<RateLimiterDO>;
};

export type GuardMetric =
  | "signup_attempt" // POST /signup 受付数（拒否・閉鎖中を含む）
  | "signup_issued" // 無料キー発行成功数
  | "auth_error" // /v1・/mcp(tools/call) の401
  | "rate_limited" // キー別レート制限の429
  | "calls" // 認可成功のツール呼出数（全キー合算）
  | "server_error"; // HTTP 5xx（INTERNAL/UPSTREAM系）

export type GuardStage = "harden" | "signup_close";

// 検知しきい値・窓・効力時間の「正」は guard_config.ts の DEFAULT_GUARD_CONFIG＝安全側フォールバックで、
// 実行時は KV `guard:config` で上書きできる（loadGuardConfig）。下記は後方互換の既定値エクスポート
// （DEFAULT 由来＝現行の安全側実効値。値の緩和方向の変更は発令が必要＝D-067）。
/** 検知窓（既定）。実効値は設定の windowMs */
export const GUARD_WINDOW_MS = DEFAULT_GUARD_CONFIG.windowMs;
/** 段階①（強化）の既定効力時間。実効値は設定の hardenDurationMs */
export const HARDEN_DURATION_MS = DEFAULT_GUARD_CONFIG.hardenDurationMs;
/** 段階②（閉鎖）の既定効力時間。実効値は設定の closeDurationMs */
export const CLOSE_DURATION_MS = DEFAULT_GUARD_CONFIG.closeDurationMs;
/** 指標別しきい値（既定・件/窓）。実効値は設定の thresholds */
export const GUARD_THRESHOLDS = DEFAULT_GUARD_CONFIG.thresholds;

export const KV_HARDENED = "guard:hardened";
export const KV_SIGNUP_CLOSED = "guard:signup_closed";

/** KV TTLの余裕。解除記帳スイープ（週次）が走るまでフラグ実体を残す */
const FLAG_TTL_MARGIN_SEC = 14 * 86400;

export interface GuardFlag {
  /** 発動理由（指標=観測値/窓 (threshold N)） */
  reason: string;
  activated_at: string;
  /** 最終トリガ窓の開始時刻（ISO）＝「別窓での持続再発」判定に使う */
  last_window_start: string;
  /** これを過ぎたら実効解除（ランタイム判定） */
  until: string;
  /** 疎通確認用の手動テストフラグ（エスカレーション判定から除外） */
  test?: boolean;
}

export interface GuardDecision {
  metric: GuardMetric;
  /** 窓内の観測件数（計数失敗時 null） */
  count: number | null;
  triggered: { stage: GuardStage; escalated: boolean } | null;
  error?: string;
}

export function windowStartIso(nowMs: number, windowMs: number = GUARD_WINDOW_MS): string {
  return new Date(Math.floor(nowMs / windowMs) * windowMs).toISOString();
}

export async function readGuardFlag(kv: KVNamespace, key: string): Promise<GuardFlag | null> {
  const raw = await kv.get(key);
  if (!raw) return null;
  try {
    const f = JSON.parse(raw) as GuardFlag;
    return f && typeof f === "object" && typeof f.until === "string" ? f : null;
  } catch {
    return null;
  }
}

export function guardFlagActive(flag: GuardFlag | null, nowMs: number): flag is GuardFlag {
  return flag !== null && Date.parse(flag.until) > nowMs;
}

/** 段階①（レート制限強化）が効力中か。期限切れフラグは実効無効（記帳はスイープに委ねる） */
export async function isHardened(env: Pick<GuardEnv, "CACHE">, nowMs: number): Promise<boolean> {
  return guardFlagActive(await readGuardFlag(env.CACHE, KV_HARDENED), nowMs);
}

/** 段階②（SIGNUP自動閉鎖）が効力中ならフラグを返す */
export async function activeSignupClosure(
  env: Pick<GuardEnv, "CACHE">,
  nowMs: number,
): Promise<GuardFlag | null> {
  const flag = await readGuardFlag(env.CACHE, KV_SIGNUP_CLOSED);
  return guardFlagActive(flag, nowMs) ? flag : null;
}

/** 段階①適用時のティア制限（設定の除数で縮小・下限1。既定=半減。安全側(仮)） */
export function hardenLimits(
  limits: TierLimits,
  cfg: GuardConfig = DEFAULT_GUARD_CONFIG,
): TierLimits {
  const divisor = Math.max(1, cfg.hardenDivisor);
  return {
    daily: Math.max(1, Math.floor(limits.daily / divisor)),
    burstPerMin: Math.max(1, Math.floor(limits.burstPerMin / divisor)),
  };
}

export interface GuardEventRow {
  occurred_at: string;
  action: "activate" | "extend" | "release";
  stage: GuardStage;
  metric: string | null;
  observed: number | null;
  threshold: number | null;
  window_start: string | null;
  until: string | null;
  note: string | null;
}

export async function recordGuardEvent(db: D1Database, e: GuardEventRow): Promise<void> {
  await db
    .prepare(
      "INSERT INTO guard_events " +
        "(occurred_at, action, stage, metric, observed, threshold, window_start, until, note) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      e.occurred_at,
      e.action,
      e.stage,
      e.metric,
      e.observed,
      e.threshold,
      e.window_start,
      e.until,
      e.note,
    )
    .run();
}

/** 防御フラグを設定（発動 or 延長）し、D1へ記帳する（記帳失敗でも防御は成立） */
async function activateStage(
  env: GuardEnv,
  cfg: GuardConfig,
  stage: GuardStage,
  metric: GuardMetric,
  observed: number,
  threshold: number,
  windowStart: string,
  nowMs: number,
  note?: string,
): Promise<void> {
  const key = stage === "harden" ? KV_HARDENED : KV_SIGNUP_CLOSED;
  const durationMs = stage === "harden" ? cfg.hardenDurationMs : cfg.closeDurationMs;
  const existing = await readGuardFlag(env.CACHE, key);
  const extending = guardFlagActive(existing, nowMs);
  const nowIso = new Date(nowMs).toISOString();
  const until = new Date(nowMs + durationMs).toISOString();
  const flag: GuardFlag = {
    reason: `${metric}=${observed}/10min (threshold ${threshold})`,
    activated_at: extending ? existing.activated_at : nowIso,
    last_window_start: windowStart,
    until,
  };
  await env.CACHE.put(key, JSON.stringify(flag), {
    expirationTtl: Math.ceil(durationMs / 1000) + FLAG_TTL_MARGIN_SEC,
  });
  try {
    await recordGuardEvent(env.DB, {
      occurred_at: nowIso,
      action: extending ? "extend" : "activate",
      stage,
      metric,
      observed,
      threshold,
      window_start: windowStart,
      until,
      note: note ?? null,
    });
  } catch {
    // 記帳失敗で防御を止めない（KVフラグは設定済み）
  }
}

/**
 * 指標を1件計数し、しきい値の「ちょうど交差」時に段階応答を発動する。
 * DOの直列カウントにより交差は窓ごとに1リクエストのみが観測する＝発動処理・記帳が
 * リクエスト量に比例して走らない（KV書込レート制限にも抵触しない）。
 * 本関数は例外を投げない（防御・計測がAPI経路を壊さないこと）。
 */
export async function trackAndDefend(
  env: GuardEnv,
  metric: GuardMetric,
  nowMs: number,
): Promise<GuardDecision> {
  try {
    const cfg = await loadGuardConfig(env.CACHE);
    const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(`guard:${metric}`));
    const count = await stub.track(cfg.windowMs, nowMs);
    const th = cfg.thresholds[metric];
    const wStart = windowStartIso(nowMs, cfg.windowMs);

    // 段階②直接: close しきい値へちょうど到達
    if (th.close !== null && count === th.close) {
      await activateStage(env, cfg, "signup_close", metric, count, th.close, wStart, nowMs);
      await activateStage(env, cfg, "harden", metric, count, th.close, wStart, nowMs, "②に随伴");
      return { metric, count, triggered: { stage: "signup_close", escalated: false } };
    }

    if (th.harden !== null && count === th.harden) {
      // 強化中に「別の窓」で再びしきい値到達＝異常の持続 → 段階②へエスカレーション
      const existing = await readGuardFlag(env.CACHE, KV_HARDENED);
      if (
        guardFlagActive(existing, nowMs) &&
        existing.last_window_start !== wStart &&
        existing.test !== true
      ) {
        await activateStage(
          env,
          cfg,
          "signup_close",
          metric,
          count,
          th.harden,
          wStart,
          nowMs,
          "エスカレーション: 強化中の別窓再発（持続異常）",
        );
        await activateStage(env, cfg, "harden", metric, count, th.harden, wStart, nowMs, "②に随伴");
        return { metric, count, triggered: { stage: "signup_close", escalated: true } };
      }
      await activateStage(env, cfg, "harden", metric, count, th.harden, wStart, nowMs);
      return { metric, count, triggered: { stage: "harden", escalated: false } };
    }

    return { metric, count, triggered: null };
  } catch (e) {
    return {
      metric,
      count: null,
      triggered: null,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * 期限切れフラグの解除記帳スイープ（週次/月次Cronから呼ぶ）。
 * until を過ぎたフラグを削除し、release イベントを D1 へ記帳する。
 */
export async function releaseExpiredGuards(
  env: GuardEnv,
  nowMs: number,
): Promise<{ released: GuardStage[] }> {
  const released: GuardStage[] = [];
  const targets: Array<[GuardStage, string]> = [
    ["harden", KV_HARDENED],
    ["signup_close", KV_SIGNUP_CLOSED],
  ];
  for (const [stage, key] of targets) {
    const flag = await readGuardFlag(env.CACHE, key);
    if (flag && Date.parse(flag.until) <= nowMs) {
      await env.CACHE.delete(key);
      try {
        await recordGuardEvent(env.DB, {
          occurred_at: new Date(nowMs).toISOString(),
          action: "release",
          stage,
          metric: null,
          observed: null,
          threshold: null,
          window_start: null,
          until: flag.until,
          note: `期限到来（発動 ${flag.activated_at}: ${flag.reason}）`,
        });
      } catch {
        // 記帳失敗でも解除（フラグ削除）は成立
      }
      released.push(stage);
    }
  }
  return { released };
}

/**
 * 防御の計数・判定をリクエスト応答から切り離して実行する（waitUntil があれば使う。
 * 無い文脈＝単体テスト等では投げっぱなしで継続し、未処理拒否は握り潰す）。
 */
export function deferGuardWork(
  c: { executionCtx: { waitUntil(promise: Promise<unknown>): void } },
  p: Promise<unknown>,
): void {
  const settled = p.then(
    () => undefined,
    () => undefined,
  );
  try {
    c.executionCtx.waitUntil(settled);
  } catch {
    // 実行コンテキスト外: バックグラウンド続行のみ
  }
}
