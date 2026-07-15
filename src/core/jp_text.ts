// 日本語テキストの表記ゆれ吸収（resolve_companyの正規化層・REQ-001）
// 正規化ルールは列挙可能なテーブルとしてコード化し、テストで1ルール1件以上を担保する（D-026）

/** 旧字体・異体字→新字体の対応表（社名で頻出するものに限定） */
export const OLD_GLYPHS: readonly (readonly [string, string])[] = [
  ["髙", "高"],
  ["﨑", "崎"],
  ["嵜", "崎"],
  ["濵", "浜"],
  ["濱", "浜"],
  ["邊", "辺"],
  ["邉", "辺"],
  ["澤", "沢"],
  ["齋", "斎"],
  ["齊", "斉"],
  ["國", "国"],
  ["圓", "円"],
  ["廣", "広"],
  ["壽", "寿"],
  ["榮", "栄"],
  ["學", "学"],
  ["會", "会"],
  ["萬", "万"],
] as const;

/** 曖昧一致用: 小書きカナ→並字の対応表（キヤノン/キャノン型の揺れ吸収） */
export const SMALL_KANA: readonly (readonly [string, string])[] = [
  ["ァ", "ア"],
  ["ィ", "イ"],
  ["ゥ", "ウ"],
  ["ェ", "エ"],
  ["ォ", "オ"],
  ["ャ", "ヤ"],
  ["ュ", "ユ"],
  ["ョ", "ヨ"],
  ["ッ", "ツ"],
  ["ヮ", "ワ"],
] as const;

function hiraganaToKatakana(s: string): string {
  // U+3041〜U+3096（ぁ〜ゖ）を+0x60シフト
  return s.replace(/[ぁ-ゖ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60));
}

export interface NormalizeRule {
  id: string;
  description: string;
  apply: (s: string) => string;
}

/** 正規化パイプライン（適用順に列挙。法人格の別表記吸収は company_name.ts の LEGAL_FORMS が担う） */
export const NORMALIZE_RULES: readonly NormalizeRule[] = [
  {
    id: "nfkc",
    description: "Unicode NFKC正規化（全半角統一・㈱等の組文字展開・全角英数→半角）",
    apply: (s) => s.normalize("NFKC"),
  },
  {
    id: "remove_space_middot",
    description: "空白（半角/全角）・中点の除去（法人番号API target=1 のあいまい補正と同等）",
    apply: (s) => s.replace(/[\s　・]/g, ""),
  },
  {
    id: "uppercase",
    description: "英小文字→大文字",
    apply: (s) => s.toUpperCase(),
  },
  {
    id: "hiragana_to_katakana",
    description: "ひらがな→カタカナ",
    apply: hiraganaToKatakana,
  },
  {
    id: "old_glyph",
    description: "旧字体・異体字→新字体（OLD_GLYPHS表）",
    apply: (s) => OLD_GLYPHS.reduce((acc, [o, n]) => acc.replaceAll(o, n), s),
  },
] as const;

/** 正規化（strict）: NORMALIZE_RULES を順に適用した文字列を返す */
export function foldText(input: string): string {
  return NORMALIZE_RULES.reduce((acc, rule) => rule.apply(acc), input);
}

/** 曖昧一致用の追加正規化（loose）: foldText後の文字列に適用する */
export const LOOSE_RULES: readonly NormalizeRule[] = [
  {
    id: "small_kana",
    description: "小書きカナ→並字（SMALL_KANA表）",
    apply: (s) => SMALL_KANA.reduce((acc, [o, n]) => acc.replaceAll(o, n), s),
  },
  {
    id: "remove_long_vowel",
    description: "長音記号（ー）の除去",
    apply: (s) => s.replaceAll("ー", ""),
  },
] as const;

/** 曖昧一致用の正規化: foldText → LOOSE_RULES */
export function foldTextLoose(input: string): string {
  return LOOSE_RULES.reduce((acc, rule) => rule.apply(acc), foldText(input));
}

/** レーベンシュタイン距離（曖昧一致のスコア基礎。社名は短いためO(mn)で十分） */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(
        (cur[j - 1] as number) + 1,
        (prev[j] as number) + 1,
        (prev[j - 1] as number) + cost,
      );
    }
    prev = cur;
  }
  return prev[b.length] as number;
}

/** 類似度 0〜1（1=同一）。両方空なら1 */
export function similarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  if (max === 0) return 1;
  return 1 - levenshtein(a, b) / max;
}
