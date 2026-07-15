// 法人番号のチェックディジット検証（D-028）
import { describe, expect, it } from "vitest";
import {
  corporateCheckDigit,
  isValidCorporateNumber,
  normalizeCorporateNumber,
} from "../src/core/corporate_number";
import { FIXTURE_RECORDS } from "../src/upstream/houjin_bangou_fixture";

describe("normalizeCorporateNumber", () => {
  it("全角数字・空白・ハイフンを吸収する", () => {
    expect(normalizeCorporateNumber("４０１０００１２３４５６７")).toBe("4010001234567");
    expect(normalizeCorporateNumber("4010-0012-34567")).toBe("4010001234567");
    expect(normalizeCorporateNumber(" 4010001234567 ")).toBe("4010001234567");
  });
});

describe("チェックディジット", () => {
  it("公知の検証ベクター（国税庁の法人番号 7000012050002）", () => {
    expect(corporateCheckDigit("000012050002")).toBe(7);
    expect(isValidCorporateNumber("7000012050002")).toBe(true);
  });
  it("フィクスチャの全法人番号が有効", () => {
    for (const r of FIXTURE_RECORDS) {
      expect(isValidCorporateNumber(r.corporateNumber), r.corporateNumber).toBe(true);
    }
  });
  it("チェックディジット不一致は無効", () => {
    expect(isValidCorporateNumber("9010001234567")).toBe(false); // 正=4
    expect(isValidCorporateNumber("4010001234568")).toBe(false); // 末尾改変
  });
  it("形式不正は無効（桁数・非数字・先頭0）", () => {
    expect(isValidCorporateNumber("401000123456")).toBe(false);
    expect(isValidCorporateNumber("40100012345678")).toBe(false);
    expect(isValidCorporateNumber("4O10001234567")).toBe(false);
    expect(isValidCorporateNumber("0010001234567")).toBe(false);
  });
});
