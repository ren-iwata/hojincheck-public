// get_company_profile の貫通自己テスト（REST/MCP・エッジケース）
// 上流はフィクスチャモード（GBIZINFO_API_TOKEN未設定・development）で、実APIは呼ばない
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { issueApiKey } from "../src/auth/keys";
import { SourceCache } from "../src/core/cache";
import type { Envelope } from "../src/core/envelope";
import { gbizAttribution, getCompanyProfileTool } from "../src/tools/get_company_profile";
import { toHojinInfo } from "../src/upstream/gbizinfo";

const BASE = "http://test.local";

interface ProfileResult {
  corporate_number: string;
  found: boolean;
  profile: {
    name: string | null;
    kana: string | null;
    location: string | null;
    capital_stock: number | null;
    employee_number: number | null;
    company_url: string | null;
    date_of_establishment: string | null;
  } | null;
  metadata: Record<
    string,
    { source: string | null; last_acquisition_date: string | null; data_quality: string | null }
  > | null;
  attribution: string;
  mock?: boolean;
}

async function newKey(): Promise<string> {
  const { plaintext } = await issueApiKey(env.DB, { label: "gbiz-test" });
  return plaintext;
}

async function call(
  key: string,
  body: unknown,
): Promise<{ status: number; body: Envelope<ProfileResult> }> {
  const res = await SELF.fetch(`${BASE}/v1/get_company_profile`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Envelope<ProfileResult> };
}

function expectOk<T>(e: Envelope<T>): asserts e is Extract<Envelope<T>, { ok: true }> {
  expect(e.ok).toBe(true);
}

describe("get_company_profile（REST・基本）", () => {
  it("フルプロファイル: 属性＋項目別メタ透過＋出典表示（利用日付き）＋規約notices", async () => {
    const key = await newKey();
    const { status, body } = await call(key, { corporate_number: "4010001234567" });
    expect(status).toBe(200);
    expectOk(body);
    const r = body.result;
    expect(r.found).toBe(true);
    expect(r.profile?.name).toBe("ホウジンチェック株式会社");
    expect(r.profile?.capital_stock).toBe(10000000);
    expect(r.profile?.employee_number).toBe(42);
    // 項目別メタ（出典元・最終取得日）の透過（REQ-007・02 §5。実応答の次元マップからピボット=D-050）
    expect(r.metadata?.name?.source).toBe("法人番号公表サイト");
    expect(r.metadata?.capital_stock?.source).toBe("EDINET");
    expect(r.metadata?.name?.last_acquisition_date).toBeTruthy();
    expect(r.metadata?.name?.data_quality).toBe("政府連携データ");
    // 規約準拠の出典表示（利用日付き）＋notices（設計拘束3）
    expect(r.attribution).toContain("「Gビズインフォ」（経済産業省）");
    expect(r.attribution).toMatch(/\d{4}年\d{1,2}月\d{1,2}日に利用/);
    expect(r.mock).toBe(true);
    expect(body.sources[0]?.name).toContain("Gビズインフォ");
    expect(body.notices.join()).toContain("加工して作成");
  });

  it('部分データ: v2の"Null"出力はnullへ正規化される', async () => {
    const key = await newKey();
    const { body } = await call(key, { corporate_number: "1016007890123" });
    expectOk(body);
    const r = body.result;
    expect(r.found).toBe(true);
    expect(r.profile?.name).toBe("株式会社テストシステム");
    expect(r.profile?.kana).toBeNull();
    expect(r.profile?.capital_stock).toBeNull();
    expect(r.profile?.company_url).toBeNull();
    expect(r.profile?.date_of_establishment).toBeNull();
  });

  it("掲載なしは ok・found:false（エラーにしない）", async () => {
    const key = await newKey();
    const { status, body } = await call(key, { corporate_number: "2015006789012" });
    expect(status).toBe(200);
    expectOk(body);
    expect(body.result.found).toBe(false);
    expect(body.result.profile).toBeNull();
    expect(body.result.metadata).toBeNull();
  });

  it("チェックディジット不正・桁数不正はINVALID_ARGUMENT（400）", async () => {
    const key = await newKey();
    expect((await call(key, { corporate_number: "1234567890123" })).status).toBe(400);
    expect((await call(key, { corporate_number: "123456789012" })).status).toBe(400);
  });
});

