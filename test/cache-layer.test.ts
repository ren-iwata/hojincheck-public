// T-203 キャッシュ層の自己テスト: ヒット/ミス/期限切れ/stale応答/個人データ不キャッシュ/
// 上流レート制限バックオフ（クールダウン）/in-flight合流/鮮度メタ整合。
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { parseRetryAfter, readCooldown, writeCooldown } from "../src/core/backoff";
import { SourceCache } from "../src/core/cache";
import { ToolError } from "../src/core/envelope";

const T0 = new Date("2026-07-13T00:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

describe("SourceCache: ヒット/ミス/期限切れ/鮮度メタ整合", () => {
  it("ミス→ヒット→期限切れ再取得。ヒット時 retrieved_at は元データ取得時刻を保持する", async () => {
    const cache = new SourceCache(env.CACHE);
    const key = "test:hit-miss:1";
    let calls = 0;
    const fetcher = async () => {
      calls++;
      return `v${calls}`;
    };

    // 1回目=ミス（上流取得）
    const miss = await cache.getOrFetch({ key, ttlSeconds: 3600, now: T0, fetcher });
    expect(miss.cache.hit).toBe(false);
    expect(miss.value).toBe("v1");
    expect(miss.retrieved_at).toBe(T0.toISOString());

    // 2回目=TTL内ヒット。値もretrieved_atも初回のまま（上流は呼ばれない）
    const hit = await cache.getOrFetch({
      key,
      ttlSeconds: 3600,
      now: at(30 * 60_000),
      fetcher,
    });
    expect(hit.cache.hit).toBe(true);
    expect(hit.cache.stale).toBe(false);
    expect(hit.value).toBe("v1");
    expect(hit.retrieved_at).toBe(T0.toISOString()); // 鮮度メタ整合: 元取得時刻
    expect(calls).toBe(1);

    // 3回目=TTL切れ→再取得。retrieved_atが更新される
    const refetch = await cache.getOrFetch({
      key,
      ttlSeconds: 3600,
      now: at(2 * 3600_000),
      fetcher,
    });
    expect(refetch.cache.hit).toBe(false);
    expect(refetch.value).toBe("v2");
    expect(refetch.retrieved_at).toBe(at(2 * 3600_000).toISOString());
    expect(calls).toBe(2);
  });
});

describe("SourceCache: stale-if-error（上流障害吸収）", () => {
  it("TTL切れ＋上流障害はstale=true＋元retrieved_atで応答", async () => {
    const cache = new SourceCache(env.CACHE);
    const key = "test:stale:1";
    await cache.getOrFetch({ key, ttlSeconds: 3600, now: T0, fetcher: async () => "fresh" });

    const stale = await cache.getOrFetch({
      key,
      ttlSeconds: 3600,
      now: at(2 * 3600_000),
      fetcher: async () => {
        throw new ToolError("UPSTREAM_UNAVAILABLE", "政府API停止", true);
      },
    });
    expect(stale.cache.hit).toBe(true);
    expect(stale.cache.stale).toBe(true);
    expect(stale.value).toBe("fresh");
    expect(stale.retrieved_at).toBe(T0.toISOString());
  });

  it("キャッシュ不在＋上流障害はUPSTREAM_UNAVAILABLE（明示エラー）", async () => {
    const cache = new SourceCache(env.CACHE);
    await expect(
      cache.getOrFetch({
        key: "test:stale:missing",
        ttlSeconds: 60,
        now: T0,
        fetcher: async () => {
          throw new Error("down");
        },
      }),
    ).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
  });

  it("クライアント起因エラー（INVALID_ARGUMENT）はstaleで覆わず再送出する", async () => {
    const cache = new SourceCache(env.CACHE);
    const key = "test:stale:client-err";
    await cache.getOrFetch({ key, ttlSeconds: 3600, now: T0, fetcher: async () => "cached" });
    // TTL切れ後にクライアント起因エラー → staleではなくエラーを返す（古いデータで誤魔化さない）
    await expect(
      cache.getOrFetch({
        key,
        ttlSeconds: 3600,
        now: at(2 * 3600_000),
        fetcher: async () => {
          throw new ToolError("INVALID_ARGUMENT", "不正な入力");
        },
      }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });
});

describe("SourceCache: 個人データ不キャッシュ（拘束1・回帰）", () => {
  it("storeIf=false の応答はKVへ保存されず、後続の障害でstaleも返らない", async () => {
    const cache = new SourceCache(env.CACHE);
    const key = "test:nostore:kojin";
    const res = await cache.getOrFetch({
      key,
      ttlSeconds: 3600,
      now: T0,
      storeIf: () => false, // 個人事業主を含む応答＝保存しない
      fetcher: async () => "kojin-data",
    });
    expect(res.value).toBe("kojin-data");
    expect(res.cache.hit).toBe(false);

    // KVにキーが作られていない
    expect(await env.CACHE.get(key)).toBeNull();

    // 直後に上流障害でも stale応答は生じない（保存が無いため）→ 明示エラー
    await expect(
      cache.getOrFetch({
        key,
        ttlSeconds: 3600,
        now: at(60_000),
        storeIf: () => false,
        fetcher: async () => {
          throw new ToolError("UPSTREAM_UNAVAILABLE", "停止", true);
        },
      }),
    ).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
  });
});

describe("SourceCache: 上流レート制限バックオフ", () => {
  it("キャッシュ無で429→クールダウン記帳。窓の間は上流を叩かずUPSTREAM_RATE_LIMITEDで即断", async () => {
    const cache = new SourceCache(env.CACHE);
    const key = "test:backoff:nocache";
    const source = "test-src-nocache";

    // 1回目: 上流が429 → クールダウン記帳＋（キャッシュ無のため）明示エラー
    await expect(
      cache.getOrFetch({
        key,
        ttlSeconds: 3600,
        now: T0,
        backoff: { source },
        fetcher: async () => {
          throw new ToolError("UPSTREAM_RATE_LIMITED", "上流制限", true, 45);
        },
      }),
    ).rejects.toMatchObject({ code: "UPSTREAM_RATE_LIMITED" });

    // クールダウンが記帳された（Retry-After=45秒を尊重）
    const cd = await readCooldown(env.CACHE, source, at(1000));
    expect(cd).not.toBeNull();

    // 2回目: 窓の間は上流を叩かない（fetcher未呼び出しをカウンタで確認）
    let called = 0;
    await expect(
      cache.getOrFetch({
        key,
        ttlSeconds: 3600,
        now: at(5000),
        backoff: { source },
        fetcher: async () => {
          called++;
          return "should-not-run";
        },
      }),
    ).rejects.toMatchObject({ code: "UPSTREAM_RATE_LIMITED" });
    expect(called).toBe(0);
  });

  it("キャッシュ有で429→クールダウン中はstale応答で吸収（上流を叩かない）", async () => {
    const cache = new SourceCache(env.CACHE);
    const key = "test:backoff:withcache";
    const source = "test-src-withcache";

    // 事前にキャッシュを作る
    await cache.getOrFetch({ key, ttlSeconds: 3600, now: T0, fetcher: async () => "cached-v1" });

    // TTL切れ後に上流429 → クールダウン記帳＋stale応答
    const stale = await cache.getOrFetch({
      key,
      ttlSeconds: 3600,
      now: at(2 * 3600_000),
      backoff: { source },
      fetcher: async () => {
        throw new ToolError("UPSTREAM_RATE_LIMITED", "上流制限", true);
      },
    });
    expect(stale.cache.stale).toBe(true);
    expect(stale.value).toBe("cached-v1");

    // 窓の間の後続も上流を叩かずstale応答
    let called = 0;
    const stale2 = await cache.getOrFetch({
      key,
      ttlSeconds: 3600,
      now: at(2 * 3600_000 + 5000),
      backoff: { source },
      fetcher: async () => {
        called++;
        throw new ToolError("UPSTREAM_RATE_LIMITED", "上流制限", true);
      },
    });
    expect(called).toBe(0);
    expect(stale2.cache.stale).toBe(true);
    expect(stale2.value).toBe("cached-v1");
  });

  it("連続失敗でバックオフ幅が指数的に伸びる（段のエスカレーション）", async () => {
    const source = "test-src-escalate";
    await writeCooldown(env.CACHE, source, T0);
    const cd1 = await readCooldown(env.CACHE, source, T0);
    const w1 = cd1 ? (Date.parse(cd1.until) - T0.getTime()) / 1000 : 0;

    await writeCooldown(env.CACHE, source, T0);
    const cd2 = await readCooldown(env.CACHE, source, T0);
    const w2 = cd2 ? (Date.parse(cd2.until) - T0.getTime()) / 1000 : 0;

    expect(w1).toBe(30); // 初段=30秒
    expect(w2).toBe(60); // 2段目=60秒（指数）
    expect(cd2?.level).toBe(2);
  });

  it("Retry-Afterが算出バックオフより長ければそちらを採用", async () => {
    const source = "test-src-retryafter";
    await writeCooldown(env.CACHE, source, T0, 120); // Retry-After=120 > 初段30
    const cd = await readCooldown(env.CACHE, source, T0);
    const w = cd ? (Date.parse(cd.until) - T0.getTime()) / 1000 : 0;
    expect(w).toBe(120);
  });
});

describe("SourceCache: in-flight合流（同時多発の束ね）", () => {
  it("同一キーの同時リクエストは上流を1本に束ねる", async () => {
    const cache = new SourceCache(env.CACHE);
    const key = "test:inflight:1";
    let calls = 0;
    const slowFetcher = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return "shared";
    };

    // awaitを挟まず同時に発火
    const [a, b, c] = await Promise.all([
      cache.getOrFetch({ key, ttlSeconds: 3600, now: T0, fetcher: slowFetcher }),
      cache.getOrFetch({ key, ttlSeconds: 3600, now: T0, fetcher: slowFetcher }),
      cache.getOrFetch({ key, ttlSeconds: 3600, now: T0, fetcher: slowFetcher }),
    ]);

    expect(calls).toBe(1); // 上流は1回のみ
    expect(a.value).toBe("shared");
    expect(b.value).toBe("shared");
    expect(c.value).toBe("shared");
  });
});

describe("parseRetryAfter", () => {
  const now = T0;
  it("delta-seconds を数値へ", () => {
    expect(parseRetryAfter("30", now)).toBe(30);
    expect(parseRetryAfter("0", now)).toBe(0);
  });
  it("HTTP-date を残り秒へ（負値は0）", () => {
    const future = new Date(now.getTime() + 90_000).toUTCString();
    expect(parseRetryAfter(future, now)).toBe(90);
    const past = new Date(now.getTime() - 90_000).toUTCString();
    expect(parseRetryAfter(past, now)).toBe(0);
  });
  it("不明・空は undefined", () => {
    expect(parseRetryAfter(null, now)).toBeUndefined();
    expect(parseRetryAfter("", now)).toBeUndefined();
    expect(parseRetryAfter("soon", now)).toBeUndefined();
  });
});
