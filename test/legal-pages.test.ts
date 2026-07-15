// 法務3文書（T-208改・完全委託）の自己テスト。
// 目的: 利用規約・プライバシー・特商法の operative 版が /legal/{terms,privacy,tokusho} で配信され、
// 各文書の必須内容要件（出典表示・非保証／逆引き・名簿化禁止の透過／Free上限と変更権／可用性免責／
// キー無効化権／取得情報と目的／個人事業主データ不保存／保存期間／窓口／特商法の課金前提雛形）を満たすこと。
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { isLegalDoc, legalPageHtml } from "../src/web/legal_pages";

const BASE = "http://test.local";
const CONTACT = "contact@hojincheck.com";

async function fetchPath(path: string): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${BASE}${path}`), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("利用規約（terms）", () => {
  const html = legalPageHtml("terms", CONTACT);
  it("出典表示と非保証を明示する（拘束3）", () => {
    expect(html).toContain("国税庁によって保証されたものではありません");
    expect(html).toContain("編集・加工");
    expect(html).toContain("出典");
  });
  it("逆引き・名簿化禁止を利用者へ透過する（拘束1）", () => {
    expect(html).toContain("逆引き");
    expect(html).toContain("名簿");
    expect(html).toContain("登録番号を入力とする確認のみ");
  });
  it("Free上限と変更権を含む", () => {
    expect(html).toContain("1日あたり100リクエスト");
    expect(html).toMatch(/変更・追加・廃止/);
  });
  it("可用性免責とキー無効化権を含む", () => {
    expect(html).toContain("現状有姿");
    expect(html).toContain("一切の責任を負いません");
    expect(html).toContain("APIキーを無効化");
  });
  it("与信判断を提供しない旨を明示する（禁止事項）", () => {
    expect(html).toContain("与信");
  });
});

describe("プライバシーポリシー（privacy）", () => {
  const html = legalPageHtml("privacy", CONTACT);
  it("取得情報と目的を明示する", () => {
    expect(html).toContain("メールアドレス");
    expect(html).toContain("利用目的");
  });
  it("個人事業者データの不保存を明示する（拘束1）", () => {
    expect(html).toContain("永続層に保存せず");
    expect(html).toContain("氏名又は名称等");
  });
  it("ハッシュのみ記録・保存期間・窓口を含む", () => {
    expect(html).toContain("ハッシュ化した値のみ");
    expect(html).toContain("1年間");
    expect(html).toContain(CONTACT);
  });
});

describe("特定商取引法に基づく表記（tokusho）", () => {
  const html = legalPageHtml("tokusho", CONTACT);
  it("課金前提の雛形であり、実在情報はプレースホルダで残す", () => {
    expect(html).toContain("有償プラン");
    expect(html).toContain("販売事業者");
    expect(html).toContain("有償プラン開始時に確定");
  });
  it("窓口メールを含む", () => {
    expect(html).toContain(CONTACT);
  });
});

describe("isLegalDoc（ルーティング判定）", () => {
  it("既知スラッグのみ true", () => {
    expect(isLegalDoc("terms")).toBe(true);
    expect(isLegalDoc("privacy")).toBe(true);
    expect(isLegalDoc("tokusho")).toBe(true);
    expect(isLegalDoc("unknown")).toBe(false);
    expect(isLegalDoc("")).toBe(false);
  });
});

describe("配信（/legal/*・worker.fetch直接駆動）", () => {
  it("GET /legal/terms は利用規約HTMLを返す", async () => {
    const res = await fetchPath("/legal/terms");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("HojinCheck 利用規約");
  });
  it("GET /legal/privacy はプライバシーポリシーHTMLを返す", async () => {
    const res = await fetchPath("/legal/privacy");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("プライバシーポリシー");
  });
  it("GET /legal/tokusho は特商法表記HTMLを返す", async () => {
    const res = await fetchPath("/legal/tokusho");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("特定商取引法に基づく表記");
  });
  it("未知の /legal/:doc は 404 を返す（準備中プレースホルダ廃止）", async () => {
    const res = await fetchPath("/legal/foo");
    expect(res.status).toBe(404);
  });
});
