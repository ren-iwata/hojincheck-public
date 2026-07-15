// T-403 異常検知＋自動防御の自己テスト。
// 対象: しきい値の境界（直前は不発動・ちょうどで発動・超過後は再発動しない）／
//       段階応答（①レート制限強化 ②SIGNUP自動閉鎖・エスカレーション）／解除（until経過＋スイープ記帳）／
//       ランタイム判定（KVフラグのみで挙動が変わる＝再デプロイ不要の実証）／D1への発動・解除記録。
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { issueApiKey } from "../src/auth/keys";
import { HARDENED_SIGNUP_GUARDS, selfSignup } from "../src/auth/signup";
import worker from "../src/index";
import {
  activeSignupClosure,
  CLOSE_DURATION_MS,
  GUARD_THRESHOLDS,
  GUARD_WINDOW_MS,
  type GuardFlag,
  HARDEN_DURATION_MS,
  hardenLimits,
  isHardened,
  KV_HARDENED,
  KV_SIGNUP_CLOSED,
  readGuardFlag,
  releaseExpiredGuards,
  trackAndDefend,
  windowStartIso,
} from "../src/ops/guard";
import { runScheduled } from "../src/ops/scheduled";

const BASE = "http://test.local";
// 窓境界に揃えた基準時刻（決定的テスト用）
const T0 = Date.parse("2026-07-14T00:00:00.000Z");

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function testFlag(untilMs: number, overrides: Partial<GuardFlag> = {}): string {
  return JSON.stringify({
    reason: "test",
    activated_at: iso(T0),
    last_window_start: windowStartIso(T0),
    until: iso(untilMs),
    ...overrides,
  } satisfies GuardFlag);
}

async function guardEvents(where = "1=1"): Promise<Array<Record<string, unknown>>> {
  const res = await env.DB.prepare(
    `SELECT action, stage, metric, observed, threshold FROM guard_events WHERE ${where} ORDER BY id`,
  ).all();
  return res.results as Array<Record<string, unknown>>;
}

async function fetchWith(env2: typeof env, req: Request): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, env2, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("しきい値境界（signup_issued: harden=8）", () => {
  it("しきい値未満は不発動、ちょうどで段階①発動、超過後は再発動しない", async () => {
    const th = GUARD_THRESHOLDS.signup_issued.harden;
    expect(th).toBe(8);
    for (let i = 1; i < 8; i++) {
      const d = await trackAndDefend(env, "signup_issued", T0 + i * 1000);
      expect(d.count).toBe(i);
      expect(d.triggered).toBeNull();
    }
    expect(await isHardened(env, T0 + 7500)).toBe(false);

    const d8 = await trackAndDefend(env, "signup_issued", T0 + 8000);
    expect(d8.count).toBe(8);
    expect(d8.triggered).toEqual({ stage: "harden", escalated: false });
    expect(await isHardened(env, T0 + 9000)).toBe(true);
    // 効力時間の境界: until 経過で実効解除
    expect(await isHardened(env, T0 + 8000 + HARDEN_DURATION_MS - 1)).toBe(true);
    expect(await isHardened(env, T0 + 8000 + HARDEN_DURATION_MS + 1)).toBe(false);

    // 9件目（同窓・しきい値超過後）は再発動せず、イベントも増えない
    const before = (await guardEvents()).length;
    const d9 = await trackAndDefend(env, "signup_issued", T0 + 9000);
    expect(d9.count).toBe(9);
    expect(d9.triggered).toBeNull();
    expect((await guardEvents()).length).toBe(before);

    const evs = await guardEvents("metric = 'signup_issued'");
    expect(evs).toEqual([
      { action: "activate", stage: "harden", metric: "signup_issued", observed: 8, threshold: 8 },
    ]);
  });

  it("窓が変わるとカウンタはリセットされる", async () => {
    await trackAndDefend(env, "calls", T0 + 1000);
    const d = await trackAndDefend(env, "calls", T0 + GUARD_WINDOW_MS + 1000);
    expect(d.count).toBe(1);
  });
});

