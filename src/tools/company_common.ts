// resolve_company / verify_company 共通のレコード整形（HbRecord→応答形状）
import {
  CLOSE_CAUSE_LABELS,
  type HbRecord,
  KIND_LABELS,
  PROCESS_LABELS,
} from "../upstream/houjin_bangou";

export interface CompanyAddress {
  prefecture: string | null;
  city: string | null;
  street_number: string | null;
  post_code: string | null;
  prefecture_code: string | null;
  city_code: string | null;
  address_outside: string | null;
}

export interface CodeLabel {
  code: string;
  label: string;
}

export interface CompanyRecord {
  corporate_number: string;
  name: string;
  furigana: string | null;
  en_name: string | null;
  kind: CodeLabel;
  address: CompanyAddress;
  /** active=閉鎖登記なし／closed=閉鎖（closeDateあり） */
  status: "active" | "closed";
  close_date: string | null;
  close_cause: CodeLabel | null;
  successor_corporate_number: string | null;
  assignment_date: string | null;
  update_date: string | null;
  change_date: string | null;
}

function nullable(v: string): string | null {
  return v === "" ? null : v;
}

function codeLabel(code: string, labels: Record<string, string>): CodeLabel {
  return { code, label: labels[code] ?? "不明" };
}

export function toCompanyRecord(r: HbRecord): CompanyRecord {
  return {
    corporate_number: r.corporateNumber,
    name: r.name,
    furigana: nullable(r.furigana),
    en_name: nullable(r.enName),
    kind: codeLabel(r.kind, KIND_LABELS),
    address: {
      prefecture: nullable(r.prefectureName),
      city: nullable(r.cityName),
      street_number: nullable(r.streetNumber),
      post_code: nullable(r.postCode),
      prefecture_code: nullable(r.prefectureCode),
      city_code: nullable(r.cityCode),
      address_outside: nullable(r.addressOutside),
    },
    status: r.closeDate === "" ? "active" : "closed",
    close_date: nullable(r.closeDate),
    close_cause: r.closeCause === "" ? null : codeLabel(r.closeCause, CLOSE_CAUSE_LABELS),
    successor_corporate_number: nullable(r.successorCorporateNumber),
    assignment_date: nullable(r.assignmentDate),
    update_date: nullable(r.updateDate),
    change_date: nullable(r.changeDate),
  };
}

export interface HistoryEntry extends CompanyRecord {
  process: CodeLabel;
  change_cause: string | null;
  latest: boolean;
}

export function toHistoryEntry(r: HbRecord): HistoryEntry {
  return {
    ...toCompanyRecord(r),
    process: codeLabel(r.process, PROCESS_LABELS),
    change_cause: nullable(r.changeCause),
    latest: r.latest === "1",
  };
}
