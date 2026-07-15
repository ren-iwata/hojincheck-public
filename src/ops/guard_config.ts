// 自動防御パラメータのランタイム設定（T-403の しきい値・検知パラメータ を KV へ分離）。
//
// 目的: リポジトリ公開に先立ち、防御パラメータ（検知しきい値・窓・効力時間・強化応答の強度）を
//       コード直書きから KV 設定（キー `guard:config`）へ分離する。運用者は再デプロイなしで
//       KV を編集して調整できる。
// 方針: 「既定値は KV 側に保持・コードには安全側フォールバックのみ」。
//       - 運用上の正 = KV `guard:config`（DEFAULT と同値を投入＝実効値不変）。
//       - コードの DEFAULT_GUARD_CONFIG = 現行の安全側実効値。KV 欠落・破損・部分不正時の
//         フォールバックとして機能する（KV 消失時も現行強度の防御が成立＝安全側）。
// 実効値不変の保証: DEFAULT と KV 投入値が一致するため、KV の有無・状態によらず実効値は不変。
// 規律: しきい値の「緩和方向」の変更は現場(仮)決定禁止（発令が必要）。強化方向は(仮)可（D-067）。

import type { GuardMetric } from "./guard";

/** 段階①強化中に適用する自己申込ガード（通常値の強化版）。値の分離元 = signup.ts */
export interface SignupHardenedGuards {
  burstPerMin: number;
  ipCooldownSec: number;
  ipDailyCap: number;
  emailLifetimeCap: number;
}

export interface GuardThreshold {
  /** 段階①（レート制限強化）発動しきい値（件/窓）。null=当該指標では発動しない */
  harden: number | null;
  /** 段階②（SIGNUP閉鎖）直接発動しきい値（件/窓）。null=直接発動なし（持続でエスカレーション） */
  close: number | null;
}

export interface GuardConfig {
  /** 検知窓（ms・固定バケット） */
  windowMs: number;
  /** 段階①（強化）の効力時間（ms）。再トリガで延長 */
  hardenDurationMs: number;
  /** 段階②（SIGNUP閉鎖）の効力時間（ms）。再トリガで延長 */
  closeDurationMs: number;
  /** 指標別しきい値 */
  thresholds: Record<GuardMetric, GuardThreshold>;
  /** 段階①のティア制限の除数（2=半減）。下限1 */
  hardenDivisor: number;
  /** 段階①中の自己申込ガード */
  signupHardened: SignupHardenedGuards;
}

/** KV 上の設定キー */
export const GUARD_CONFIG_KEY = "guard:config";

/**
 * 安全側フォールバック（=現行の実効値）。KV `guard:config` の運用値もこれと同値を投入する。
 * **値の変更（特に緩和方向）は発令が必要**（D-067）。JSON 版は guard.config.default.json（テストで同期担保）。
 */
export const DEFAULT_GUARD_CONFIG: GuardConfig = {
  windowMs: 10 * 60_000,
  hardenDurationMs: 30 * 60_000,
  closeDurationMs: 24 * 3600_000,
  thresholds: {
    signup_attempt: { harden: 30, close: 90 },
    signup_issued: { harden: 8, close: 15 },
    auth_error: { harden: 120, close: null },
    rate_limited: { harden: 150, close: null },
    calls: { harden: 1200, close: null },
    server_error: { harden: 60, close: null },
  },
  hardenDivisor: 2,
  signupHardened: { burstPerMin: 2, ipCooldownSec: 300, ipDailyCap: 2, emailLifetimeCap: 1 },
};

/** 正の有限数のみ採用（0以下・非数・非有限はフォールバック）。件数系は最小1に丸め */
function posInt(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback;
}

/** しきい値要素（0以上の整数 or 明示null）。それ以外はフォールバック */
function thresholdValue(v: unknown, fallback: number | null): number | null {
  if (v === null) return null;
  if (typeof v === "number" && Number.isFinite(v) && v >= 1) return Math.floor(v);
  return fallback;
}

function mergeThreshold(raw: unknown, fallback: GuardThreshold): GuardThreshold {
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    harden: thresholdValue(o.harden, fallback.harden),
    close: thresholdValue(o.close, fallback.close),
  };
}

/**
 * KV の部分設定を DEFAULT の上に安全側で重ねる。各フィールドは型・範囲を検証し、
 * 不正・欠落は個別に DEFAULT へフォールバックする（全体を捨てず、有効な項目だけ採用）。
 */
export function mergeGuardConfig(base: GuardConfig, raw: unknown): GuardConfig {
  const o = (raw ?? {}) as Record<string, unknown>;
  const th = (o.thresholds ?? {}) as Record<string, unknown>;
  const sh = (o.signupHardened ?? {}) as Record<string, unknown>;
  const metrics = Object.keys(base.thresholds) as GuardMetric[];
  const thresholds = {} as Record<GuardMetric, GuardThreshold>;
  for (const m of metrics) thresholds[m] = mergeThreshold(th[m], base.thresholds[m]);
  return {
    windowMs: posInt(o.windowMs, base.windowMs),
    hardenDurationMs: posInt(o.hardenDurationMs, base.hardenDurationMs),
    closeDurationMs: posInt(o.closeDurationMs, base.closeDurationMs),
    thresholds,
    hardenDivisor: posInt(o.hardenDivisor, base.hardenDivisor),
    signupHardened: {
      burstPerMin: posInt(sh.burstPerMin, base.signupHardened.burstPerMin),
      ipCooldownSec: posInt(sh.ipCooldownSec, base.signupHardened.ipCooldownSec),
      ipDailyCap: posInt(sh.ipDailyCap, base.signupHardened.ipDailyCap),
      emailLifetimeCap: posInt(sh.emailLifetimeCap, base.signupHardened.emailLifetimeCap),
    },
  };
}

/**
 * 実効設定を返す。KV `guard:config` があれば DEFAULT の上に安全側マージ、無ければ DEFAULT。
 * 破損（非JSON）は握り潰して DEFAULT（防御を止めない）。
 */
export async function loadGuardConfig(kv: KVNamespace): Promise<GuardConfig> {
  let raw: string | null;
  try {
    raw = await kv.get(GUARD_CONFIG_KEY);
  } catch {
    return DEFAULT_GUARD_CONFIG;
  }
  if (!raw) return DEFAULT_GUARD_CONFIG;
  try {
    return mergeGuardConfig(DEFAULT_GUARD_CONFIG, JSON.parse(raw));
  } catch {
    return DEFAULT_GUARD_CONFIG;
  }
}
