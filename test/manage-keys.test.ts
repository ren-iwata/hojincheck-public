// キー管理コア（発行・無効化・棚卸し・週次KPI）の自己テスト。T-105・D-038。
// 管理面は公開API・MCPに露出しないため、コア関数を直接叩く＋認証経路の実効はSELF越しに確認する。
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { disableKey, issueKey, listKeys, weeklyActiveKeysReport } from "../src/admin/manage_keys";
import { limitsForTier } from "../src/auth/keys";
import { recordUsage } from "../src/auth/usage";

const BASE = "http://test.local";

/** jp_calendar（ローカル駆動・政府API非依存）で認証の実効を確認する */
async function authedCall(key: string): Promise<number> {
  const res = await SELF.fetch(`${BASE}/v1/jp_calendar`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ op: "is_business_day", date: "2026-07-13" }),
  });
  return res.status;
}

describe("キー管理: 発行", () => {
  it("発行時に平文を一度だけ返し、DBはハッシュのみ保持（平文は保存しない）", async () => {
    const issued = await issueKey(env.DB, { note: "acme-corp" });
    expect(issued.plaintext.startsWith("hjc_live_")).toBe(true);
    expect(issued.id.startsWith("key_")).toBe(true);
    expect(issued.tier).toBe("free");
    expect(issued.label).toBe("acme-corp");

    const row = await env.DB.prepare("SELECT key_hash FROM api_keys WHERE id = ?")
      .bind(issued.id)
      .first<{ key_hash: string }>();
    // 平文はどの列にも保存されない（ハッシュのみ）
    expect(row?.key_hash).toBeTruthy();
    expect(row?.key_hash).not.toBe(issued.plaintext);
    expect(row?.key_hash?.length).toBe(64); // SHA-256 hex
  });

  it("発行キーは即座に認証成功する（既定ティア=free＝100req/日が適用される）", async () => {
    const issued = await issueKey(env.DB, { note: "ok-key" });
    expect(await authedCall(issued.plaintext)).toBe(200);
    expect(limitsForTier(issued.tier).daily).toBe(100);
  });

  it("未知のティアは拒否する（安全側で止める）", async () => {
    await expect(issueKey(env.DB, { tier: "platinum" })).rejects.toThrow(/未知のティア/);
  });

  it("公表ティア（starter/pro/business/enterprise）は発行でき、対応するレート制限が引ける", async () => {
    for (const tier of ["starter", "pro", "business", "enterprise"] as const) {
      const issued = await issueKey(env.DB, { tier, note: `t-${tier}` });
      expect(issued.tier).toBe(tier);
      // 有償ティアの日次ガードはFree（100）より厚い＝上位ほど大きい
      expect(limitsForTier(tier).daily).toBeGreaterThan(100);
    }
  });
});

describe("キー管理: 無効化", () => {
  it("無効化は即時反映され、以後の認証は401で拒否される", async () => {
    const issued = await issueKey(env.DB, { note: "to-disable" });
    expect(await authedCall(issued.plaintext)).toBe(200);

    const res = await disableKey(env.DB, issued.id);
    expect(res.found).toBe(true);
    expect(res.alreadyDisabled).toBe(false);
    expect(res.disabled_at).toBeTruthy();

    expect(await authedCall(issued.plaintext)).toBe(401);
  });

  it("無効化済みキーの再無効化は alreadyDisabled=true（冪等）", async () => {
    const issued = await issueKey(env.DB, {});
    await disableKey(env.DB, issued.id);
    const again = await disableKey(env.DB, issued.id);
    expect(again).toMatchObject({ found: true, alreadyDisabled: true });
  });

  it("存在しないキーは found=false", async () => {
    const res = await disableKey(env.DB, "key_does_not_exist");
    expect(res.found).toBe(false);
  });
});

describe("キー管理: 棚卸し", () => {
  it("id・ティア・メモ・発行日・無効化状態を返し、ハッシュ/平文は含めない", async () => {
    const issued = await issueKey(env.DB, { note: "listed" });
    await disableKey(env.DB, issued.id);

    const rows = await listKeys(env.DB);
    const row = rows.find((r) => r.id === issued.id);
    expect(row).toBeDefined();
    expect(row?.tier).toBe("free");
    expect(row?.label).toBe("listed");
    expect(row?.created_at).toBeTruthy();
    expect(row?.disabled).toBe(true);
    expect(row?.disabled_at).toBeTruthy();
    // 棚卸し行にハッシュ・平文の面を持たない
    expect(JSON.stringify(row)).not.toContain("hjc_live_");
    expect(Object.keys(row ?? {})).not.toContain("key_hash");
  });
});

describe("キー管理: 週次アクティブキーKPI（計測記録から算出）", () => {
  it("前週（JST月〜日）のDISTINCTキー数を算出する（書き込みなし）", async () => {
    // 2026-07-12(日)JST時点の前週 = 2026-06-29(月)〜2026-07-05(日)
    await recordUsage(env.DB, "kpi_key_a", "2026-07-01");
    await recordUsage(env.DB, "kpi_key_a", "2026-07-02");
    await recordUsage(env.DB, "kpi_key_b", "2026-07-05");
    await recordUsage(env.DB, "kpi_key_c", "2026-07-06"); // 週外
    const nowMs = Date.UTC(2026, 6, 12, 1, 0, 0);
    const report = await weeklyActiveKeysReport(env.DB, nowMs);
    expect(report.weekStart).toBe("2026-06-29");
    expect(report.weekEnd).toBe("2026-07-05");
    expect(report.activeKeys).toBe(2);
  });
});
