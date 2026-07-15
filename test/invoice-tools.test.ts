// verify_invoice_number の貫通自己テスト（REST/MCP・エッジケース・設計拘束1の担保）
// 上流はフィクスチャモード（INVOICE_KOHYO_APP_ID未設定・development）で、実APIは呼ばない
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { issueApiKey } from "../src/auth/keys";
import { SourceCache } from "../src/core/cache";
import type { Envelope } from "../src/core/envelope";
import { verifyInvoiceNumberTool } from "../src/tools/verify_invoice_number";

const BASE = "http://test.local";

interface InvResult {
  registration_number: string;
  registered: boolean;
  status: "active" | "revoked" | "expired" | null;
  kind: { code: string; label: string } | null;
  name: string | null;
  address: string | null;
  corporate_number: string | null;
  registration_date: string | null;
  disposal_date: string | null;
  expire_date: string | null;
  as_of?: { date: string; registered: boolean };
  history?: { process: { code: string }; latest: boolean }[];
  mock?: boolean;
}

async function newKey(): Promise<string> {
  const { plaintext } = await issueApiKey(env.DB, { label: "invoice-test" });
  return plaintext;
}

async function newKeyWithId(): Promise<{ id: string; plaintext: string }> {
  return issueApiKey(env.DB, { label: "invoice-test" });
}

async function call(
  key: string,
  body: unknown,
): Promise<{ status: number; body: Envelope<InvResult> }> {
  const res = await SELF.fetch(`${BASE}/v1/verify_invoice_number`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Envelope<InvResult> };
}

function expectOk<T>(e: Envelope<T>): asserts e is Extract<Envelope<T>, { ok: true }> {
  expect(e.ok).toBe(true);
}

describe("verify_invoice_number（REST・基本）", () => {
  it("有効な法人の登録番号: 登録あり・active・法人番号併記（エンベロープ・非保証表示・モック明示）", async () => {
    const key = await newKey();
    const { status, body } = await call(key, { registration_number: "T4010001234567" });
    expect(status).toBe(200);
    expectOk(body);
    const r = body.result;
    expect(r.registered).toBe(true);
    expect(r.status).toBe("active");
    expect(r.kind).toEqual({ code: "2", label: "法人" });
    expect(r.name).toBe("ホウジンチェック株式会社");
    expect(r.corporate_number).toBe("4010001234567");
    expect(r.registration_date).toBe("2023-10-01");
    expect(r.mock).toBe(true);
    expect(body.sources[0]?.name).toContain("適格請求書発行事業者公表システム");
    expect(body.sources[0]?.retrieved_at).toBeTruthy();
    expect(body.notices.join()).toContain("国税庁によって保証されたものではありません");
  });

  it("Tなし13桁・全角・ハイフンを吸収して正規化する", async () => {
    const key = await newKey();
    const { body } = await call(key, { registration_number: "４０１０００１−２３４５６７" });
    expectOk(body);
    expect(body.result.registration_number).toBe("T4010001234567");
    expect(body.result.registered).toBe(true);
  });

  it("形式不正はINVALID_ARGUMENT（400）で上流を呼ばない", async () => {
    const key = await newKey();
    expect((await call(key, { registration_number: "T12345" })).status).toBe(400);
    expect((await call(key, { registration_number: "ABCDEFGHIJKLMN" })).status).toBe(400);
  });
});

describe("verify_invoice_number（取消・失効・未登録・履歴）", () => {
  it("取消（04）: status=revoked＋取消年月日。履歴で新規→取消を追える", async () => {
    const key = await newKey();
    const { body } = await call(key, {
      registration_number: "T7018009012345",
      include_history: true,
    });
    expectOk(body);
    const r = body.result;
    expect(r.status).toBe("revoked");
    expect(r.disposal_date).toBe("2025-12-15");
    expect(r.history?.length).toBe(2);
    expect(r.history?.[0]?.process.code).toBe("01");
    expect(r.history?.[1]?.process.code).toBe("04");
    expect(r.history?.[1]?.latest).toBe(true);
  });

  it("失効（03）: status=expired＋失効年月日", async () => {
    const key = await newKey();
    const { body } = await call(key, { registration_number: "T2015006789012" });
    expectOk(body);
    expect(body.result.status).toBe("expired");
    expect(body.result.expire_date).toBe("2026-03-31");
  });

  it("未登録番号は ok・registered:false（エラーにしない）", async () => {
    const key = await newKey();
    const { status, body } = await call(key, { registration_number: "T9000000000009" });
    expect(status).toBe(200);
    expectOk(body);
    expect(body.result.registered).toBe(false);
    expect(body.result.status).toBeNull();
    expect(body.result.name).toBeNull();
  });

  it("on_date: 基準日時点の有効性を返す（取消済み番号の過去日は有効）", async () => {
    const key = await newKey();
    const before = await call(key, {
      registration_number: "T4010001234567",
      on_date: "2023-09-30",
    });
    expectOk(before.body);
    expect(before.body.result.as_of).toEqual({ date: "2023-09-30", registered: false });

    const revokedPast = await call(key, {
      registration_number: "T7018009012345",
      on_date: "2024-06-01",
    });
    expectOk(revokedPast.body);
    expect(revokedPast.body.result.status).toBe("revoked");
    expect(revokedPast.body.result.as_of).toEqual({ date: "2024-06-01", registered: true });
  });
});

