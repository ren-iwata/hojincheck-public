// APIキー発行・照合（NFR-004: SHA-256ハッシュのみ保存。D-015）

export const KEY_PREFIX = "hjc_live_";

export interface TierLimits {
  daily: number;
  burstPerMin: number;
}

export interface TierSpec extends TierLimits {
  /**
   * 月間の含有リクエスト数＝課金の含有枠（Stripe請求次元）。
   * Free/Enterprise は null（Free=日次上限のみ／Enterprise=個別契約で確定）。
   */
  monthlyQuota: number | null;
  /** 優先レート（Pro以上）。対外「優先レート」表記の実体＝DOバースト枠を厚くする根拠 */
  priority: boolean;
  /**
   * Stripe価格の lookup_key（M4で作成する price に付す安定キー。実IDではない）。
   * 課金開始時、Stripe webhook からこのキーで含有枠→D1ティアを解決する（T-302設計）。
   */
  stripeLookupKey: string | null;
}

// ティア定義の正（レート制限マッピング＋Stripe紐付けメタ）。ティアv0.2＝D-058・D-061。
// - monthlyQuota は課金の含有枠（Stripe請求次元）。daily/burstPerMin は Durable Object の
//   公平利用/濫用ガード（月間枠を偶等分した日次相当より厚めに設定し、バースト利用を許容しつつ
//   濫用は抑制する＝(仮)。月間枠の実計量・超過時の402上位案内は課金開始時=M4に daily_usage
//   集計で配線する（本タスクでは未配線＝Freeのみ発行のため無効ティアは存在しない）。
// - 対外の公表値（¥/月・月間req数）は docs_pages.ts `PRICING` が正。本表は技術ガード値の正。
// 未知ティアは limitsForTier で free へ倒す（安全側）。
export const TIER_SPECS: Record<string, TierSpec> = {
  free: { daily: 100, burstPerMin: 60, monthlyQuota: null, priority: false, stripeLookupKey: null },
  starter: {
    daily: 2_000,
    burstPerMin: 120,
    monthlyQuota: 10_000,
    priority: false,
    stripeLookupKey: "hojincheck_starter_monthly",
  },
  pro: {
    daily: 20_000,
    burstPerMin: 300,
    monthlyQuota: 100_000,
    priority: true,
    stripeLookupKey: "hojincheck_pro_monthly",
  },
  business: {
    daily: 100_000,
    burstPerMin: 600,
    monthlyQuota: 500_000,
    priority: true,
    stripeLookupKey: "hojincheck_business_monthly",
  },
  enterprise: {
    daily: 200_000,
    burstPerMin: 1_200,
    monthlyQuota: null,
    priority: true,
    stripeLookupKey: null,
  },
};

// 発行許可ティアの正＝TIER_SPECS のキー（manage_keys の許可判定に共用）。
// TierSpec は TierLimits を包含するため limitsForTier からもそのまま参照できる。
export const TIER_LIMITS: Record<string, TierLimits> = TIER_SPECS;

/** 公表ティアの昇順（超過時の上位案内・ダウングレード先の決定に使う） */
export const TIER_ORDER = ["free", "starter", "pro", "business", "enterprise"] as const;

/** 現ティアの1つ上位（超過時の上位案内先）。最上位・未知は null */
export function nextTierUp(tier: string): string | null {
  const i = (TIER_ORDER as readonly string[]).indexOf(tier);
  if (i < 0 || i >= TIER_ORDER.length - 1) return null;
  return TIER_ORDER[i + 1] ?? null;
}

export function limitsForTier(tier: string): TierLimits {
  return TIER_SPECS[tier] ?? TIER_SPECS.free ?? { daily: 100, burstPerMin: 60 };
}

export interface ApiKeyRecord {
  id: string;
  tier: string;
  disabled: boolean;
}

/** 汎用SHA-256（16進）。キー・メール・IPのハッシュ化に共用する */
export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashApiKey(plaintext: string): Promise<string> {
  return sha256Hex(plaintext);
}

function randomToken(bytes: number): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface IssuedKey {
  id: string;
  /** 平文キー。発行時に一度だけ得られる（保存はハッシュのみ） */
  plaintext: string;
  tier: string;
  /** 利用者識別メモ（label列） */
  label: string | null;
  created_at: string;
}

/** キーを発行しD1へハッシュのみ保存。平文は戻り値でのみ得られる（一度だけ表示） */
export async function issueApiKey(
  db: D1Database,
  opts: { tier?: string; label?: string; now?: Date } = {},
): Promise<IssuedKey> {
  const id = `key_${randomToken(8)}`;
  const plaintext = `${KEY_PREFIX}${randomToken(16)}`;
  const keyHash = await hashApiKey(plaintext);
  const tier = opts.tier ?? "free";
  const label = opts.label ?? null;
  const createdAt = (opts.now ?? new Date()).toISOString();
  await db
    .prepare("INSERT INTO api_keys (id, key_hash, tier, label, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, keyHash, tier, label, createdAt)
    .run();
  return { id, plaintext, tier, label, created_at: createdAt };
}

export async function findKeyByHash(db: D1Database, keyHash: string): Promise<ApiKeyRecord | null> {
  const row = await db
    .prepare("SELECT id, tier, disabled FROM api_keys WHERE key_hash = ?")
    .bind(keyHash)
    .first<{ id: string; tier: string; disabled: number }>();
  if (!row) return null;
  return { id: row.id, tier: row.tier, disabled: row.disabled !== 0 };
}
