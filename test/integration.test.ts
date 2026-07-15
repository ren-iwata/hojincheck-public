// 貫通自己テスト: キー認証→レート制限→キャッシュ→エンベロープ を REST/MCP 両経路で確認
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { issueApiKey } from "../src/auth/keys";
import { computeAndStoreWeeklyStats, recordUsage } from "../src/auth/usage";
import { SourceCache } from "../src/core/cache";

const BASE = "http://test.local";

async function newKey(): Promise<string> {
  const { plaintext } = await issueApiKey(env.DB, { label: "itest" });
  return plaintext;
}

function restCall(key: string | null, body: unknown, tool = "jp_calendar"): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers.Authorization = `Bearer ${key}`;
  return SELF.fetch(`${BASE}/v1/${tool}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function mcpCall(key: string | null, payload: unknown): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (key) headers.Authorization = `Bearer ${key}`;
  return SELF.fetch(`${BASE}/mcp`, { method: "POST", headers, body: JSON.stringify(payload) });
}

describe("REST経路", () => {
  it("/health は認証不要で環境を返す（不正値はdevelopmentに倒れる）", async () => {
    const res = await SELF.fetch(`${BASE}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; environment: string };
    expect(body.ok).toBe(true);
    expect(body.environment).toBe("development");
  });

  it("/.well-known/mcp-registry-auth は認証不要でEd25519公開鍵を text/plain 配信（T-304）", async () => {
    const res = await SELF.fetch(`${BASE}/.well-known/mcp-registry-auth`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/plain");
    const body = await res.text();
    expect(body).toMatch(/^v=MCPv1; k=ed25519; p=[A-Za-z0-9+/]+=*\s*$/);
  });

  it("GET /v1/tools は認証不要でツール一覧を返す", async () => {
    const res = await SELF.fetch(`${BASE}/v1/tools`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tools: { name: string }[] };
    expect(body.tools.map((t) => t.name)).toContain("jp_calendar");
  });

  it("キーなしは401（UNAUTHORIZEDエンベロープ）", async () => {
    const res = await restCall(null, { op: "is_business_day", date: "2026-01-01" });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { ok: boolean; error: { code: string } };
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("UNAUTHORIZED");
  });

  it("無効キーは401", async () => {
    const res = await restCall(`hjc_live_${"0".repeat(32)}`, {
      op: "is_business_day",
      date: "2026-01-01",
    });
    expect(res.status).toBe(401);
  });

  it("有効キーで貫通: エンベロープ（出典・取得日時・notices）＋レート残ヘッダ", async () => {
    const key = await newKey();
    const res = await restCall(key, { op: "is_business_day", date: "2026-01-01" });
    expect(res.status).toBe(200);
    expect(res.headers.get("X-RateLimit-Remaining-Day")).toBe("99");
    const body = (await res.json()) as {
      ok: boolean;
      result: { is_business_day: boolean; holiday_name: string };
      sources: { name: string; retrieved_at: string; cache: { hit: boolean } }[];
      notices: string[];
    };
    expect(body.ok).toBe(true);
    expect(body.result.is_business_day).toBe(false);
    expect(body.result.holiday_name).toBe("元日");
    expect(body.sources[0]?.name).toContain("内閣府");
    expect(body.sources[0]?.retrieved_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(body.notices.length).toBeGreaterThan(0);

    // 2回目はキャッシュヒット
    const res2 = await restCall(key, { op: "is_business_day", date: "2026-01-01" });
    const body2 = (await res2.json()) as { sources: { cache: { hit: boolean } }[] };
    expect(body2.sources[0]?.cache.hit).toBe(true);
  });

  it("入力不正は400 INVALID_ARGUMENT", async () => {
    const key = await newKey();
    const res = await restCall(key, { op: "is_business_day" }); // date欠落
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("INVALID_ARGUMENT");
  });

  it("未知ツールは404", async () => {
    const key = await newKey();
    const res = await restCall(key, {}, "no_such_tool");
    expect(res.status).toBe(404);
  });

  it("バースト制限（60req/分）超過で429＋Retry-After、使用量は許可分のみ記録", async () => {
    const key = await newKey();
    let limited: Response | null = null;
    for (let i = 0; i < 61; i++) {
      const res = await restCall(key, { op: "is_business_day", date: "2026-07-10" });
      if (res.status === 429) {
        limited = res;
        break;
      }
      expect(res.status).toBe(200);
    }
    expect(limited).not.toBeNull();
    const body = (await (limited as Response).json()) as {
      error: { code: string; retryable: boolean };
    };
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(body.error.retryable).toBe(true);
    expect((limited as Response).headers.get("Retry-After")).toMatch(/^\d+$/);

    const row = await env.DB.prepare("SELECT SUM(count) AS n FROM daily_usage").first<{
      n: number;
    }>();
    expect(row?.n).toBe(60);
  });
});