describe("verify_invoice_number（設計拘束1の担保）", () => {
  it("個人事業主: 応答は返すが所在地は非公表・拘束1noticeを付す", async () => {
    const key = await newKey();
    const { body } = await call(key, { registration_number: "T8000000000001" });
    expectOk(body);
    const r = body.result;
    expect(r.registered).toBe(true);
    expect(r.kind).toEqual({ code: "1", label: "個人" });
    expect(r.name).toBe("納税 太郎");
    expect(r.address).toBeNull();
    expect(r.corporate_number).toBeNull();
    expect(body.notices.join()).toContain("登録番号の確認応答の返却に限定");
  });

  it("個人事業主の応答はキャッシュに保存されない（法人は保存される）", async () => {
    const key = await newKey();
    await call(key, { registration_number: "T8000000000001" });
    await call(key, { registration_number: "T4010001234567" });
    const listed = await env.CACHE.list({ prefix: "inv:" });
    const keys = listed.keys.map((k) => k.name);
    expect(keys.some((k) => k.includes("T8000000000001"))).toBe(false);
    expect(keys.some((k) => k.includes("T4010001234567"))).toBe(true);
  });

  it("入力面は登録番号のみ（氏名等の検索・一覧・逆引きの面を持たない）", async () => {
    const key = await newKey();
    const res = await SELF.fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const body = (await res.json()) as {
      result: {
        tools: { name: string; inputSchema?: { properties?: Record<string, unknown> } }[];
      };
    };
    const def = body.result.tools.find((t) => t.name === "verify_invoice_number");
    expect(def).toBeDefined();
    expect(Object.keys(def?.inputSchema?.properties ?? {}).sort()).toEqual([
      "include_history",
      "on_date",
      "registration_number",
    ]);
  });
});

describe("verify_invoice_number（アクセスログ=NTA表明②・拘束1）", () => {
  interface LogRow {
    accessed_at: string;
    key_id: string;
    tool_name: string;
    registration_number: string;
    response_class: string;
    record_count: number;
  }

  it("要求系メタ（利用日時・キーID・ツール名・照会番号・応答区分・件数）を記録する", async () => {
    const { id, plaintext } = await newKeyWithId();
    await call(plaintext, { registration_number: "T4010001234567" });
    const row = await env.DB.prepare(
      "SELECT accessed_at, key_id, tool_name, registration_number, response_class, record_count " +
        "FROM invoice_access_log WHERE key_id = ?",
    )
      .bind(id)
      .first<LogRow>();
    expect(row).not.toBeNull();
    expect(row?.key_id).toBe(id);
    expect(row?.tool_name).toBe("verify_invoice_number");
    expect(row?.registration_number).toBe("T4010001234567");
    expect(row?.response_class).toBe("active");
    expect(row?.record_count).toBe(1);
    expect(row?.accessed_at).toBeTruthy();
  });

  it("未登録番号は response_class=not_registered・record_count=0 で記録する", async () => {
    const { id, plaintext } = await newKeyWithId();
    await call(plaintext, { registration_number: "T9000000000009" });
    const row = await env.DB.prepare(
      "SELECT response_class, record_count FROM invoice_access_log WHERE key_id = ?",
    )
      .bind(id)
      .first<Pick<LogRow, "response_class" | "record_count">>();
    expect(row?.response_class).toBe("not_registered");
    expect(row?.record_count).toBe(0);
  });

  it("キー単位の追跡クエリが成立する（同一キーの複数照会をキーIDで辿れる）", async () => {
    const { id, plaintext } = await newKeyWithId();
    await call(plaintext, { registration_number: "T4010001234567" });
    await call(plaintext, { registration_number: "T2015006789012" });
    const { results } = await env.DB.prepare(
      "SELECT registration_number, response_class FROM invoice_access_log " +
        "WHERE key_id = ? ORDER BY id",
    )
      .bind(id)
      .all<Pick<LogRow, "registration_number" | "response_class">>();
    expect(results.map((r) => r.registration_number)).toEqual(["T4010001234567", "T2015006789012"]);
    expect(results.map((r) => r.response_class)).toEqual(["active", "expired"]);
  });

  it("氏名又は名称等の公表情報の内容はいかなるログ列にも残さない（個人事業主照会を含む）", async () => {
    const key = await newKey();
    // 法人・個人の双方を照会（フィクスチャ氏名: ホウジンチェック株式会社／納税 太郎）
    await call(key, { registration_number: "T4010001234567" });
    await call(key, { registration_number: "T8000000000001" });
    const { results } = await env.DB.prepare(
      "SELECT accessed_at, key_id, tool_name, registration_number, response_class, record_count " +
        "FROM invoice_access_log",
    ).all<LogRow>();
    const dump = JSON.stringify(results);
    for (const name of ["ホウジンチェック", "納税", "太郎", "ニューホライズン"]) {
      expect(dump).not.toContain(name);
    }
    // 個人事業主の照会でも登録番号は記録される（＝照会クエリであり内容ではない）
    expect(results.some((r) => r.registration_number === "T8000000000001")).toBe(true);
  });
});

describe("verify_invoice_number（MCP経路・環境切替）", () => {
  it("MCP tools/call が貫通しエンベロープを返す", async () => {
    const key = await newKey();
    const res = await SELF.fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "verify_invoice_number",
          arguments: { registration_number: "T4010001234567" },
        },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { content: { text: string }[]; isError?: boolean };
    };
    expect(body.result.isError).toBeFalsy();
    const envelope = JSON.parse(body.result.content[0]?.text ?? "{}") as Envelope<InvResult>;
    expectOk(envelope);
    expect(envelope.result.registered).toBe(true);
  });

  it("production＋ID未設定はUPSTREAM_UNAVAILABLE（D-025と同思想）", async () => {
    const prodEnv = { ...env, ENVIRONMENT: "production" };
    await expect(
      verifyInvoiceNumberTool.handler(
        { registration_number: "T4010001234567", include_history: false },
        { env: prodEnv, cache: new SourceCache(env.CACHE), now: new Date() },
      ),
    ).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
  });
});
