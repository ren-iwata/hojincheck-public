// 源別TTLキャッシュ抽象（NFR-003・D-014・T-203）。KVに {value, retrieved_at, stored_at} を保存し、
// TTL切れ後も stale ウィンドウ内は保持して stale-while-revalidate（上流障害時のstale応答）を可能にする。
// 加えて 02_architecture.md §6「上流保護」を実装: ①上流レート制限時の源単位バックオフ（クールダウン）
// ②同時多発リクエストの合流（in-flight dedup）。
import { readCooldown, secondsUntil, writeCooldown } from "./backoff";
import { type CacheMeta, ToolError } from "./envelope";

interface StoredEntry<T> {
  value: T;
  retrieved_at: string;
  stored_at: string;
}

export interface CachedFetchResult<T> {
  value: T;
  /** 上流から実際に取得した日時（stale応答時は元の取得日時） */
  retrieved_at: string;
  cache: CacheMeta;
}

/** TTL切れ後もstale応答用に保持する倍率（KV上の物理TTL = ttlSeconds × STALE_FACTOR） */
const STALE_FACTOR = 7;
/** KVの expirationTtl 最小値 */
const MIN_KV_TTL = 60;

/**
 * 同時多発リクエストの合流（in-flight dedup・02 §6）。同一キーの上流フェッチが進行中なら
 * 後続はその Promise を待って結果を共有し、上流呼び出しを1本に束ねる。モジュールレベルで
 * アイソレート内共有・解決時に自動削除（Workersのアイソレート特性に整合＝best-effort）。
 */
const inFlight = new Map<string, Promise<unknown>>();

/** stale応答を許してよい失敗か（上流の可用性起因＝ネットワーク/タイムアウト/上流障害/上流制限のみ）。
 *  INVALID_ARGUMENT 等のクライアント起因エラーは stale で覆い隠さず再送出する。 */
function isUpstreamFailure(e: unknown): boolean {
  if (!(e instanceof ToolError)) return true; // ネットワーク例外・タイムアウト等
  return e.code === "UPSTREAM_UNAVAILABLE" || e.code === "UPSTREAM_RATE_LIMITED";
}

export class SourceCache {
  constructor(private readonly kv: KVNamespace) {}

  async getOrFetch<T>(opts: {
    key: string;
    ttlSeconds: number;
    fetcher: () => Promise<T>;
    now?: Date;
    /** 上流障害時に期限切れキャッシュを stale=true で返す（既定true） */
    allowStale?: boolean;
    /** trueなら結果をキャッシュしない（拘束1: インボイス個人事業主応答など） */
    noStore?: boolean;
    /** 取得後に値を見て保存可否を決める（falseで保存しない。個人事業主判定=取得後にしか分からない値向け） */
    storeIf?: (value: T) => boolean;
    /** 源単位バックオフを有効化（上流レート制限吸収）。key=源識別子（cooldown:{source}） */
    backoff?: { source: string };
  }): Promise<CachedFetchResult<T>> {
    const now = opts.now ?? new Date();
    const allowStale = opts.allowStale ?? true;

    const entry = opts.noStore ? null : await this.kv.get<StoredEntry<T>>(opts.key, "json");
    if (entry) {
      const ageSeconds = (now.getTime() - Date.parse(entry.stored_at)) / 1000;
      if (ageSeconds < opts.ttlSeconds) {
        // 鮮度メタ整合: キャッシュヒットでも retrieved_at は「元データ取得時刻」を保持する
        return {
          value: entry.value,
          retrieved_at: entry.retrieved_at,
          cache: { hit: true, stored_at: entry.stored_at, stale: false },
        };
      }
    }

    // バックオフ: 源がクールダウン中なら上流を叩かず、キャッシュ有→stale応答／無→明示エラーで吸収
    if (opts.backoff) {
      const cd = await readCooldown(this.kv, opts.backoff.source, now);
      if (cd) {
        if (entry && allowStale) return staleResult(entry);
        throw new ToolError(
          "UPSTREAM_RATE_LIMITED",
          "データ源が混雑しています（自動バックオフ中。時間をおいて再試行してください）",
          true,
          secondsUntil(cd.until, now),
        );
      }
    }

    // in-flight dedup: 同一キーの進行中フェッチがあれば合流（leaderのみ副作用＝保存/クールダウン記帳を担う）
    let leader = false;
    let fetchPromise = inFlight.get(opts.key) as Promise<T> | undefined;
    if (!fetchPromise) {
      leader = true;
      fetchPromise = opts.fetcher();
      inFlight.set(opts.key, fetchPromise);
    }

    let value: T;
    try {
      value = await fetchPromise;
    } catch (e) {
      if (leader) inFlight.delete(opts.key);
      // 上流レート制限はクールダウンを記帳（次リクエスト以降は窓の間 上流を叩かない）
      if (leader && opts.backoff && e instanceof ToolError && e.code === "UPSTREAM_RATE_LIMITED") {
        await writeCooldown(this.kv, opts.backoff.source, now, e.retryAfterSeconds);
      }
      // stale-if-error: 上流可用性起因の失敗のみ、期限切れキャッシュを stale=true で返す
      if (entry && allowStale && isUpstreamFailure(e)) return staleResult(entry);
      if (e instanceof ToolError) throw e;
      const message = e instanceof Error ? e.message : String(e);
      throw new ToolError("UPSTREAM_UNAVAILABLE", `データ源の取得に失敗しました: ${message}`, true);
    }
    if (leader) inFlight.delete(opts.key);

    const retrievedAt = now.toISOString();
    // 保存は leader のみ（合流した後続の重複書き込みを避ける）。拘束1=法人分のみ保存は storeIf/noStore で担保
    if (leader && !opts.noStore && (opts.storeIf?.(value) ?? true)) {
      const stored: StoredEntry<T> = { value, retrieved_at: retrievedAt, stored_at: retrievedAt };
      await this.kv.put(opts.key, JSON.stringify(stored), {
        expirationTtl: Math.max(opts.ttlSeconds * STALE_FACTOR, MIN_KV_TTL),
      });
    }
    return { value, retrieved_at: retrievedAt, cache: { hit: false } };
  }
}

function staleResult<T>(entry: StoredEntry<T>): CachedFetchResult<T> {
  return {
    value: entry.value,
    retrieved_at: entry.retrieved_at,
    cache: { hit: true, stored_at: entry.stored_at, stale: true },
  };
}