describe("レート制限DO（単体）", () => {
  it("日次上限で拒否・JST日界リセット情報を返す", async () => {
    const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName("unit-daily"));
    const nowMs = Date.UTC(2026, 6, 12, 3, 0, 0); // JST 12:00
    const limits = { daily: 2, burstPerMin: 100 };
    expect((await stub.consume(limits, nowMs)).allowed).toBe(true);
    expect((await stub.consume(limits, nowMs)).allowed).toBe(true);
    const third = await stub.consume(limits, nowMs);
    expect(third.allowed).toBe(false);
    expect(third.reason).toBe("daily");
    expect(third.retryAfterSeconds).toBe(12 * 3600); // JST正午→翌0時
    // JST日界を跨げば回復
    const nextDay = await stub.consume(limits, nowMs + 13 * 3600_000);
    expect(nextDay.allowed).toBe(true);
  });

  it("分間バーストは次の分で回復", async () => {
    const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName("unit-burst"));
    const nowMs = Date.UTC(2026, 6, 12, 3, 0, 0);
    const limits = { daily: 100, burstPerMin: 2 };
    await stub.consume(limits, nowMs);
    await stub.consume(limits, nowMs);
    const third = await stub.consume(limits, nowMs);
    expect(third.allowed).toBe(false);
    expect(third.reason).toBe("burst");
    const nextMinute = await stub.consume(limits, nowMs + 60_000);
    expect(nextMinute.allowed).toBe(true);
  });
});

describe("週次アクティブキー集計", () => {
  it("前週（JST月〜日）のDISTINCTキー数を保存する", async () => {
    // 2026-07-12(日)JST時点の前週 = 2026-06-29(月)〜2026-07-05(日)
    await recordUsage(env.DB, "key_a", "2026-07-01");
    await recordUsage(env.DB, "key_a", "2026-07-01");
    await recordUsage(env.DB, "key_b", "2026-07-05");
    await recordUsage(env.DB, "key_c", "2026-07-06"); // 週外
    const nowMs = Date.UTC(2026, 6, 12, 1, 0, 0);
    const stats = await computeAndStoreWeeklyStats(env.DB, nowMs);
    expect(stats.weekStart).toBe("2026-06-29");
    expect(stats.weekEnd).toBe("2026-07-05");
    expect(stats.activeKeys).toBe(2);
    const row = await env.DB.prepare("SELECT active_keys FROM weekly_stats WHERE week_start = ?")
      .bind("2026-06-29")
      .first<{ active_keys: number }>();
    expect(row?.active_keys).toBe(2);
  });
});