describe("段階②SIGNUP自動閉鎖", () => {
  it("close しきい値（signup_issued=15）へ到達で閉鎖＋強化を発動し、D1へ記録する", async () => {
    let last: Awaited<ReturnType<typeof trackAndDefend>> | undefined;
    for (let i = 1; i <= 15; i++) {
      last = await trackAndDefend(env, "signup_issued", T0 + i * 1000);
    }
    expect(last?.triggered).toEqual({ stage: "signup_close", escalated: false });
    expect(await activeSignupClosure(env, T0 + 16_000)).not.toBeNull();
    expect(await isHardened(env, T0 + 16_000)).toBe(true);
    // 効力時間: 閉鎖=24時間
    const closure = await readGuardFlag(env.CACHE, KV_SIGNUP_CLOSED);
    expect(closure?.until).toBe(iso(T0 + 15_000 + CLOSE_DURATION_MS));

    const closes = await guardEvents("stage = 'signup_close'");
    expect(closes).toEqual([
      {
        action: "activate",
        stage: "signup_close",
        metric: "signup_issued",
        observed: 15,
        threshold: 15,
      },
    ]);
  });

  it("強化中に別窓で harden しきい値へ再到達＝持続異常はエスカレーションで閉鎖する", async () => {
    // 窓W: 8件で強化発動
    for (let i = 1; i <= 8; i++) await trackAndDefend(env, "signup_issued", T0 + i * 1000);
    expect(await activeSignupClosure(env, T0 + 9000)).toBeNull();
    // 窓W+1: 再び8件目到達 → 閉鎖へエスカレーション
    const w1 = T0 + GUARD_WINDOW_MS;
    let last: Awaited<ReturnType<typeof trackAndDefend>> | undefined;
    for (let i = 1; i <= 8; i++) last = await trackAndDefend(env, "signup_issued", w1 + i * 1000);
    expect(last?.triggered).toEqual({ stage: "signup_close", escalated: true });
    expect(await activeSignupClosure(env, w1 + 9000)).not.toBeNull();
  });

  it("手動テストフラグ（test:true）の強化中はエスカレーションしない（疎通確認が閉鎖を誘発しない）", async () => {
    await env.CACHE.put(KV_HARDENED, testFlag(T0 + GUARD_WINDOW_MS * 4, { test: true }));
    const w1 = T0 + GUARD_WINDOW_MS; // フラグの last_window_start とは別窓
    let last: Awaited<ReturnType<typeof trackAndDefend>> | undefined;
    for (let i = 1; i <= 8; i++) last = await trackAndDefend(env, "signup_issued", w1 + i * 1000);
    expect(last?.triggered).toEqual({ stage: "harden", escalated: false });
    expect(await activeSignupClosure(env, w1 + 9000)).toBeNull();
  });

  it("発動中の再トリガは extend として記録し期限を延長する", async () => {
    for (let i = 1; i <= 8; i++) await trackAndDefend(env, "signup_issued", T0 + i * 1000);
    const first = await readGuardFlag(env.CACHE, KV_HARDENED);
    // 別窓で再到達（エスカレーションで閉鎖するが、harden 側は extend 記録＋延長）
    const w1 = T0 + GUARD_WINDOW_MS;
    for (let i = 1; i <= 8; i++) await trackAndDefend(env, "signup_issued", w1 + i * 1000);
    const second = await readGuardFlag(env.CACHE, KV_HARDENED);
    expect(second?.activated_at).toBe(first?.activated_at); // 初回発動時刻は保持
    expect(Date.parse(second?.until ?? "")).toBeGreaterThan(Date.parse(first?.until ?? ""));
    const extends_ = await guardEvents("stage = 'harden' AND action = 'extend'");
    expect(extends_.length).toBe(1);
  });
});

