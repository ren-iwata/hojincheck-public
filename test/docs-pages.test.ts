// 利用者向けドキュメント＋llms.txt（T-207）の自己テスト。
// 目的: ①/llms.txt・/docs/{en,ja}・/docs・/ が認証不要で配信されること
//       ②商品文言の拘束（裁定1=過大主張の禁止・拘束2=v1粒度の明示・拘束1=個人の扱いの明示）を
//         英日両ドキュメントと llms.txt が満たすこと。
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import {
  docsMarkdownEn,
  docsMarkdownJa,
  isDocsLang,
  llmsTxt,
  TAGLINE_EN,
  TAGLINE_JA,
} from "../src/web/docs_pages";

const BASE = "http://test.local";
const CONTACT = "contact@hojincheck.com";

async function fetchPath(path: string): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${BASE}${path}`), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("llms.txt（内容要件）", () => {
  const txt = llmsTxt(BASE, CONTACT);
  it("llms.txt形式（H1＋要約blockquote）でベースURLとMCP/RESTエンドポイントを含む", () => {
    expect(txt.startsWith("# HojinCheck")).toBe(true);
    expect(txt).toContain("\n> ");
    expect(txt).toContain(`${BASE}/mcp`);
    expect(txt).toContain(`${BASE}/v1/tools`);
    expect(txt).toContain(`${BASE}/docs/en`);
    expect(txt).toContain(`${BASE}/docs/ja`);
  });
  it("実接続未了ツールの状態を明示する（裁定1=過大主張の禁止）", () => {
    expect(txt).toContain("UPSTREAM_UNAVAILABLE");
    expect(txt).toMatch(/resolve_company.*await/s);
  });
  it("normalize_address v1の限界と個人事業主の扱いを明示する（拘束1・2）", () => {
    expect(txt).toContain("NOT parsed");
    expect(txt).toContain("residual");
    expect(txt).toContain("never cached");
  });
  it("英語可読性の固定文言（Japanese corporate verification API・hojin=法人）を冒頭に含む（T-301）", () => {
    expect(txt).toContain("Japanese corporate verification API");
    expect(txt).toContain("hojin = 法人");
  });
});

describe("英語ドキュメント（内容要件）", () => {
  const md = docsMarkdownEn(BASE, CONTACT);
  it("6ツール全てを記載する", () => {
    for (const name of [
      "resolve_company",
      "verify_company",
      "verify_invoice_number",
      "get_company_profile",
      "normalize_address",
      "jp_calendar",
    ]) {
      expect(md).toContain(`\`${name}\``);
    }
  });
  it("実接続未了ツールの状態（503）を明示する（裁定1）", () => {
    expect(md).toContain("UPSTREAM_UNAVAILABLE (HTTP 503)");
    expect(md).toContain("Tool availability");
  });
  it("normalize_address v1の粒度と限界を明示する（拘束2）", () => {
    expect(md).toContain("NOT parsed");
    expect(md).toContain("residual");
    expect(md).toContain("no speculative completion");
  });
  it("個人事業主の応答限定・検索面なし・不キャッシュを明示する（拘束1）", () => {
    expect(md).toContain("no name search");
    expect(md).toContain("never cached");
  });
  it("タイトルに英語可読性の固定文言を適用する（T-301）", () => {
    expect(md).toContain("# HojinCheck — Japanese Corporate Verification API");
    expect(md).toContain("hojin = 法人");
  });
  it("認証・Free上限・エンベロープ・非保証を記載する", () => {
    expect(md).toContain("hjc_live_");
    expect(md).toContain("100 requests/day");
    expect(md).toContain("retrieved_at");
    expect(md).toContain("not endorsed or guaranteed");
  });
});

describe("日本語ドキュメント（内容要件）", () => {
  const md = docsMarkdownJa(BASE, CONTACT);
  it("6ツール全てを記載する", () => {
    for (const name of [
      "resolve_company",
      "verify_company",
      "verify_invoice_number",
      "get_company_profile",
      "normalize_address",
      "jp_calendar",
    ]) {
      expect(md).toContain(`\`${name}\``);
    }
  });
  it("実接続未了ツールの状態（審査待ち・503）を明示する（裁定1）", () => {
    expect(md).toContain("審査");
    expect(md).toContain("UPSTREAM_UNAVAILABLE（HTTP 503）");
  });
  it("normalize_address v1の粒度と限界を明示する（拘束2）", () => {
    expect(md).toContain("街区符号・住居番号・地番・小字・京都の通り名は解析対象外");
    expect(md).toContain("推測による補完は行いません");
  });
  it("個人事業主の応答限定・検索面なし・不キャッシュを明示する（拘束1）", () => {
    expect(md).toContain("逆引き機能はありません");
    expect(md).toContain("キャッシュ・保存を一切行いません");
  });
  it("認証・Free上限・出典保持・非保証を記載する", () => {
    expect(md).toContain("100リクエスト/日");
    expect(md).toContain("retrieved_at");
    expect(md).toContain("保証されたものではありません");
    expect(md).toContain(CONTACT);
  });
});

