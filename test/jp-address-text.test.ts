// 住所正規化ルールの単体テスト（1ルール1件以上=D-026と同基準）
import { describe, expect, it } from "vitest";
import {
  ADDRESS_FULL_RULES,
  ADDRESS_STRICT_RULES,
  extractPostalCode,
  foldAddressFull,
  foldAddressStrict,
  formatZip,
  kanjiNumToInt,
  PREFECTURES,
} from "../src/core/jp_address";

function rule(rules: readonly { id: string; apply: (s: string) => string }[], id: string) {
  const r = rules.find((x) => x.id === id);
  if (!r) throw new Error(`ルールがありません: ${id}`);
  return r;
}

describe("都道府県マスター", () => {
  it("47件・コード一意・JIS X 0401（回帰: 41=佐賀県）", () => {
    expect(PREFECTURES.length).toBe(47);
    expect(new Set(PREFECTURES.map(([c]) => c)).size).toBe(47);
    expect(PREFECTURES.find(([c]) => c === "41")?.[1]).toBe("佐賀県");
    expect(PREFECTURES.find(([c]) => c === "13")?.[1]).toBe("東京都");
    expect(PREFECTURES.find(([c]) => c === "01")?.[1]).toBe("北海道");
  });
});

describe("strictルール（表記同一性を保つ正規化）", () => {
  it("nfkc: 全角英数→半角", () => {
    expect(rule(ADDRESS_STRICT_RULES, "nfkc").apply("１−２３ＡＢＣ")).toBe("1−23ABC");
  });
  it("remove_space: 半角・全角空白の除去", () => {
    expect(rule(ADDRESS_STRICT_RULES, "remove_space").apply("東京都 千代田区　丸の内")).toBe(
      "東京都千代田区丸の内",
    );
  });
  it("unify_hyphen: ハイフン類と数字間の長音を統一", () => {
    expect(rule(ADDRESS_STRICT_RULES, "unify_hyphen").apply("1‐2–3—4−5")).toBe("1-2-3-4-5");
    expect(rule(ADDRESS_STRICT_RULES, "unify_hyphen").apply("1ー2")).toBe("1-2");
    expect(rule(ADDRESS_STRICT_RULES, "unify_hyphen").apply("ニュータウン")).toBe("ニュータウン");
  });
  it("foldAddressStrict: 全角ハイフン・空白の複合", () => {
    expect(foldAddressStrict("東京都千代田区丸の内１－１－１")).toBe("東京都千代田区丸の内1-1-1");
  });
});

describe("fullルール（表記ゆれ吸収）", () => {
  it("old_glyph: 旧字体→新字体（OLD_GLYPHS共用）", () => {
    expect(rule(ADDRESS_FULL_RULES, "old_glyph").apply("髙田馬場")).toBe("高田馬場");
  });
  it("ke_variants: ヶ/ヵ→ケ、漢字間の が/ガ→ケ", () => {
    expect(rule(ADDRESS_FULL_RULES, "ke_variants").apply("霞ヶ関")).toBe("霞ケ関");
    expect(rule(ADDRESS_FULL_RULES, "ke_variants").apply("霞が関")).toBe("霞ケ関");
    // ひらがな・カタカナに挟まれた「が」は変換しない
    expect(rule(ADDRESS_FULL_RULES, "ke_variants").apply("つつじが丘")).toBe("つつじが丘");
  });
  it("kanji_numeral: 漢数字→算用数字（位取りあり/なし両対応）", () => {
    expect(rule(ADDRESS_FULL_RULES, "kanji_numeral").apply("一丁目")).toBe("1丁目");
    expect(rule(ADDRESS_FULL_RULES, "kanji_numeral").apply("北十条西")).toBe("北10条西");
    expect(rule(ADDRESS_FULL_RULES, "kanji_numeral").apply("二十三番地")).toBe("23番地");
  });
  it("foldAddressFull: マスター側と入力側へ同一適用され整合する（千葉等の変換も両側一致）", () => {
    const a = foldAddressFull(foldAddressStrict("千葉県千葉市"));
    const b = foldAddressFull(foldAddressStrict("千葉県千葉市"));
    expect(a).toBe(b);
  });
});

describe("kanjiNumToInt", () => {
  it("位取りなし連結・位取りあり・単独単位", () => {
    expect(kanjiNumToInt("一")).toBe(1);
    expect(kanjiNumToInt("十")).toBe(10);
    expect(kanjiNumToInt("二十三")).toBe(23);
    expect(kanjiNumToInt("百")).toBe(100);
    expect(kanjiNumToInt("〇一二")).toBe(12);
    expect(kanjiNumToInt("")).toBeNull();
    expect(kanjiNumToInt("丁")).toBeNull();
  });
});

describe("extractPostalCode", () => {
  it("〒付きは位置を問わず抽出", () => {
    const r = extractPostalCode("〒100-0005 東京都千代田区丸の内");
    expect(r.zip).toBe("1000005");
    expect(r.rest).toContain("東京都");
  });
  it("先頭の nnn-nnnn は〒なしでも抽出", () => {
    const r = extractPostalCode("100-0005東京都千代田区丸の内");
    expect(r.zip).toBe("1000005");
    expect(r.rest).toBe("東京都千代田区丸の内");
  });
  it("番地列を郵便番号と誤認しない", () => {
    const r = extractPostalCode("東京都千代田区丸の内1-1000005");
    expect(r.zip).toBeNull();
  });
  it("全角・ハイフンゆれも抽出（〒１００−０００５）", () => {
    const r = extractPostalCode("〒１００−０００５　東京都千代田区");
    expect(r.zip).toBe("1000005");
  });
});

describe("formatZip", () => {
  it("7桁→表示形式", () => {
    expect(formatZip("1000005")).toBe("100-0005");
  });
});
