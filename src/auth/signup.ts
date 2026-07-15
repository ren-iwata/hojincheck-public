// 無料APIキーの自己申込フロー（REQ-009/010・T-204・D-041）。
// メール送信基盤に依存せず、発行キーを応答で一度だけ返す（コスト上限保護＝NFR-002）。
// 生メールは api_keys.label にのみ保持（利用者識別メモ）。濫用ガード用に signup_log へは
// 正規化メール/IPのSHA-256のみを記録する（プライバシー最小化）。管理CLI（disable/list/kpi）とは
// 通常の api_keys 行として整合（発行キーは listKeys で見え disableKey で無効化・使用時にKPIへ計上）。
import type { Env } from "../env";
import { DEFAULT_GUARD_CONFIG, type SignupHardenedGuards } from "../ops/guard_config";
import { issueApiKey, KEY_PREFIX, limitsForTier, sha256Hex } from "./keys";

/**
 * 自己申込フローの公開ゲート（T-206）。**既定OFF**（未設定・その他の値は無効）。
 * "true" または "1" のときのみ有効。法務文書（T-208）確定まで本番受付を止めるための切替。
 */
export function isSignupEnabled(env: Pick<Env, "SIGNUP_ENABLED">): boolean {
  return env.SIGNUP_ENABLED === "true" || env.SIGNUP_ENABLED === "1";
}

/** 既定ティア（無料）。有料ティアはM3のStripe棚（本フローはfree固定） */
export const SIGNUP_TIER = "free";
/** 申込エンドポイントのバースト上限（IP・分あたり。機械的大量申込の最小対策） */
export const SIGNUP_BURST_PER_MIN = 8;
/** 同一IPの発行成功間クールダウン（秒） */
export const SIGNUP_IP_COOLDOWN_SEC = 30;
/** 同一IPの1日（JST）あたり発行上限 */
export const SIGNUP_IP_DAILY_CAP = 10;
/** 同一メールの生涯発行上限（キー紛失時の再発行を許しつつ濫用を抑える） */
export const SIGNUP_EMAIL_LIFETIME_CAP = 3;

/**
 * 自動防御=段階①強化（guard:hardened）時の申込ガード（T-403・安全側(仮)＝D-067）。
 * 異常検知中は発行間隔・上限を大きく絞る（恒久変更ではなく効力時間内のみ）。
 * 値の正 = guard_config.ts（KV `guard:config` で上書き可）。本定数は既定（後方互換）。
 */
export const HARDENED_SIGNUP_GUARDS: SignupHardenedGuards = DEFAULT_GUARD_CONFIG.signupHardened;
/** 利用目的の保存上限（自由文の切り詰め） */
const PURPOSE_MAX = 200;
const EMAIL_MAX = 254;
const IP_HASH_SALT = "hojincheck-signup-v1";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY_MS = 86400_000;
const JST_OFFSET_MS = 9 * 3600_000;

export interface SignupInput {
  email: string;
  purpose?: string;
  /** 利用規約への同意（必須） */
  agree: boolean;
  /** 申込元IP（生値。保存はハッシュのみ）。取得不能時は空文字 */
  ip: string;
  now?: Date;
}

export type SignupOutcome =
  | { ok: true; keyId: string; apiKey: string; tier: string; dailyLimit: number }
  | {
      ok: false;
      status: 400 | 403 | 429;
      code: string;
      message: string;
      retryAfterSeconds?: number;
    };

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** JST日の開始時刻（UTC ISO文字列）。日次上限の集計境界に使う */
function jstDayStartIso(nowMs: number): string {
  const startUtcMs = Math.floor((nowMs + JST_OFFSET_MS) / DAY_MS) * DAY_MS - JST_OFFSET_MS;
  return new Date(startUtcMs).toISOString();
}

/** 申込エンドポイントのバースト計数（IP・分窓。KVで安価に）。上限超過ならtrue */
async function overBurstLimit(
  kv: KVNamespace,
  ipHash: string,
  nowMs: number,
  limit: number,
): Promise<boolean> {
  const window = Math.floor(nowMs / 60_000);
  const key = `signup:burst:${ipHash}:${window}`;
  const current = Number((await kv.get(key)) ?? "0");
  if (current >= limit) return true;
  await kv.put(key, String(current + 1), { expirationTtl: 120 });
  return false;
}

/**
 * 無料キーの自己申込。検証→濫用ガード→発行→ログ記録を行い、発行キー（平文・一度だけ）を返す。
 * 予期される拒否は例外ではなく {ok:false, status,...} で返す（アダプタがHTTPへ対応付け）。
 */