describe("解除（until経過＋スイープ記帳）", () => {
  it("期限切れフラグをスイープで削除し release を記録する。未期限は残す", async () => {
    await env.CACHE.put(KV_HARDENED, testFlag(T0 + 1000));
    await env.CACHE.put(KV_SIGNUP_CLOSED, testFlag(T0 + 3600_000));
    const r = await releaseExpiredGuards(env, T0 + 2000);
    expect(r.released).toEqual(["harden"]);
    expect(await env.CACHE.get(KV_HARDENED)).toBeNull();
    expect(await env.CACHE.get(KV_SIGNUP_CLOSED)).not.toBeNull();
    const rels = await guardEvents("action = 'release'");
    expect(rels).toEqual([
      { action: "release", stage: "harden", metric: null, observed: null, threshold: null },
    ]);
  });

  it("scheduled（週次）がスイープを実行する", async () => {
    await env.CACHE.put(KV_HARDENED, testFlag(T0 + 1000));
    const summary = await runScheduled(env, "0 1 * * 1", T0 + 2000);
    expect(summary.guardSweep).toEqual({ released: ["harden"] });
    expect(await env.CACHE.get(KV_HARDENED)).toBeNull();
  });
});

describe("段階①の適用（レート制限半減・申込ガード強化）", () => {
  it("hardenLimits はティア制限を半減する（下限1）", () => {
    expect(hardenLimits({ daily: 100, burstPerMin: 60 })).toEqual({ daily: 50, burstPerMin: 30 });
    expect(hardenLimits({ daily: 1, burstPerMin: 1 })).toEqual({ daily: 1, burstPerMin: 1 });
  });

  it("強化フラグ中の認証呼出は半減した日次残数を返す（KVフラグのみで挙動変更＝再デプロイ不要）", async () => {
    const issued = await issueApiKey(env.DB, { tier: "free", label: "guard-test" });
    const now = Date.now();
    await env.CACHE.put(KV_HARDENED, testFlag(now + 60_000, { test: true }));
    const res = await fetchWith(
      env,
      new Request(`${BASE}/v1/jp_calendar`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${issued.plaintext}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ op: "is_business_day", date: "2026-01-01" }),
      }),
    );
    expect(res.status).toBe(200);
    // free daily=100 → 強化中は50。1回消費後の残=49（通常時は99）
    expect(res.headers.get("X-RateLimit-Remaining-Day")).toBe("49");

    // フラグ削除で即時原状復帰（ランタイム判定）
    await env.CACHE.delete(KV_HARDENED);
    const res2 = await fetchWith(
      env,
      new Request(`${BASE}/v1/jp_calendar`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${issued.plaintext}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ op: "is_business_day", date: "2026-01-01" }),
      }),
    );
    expect(res2.headers.get("X-RateLimit-Remaining-Day")).toBe("98");
  });

  it("強化中の申込ガード: 通常なら許す間隔（60秒）の連続申込を拒否する", async () => {
    const ip = "203.0.113.99";
    const first = await selfSignup(
      env.DB,
      env.CACHE,
      { email: "guard-a@example.com", agree: true, ip, now: new Date(T0) },
      { hardened: true },
    );
    expect(first.ok).toBe(true);
    // 60秒後: 通常ガード（30秒クールダウン）なら許可されるが、強化中（300秒）は拒否
    const second = await selfSignup(
      env.DB,
      env.CACHE,
      { email: "guard-b@example.com", agree: true, ip, now: new Date(T0 + 60_000) },
      { hardened: true },
    );
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.status).toBe(429);
      expect(second.retryAfterSeconds).toBe(HARDENED_SIGNUP_GUARDS.ipCooldownSec - 60);
    }
    // 同一メールの生涯上限も強化（3→1）
    const third = await selfSignup(
      env.DB,
      env.CACHE,
      {
        email: "guard-a@example.com",
        agree: true,
        ip: "203.0.113.98",
        now: new Date(T0 + 600_000),
      },
      { hardened: true },
    );
    expect(third.ok).toBe(false);
    if (!third.ok) expect(third.code).toBe("EMAIL_LIMIT");
  });
});

