// remote経路（wrangler d1 execute ラップ）のSQL組み立て・検証・出力パースの契約テスト（T-213）。
// scripts/admin-keys.mjs の --remote 実装は本契約を再現する（相互参照）。
import { describe, expect, it } from "vitest";
import {
  buildDisableCheckSql,
  buildDisableUpdateSql,
  buildIssueSql,
  buildKpiSql,
  buildListSql,
  isValidKeyId,
  parseD1ExecuteJson,
  sqlQuote,
} from "../src/admin/remote_sql";

describe("sqlQuote", () => {
  it("シングルクオートを二重化して引用する", () => {
    expect(sqlQuote("smoke")).toBe("'smoke'");
    expect(sqlQuote("o'reilly's")).toBe("'o''reilly''s'");
    expect(sqlQuote("")).toBe("''");
  });

  it("制御文字（改行・NUL等）は拒否する", () => {
    expect(() => sqlQuote("a\nb")).toThrow(/制御文字/);
    expect(() => sqlQuote("a\u0000b")).toThrow(/制御文字/);
    expect(() => sqlQuote("a\u007fb")).toThrow(/制御文字/);
  });
});

describe("isValidKeyId", () => {
  it("key_+16桁hexのみ許容する", () => {
    expect(isValidKeyId("key_0123456789abcdef")).toBe(true);
    expect(isValidKeyId("key_0123456789ABCDEF")).toBe(false); // 大文字hexは発行形式外
    expect(isValidKeyId("key_0123456789abcde")).toBe(false); // 桁不足
    expect(isValidKeyId("key_0123456789abcdef' OR 1=1 --")).toBe(false); // 注入形
    expect(isValidKeyId("0123456789abcdef")).toBe(false);
  });
});

describe("SQL組み立て", () => {
  it("issue: noteあり/なし（NULL）を組み立てる", () => {
    const base = {
      id: "key_0123456789abcdef",
      keyHash: "ab".repeat(32),
      tier: "free",
      createdAt: "2026-07-14T00:00:00.000Z",
    };
    expect(buildIssueSql({ ...base, note: "t213 smoke" })).toBe(
      `INSERT INTO api_keys (id, key_hash, tier, label, created_at) VALUES ('key_0123456789abcdef', '${"ab".repeat(32)}', 'free', 't213 smoke', '2026-07-14T00:00:00.000Z')`,
    );
    expect(buildIssueSql({ ...base, note: null })).toContain(", NULL, '2026-07-14T00:00:00.000Z')");
  });

  it("disable: 照会と更新（棚卸しSQLは manage_keys.ts と同文）", () => {
    expect(buildDisableCheckSql("key_0123456789abcdef")).toBe(
      "SELECT disabled, disabled_at FROM api_keys WHERE id = 'key_0123456789abcdef'",
    );
    expect(buildDisableUpdateSql("key_0123456789abcdef", "2026-07-14T01:00:00.000Z")).toBe(
      "UPDATE api_keys SET disabled = 1, disabled_at = '2026-07-14T01:00:00.000Z' WHERE id = 'key_0123456789abcdef'",
    );
    expect(buildListSql()).toBe(
      "SELECT id, tier, label, created_at, disabled, disabled_at FROM api_keys ORDER BY created_at, id",
    );
    expect(buildKpiSql("2026-07-06", "2026-07-12")).toBe(
      "SELECT COUNT(DISTINCT key_id) AS n FROM daily_usage WHERE date >= '2026-07-06' AND date <= '2026-07-12'",
    );
  });
});

describe("parseD1ExecuteJson", () => {
  it("成功応答から results を取り出す", () => {
    const stdout = JSON.stringify([
      { results: [{ id: "key_0123456789abcdef", disabled: 0 }], success: true, meta: {} },
    ]);
    expect(parseD1ExecuteJson(stdout)).toEqual([{ id: "key_0123456789abcdef", disabled: 0 }]);
  });

  it("非JSON・空配列・success!=true は失敗として投げる", () => {
    expect(() => parseD1ExecuteJson("wrangler banner")).toThrow(/解釈できません/);
    expect(() => parseD1ExecuteJson("[]")).toThrow(/想定形/);
    expect(() => parseD1ExecuteJson(JSON.stringify([{ results: [], success: false }]))).toThrow(
      /成功応答/,
    );
  });
});
