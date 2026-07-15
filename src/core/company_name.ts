// 法人名の正規化（法人格の別表記吸収）と照合・確度スコアリング（REQ-001・D-026/D-027）
import { foldText, foldTextLoose, similarity } from "./jp_text";

/** 法人格の別表記テーブル。variants は foldText 適用後の表記で列挙する（テストで1変種1件以上を担保） */
export interface LegalForm {
  canonical: string;
  variants: readonly string[];
}

export const LEGAL_FORMS: readonly LegalForm[] = [
  // 長い表記を先に走査する（「医療法人社団」を「医療法人」より先に判定）
  {
    canonical: "特定非営利活動法人",
    variants: ["特定非営利活動法人", "NPO法人", "トクテイヒエイリカツドウホウジン"],
  },
  { canonical: "一般社団法人", variants: ["一般社団法人", "(一社)", "イッパンシャダンホウジン"] },
  { canonical: "一般財団法人", variants: ["一般財団法人", "(一財)", "イッパンザイダンホウジン"] },
  { canonical: "公益社団法人", variants: ["公益社団法人", "(公社)", "コウエキシャダンホウジン"] },
  { canonical: "公益財団法人", variants: ["公益財団法人", "(公財)", "コウエキザイダンホウジン"] },
  { canonical: "医療法人社団", variants: ["医療法人社団"] },
  { canonical: "医療法人財団", variants: ["医療法人財団"] },
  { canonical: "医療法人", variants: ["医療法人", "(医)"] },
  { canonical: "社会福祉法人", variants: ["社会福祉法人", "(福)", "シャカイフクシホウジン"] },
  { canonical: "学校法人", variants: ["学校法人", "(学)", "ガッコウホウジン"] },
  { canonical: "宗教法人", variants: ["宗教法人", "(宗)", "シュウキョウホウジン"] },
  { canonical: "株式会社", variants: ["株式会社", "(株)", "カブシキガイシャ", "カブシキカイシャ"] },
  { canonical: "有限会社", variants: ["有限会社", "(有)", "ユウゲンガイシャ", "ユウゲンカイシャ"] },
  { canonical: "合同会社", variants: ["合同会社", "(同)", "ゴウドウガイシャ", "ゴウドウカイシャ"] },
  { canonical: "合名会社", variants: ["合名会社", "(名)", "ゴウメイガイシャ", "ゴウメイカイシャ"] },
  { canonical: "合資会社", variants: ["合資会社", "(資)", "ゴウシガイシャ", "ゴウシカイシャ"] },
] as const;

export interface ParsedCompanyName {
  /** foldText 適用後の全体 */
  folded: string;
  /** 法人格（正規表記）。検出できなければ null */
  legalForm: string | null;
  /** 法人格の位置 */
  position: "prefix" | "suffix" | null;
  /** 法人格を除いた本体名（folded基準） */
  base: string;
}

/** 法人名を正規化し、法人格（前株/後株・略記・カナ表記）を検出して本体名と分離する */
export function parseCompanyName(raw: string): ParsedCompanyName {
  const folded = foldText(raw.trim());
  for (const form of LEGAL_FORMS) {
    for (const v of form.variants) {
      if (folded.startsWith(v)) {
        return {
          folded,
          legalForm: form.canonical,
          position: "prefix",
          base: folded.slice(v.length),
        };
      }
      if (folded.endsWith(v) && folded.length > v.length) {
        return {
          folded,
          legalForm: form.canonical,
          position: "suffix",
          base: folded.slice(0, folded.length - v.length),
        };
      }
    }
  }
  return { folded, legalForm: null, position: null, base: folded };
}

export type MatchType = "exact" | "normalized" | "partial" | "fuzzy";

export interface MatchResult {
  type: MatchType;
  /** 確度 0〜1（重み=D-027(仮)。実データでの較正はトークン後検証） */
  confidence: number;
  /** 根拠ラベル */
  basis: string;
}

/** 部分一致とみなす本体名の最小長（1文字包含の暴発防止） */
const MIN_PARTIAL_LENGTH = 2;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * 入力名と候補名（API応答の商号）の照合。段階スコアリング（D-027(仮)）:
 * exact=1.0 / normalized=0.92（法人格同一）・0.85（片側の法人格省略）
 * / partial=0.60（法人格相違・本体一致）・0.55+0.25×長さ比（包含）
 * / fuzzy=0.78（loose一致）・0.7×類似度（編集距離）
 */
export function matchCompanyName(inputRaw: string, candidateRaw: string): MatchResult {
  if (inputRaw.trim() === candidateRaw.trim()) {
    return { type: "exact", confidence: 1, basis: "入力と完全一致" };
  }
  const input = parseCompanyName(inputRaw);
  const cand = parseCompanyName(candidateRaw);

  if (input.folded === cand.folded) {
    return { type: "normalized", confidence: 0.92, basis: "表記ゆれ正規化後に一致" };
  }
  if (input.base === cand.base && input.base.length > 0) {
    if (input.legalForm === cand.legalForm) {
      // 法人格同一（前株/後株や略記・カナ表記の相違のみ）
      return { type: "normalized", confidence: 0.92, basis: "表記ゆれ正規化後に一致" };
    }
    if (input.legalForm === null || cand.legalForm === null) {
      return { type: "normalized", confidence: 0.85, basis: "法人格の省略を除き一致" };
    }
    return { type: "partial", confidence: 0.6, basis: "法人格が異なるが名称本体は一致" };
  }

  // 部分一致（正規化後の本体名の包含）
  const a = input.base || input.folded;
  const b = cand.base || cand.folded;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  let partial: MatchResult | null = null;
  if (shorter.length >= MIN_PARTIAL_LENGTH && longer.includes(shorter)) {
    const ratio = shorter.length / longer.length;
    partial = {
      type: "partial",
      confidence: round2(0.55 + 0.25 * ratio),
      basis: "正規化後の部分一致",
    };
  }

  // 曖昧一致（小書きカナ・長音の揺れ→編集距離）
  let fuzzy: MatchResult;
  if (
    foldTextLoose(inputRaw) === foldTextLoose(candidateRaw) ||
    (a.length > 0 && foldTextLoose(a) === foldTextLoose(b))
  ) {
    fuzzy = { type: "fuzzy", confidence: 0.78, basis: "カナ表記の揺れを除き一致" };
  } else {
    fuzzy = {
      type: "fuzzy",
      confidence: round2(0.7 * similarity(a, b)),
      basis: "編集距離による曖昧一致",
    };
  }

  return partial && partial.confidence >= fuzzy.confidence ? partial : fuzzy;
}
