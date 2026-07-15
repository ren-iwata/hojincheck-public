// 正規化層・照合確度層の単体テスト（1ルール1件以上を担保=D-026）
import { describe, expect, it } from "vitest";
import { LEGAL_FORMS, matchCompanyName, parseCompanyName } from "../src/core/company_name";
import {
  foldText,
  foldTextLoose,
  LOOSE_RULES,
  levenshtein,
  NORMALIZE_RULES,
  OLD_GLYPHS,
  SMALL_KANA,
  similarity,
} from "../src/core/jp_text";

function rule(id: string) {
  const r = [...NORMALIZE_RULES, ...LOOSE_RULES].find((x) => x.id === id);
  if (!r) throw new Error(`ルール未定義: ${id}`);
  return r;
}

describe("正規化ルールテーブル（各ルール1件以上）", () => {
  it("nfkc: 全角英数・組文字の統一", () => {
    expect(rule("nfkc").apply("ＡＢＣ㈱１２３")).toBe("ABC(株)123");
  });
  it("remove_space_middot: 空白・中点の除去", () => {
    expect(rule("remove_space_middot").apply("エー・ビー シー　ディー")).toBe("エービーシーディー");
  });
  it("uppercase: 英小文字→大文字", () => {
    expect(rule("uppercase").apply("abcXYZ")).toBe("ABCXYZ");
  });
  it("hiragana_to_katakana: ひらがな→カタカナ", () => {
    expect(rule("hiragana_to_katakana").apply("さくらショップ")).toBe("サクラショップ");
  });
  for (const [oldGlyph, newGlyph] of OLD_GLYPHS) {
    it(`old_glyph: ${oldGlyph}→${newGlyph}`, () => {
      expect(rule("old_glyph").apply(oldGlyph)).toBe(newGlyph);
    });
  }
  for (const [small, large] of SMALL_KANA) {
    it(`small_kana: ${small}→${large}`, () => {
      expect(rule("small_kana").apply(small)).toBe(large);
    });
  }
  it("remove_long_vowel: 長音記号の除去", () => {
    expect(rule("remove_long_vowel").apply("ミラー")).toBe("ミラ");
  });
  it("foldText: 複合適用（半角カナ・全角括弧・ひらがな・中点）", () => {
    expect(foldText("（株）ｻﾝﾌﾟﾙ・てすと")).toBe("(株)サンプルテスト");
  });
  it("foldTextLoose: 小書きカナ＋長音の吸収", () => {
    expect(foldTextLoose("キャノンー")).toBe(foldTextLoose("きやのん"));
  });
});

describe("法人格の別表記テーブル（各変種1件以上）", () => {
  for (const form of LEGAL_FORMS) {
    for (const variant of form.variants) {
      it(`${variant}ホゲ → 法人格=${form.canonical}`, () => {
        const parsed = parseCompanyName(`${variant}ホゲ`);
        expect(parsed.legalForm).toBe(form.canonical);
        expect(parsed.base).toBe("ホゲ");
        expect(parsed.position).toBe("prefix");
      });
    }
  }
  it("後株（サフィックス）を検出する", () => {
    const parsed = parseCompanyName("ホゲ株式会社");
    expect(parsed.legalForm).toBe("株式会社");
    expect(parsed.position).toBe("suffix");
    expect(parsed.base).toBe("ホゲ");
  });
  it("組文字㈱・全角（株）も吸収する", () => {
    expect(parseCompanyName("㈱ホゲ").legalForm).toBe("株式会社");
    expect(parseCompanyName("（株）ホゲ").legalForm).toBe("株式会社");
  });
  it("法人格なしは base=全体", () => {
    const parsed = parseCompanyName("ホゲ");
    expect(parsed.legalForm).toBeNull();
    expect(parsed.base).toBe("ホゲ");
  });
});

describe("照合・確度（段階スコアリング=D-027仮）", () => {
  it("完全一致 → exact 1.0", () => {
    const m = matchCompanyName("テスト株式会社", "テスト株式会社");
    expect(m).toEqual({ type: "exact", confidence: 1, basis: "入力と完全一致" });
  });
  it("略記・前後株の相違 → normalized 0.92", () => {
    const m = matchCompanyName("(株)テストシステム", "株式会社テストシステム");
    expect(m.type).toBe("normalized");
    expect(m.confidence).toBe(0.92);
  });
  it("カナ表記の法人格 → normalized 0.92", () => {
    const m = matchCompanyName("カブシキガイシャテストシステム", "株式会社テストシステム");
    expect(m.confidence).toBe(0.92);
  });
  it("旧字体・全半角の相違 → normalized 0.92", () => {
    const m = matchCompanyName("株式会社高崎製作所", "株式会社髙﨑製作所");
    expect(m.type).toBe("normalized");
    expect(m.confidence).toBe(0.92);
  });
  it("法人格の省略 → normalized 0.85", () => {
    const m = matchCompanyName("ほうじんちぇっく", "ホウジンチェック株式会社");
    expect(m.type).toBe("normalized");
    expect(m.confidence).toBe(0.85);
    expect(m.basis).toBe("法人格の省略を除き一致");
  });
  it("法人格が異なる同名 → partial 0.60", () => {
    const m = matchCompanyName("株式会社さくら商店", "有限会社さくら商店");
    expect(m.type).toBe("partial");
    expect(m.confidence).toBe(0.6);
  });
  it("部分一致 → partial 0.55+0.25×長さ比", () => {
    const m = matchCompanyName("テスト", "テスト工業株式会社");
    expect(m.type).toBe("partial");
    expect(m.confidence).toBe(0.7); // 0.55 + 0.25×(3/5)
  });
  it("小書きカナの揺れ → fuzzy 0.78", () => {
    const m = matchCompanyName("株式会社キャノン", "株式会社キヤノン");
    expect(m.type).toBe("fuzzy");
    expect(m.confidence).toBe(0.78);
  });
  it("編集距離による曖昧一致 → fuzzy 0.7×類似度", () => {
    const m = matchCompanyName("株式会社ミライ運送", "ミライ運輸株式会社");
    expect(m.type).toBe("fuzzy");
    expect(m.confidence).toBe(0.56); // 類似度0.8（5文字中1置換）×0.7
  });
  it("1文字入力は部分一致に暴発しない", () => {
    const m = matchCompanyName("テ", "テスト株式会社");
    expect(m.type).toBe("fuzzy");
    expect(m.confidence).toBeLessThan(0.55);
  });
});

describe("文字列距離", () => {
  it("levenshtein: 基本ケース", () => {
    expect(levenshtein("", "")).toBe(0);
    expect(levenshtein("abc", "abc")).toBe(0);
    expect(levenshtein("abc", "")).toBe(3);
    expect(levenshtein("kitten", "sitting")).toBe(3);
  });
  it("similarity: 0〜1", () => {
    expect(similarity("abcd", "abcd")).toBe(1);
    expect(similarity("abcd", "abce")).toBe(0.75);
  });
});
