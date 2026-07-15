// T-206 自己申込 公開ゲート（SIGNUP_ENABLED・既定OFF）の自己テスト。
// 目的: 法務文書確定まで本番の自己申込を無効化できること＝無効時はフォームを出さず、
// POSTは発行前に拒否し、キーを一切発行しないこと。
// 手法: worker.fetch(request, env, ctx) を直接呼び、env の SIGNUP_ENABLED を上書きして切替を検証する
// （SELF はwrangler.jsonc の vars を使うため、テスト内での env 変更が届かない）。
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { isSignupEnabled } from "../src/auth/signup";
import worker from "../src/index";

const BASE = "http://test.local";

/** 実バインディング（DB/CACHE/RATE_LIMITER）を保ちつつ SIGNUP_ENABLED だけ差し替えた env */
function envWith(signupEnabled: string | undefined): typeof env {
  return { ...env, SIGNUP_ENABLED: signupEnabled };
}

async function fetchWith(env2: typeof env, req: Request): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, env2, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("isSignupEnabled（既定OFFの純判定）", () => {
  it('"true"/"1" のときのみ有効。未設定・その他は無効（既定OFF）', () => {
    expect(isSignupEnabled({ SIGNUP_ENABLED: "true" })).toBe(true);
    expect(isSignupEnabled({ SIGNUP_ENABLED: "1" })).toBe(true);
    expect(isSignupEnabled({ SIGNUP_ENABLED: undefined })).toBe(false);
    expect(isSignupEnabled({ SIGNUP_ENABLED: "false" })).toBe(false);
    expect(isSignupEnabled({ SIGNUP_ENABLED: "TRUE" })).toBe(false);
    expect(isSignupEnabled({ SIGNUP_ENABLED: "" })).toBe(false);
  });
});

describe("公開ゲートOFF時の受付停止（統合・worker.fetch直接駆動）", () => {
  it("既定（SIGNUP_ENABLED未設定）で GET /signup はフォームを出さず受付停止を表示する", async () => {
    const res = await fetchWith(envWith(undefined), new Request(`${BASE}/signup`));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("準備中");
    // 申込フォーム（キー発行導線）は出さない
    expect(html).not.toContain("<form");
    expect(html).not.toContain("無料キーを発行");
  });

  it("OFFのとき POST /signup は403で拒否し、キーを一切発行しない", async () => {
    const before = await env.DB.prepare("SELECT COUNT(*) AS n FROM api_keys").first<{
      n: number;
    }>();

    const res = await fetchWith(
      envWith("false"),
      new Request(`${BASE}/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.240" },
        body: JSON.stringify({ email: "gate@example.com", agree: true }),
      }),
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { ok: boolean; error?: { code: string } };
    expect(body.ok).toBe(false);
    expect(body.error?.code).toBe("SIGNUP_DISABLED");

    const after = await env.DB.prepare("SELECT COUNT(*) AS n FROM api_keys").first<{ n: number }>();
    expect(after?.n).toBe(before?.n); // 発行されていない
  });

  it("ONのとき GET はフォームを、POST は発行を返す（切替の可逆性）", async () => {
    const get = await fetchWith(envWith("true"), new Request(`${BASE}/signup`));
    expect(await get.text()).toContain("無料キーを発行");

    const res = await fetchWith(
      envWith("true"),
      new Request(`${BASE}/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.241" },
        body: JSON.stringify({ email: "gate-on@example.com", agree: true }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; api_key?: string };
    expect(body.ok).toBe(true);
    expect(body.api_key).toMatch(/^hjc_live_[0-9a-f]{32}$/);
  });
});
