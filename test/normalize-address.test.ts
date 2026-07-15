// normalize_address の貫通自己テスト（REST/MCP・フィクスチャ／R2両供給源・エッジケース）
// フィクスチャ=実マスターの収録地域限定抜粋（千代田区・横浜市中区・余市郡余市町・京都市中京区・府中市×2）
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { issueApiKey } from "../src/auth/keys";
import type { AddressParseResult } from "../src/core/address_match";
import { SourceCache } from "../src/core/cache";
import type { Envelope } from "../src/core/envelope";
import fixtureData from "../src/data/address_fixture.json";
import { normalizeAddressTool } from "../src/tools/normalize_address";

const BASE = "http://test.local";

interface AddrResult extends AddressParseResult {
  master_versions: { abr: string; kenall: string };
  mock?: boolean;
}

async function newKey(): Promise<string> {
  const { plaintext } = await issueApiKey(env.DB, { label: "addr-test" });
  return plaintext;
}

async function call(
  key: string,
  body: unknown,
): Promise<{ status: number; body: Envelope<AddrResult> }> {
  const res = await SELF.fetch(`${BASE}/v1/normalize_address`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Envelope<AddrResult> };
}

function expectOk<T>(e: Envelope<T>): asserts e is Extract<Envelope<T>, { ok: true }> {
  expect(e.ok).toBe(true);
}

describe("normalize_address（REST・基本）", () => {
  it("フル住所を町字IDまで分解し残余を返す（エンベロープ・出典2源・モック明示）", async () => {
    const key = await newKey();
    const { status, body } = await call(key, { address: "東京都千代田区丸の内1-1-1" });
    expect(status).toBe(200);
    expectOk(body);
    const r = body.result;
    expect(r.resolved.prefecture).toEqual({ code: "13", name: "東京都" });
    expect(r.resolved.city?.lg_code).toBe("131016");
    expect(r.resolved.city?.name).toBe("千代田区");
    expect(r.resolved.town?.machiaza_id).toBe("0011001");
    expect(r.resolved.town?.name).toBe("丸の内一丁目");
    expect(r.residual).toBe("1-1");
    expect(r.skipped).toBeNull();
    expect(r.match.level).toBe("town");
    expect(r.match.pass).toBe("strict");
    expect(r.confidence).toBe(1.0);
    expect(r.postal.status).toBe("not_in_input");
    expect(r.postal.expected).toContain("100-0005");
    expect(r.mock).toBe(true);
    expect(r.master_versions.abr).toBe("2026-07-03");
    // 出典・鮮度（REQ-007）と規約所定文言（拘束3）
    expect(body.sources.map((s) => s.name)).toEqual(
      expect.arrayContaining([expect.stringContaining("アドレス・ベース・レジストリ")]),
    );
    expect(body.sources.length).toBe(2);
    for (const s of body.sources) expect(s.retrieved_at).toBeTruthy();
    expect(body.notices.join()).toContain("デジタル庁");
    expect(body.notices.join()).toContain("フィクスチャ");
  });

  it("全角・漢数字・〒付き郵便番号でも strict 解決し照合一致", async () => {
    const key = await newKey();
    const { body } = await call(key, {
      address: "〒１００−０００５　東京都千代田区丸の内一丁目１−１",
    });
    expectOk(body);
    const r = body.result;
    expect(r.resolved.town?.name).toBe("丸の内一丁目");
    expect(r.match.pass).toBe("strict");
    expect(r.postal.status).toBe("match");
    expect(r.postal.input).toBe("100-0005");
    expect(r.confidence).toBe(1.0);
  });

  it("postal_code引数は住所内の記載より優先して照合される", async () => {
    const key = await newKey();
    const { body } = await call(key, {
      address: "〒100-0005 東京都千代田区丸の内1-1-1",
      postal_code: "102-0082",
    });
    expectOk(body);
    expect(body.result.postal.input).toBe("102-0082");
    expect(body.result.postal.status).toBe("mismatch");
  });
});

