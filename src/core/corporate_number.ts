// 法人番号（13桁）の入力正規化とチェックディジット検証（REQ-002・D-028）
// 仕様: 検査用数字 = 9 −（基礎番号12桁の最下位を1桁目とし、偶数桁×2＋奇数桁×1 の総和 mod 9）

/** 全角数字・空白・ハイフンを吸収して数字列に正規化する（検証はしない） */
export function normalizeCorporateNumber(input: string): string {
  return input.normalize("NFKC").replace(/[\s-]/g, "");
}

/** 基礎番号12桁からチェックディジット（1〜9）を計算する */
export function corporateCheckDigit(base12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = Number(base12[11 - i]);
    const position = i + 1; // 最下位=1桁目
    sum += digit * (position % 2 === 0 ? 2 : 1);
  }
  return 9 - (sum % 9);
}

/** 13桁・数字のみ・チェックディジット一致を検証する */
export function isValidCorporateNumber(n: string): boolean {
  if (!/^[1-9]\d{12}$/.test(n)) return false;
  return Number(n[0]) === corporateCheckDigit(n.slice(1));
}