describe("価格ティアv0.2（T-303・D-058）", () => {
  const en = docsMarkdownEn(BASE, CONTACT);
  const ja = docsMarkdownJa(BASE, CONTACT);
  const txt = llmsTxt(BASE, CONTACT);
  it("英語面はUSD主・JPY併記で全ティアを記載する", () => {
    expect(en).toContain("## Pricing");
    for (const s of ["US$20", "US$65", "US$199", "¥2,980", "¥9,800", "¥29,800", "Enterprise"]) {
      expect(en).toContain(s);
    }
  });
  it("日本語面はJPY主・USD併記で全ティアを記載する", () => {
    expect(ja).toContain("## 料金プラン");
    for (const s of [
      "¥2,980/月",
      "¥9,800/月",
      "¥29,800/月",
      "US$20",
      "US$65",
      "US$199",
      "応相談",
    ]) {
      expect(ja).toContain(s);
    }
  });
  it("超過時の非停止＋429/402上位案内と課金通貨の課金開始時確定を両面に明記する", () => {
    expect(en).toContain("never hard-stops");
    expect(en).toContain("402");
    expect(en).toContain("finalized at billing launch");
    expect(ja).toContain("停止しません");
    expect(ja).toContain("402");
    expect(ja).toContain("課金開始時に確定");
  });
  it("有償プラン購入受付は未開始である旨を明記する（裁定1=過大主張の禁止）", () => {
    expect(en).toContain("not purchasable yet");
    expect(ja).toContain("購入受付は未開始");
  });
  it("llms.txt にも価格ティアと超過時挙動を記載する", () => {
    expect(txt).toContain("Starter ~US$20/mo");
    expect(txt).toContain("Overage never hard-stops");
  });
});

describe("訴求軸の統一（T-303市場方針適合）", () => {
  it("英日の統一タグラインが llms.txt・両docs・ランディングに載る", async () => {
    expect(llmsTxt(BASE, CONTACT)).toContain(TAGLINE_EN);
    expect(docsMarkdownEn(BASE, CONTACT)).toContain(TAGLINE_EN);
    expect(docsMarkdownJa(BASE, CONTACT)).toContain(TAGLINE_JA);
    const res = await fetchPath("/");
    const html = await res.text();
    expect(html).toContain(TAGLINE_JA);
    expect(html).toContain(TAGLINE_EN);
  });
  it("英語docsから日本語版へ1クリック到達できる", () => {
    expect(docsMarkdownEn(BASE, CONTACT)).toContain(`${BASE}/docs/ja`);
  });
});

describe("isDocsLang（ルーティング判定）", () => {
  it("en/ja のみ true", () => {
    expect(isDocsLang("en")).toBe(true);
    expect(isDocsLang("ja")).toBe(true);
    expect(isDocsLang("fr")).toBe(false);
    expect(isDocsLang("")).toBe(false);
  });
});

describe("配信（worker.fetch直接駆動・認証不要）", () => {
  it("GET /llms.txt は text/plain で配信される", async () => {
    const res = await fetchPath("/llms.txt");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(await res.text()).toContain("# HojinCheck");
  });
  it("GET /docs/en は text/markdown で配信される", async () => {
    const res = await fetchPath("/docs/en");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/markdown");
    expect(await res.text()).toContain("# HojinCheck — Japanese Corporate Verification API");
  });
  it("GET /docs/ja は text/markdown で配信される", async () => {
    const res = await fetchPath("/docs/ja");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/markdown");
    expect(await res.text()).toContain("# HojinCheck APIドキュメント");
  });
  it("ドキュメントのベースURLはリクエストのオリジンに追随する", async () => {
    const res = await fetchPath("/docs/en");
    expect(await res.text()).toContain(`${BASE}/mcp`);
  });
  it("GET /docs は英日索引HTMLを返す", async () => {
    const res = await fetchPath("/docs");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("/docs/en");
    expect(html).toContain("/docs/ja");
  });
  it("GET / はランディングHTML（docs・llms.txtへの導線）を返す", async () => {
    const res = await fetchPath("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("/llms.txt");
    expect(html).toContain("/docs/en");
  });
  it("未知の /docs/:lang は 404 を返す", async () => {
    const res = await fetchPath("/docs/fr");
    expect(res.status).toBe(404);
  });
});
