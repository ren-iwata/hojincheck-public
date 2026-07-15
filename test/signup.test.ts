// T-204 無料キー自己申込フローの自己テスト: 申込→発行→認証→100req/日、濫用ガード、同意必須、
// プライバシー（ログはハッシュのみ）、管理CLIとの整合。
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { disableKey, listKeys } from "../src/admin/manage_keys";
import { SIGNUP_EMAIL_LIFETIME_CAP, SIGNUP_IP_DAILY_CAP, selfSignup } from "../src/auth/signup";

const BASE = "http://test.local";
const BASE_TIME = new Date("2026-07-13T03:00:00Z"); // JST正午（日界を跨がない安全な基準）
const at = (ms: number) => new Date(BASE_TIME.getTime() + ms);

interface SignupResp {
  ok: boolean;
  key_id?: string;
  api_key?: string;
  daily_limit?: number;
  error?: { code: string; message: string };
}

function postSignup(body: unknown, ip = "203.0.113.1"): Promise<Response> {
  return SELF.fetch(`${BASE}/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
    body: JSON.stringify(body),
  });
}

describe("自己申込ページ・エンドポイント（REST）", () => {
  it("GET /signup は認証不要でHTMLフォームを返し、確定した法務文書へリンクする（T-208改）", async () => {
    const res = await SELF.fetch(`${BASE}/signup`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("無料APIキー発行");
    // 法務3文書は確定済み＝「準備中」表示は解除（LEGAL_PENDING=false）
    expect(html).not.toContain("準備中");
    expect(html).toContain("/legal/terms");
    expect(html).toContain("/legal/privacy");
  });

  it("GET /legal/terms は確定した利用規約を返す（T-208改・準備中プレースホルダ廃止）", async () => {
    const res = await SELF.fetch(`${BASE}/legal/terms`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("HojinCheck 利用規約");
    expect(html).not.toContain("準備中");
  });

  it("正常申込→キー発行。発行キーで認証が通り Free=100req/日 が適用される", async () => {
    const res = await postSignup(
      { email: "user1@example.com", purpose: "登録番号確認", agree: true },
      "203.0.113.10",
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as SignupResp;
    expect(body.ok).toBe(true);
    expect(body.api_key).toMatch(/^hjc_live_[0-9a-f]{32}$/);
    expect(body.daily_limit).toBe(100);

    // 発行キーで実際にツールを叩ける＝100req/日の残が99になる
    const call = await SELF.fetch(`${BASE}/v1/jp_calendar`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${body.api_key}` },
      body: JSON.stringify({ op: "is_business_day", date: "2026-01-01" }),
    });
    expect(call.status).toBe(200);
    expect(call.headers.get("X-RateLimit-Remaining-Day")).toBe("99");
  });

  it("同意なしは400 AGREEMENT_REQUIRED", async () => {
    const res = await postSignup({ email: "x@example.com", agree: false }, "203.0.113.11");
    expect(res.status).toBe(400);
    const body = (await res.json()) as SignupResp;
    expect(body.error?.code).toBe("AGREEMENT_REQUIRED");
  });

  it("不正メールは400 INVALID_ARGUMENT", async () => {
    const res = await postSignup({ email: "not-an-email", agree: true }, "203.0.113.12");
    expect(res.status).toBe(400);
    const body = (await res.json()) as SignupResp;
    expect(body.error?.code).toBe("INVALID_ARGUMENT");
  });
});

