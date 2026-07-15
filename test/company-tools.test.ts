// resolve_company / verify_company の貫通自己テスト（REST/MCP・認証→レート制限→キャッシュ→エンベロープ）
// 上流はフィクスチャモード（HOJIN_BANGOU_APP_ID未設定・development）で、実APIは呼ばない
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { issueApiKey } from "../src/auth/keys";
import type { Envelope } from "../src/core/envelope";

const BASE = "http://test.local";

async function newKey(): Promise<string> {
  const { plaintext } = await issueApiKey(env.DB, { label: "company-tools-test" });
  return plaintext;
}

async function restCall<T>(
  key: string,
  tool: string,
  body: unknown,
): Promise<{ status: number; body: Envelope<T> }> {
  const res = await SELF.fetch(`${BASE}/v1/${tool}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Envelope<T> };
}

interface Candidate {
  corporate_number: string;
  name: string;
  status: string;
  close_cause: { code: string; label: string } | null;
  confidence: number;
  match: { type: string; basis: string };
}

interface ResolveResult {
  query: { search_name: string; legal_form: string | null };
  total_count: number;
  returned: number;
  candidates: Candidate[];
  mock?: boolean;
}

interface VerifyResult {
  corporate_number: string;
  exists: boolean;
  company: {
    name: string;
    status: string;
    kind: { code: string; label: string };
    address: { prefecture: string | null };
    close_date: string | null;
    close_cause: { code: string; label: string } | null;
    successor_corporate_number: string | null;
  } | null;
  history?: { name: string; process: { code: string }; latest: boolean }[];
  mock?: boolean;
}

function expectOk<T>(
  envelope: Envelope<T>,
): asserts envelope is Extract<Envelope<T>, { ok: true }> {
  expect(envelope.ok).toBe(true);
}

describe("resolve_company（REST）", () => {
  it("略記(株)を正規化して候補＋確度を返す（モック明示・エンベロープ完備）", async () => {
    const key = await newKey();
    const { status, body } = await restCall<ResolveResult>(key, "resolve_company", {
      name: "(株)テストシステム",
    });
    expect(status).toBe(200);
    expectOk(body);
    expect(body.result.query.search_name).toBe("テストシステム");
    expect(body.result.query.legal_form).toBe("株式会社");
    expect(body.result.mock).toBe(true);
    const top = body.result.candidates[0];
    expect(top?.corporate_number).toBe("1016007890123");
    expect(top?.match.type).toBe("normalized");
    expect(top?.confidence).toBe(0.92);
    expect(body.sources[0]?.name).toContain("法人番号");
    expect(body.sources[0]?.retrieved_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(body.notices.some((n) => n.includes("国税庁"))).toBe(true);
    expect(body.notices.some((n) => n.includes("モックデータ"))).toBe(true);
  });

  it("かな入力で解決できる（法人格省略=0.85）", async () => {
    const key = await newKey();
    const { body } = await restCall<ResolveResult>(key, "resolve_company", {
      name: "ほうじんちぇっく",
    });
    expectOk(body);
    expect(body.result.candidates[0]?.corporate_number).toBe("4010001234567");
    expect(body.result.candidates[0]?.confidence).toBe(0.85);
  });

  it("旧字体の表記ゆれを吸収する", async () => {
    const key = await newKey();
    const { body } = await restCall<ResolveResult>(key, "resolve_company", {
      name: "株式会社高崎製作所",
    });
    expectOk(body);
    expect(body.result.candidates[0]?.corporate_number).toBe("1011002345678");
    expect(body.result.candidates[0]?.confidence).toBe(0.92);
  });

  it("多数候補は確度降順・limitで打ち切る", async () => {
    const key = await newKey();
    const { body } = await restCall<ResolveResult>(key, "resolve_company", {
      name: "テスト",
      limit: 2,
    });
    expectOk(body);
    expect(body.result.total_count).toBe(3);
    expect(body.result.returned).toBe(2);
    expect(body.result.candidates.map((c) => c.name)).toEqual([
      "テスト株式会社",
      "テスト工業株式会社",
    ]);
    const confidences = body.result.candidates.map((c) => c.confidence);
    expect(confidences).toEqual([...confidences].sort((a, b) => b - a));
  });

  it("addressで絞り込める", async () => {
    const key = await newKey();
    const { body } = await restCall<ResolveResult>(key, "resolve_company", {
      name: "テスト",
      address: "23",
    });
    expectOk(body);
    expect(body.result.total_count).toBe(1);
    expect(body.result.candidates[0]?.name).toBe("テスト工業株式会社");
  });

  it("0件でもok（total_count=0・candidates空）", async () => {
    const key = await newKey();
    const { status, body } = await restCall<ResolveResult>(key, "resolve_company", {
      name: "存在しないユニーク社名",
    });
    expect(status).toBe(200);
    expectOk(body);
    expect(body.result.total_count).toBe(0);
    expect(body.result.candidates).toEqual([]);
  });

  it("閉鎖法人を含み、include_closed=falseで除外する", async () => {
    const key = await newKey();
    const withClosed = await restCall<ResolveResult>(key, "resolve_company", {
      name: "さくら商店",
    });
    expectOk(withClosed.body);
    expect(withClosed.body.result.candidates[0]?.status).toBe("closed");
    expect(withClosed.body.result.candidates[0]?.close_cause?.label).toBe("清算の結了等");
    const activeOnly = await restCall<ResolveResult>(key, "resolve_company", {
      name: "さくら商店",
      include_closed: false,
    });
    expectOk(activeOnly.body);
    expect(activeOnly.body.result.total_count).toBe(0);
  });

  it("法人格のみの入力は400 INVALID_ARGUMENT", async () => {
    const key = await newKey();
    const { status, body } = await restCall<ResolveResult>(key, "resolve_company", {
      name: "株式会社",
    });
    expect(status).toBe(400);
    expect(body.ok).toBe(false);
    if (!body.ok) expect(body.error.code).toBe("INVALID_ARGUMENT");
  });

  it("2回目は同一キーでキャッシュヒット", async () => {
    const key = await newKey();
    const q = { name: "ミライ運輸株式会社" };
    const first = await restCall<ResolveResult>(key, "resolve_company", q);
    expectOk(first.body);
    expect(first.body.sources[0]?.cache?.hit).toBe(false);
    const second = await restCall<ResolveResult>(key, "resolve_company", q);
    expectOk(second.body);
    expect(second.body.sources[0]?.cache?.hit).toBe(true);
  });
});

describe("verify_company（REST）", () => {
  it("実在法人: 商号・所在地・種別・activeを返す", async () => {
    const key = await newKey();
    const { status, body } = await restCall<VerifyResult>(key, "verify_company", {
      corporate_number: "4010001234567",
    });
    expect(status).toBe(200);
    expectOk(body);
    expect(body.result.exists).toBe(true);
    expect(body.result.company?.name).toBe("ホウジンチェック株式会社");
    expect(body.result.company?.status).toBe("active");
    expect(body.result.company?.kind.label).toBe("株式会社");
    expect(body.result.company?.address.prefecture).toBe("東京都");
    expect(body.result.mock).toBe(true);
    expect(body.notices.some((n) => n.includes("国税庁"))).toBe(true);
  });

  it("全角・ハイフン入りの法人番号を吸収する", async () => {
    const key = await newKey();
    const { body } = await restCall<VerifyResult>(key, "verify_company", {
      corporate_number: "４０１０－００１２－３４５６７",
    });
    expectOk(body);
    expect(body.result.corporate_number).toBe("4010001234567");
    expect(body.result.exists).toBe(true);
  });

  it("閉鎖法人: closed・閉鎖事由・承継先法人番号を返す", async () => {
    const key = await newKey();
    const { body } = await restCall<VerifyResult>(key, "verify_company", {
      corporate_number: "5013004567890",
    });
    expectOk(body);
    expect(body.result.company?.status).toBe("closed");
    expect(body.result.company?.close_date).toBe("2022-03-31");
    expect(body.result.company?.close_cause?.label).toBe("合併による解散等");
    expect(body.result.company?.successor_corporate_number).toBe("4014005678901");
  });

  it("include_history=trueで商号変更履歴を返す", async () => {
    const key = await newKey();
    const { body } = await restCall<VerifyResult>(key, "verify_company", {
      corporate_number: "7018009012345",
      include_history: true,
    });
    expectOk(body);
    expect(body.result.company?.name).toBe("株式会社ニューホライズン");
    expect(body.result.history).toHaveLength(2);
    expect(body.result.history?.[0]?.name).toBe("株式会社オールドライト");
    expect(body.result.history?.[0]?.latest).toBe(false);
    expect(body.result.history?.[1]?.process.code).toBe("11");
  });

  it("チェックディジット不正は400", async () => {
    const key = await newKey();
    const { status, body } = await restCall<VerifyResult>(key, "verify_company", {
      corporate_number: "9010001234567",
    });
    expect(status).toBe(400);
    if (!body.ok) {
      expect(body.error.code).toBe("INVALID_ARGUMENT");
      expect(body.error.message).toContain("チェックディジット");
    }
  });

  it("桁数不正は400", async () => {
    const key = await newKey();
    const { status } = await restCall<VerifyResult>(key, "verify_company", {
      corporate_number: "123",
    });
    expect(status).toBe(400);
  });

  it("形式は有効だが未登録の番号は exists=false（エラーにしない）", async () => {
    const key = await newKey();
    const { status, body } = await restCall<VerifyResult>(key, "verify_company", {
      corporate_number: "9099999999999",
    });
    expect(status).toBe(200);
    expectOk(body);
    expect(body.result.exists).toBe(false);
    expect(body.result.company).toBeNull();
  });

  it("2回目はキャッシュヒット", async () => {
    const key = await newKey();
    const q = { corporate_number: "1011002345678" };
    const first = await restCall<VerifyResult>(key, "verify_company", q);
    expectOk(first.body);
    expect(first.body.sources[0]?.cache?.hit).toBe(false);
    const second = await restCall<VerifyResult>(key, "verify_company", q);
    expectOk(second.body);
    expect(second.body.sources[0]?.cache?.hit).toBe(true);
  });
});

describe("MCP経路", () => {
  function mcpCall(key: string, payload: unknown): Promise<Response> {
    return SELF.fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(payload),
    });
  }

  it("tools/list に resolve_company / verify_company が載る", async () => {
    const key = await newKey();
    const res = await mcpCall(key, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    const body = (await res.json()) as { result: { tools: { name: string }[] } };
    const names = body.result.tools.map((t) => t.name);
    expect(names).toContain("resolve_company");
    expect(names).toContain("verify_company");
  });

  it("tools/call resolve_company がエンベロープを返す", async () => {
    const key = await newKey();
    const res = await mcpCall(key, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "resolve_company", arguments: { name: "(株)テストシステム" } },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { content: { text: string }[]; isError?: boolean };
    };
    expect(body.result.isError).toBeFalsy();
    const envelope = JSON.parse(body.result.content[0]?.text ?? "{}") as Envelope<ResolveResult>;
    expectOk(envelope);
    expect(envelope.result.candidates[0]?.corporate_number).toBe("1016007890123");
    expect(envelope.notices.length).toBeGreaterThan(0);
  });

  it("tools/call verify_company のチェックディジット不正は isError＋INVALID_ARGUMENT", async () => {
    const key = await newKey();
    const res = await mcpCall(key, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "verify_company", arguments: { corporate_number: "9010001234567" } },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { content: { text: string }[]; isError?: boolean };
    };
    expect(body.result.isError).toBe(true);
    const envelope = JSON.parse(body.result.content[0]?.text ?? "{}") as Envelope<VerifyResult>;
    expect(envelope.ok).toBe(false);
    if (!envelope.ok) expect(envelope.error.code).toBe("INVALID_ARGUMENT");
  });
});
