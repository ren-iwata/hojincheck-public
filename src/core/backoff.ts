// 上流レート制限バックオフ（T-203・02_architecture.md §6「上流保護」）。
// 政府APIが 429（利用制限）を返したら源単位でクールダウンを記帳し、その窓の間は上流を叩かず
// キャッシュのstale応答／UPSTREAM_RATE_LIMITED で吸収する。規約（短時間の大量アクセス禁止）への配慮でもある。
// 保存は既存の CACHE(KV) を `cooldown:{source}` プレフィックスで共用（新規バインディング不要）。

const COOLDOWN_PREFIX = "cooldown:";
/** 初段クールダウン幅（秒）。以後 level ごとに指数的に伸ばす */
const BASE_COOLDOWN_SECONDS = 30;
/** クールダウン上限（秒・15分） */
const MAX_COOLDOWN_SECONDS = 15 * 60;
/** 指数段の上限（30×2^5=960→上限900へクランプ） */
const MAX_LEVEL = 6;
/** 段（level）を保持する記憶窓（秒）。アクティブ窓の満了直後の連続失敗を「エスカレーション」として拾うため、
 *  アクティブ窓より長く記録を残す。この窓を超えて失敗が絶えれば段は0へリセットされる。 */
const LEVEL_MEMORY_SECONDS = 5 * 60;
/** KV物理TTLの最小値 */
const MIN_KV_TTL = 60;

export interface CooldownEntry {
  /** この時刻まで上流呼び出しを控える（ISO8601） */
  until: string;
  /** 連続バックオフ段（指数の指数部）。窓が切れると0へ戻る */
  level: number;
}

/**
 * Retry-After ヘッダを秒へ解釈する（delta-seconds／HTTP-date 両対応）。
 * 解釈不能は undefined（既定バックオフに委ねる）。負値は0へ丸める。
 */
export function parseRetryAfter(header: string | null | undefined, now: Date): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, Math.ceil((dateMs - now.getTime()) / 1000));
  }
  return undefined;
}

/** 現在有効なクールダウンを返す（期限切れ・不在は null） */
export async function readCooldown(
  kv: KVNamespace,
  source: string,
  now: Date,
): Promise<CooldownEntry | null> {
  const entry = await kv.get<CooldownEntry>(`${COOLDOWN_PREFIX}${source}`, "json");
  if (!entry) return null;
  return Date.parse(entry.until) > now.getTime() ? entry : null;
}

/**
 * クールダウンを記帳する（上流429時）。既存の有効窓があれば level を1つ進めて指数的に伸ばす。
 * Retry-After が示す秒数が算出値より長ければそちらを採用（上流の指示を尊重）。
 */
export async function writeCooldown(
  kv: KVNamespace,
  source: string,
  now: Date,
  retryAfterSeconds?: number,
): Promise<void> {
  // 記憶窓（アクティブ窓＋LEVEL_MEMORY）内に前回記録が残っていれば段を継承して指数的に伸ばす。
  // 記録が完全に失効していれば prev=null＝段は初段へ戻る。
  const prev = await kv.get<CooldownEntry>(`${COOLDOWN_PREFIX}${source}`, "json");
  const level = Math.min((prev?.level ?? 0) + 1, MAX_LEVEL);
  const backoff = Math.min(BASE_COOLDOWN_SECONDS * 2 ** (level - 1), MAX_COOLDOWN_SECONDS);
  const seconds = Math.max(backoff, retryAfterSeconds ?? 0);
  const entry: CooldownEntry = {
    until: new Date(now.getTime() + seconds * 1000).toISOString(),
    level,
  };
  await kv.put(`${COOLDOWN_PREFIX}${source}`, JSON.stringify(entry), {
    expirationTtl: Math.max(Math.ceil(seconds) + LEVEL_MEMORY_SECONDS, MIN_KV_TTL),
  });
}

/** until までの残り秒数（Retry-After 応答用。最小0） */
export function secondsUntil(until: string, now: Date): number {
  return Math.max(0, Math.ceil((Date.parse(until) - now.getTime()) / 1000));
}
