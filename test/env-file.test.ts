// T-206 シークレット受け口（.cloudflare.env ローダ）の純ロジック自己テスト。
// 目的: パース契約の担保と、**トークン値が出力（サマリ）に一切現れない**ことの担保。
import { describe, expect, it } from "vitest";
import { loadedSummary, parseEnvFile } from "../src/ops/env_file";

describe("env_file: parseEnvFile", () => {
  it("KEY=VALUE を素直にパースする", () => {
    const out = parseEnvFile("CLOUDFLARE_API_TOKEN=abc123\nCLOUDFLARE_ACCOUNT_ID=deadbeef");
    expect(out).toEqual([
      { key: "CLOUDFLARE_API_TOKEN", value: "abc123" },
      { key: "CLOUDFLARE_ACCOUNT_ID", value: "deadbeef" },
    ]);
  });

  it("#コメント・空行を無視し、前後の空白を除去する", () => {
    const out = parseEnvFile("# comment\n\n  FOO = bar  \n#another\n");
    expect(out).toEqual([{ key: "FOO", value: "bar" }]);
  });

  it("`export ` 接頭辞と前後クオートを剥がす", () => {
    const out = parseEnvFile(`export A="quoted value"\nexport B='single'`);
    expect(out).toEqual([
      { key: "A", value: "quoted value" },
      { key: "B", value: "single" },
    ]);
  });

  it("値の中の `=`（base64トークン等）は保持する（最初の=でのみ分割）", () => {
    const out = parseEnvFile("TOKEN=aGVsbG8=world==");
    expect(out).toEqual([{ key: "TOKEN", value: "aGVsbG8=world==" }]);
  });

  it("無効なキー名・`=`のない行は捨てる（安全側）", () => {
    const out = parseEnvFile("1BAD=x\nNOEQUAL\n=novalue\nGOOD_KEY=ok");
    expect(out).toEqual([{ key: "GOOD_KEY", value: "ok" }]);
  });

  it("gBizINFOトークン等と同居しても各行を独立にパースする", () => {
    const out = parseEnvFile(
      "CLOUDFLARE_API_TOKEN=cf-tok\nCLOUDFLARE_ACCOUNT_ID=acc\nGBIZINFO_API_TOKEN=gbiz-tok",
    );
    expect(out.map((e) => e.key)).toEqual([
      "CLOUDFLARE_API_TOKEN",
      "CLOUDFLARE_ACCOUNT_ID",
      "GBIZINFO_API_TOKEN",
    ]);
  });
});

describe("env_file: loadedSummary（トークン値を出力に含めない）", () => {
  it("変数名のみを列挙し、パースした値（秘密）は出力に一切現れない", () => {
    const secret = "super-secret-token-value-9f8e7d";
    const parsed = parseEnvFile(`CLOUDFLARE_API_TOKEN=${secret}\nCLOUDFLARE_ACCOUNT_ID=acc`);
    const summary = loadedSummary(parsed.map((e) => e.key));
    expect(summary).toContain("CLOUDFLARE_API_TOKEN");
    expect(summary).toContain("CLOUDFLARE_ACCOUNT_ID");
    // 値（トークン）はサマリに絶対に現れない
    expect(summary).not.toContain(secret);
    expect(summary).not.toContain("acc");
  });

  it("読込対象なしの場合も値を露出しない", () => {
    expect(loadedSummary([])).toBe("環境ファイル: 読込対象なし（環境変数で認証）");
  });
});