describe("normalize_address（郵便番号照合）", () => {
  it("同一市区町村内の別町域は不一致として明示（expected＋refers_to付き）", async () => {
    const key = await newKey();
    const { body } = await call(key, {
      address: "東京都千代田区丸の内1-1-1",
      postal_code: "102-0082", // 千代田区一番町の番号
    });
    expectOk(body);
    const r = body.result;
    expect(r.postal.status).toBe("mismatch");
    expect(r.postal.expected).toContain("100-0005");
    expect(r.postal.refers_to?.map((x) => x.name).join()).toContain("一番町");
    expect(r.confidence).toBe(0.85); // 1.0 × 0.85（D-029）
  });

  it("他市区町村の番号は全国逆引きの参照先付きで不一致", async () => {
    const key = await newKey();
    const { body } = await call(key, {
      address: "東京都千代田区丸の内1-1-1",
      postal_code: "046-0003", // 余市町黒川町
    });
    expectOk(body);
    expect(body.result.postal.status).toBe("mismatch");
    expect(body.result.postal.refers_to?.[0]?.name).toContain("余市");
  });

  it("マスターにない郵便番号は unknown_zip", async () => {
    const key = await newKey();
    const { body } = await call(key, {
      address: "〒999-9999 東京都千代田区丸の内1-1",
    });
    expectOk(body);
    expect(body.result.postal.status).toBe("unknown_zip");
  });

  it("町字未解決でも市区町村レベルで照合（city_match）", async () => {
    const key = await newKey();
    const { body } = await call(key, {
      address: "東京都千代田区",
      postal_code: "100-0005",
    });
    expectOk(body);
    expect(body.result.match.level).toBe("city");
    expect(body.result.postal.status).toBe("city_match");
  });
});

describe("normalize_address（エッジケース）", () => {
  it("政令指定都市: 横浜市中区（区まで市区町村・town解決）", async () => {
    const key = await newKey();
    const { body } = await call(key, { address: "神奈川県横浜市中区日本大通1" });
    expectOk(body);
    const r = body.result;
    expect(r.resolved.city?.lg_code).toBe("141046");
    expect(r.resolved.city?.name).toBe("横浜市中区");
    expect(r.resolved.city?.ward).toBe("中区");
    expect(r.resolved.town?.name).toBe("日本大通");
    expect(r.residual).toBe("1");
    expect(r.postal.expected).toContain("231-0021");
  });

  it("郡部: 余市郡余市町（郡名あり・郡名省略の両方）", async () => {
    const key = await newKey();
    const a = await call(key, { address: "北海道余市郡余市町黒川町3丁目5" });
    expectOk(a.body);
    expect(a.body.result.resolved.city?.lg_code).toBe("014087");
    expect(a.body.result.resolved.city?.county).toBe("余市郡");
    expect(a.body.result.resolved.town?.machiaza_id).toBe("0006003");
    expect(a.body.result.residual).toBe("5");
    expect(a.body.result.postal.expected).toContain("046-0003");

    const b = await call(key, { address: "北海道余市町黒川町3丁目5" });
    expectOk(b.body);
    expect(b.body.result.resolved.city?.lg_code).toBe("014087");
  });

  it("京都の通り名: 読み飛ばして町名を解決（skippedに保持・確度低下）", async () => {
    const key = await newKey();
    const { body } = await call(key, {
      address: "〒604-0925 京都府京都市中京区寺町通御池上る上本能寺前町488",
    });
    expectOk(body);
    const r = body.result;
    expect(r.resolved.town?.machiaza_id).toBe("0098000");
    expect(r.resolved.town?.name).toBe("上本能寺前町");
    expect(r.skipped).toBe("寺町通御池上る");
    expect(r.residual).toBe("488");
    expect(r.match.labels).toContain("town:matched_after_skip");
    expect(r.postal.status).toBe("match");
    expect(r.confidence).toBe(0.9); // 1.0 − 0.1（skip）
  });

  it("区内同名町（京都・亀屋町）は町字ID一意化せずnull＋ラベル", async () => {
    const key = await newKey();
    const { body } = await call(key, { address: "京都府京都市中京区亀屋町" });
    expectOk(body);
    const r = body.result;
    expect(r.resolved.town?.name).toBe("亀屋町");
    expect(r.resolved.town?.machiaza_id).toBeNull();
    expect(r.match.labels).toContain("town:name_ambiguous_in_city");
    expect(r.confidence).toBe(0.95); // 1.0 − 0.05
  });

  it("都道府県省略: 全国一意の市区町村名から推定", async () => {
    const key = await newKey();
    const { body } = await call(key, { address: "千代田区丸の内2-3" });
    expectOk(body);
    const r = body.result;
    expect(r.resolved.prefecture?.code).toBe("13");
    expect(r.match.labels).toContain("pref:inferred_from_city");
    expect(r.resolved.town?.name).toBe("丸の内二丁目");
    expect(r.confidence).toBe(0.98); // 1.0 − 0.02
  });

  it("同名市（府中市）: 都道府県なしは候補提示・ありは一意解決", async () => {
    const key = await newKey();
    const a = await call(key, { address: "府中市宮西町2丁目" });
    expectOk(a.body);
    expect(a.body.result.resolved.city).toBeNull();
    expect(a.body.result.match.labels).toContain("city:ambiguous");
    const lgs = a.body.result.ambiguous_cities?.map((c) => c.lg_code) ?? [];
    expect(lgs).toEqual(expect.arrayContaining(["132063", "342084"]));

    const b = await call(key, { address: "東京都府中市宮西町2丁目" });
    expectOk(b.body);
    expect(b.body.result.resolved.city?.lg_code).toBe("132063");
    expect(b.body.result.resolved.town?.machiaza_id).toBe("0015002");
    expect(b.body.result.postal.expected).toContain("183-0022");
  });

  it("表記ゆれ: 霞ヶ関→霞が関（normalizedパス・確度0.95）", async () => {
    const key = await newKey();
    const { body } = await call(key, { address: "東京都千代田区霞ヶ関1丁目" });
    expectOk(body);
    const r = body.result;
    expect(r.resolved.town?.name).toBe("霞が関一丁目");
    expect(r.match.pass).toBe("normalized");
    expect(r.confidence).toBe(0.95);
  });

  it("解析不能入力は level=none・低確度・全文残余（推測補完しない）", async () => {
    const key = await newKey();
    const { body } = await call(key, { address: "ここはどこでしょう" });
    expectOk(body);
    const r = body.result;
    expect(r.match.level).toBe("none");
    expect(r.resolved.prefecture).toBeNull();
    expect(r.resolved.city).toBeNull();
    expect(r.resolved.town).toBeNull();
    expect(r.residual).toBe("ここはどこでしょう");
    expect(r.confidence).toBe(0.1);
  });

  it("入力検証: 空文字・不正postal_codeはINVALID_ARGUMENT", async () => {
    const key = await newKey();
    const a = await call(key, { address: "" });
    expect(a.status).toBe(400);
    const b = await call(key, { address: "東京都", postal_code: "12-345" });
    expect(b.status).toBe(400);
  });
});