describe("キャッシュ抽象（stale-while-revalidate）", () => {
  it("上流障害時はTTL切れキャッシュを stale=true で返す", async () => {
    const cache = new SourceCache(env.CACHE);
    const t0 = new Date("2026-07-12T00:00:00Z");
    const first = await cache.getOrFetch({
      key: "test:swr",
      ttlSeconds: 3600,
      now: t0,
      fetcher: async () => "v1",
    });
    expect(first.cache.hit).toBe(false);
    // TTL内はヒット
    const hit = await cache.getOrFetch({
      key: "test:swr",
      ttlSeconds: 3600,
      now: new Date(t0.getTime() + 30 * 60_000),
      fetcher: async () => "v2",
    });
    expect(hit.value).toBe("v1");
    expect(hit.cache.stale).toBe(false);
    // TTL切れ＋上流障害 → stale応答（元のretrieved_atを保持）
    const stale = await cache.getOrFetch({
      key: "test:swr",
      ttlSeconds: 3600,
      now: new Date(t0.getTime() + 2 * 3600_000),
      fetcher: async () => {
        throw new Error("upstream down");
      },
    });
    expect(stale.value).toBe("v1");
    expect(stale.cache.stale).toBe(true);
    expect(stale.retrieved_at).toBe(t0.toISOString());
  });

  it("キャッシュ不在＋上流障害はUPSTREAM_UNAVAILABLE", async () => {
    const cache = new SourceCache(env.CACHE);
    await expect(
      cache.getOrFetch({
        key: "test:missing",
        ttlSeconds: 60,
        fetcher: async () => {
          throw new Error("down");
        },
      }),
    ).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
  });
});

describe("MCP経路（Streamable HTTP）", () => {
  it("キーなしでも initialize は疎通する（discovery開放・T-304/Q-002）", async () => {
    const res = await mcpCall(null, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "itest", version: "0.0.0" },
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { serverInfo: { name: string } } };
    expect(body.result.serverInfo.name).toBe("hojincheck");
  });

  it("キーなしでも tools/list はツール一覧を返す（discovery開放・T-304/Q-002）", async () => {
    const res = await mcpCall(null, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { tools: { name: string }[] } };
    expect(body.result.tools.map((t) => t.name)).toContain("jp_calendar");
    expect(body.result.tools.length).toBe(6);
  });

  it("キーなしの tools/call は401（特権メソッドは認証必須・T-304/Q-002）", async () => {
    const res = await mcpCall(null, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "jp_calendar", arguments: { op: "is_business_day", date: "2026-01-01" } },
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { ok: boolean; error: { code: string } };
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("UNAUTHORIZED");
  });

  it("無効キーの tools/call は401", async () => {
    const res = await mcpCall(`hjc_live_${"0".repeat(32)}`, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "jp_calendar", arguments: { op: "is_business_day", date: "2026-01-01" } },
    });
    expect(res.status).toBe(401);
  });

  it("initialize→tools/list→tools/call が貫通しエンベロープを返す", async () => {
    const key = await newKey();
    const init = await mcpCall(key, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "itest", version: "0.0.0" },
      },
    });
    expect(init.status).toBe(200);
    const initBody = (await init.json()) as { result: { serverInfo: { name: string } } };
    expect(initBody.result.serverInfo.name).toBe("hojincheck");

    const list = await mcpCall(key, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { result: { tools: { name: string }[] } };
    expect(listBody.result.tools.map((t) => t.name)).toContain("jp_calendar");

    const call = await mcpCall(key, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "jp_calendar",
        arguments: { op: "next_business_day", date: "2026-01-01", year_end_as_holiday: true },
      },
    });
    expect(call.status).toBe(200);
    const callBody = (await call.json()) as {
      result: { content: { type: string; text: string }[]; isError?: boolean };
    };
    expect(callBody.result.isError).toBeFalsy();
    const envelope = JSON.parse(callBody.result.content[0]?.text ?? "{}") as {
      ok: boolean;
      result: { business_day: string };
      sources: { name: string }[];
      notices: string[];
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.result.business_day).toBe("2026-01-05");
    expect(envelope.sources[0]?.name).toContain("内閣府");
    expect(envelope.notices.length).toBeGreaterThan(0);
  });

  it("MCP経由の不正入力はisError＋INVALID_ARGUMENTエンベロープ", async () => {
    const key = await newKey();
    const call = await mcpCall(key, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "jp_calendar", arguments: { op: "is_business_day", date: "2030-01-01" } },
    });
    expect(call.status).toBe(200);
    const body = (await call.json()) as {
      result: { content: { text: string }[]; isError?: boolean };
    };
    expect(body.result.isError).toBe(true);
    const envelope = JSON.parse(body.result.content[0]?.text ?? "{}") as {
      ok: boolean;
      error: { code: string };
    };
    expect(envelope.ok).toBe(false);
    expect(envelope.error.code).toBe("INVALID_ARGUMENT");
  });
});