describe("濫用ガード（selfSignupコア・時刻/IP制御）", () => {
  it("同一IPの連続発行はクールダウンで429", async () => {
    const first = await selfSignup(env.DB, env.CACHE, {
      email: "cd1@example.com",
      agree: true,
      ip: "198.51.100.1",
      now: BASE_TIME,
    });
    expect(first.ok).toBe(true);
    const second = await selfSignup(env.DB, env.CACHE, {
      email: "cd2@example.com",
      agree: true,
      ip: "198.51.100.1",
      now: at(5_000), // 5秒後（<30秒クールダウン）
    });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.status).toBe(429);
      expect(second.message).toContain("間隔");
    }
  });

  it("同一メールの生涯発行上限を超えると403 EMAIL_LIMIT", async () => {
    const email = "cap@example.com";
    for (let i = 0; i < SIGNUP_EMAIL_LIFETIME_CAP; i++) {
      const r = await selfSignup(env.DB, env.CACHE, {
        email,
        agree: true,
        ip: `198.51.100.${20 + i}`, // IPを変えてクールダウン回避
        now: at(i * 1000),
      });
      expect(r.ok).toBe(true);
    }
    const over = await selfSignup(env.DB, env.CACHE, {
      email,
      agree: true,
      ip: "198.51.100.99",
      now: at(10_000),
    });
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.status).toBe(403);
      expect(over.code).toBe("EMAIL_LIMIT");
    }
  });

  it("同一IPの日次上限を超えると429", async () => {
    const ip = "198.51.100.200";
    for (let i = 0; i < SIGNUP_IP_DAILY_CAP; i++) {
      const r = await selfSignup(env.DB, env.CACHE, {
        email: `day${i}@example.com`, // メールを変えて生涯上限回避
        agree: true,
        ip,
        now: at(i * 40_000), // 40秒間隔でクールダウン回避・同一JST日
      });
      expect(r.ok).toBe(true);
    }
    const over = await selfSignup(env.DB, env.CACHE, {
      email: "dayX@example.com",
      agree: true,
      ip,
      now: at(SIGNUP_IP_DAILY_CAP * 40_000),
    });
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.status).toBe(429);
  });

  it("同一IP・同一分の申込バーストは429（機械的大量申込の抑制）", async () => {
    const ip = "198.51.100.150";
    let burst: Awaited<ReturnType<typeof selfSignup>> | null = null;
    for (let i = 0; i < 9; i++) {
      burst = await selfSignup(env.DB, env.CACHE, {
        email: `burst${i}@example.com`,
        agree: true,
        ip,
        now: BASE_TIME, // 同一分窓
      });
    }
    // 9回目はバースト上限（8/分）超過で拒否
    expect(burst?.ok).toBe(false);
    if (burst && !burst.ok) {
      expect(burst.status).toBe(429);
      expect(burst.message).toContain("集中");
    }
  });
});

describe("プライバシー・管理CLI整合", () => {
  it("signup_log は生メール/生IPを保存せず、ハッシュのみを持つ", async () => {
    const email = "privacy@example.com";
    const ip = "192.0.2.55";
    const r = await selfSignup(env.DB, env.CACHE, {
      email,
      agree: true,
      ip,
      now: at(500_000),
    });
    expect(r.ok).toBe(true);
    const rows = await env.DB.prepare(
      "SELECT email_hash, ip_hash, purpose FROM signup_log WHERE key_id = ?",
    )
      .bind(r.ok ? r.keyId : "")
      .all<{ email_hash: string; ip_hash: string; purpose: string | null }>();
    const row = rows.results[0];
    expect(row).toBeDefined();
    // 生値そのものではなく64桁hexのSHA-256であること
    expect(row?.email_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.email_hash).not.toBe(email);
    expect(row?.ip_hash).not.toContain(ip);
  });

  it("発行キーは管理CLIの棚卸しに label=メール で現れ、無効化できる", async () => {
    const email = "admin-link@example.com";
    const r = await selfSignup(env.DB, env.CACHE, {
      email,
      agree: true,
      ip: "192.0.2.77",
      now: at(600_000),
    });
    expect(r.ok).toBe(true);
    const keyId = r.ok ? r.keyId : "";

    const listed = (await listKeys(env.DB)).find((k) => k.id === keyId);
    expect(listed).toBeDefined();
    expect(listed?.label).toBe(email);
    expect(listed?.tier).toBe("free");

    const disabled = await disableKey(env.DB, keyId, at(601_000));
    expect(disabled.found).toBe(true);
    expect(disabled.alreadyDisabled).toBe(false);
  });
});