export async function selfSignup(
  db: D1Database,
  kv: KVNamespace,
  input: SignupInput,
  opts?: { hardened?: boolean; hardenedGuards?: SignupHardenedGuards },
): Promise<SignupOutcome> {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  // 自動防御=段階①強化中は申込ガードを絞る（T-403）。強化値は設定（KV）由来を優先、無ければ既定。
  const guards = opts?.hardened
    ? (opts.hardenedGuards ?? DEFAULT_GUARD_CONFIG.signupHardened)
    : {
        burstPerMin: SIGNUP_BURST_PER_MIN,
        ipCooldownSec: SIGNUP_IP_COOLDOWN_SEC,
        ipDailyCap: SIGNUP_IP_DAILY_CAP,
        emailLifetimeCap: SIGNUP_EMAIL_LIFETIME_CAP,
      };

  // 1. 同意必須
  if (input.agree !== true) {
    return {
      ok: false,
      status: 400,
      code: "AGREEMENT_REQUIRED",
      message: "利用規約への同意が必要です。",
    };
  }
  // 2. メール形式
  const email = normalizeEmail(input.email ?? "");
  if (email.length === 0 || email.length > EMAIL_MAX || !EMAIL_RE.test(email)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_ARGUMENT",
      message: "有効なメールアドレスを入力してください。",
    };
  }
  const purpose = (input.purpose ?? "").trim().slice(0, PURPOSE_MAX) || null;
  const emailHash = await sha256Hex(email);
  const ipHash = await sha256Hex(`${IP_HASH_SALT}:${input.ip || "unknown"}`);

  // 3. バースト（IP・分。機械的大量申込の最小対策）
  if (await overBurstLimit(kv, ipHash, nowMs, guards.burstPerMin)) {
    return {
      ok: false,
      status: 429,
      code: "RATE_LIMITED",
      message: "申込が集中しています。しばらく待って再試行してください。",
      retryAfterSeconds: 60,
    };
  }

  // 4. IPクールダウン（連続発行の抑制）
  const last = await db
    .prepare("SELECT created_at FROM signup_log WHERE ip_hash = ? ORDER BY created_at DESC LIMIT 1")
    .bind(ipHash)
    .first<{ created_at: string }>();
  if (last) {
    const elapsedSec = (nowMs - Date.parse(last.created_at)) / 1000;
    if (elapsedSec < guards.ipCooldownSec) {
      return {
        ok: false,
        status: 429,
        code: "RATE_LIMITED",
        message: "発行の間隔が短すぎます。少し待って再試行してください。",
        retryAfterSeconds: Math.ceil(guards.ipCooldownSec - elapsedSec),
      };
    }
  }

  // 5. IP日次上限（JST日界）
  const ipDay = await db
    .prepare("SELECT COUNT(*) AS n FROM signup_log WHERE ip_hash = ? AND created_at >= ?")
    .bind(ipHash, jstDayStartIso(nowMs))
    .first<{ n: number }>();
  if ((ipDay?.n ?? 0) >= guards.ipDailyCap) {
    return {
      ok: false,
      status: 429,
      code: "RATE_LIMITED",
      message: "本日の発行上限に達しました。明日以降に再試行してください。",
      retryAfterSeconds: 3600,
    };
  }

  // 6. メール生涯上限
  const emailCount = await db
    .prepare("SELECT COUNT(*) AS n FROM signup_log WHERE email_hash = ?")
    .bind(emailHash)
    .first<{ n: number }>();
  if ((emailCount?.n ?? 0) >= guards.emailLifetimeCap) {
    return {
      ok: false,
      status: 403,
      code: "EMAIL_LIMIT",
      message: `このメールアドレスでの発行上限（${guards.emailLifetimeCap}件）に達しています。お問い合わせください。`,
    };
  }

  // 7. 発行（label=生メール＝利用者識別メモ）＋申込ログ（ハッシュのみ）
  const issued = await issueApiKey(db, { tier: SIGNUP_TIER, label: email, now });
  await db
    .prepare(
      "INSERT INTO signup_log (email_hash, ip_hash, key_id, purpose, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(emailHash, ipHash, issued.id, purpose, now.toISOString())
    .run();

  return {
    ok: true,
    keyId: issued.id,
    apiKey: issued.plaintext,
    tier: issued.tier,
    dailyLimit: limitsForTier(issued.tier).daily,
  };
}

export { KEY_PREFIX };
