// 住所文字列の正規化（normalize_address・REQ-004）
// resolve_company の正規化層（jp_text.ts）と同思想: 列挙可能なルールテーブル＋テストで1ルール1件以上（D-026準拠）。
// strict=表記の同一性を保つ正規化のみ／full=表記ゆれ吸収（旧字体・ヶ/ケ・漢数字）。
// 確度はどちらのパスで解決したかで段階付けする（D-029）。
import type { NormalizeRule } from "./jp_text";
import { OLD_GLYPHS } from "./jp_text";

/** 都道府県（JIS X 0401）。安定マスターのためコード同梱 */
export const PREFECTURES: readonly (readonly [string, string])[] = [
  ["01", "北海道"],
  ["02", "青森県"],
  ["03", "岩手県"],
  ["04", "宮城県"],
  ["05", "秋田県"],
  ["06", "山形県"],
  ["07", "福島県"],
  ["08", "茨城県"],
  ["09", "栃木県"],
  ["10", "群馬県"],
  ["11", "埼玉県"],
  ["12", "千葉県"],
  ["13", "東京都"],
  ["14", "神奈川県"],
  ["15", "新潟県"],
  ["16", "富山県"],
  ["17", "石川県"],
  ["18", "福井県"],
  ["19", "山梨県"],
  ["20", "長野県"],
  ["21", "岐阜県"],
  ["22", "静岡県"],
  ["23", "愛知県"],
  ["24", "三重県"],
  ["25", "滋賀県"],
  ["26", "京都府"],
  ["27", "大阪府"],
  ["28", "兵庫県"],
  ["29", "奈良県"],
  ["30", "和歌山県"],
  ["31", "鳥取県"],
  ["32", "島根県"],
  ["33", "岡山県"],
  ["34", "広島県"],
  ["35", "山口県"],
  ["36", "徳島県"],
  ["37", "香川県"],
  ["38", "愛媛県"],
  ["39", "高知県"],
  ["40", "福岡県"],
  ["41", "佐賀県"],
  ["42", "長崎県"],
  ["43", "熊本県"],
  ["44", "大分県"],
  ["45", "宮崎県"],
  ["46", "鹿児島県"],
  ["47", "沖縄県"],
] as const;

const KANJI_DIGITS: Record<string, number> = {
  〇: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** 漢数字→整数。位取りなし（〇一二→012連結）と位取りあり（二十三→23）の両対応。非対応はnull */
export function kanjiNumToInt(run: string): number | null {
  if (run.length === 0) return null;
  if (!/[十百千]/.test(run)) {
    let s = "";
    for (const ch of run) {
      const d = KANJI_DIGITS[ch];
      if (d === undefined) return null;
      s += String(d);
    }
    return Number(s);
  }
  let total = 0;
  let current = 0;
  for (const ch of run) {
    const d = KANJI_DIGITS[ch];
    if (d !== undefined) {
      current = current * 10 + d;
      continue;
    }
    const unit = ch === "十" ? 10 : ch === "百" ? 100 : 1000;
    total += (current === 0 ? 1 : current) * unit;
    current = 0;
  }
  return total + current;
}

/** strict: 表記の同一性を保つ正規化（NFKC・空白除去・ハイフン類統一） */
export const ADDRESS_STRICT_RULES: readonly NormalizeRule[] = [
  {
    id: "nfkc",
    description: "Unicode NFKC正規化（全半角統一・全角英数→半角）",
    apply: (s) => s.normalize("NFKC"),
  },
  {
    id: "remove_space",
    description: "空白（半角/全角）の除去",
    apply: (s) => s.replace(/[\s　]/g, ""),
  },
  {
    id: "unify_hyphen",
    description: "ハイフン類（‐‑–—―−等）を半角ハイフンへ統一。数字間の長音「ー」も同様",
    apply: (s) => s.replace(/[‐‑‒–—―−﹣]/g, "-").replace(/(?<=[0-9])ー(?=[0-9])/g, "-"),
  },
] as const;

/** full: 表記ゆれ吸収（strict適用後の文字列にさらに適用。マスター側キーにも同一適用で整合） */
export const ADDRESS_FULL_RULES: readonly NormalizeRule[] = [
  {
    id: "old_glyph",
    description: "旧字体・異体字→新字体（jp_text.ts OLD_GLYPHS表を共用）",
    apply: (s) => OLD_GLYPHS.reduce((acc, [o, n]) => acc.replaceAll(o, n), s),
  },
  {
    id: "ke_variants",
    description: "ヶ/ヵ→ケ、漢字に挟まれた「が/ガ」→ケ（霞が関/霞ヶ関/霞ケ関の揺れ吸収）",
    apply: (s) => s.replace(/[ヶヵ]/g, "ケ").replace(/(?<=[一-鿿])[がガ](?=[一-鿿])/g, "ケ"),
  },
  {
    id: "kanji_numeral",
    description: "漢数字→算用数字（一丁目/北十条等の数字表記ゆれ吸収。両側同一適用で整合）",
    apply: (s) =>
      s.replace(/[〇一二三四五六七八九十百千]+/g, (run) => {
        const n = kanjiNumToInt(run);
        return n === null ? run : String(n);
      }),
  },
] as const;

export function foldAddressStrict(input: string): string {
  return ADDRESS_STRICT_RULES.reduce((acc, r) => r.apply(acc), input);
}

/** full正規化はstrict正規化済み文字列に適用する */
export function foldAddressFull(strictFolded: string): string {
  return ADDRESS_FULL_RULES.reduce((acc, r) => r.apply(acc), strictFolded);
}

export interface PostalExtraction {
  /** 7桁数字（ハイフンなし）。見つからなければnull */
  zip: string | null;
  /** 郵便番号部分を除いた残り */
  rest: string;
}

/**
 * 住所文字列から郵便番号を抽出する。誤検出を避けるため、
 * 「〒に続く7桁」または「文字列先頭の7桁」のみを郵便番号とみなす。
 * 入力はNFKC・ハイフン統一済みを想定（foldAddressStrict適用前でも可）。
 */
export function extractPostalCode(input: string): PostalExtraction {
  const s = input.normalize("NFKC").replace(/[‐‑‒–—―−﹣]/g, "-");
  const marked = s.match(/〒\s*([0-9]{3})-?([0-9]{4})/);
  if (marked) {
    return {
      zip: `${marked[1]}${marked[2]}`,
      rest: s.replace(marked[0], ""),
    };
  }
  const head = s.match(/^\s*([0-9]{3})-([0-9]{4})\s*/);
  if (head) {
    return { zip: `${head[1]}${head[2]}`, rest: s.slice(head[0].length) };
  }
  return { zip: null, rest: s };
}

/** 7桁郵便番号の表示形式（100-0005） */
export function formatZip(zip7: string): string {
  return `${zip7.slice(0, 3)}-${zip7.slice(3)}`;
}