describe("SIGNUP自動閉鎖の統合挙動（worker.fetch）", () => {
  it("閉鎖フラグ中: GET はフォームなしの一時停止表示・POST は403 SIGNUP_SUSPENDED・キー不発行", async () => {
    const env2 = { ...env, SIGNUP_ENABLED: "true" };
    await env.CACHE.put(KV_SIGNUP_CLOSED, testFlag(Date.now() + 60_000, { test: true }));

    const get = await fetchWith(env2, new Request(`${BASE}/signup`));
    expect(get.status).toBe(200);
    const html = await get.text();
    expect(html).toContain("一時停止中");
    expect(html).not.toContain("<form");

    const before = await env.DB.prepare("SELECT COUNT(*) AS n FROM api_keys").first<{
      n: number;
    }>();
    const post = await fetchWith(
      env2,
      new Request(`${BASE}/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.50" },
        body: JSON.stringify({ email: "suspended@example.com", agree: true }),
      }),
    );
    expect(post.status).toBe(403);
    const body = (await post.json()) as { ok: boolean; error?: { code: string } };
    expect(body.error?.code).toBe("SIGNUP_SUSPENDED");
    const after = await env.DB.prepare("SELECT COUNT(*) AS n FROM api_keys").first<{ n: number }>();
    expect(after?.n).toBe(before?.n);

    // フラグ削除で受付再開（原状復帰・再デプロイ不要）
    await env.CACHE.delete(KV_SIGNUP_CLOSED);
    const reopened = await fetchWith(env2, new Request(`${BASE}/signup`));
    expect(await reopened.text()).toContain("無料キーを発行");
  });
});

describe("計測の配線（ハンドラ経由で指標が計上される）", () => {
  it("POST /signup が signup_attempt を計上する", async () => {
    const env2 = { ...env, SIGNUP_ENABLED: "true" };
    const now = Date.now();
    const before = await trackAndDefend(env, "signup_attempt", now);
    await fetchWith(
      env2,
      new Request(`${BASE}/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.60" },
        body: JSON.stringify({ email: "wire@example.com", agree: true }),
      }),
    );
    const after = await trackAndDefend(env, "signup_attempt", now);
    expect(after.count).toBe((before.count ?? 0) + 2); // ハンドラ分+1と本計測+1
  });

  it("キー無しの /v1 呼出が auth_error を計上する", async () => {
    const now = Date.now();
    const before = await trackAndDefend(env, "auth_error", now);
    const res = await fetchWith(
      env,
      new Request(`${BASE}/v1/jp_calendar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "is_business_day", date: "2026-01-01" }),
      }),
    );
    expect(res.status).toBe(401);
    const after = await trackAndDefend(env, "auth_error", now);
    expect(after.count).toBe((before.count ?? 0) + 2);
  });

  it("認可成功の呼出が calls を計上する", async () => {
    const issued = await issueApiKey(env.DB, { tier: "free", label: "wire-calls" });
    const now = Date.now();
    const before = await trackAndDefend(env, "calls", now);
    const res = await fetchWith(
      env,
      new Request(`${BASE}/v1/jp_calendar`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${issued.plaintext}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ op: "is_business_day", date: "2026-01-01" }),
      }),
    );
    expect(res.status).toBe(200);
    const after = await trackAndDefend(env, "calls", now);
    expect(after.count).toBe((before.count ?? 0) + 2);
  });
});

describe("防御の頑健性", () => {
  it("破損したKVフラグは無効として扱う（例外を出さない）", async () => {
    await env.CACHE.put(KV_HARDENED, "not-json{");
    expect(await isHardened(env, T0)).toBe(false);
    await env.CACHE.put(KV_SIGNUP_CLOSED, JSON.stringify({ foo: 1 }));
    expect(await activeSignupClosure(env, T0)).toBeNull();
  });

  it("windowStartIso は窓開始に切り下げる", () => {
    expect(windowStartIso(T0)).toBe(iso(T0));
    expect(windowStartIso(T0 + GUARD_WINDOW_MS - 1)).toBe(iso(T0));
    expect(windowStartIso(T0 + GUARD_WINDOW_MS)).toBe(iso(T0 + GUARD_WINDOW_MS));
  });
});