describe("normalize_address（MCP経路）", () => {
  it("tools/list に粒度・限界を明記した定義が載り、tools/call が貫通する", async () => {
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
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      result: { tools: { name: string; description?: string }[] };
    };
    const def = listBody.result.tools.find((t) => t.name === "normalize_address");
    expect(def).toBeDefined();
    // 裁定2026-07-12: v1粒度と限界（地番系対象外）をツール説明文に明記
    expect(def?.description).toContain("町字");
    expect(def?.description).toContain("地番");
    expect(def?.description).toContain("解析対象外");

    const call = await SELF.fetch(`${BASE}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "normalize_address",
          arguments: { address: "東京都千代田区丸の内1-1-1" },
        },
      }),
    });
    expect(call.status).toBe(200);
    const callBody = (await call.json()) as {
      result: { content: { text: string }[]; isError?: boolean };
    };
    expect(callBody.result.isError).toBeFalsy();
    const envelope = JSON.parse(callBody.result.content[0]?.text ?? "{}") as Envelope<AddrResult>;
    expectOk(envelope);
    expect(envelope.result.resolved.town?.machiaza_id).toBe("0011001");
    expect(envelope.sources.length).toBe(2);
  });
});

describe("normalize_address（R2供給源=production経路）", () => {
  const prodEnv = { ...env, ENVIRONMENT: "production", ADDRESS_MASTER_SOURCE: "r2" };
  const ctx = () => ({ env: prodEnv, cache: new SourceCache(env.CACHE), now: new Date() });

  it("R2未同期はUPSTREAM_UNAVAILABLE（D-025と同思想）", async () => {
    await expect(
      normalizeAddressTool.handler({ address: "東京都千代田区丸の内1-1-1" }, ctx()),
    ).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
  });

  it("R2へマスター配置後は同一結果（mockなし）", async () => {
    const bucket = env.MASTERS as R2Bucket;
    expect(bucket).toBeDefined();
    const fx = fixtureData as unknown as {
      meta: unknown;
      prefs: Record<string, unknown>;
      zip_index: Record<string, unknown>;
    };
    await bucket.put("address/meta.json", JSON.stringify(fx.meta));
    for (const [pc, shard] of Object.entries(fx.prefs)) {
      await bucket.put(`address/pref/${pc}.json`, JSON.stringify(shard));
    }
    const groups = new Map<string, Record<string, unknown>>();
    for (const [zip, entries] of Object.entries(fx.zip_index)) {
      const g = zip.slice(0, 2);
      if (!groups.has(g)) groups.set(g, {});
      (groups.get(g) as Record<string, unknown>)[zip] = entries;
    }
    for (const [g, zips] of groups) {
      await bucket.put(`address/zip/${g}.json`, JSON.stringify({ zips }));
    }

    const envelope = await normalizeAddressTool.handler(
      { address: "〒100-0005 東京都千代田区丸の内1-1-1" },
      ctx(),
    );
    expect(envelope.ok).toBe(true);
    const r = envelope.result as AddrResult;
    expect(r.resolved.town?.machiaza_id).toBe("0011001");
    expect(r.postal.status).toBe("match");
    expect(r.mock).toBeUndefined();
  });
});