describe("get_company_profile（MCP経路・環境切替）", () => {
  it("MCP tools/list に載り tools/call が貫通する", async () => {
    const key = await newKey();
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${key}`,
    };
    const list = await SELF.fetch(`${BASE}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const listBody = (await list.json()) as { result: { tools: { name: string }[] } };
    expect(listBody.result.tools.map((t) => t.name)).toContain("get_company_profile");

    const res = await SELF.fetch(`${BASE}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_company_profile", arguments: { corporate_number: "4010001234567" } },
      }),
    });
    const body = (await res.json()) as {
      result: { content: { text: string }[]; isError?: boolean };
    };
    expect(body.result.isError).toBeFalsy();
    const envelope = JSON.parse(body.result.content[0]?.text ?? "{}") as Envelope<ProfileResult>;
    expectOk(envelope);
    expect(envelope.result.found).toBe(true);
  });

  it("production＋トークン未設定はUPSTREAM_UNAVAILABLE（D-025と同思想）", async () => {
    const prodEnv = { ...env, ENVIRONMENT: "production" };
    await expect(
      getCompanyProfileTool.handler(
        { corporate_number: "4010001234567" },
        { env: prodEnv, cache: new SourceCache(env.CACHE), now: new Date() },
      ),
    ).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
  });
});

describe("gbizAttribution", () => {
  it("取得日時（UTC）をJSTの利用日に変換する", () => {
    expect(gbizAttribution("2026-07-11T16:30:00Z")).toContain("2026年7月12日に利用");
  });
});

describe("toHojinInfo（実応答形状の突合=T-211・D-050）", () => {
  it("meta-dataの実構造「次元→項目名→値」を「項目名→次元」へピボットする", () => {
    const info = toHojinInfo({
      corporate_number: "4010001234567",
      name: "テスト",
      "meta-data": {
        key_field: "4010001234567",
        data_quality: { name: "政府連携データ", capital_stock: "政府連携データ" },
        source: { name: "法人番号公表サイト", capital_stock: "EDINET" },
        import_frequency: { name: "日次", capital_stock: "日次" },
        last_acquisition_date: { name: "2026-07-13T00:00:00+09:00" },
        last_update_date: { name: "2026-07-13T00:47:46+09:00" },
      },
    });
    expect(info.metadata?.name).toEqual({
      source: "法人番号公表サイト",
      last_acquisition_date: "2026-07-13T00:00:00+09:00",
      last_update_date: "2026-07-13T00:47:46+09:00",
      import_frequency: "日次",
      data_quality: "政府連携データ",
    });
    expect(info.metadata?.capital_stock?.source).toBe("EDINET");
    expect(info.metadata?.capital_stock?.last_acquisition_date).toBeNull();
    // key_fieldはレコードキー（法人番号）につき項目別メタへ混入させない
    expect(info.metadata?.key_field).toBeUndefined();
  });

  it('値なし=JSON null（実挙動）と文字列"Null"（v2変更点一覧の記載・防御）の双方をnullへ正規化する', () => {
    const info = toHojinInfo({
      corporate_number: "1016007890123",
      name: "テスト",
      name_en: null,
      kana: "Null",
      capital_stock: null,
      employee_number: "Null",
      founding_year: null,
      "meta-data": null,
    });
    expect(info.name_en).toBeNull();
    expect(info.kana).toBeNull();
    expect(info.capital_stock).toBeNull();
    expect(info.employee_number).toBeNull();
    expect(info.founding_year).toBeNull();
    expect(info.metadata).toBeNull();
  });
});
