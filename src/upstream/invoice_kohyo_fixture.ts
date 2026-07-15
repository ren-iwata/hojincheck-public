// インボイス公表Web-APIのフィクスチャ上流（トークン未着期間のモック。D-025と同方式）
// type=21相当のJSONを返し、クライアントのURL組立→JSONパース経路をそのまま通す。
// 収録は架空の事業者のみ（法人は法人番号フィクスチャと同一の架空番号で整合させる）。
import type { InvRecord } from "./invoice_kohyo";

const FIXTURE_LAST_UPDATE = "2026-07-10";

function rec(over: Partial<InvRecord> & { registratedNumber: string }): InvRecord {
  return {
    sequenceNumber: null,
    process: "01",
    correct: "0",
    kind: "2",
    latest: "1",
    registrationDate: null,
    updateDate: null,
    disposalDate: null,
    expireDate: null,
    name: null,
    kana: null,
    tradeName: null,
    address: null,
    addressPrefectureCode: null,
    addressCityCode: null,
    ...over,
  };
}

/** 架空の公表レコード（実在の登録番号・事業者とは無関係） */
export const INV_FIXTURE_RECORDS: readonly InvRecord[] = [
  // 有効な法人（法人番号フィクスチャのホウジンチェック株式会社と同番号）
  rec({
    registratedNumber: "T4010001234567",
    kind: "2",
    name: "ホウジンチェック株式会社",
    address: "東京都千代田区丸の内1丁目1番1号",
    addressPrefectureCode: "13",
    addressCityCode: "101",
    registrationDate: "2023-10-01",
    updateDate: "2023-10-01",
  }),
  // 取消（04）: 履歴あり（新規→取消）
  rec({
    registratedNumber: "T7018009012345",
    kind: "2",
    name: "株式会社ニューホライズン",
    address: "福岡県福岡市博多区博多駅前5丁目5番5号",
    addressPrefectureCode: "40",
    addressCityCode: "132",
    registrationDate: "2023-10-01",
    updateDate: "2023-10-01",
    latest: "0",
  }),
  rec({
    registratedNumber: "T7018009012345",
    process: "04",
    kind: "2",
    name: "株式会社ニューホライズン",
    address: "福岡県福岡市博多区博多駅前5丁目5番5号",
    addressPrefectureCode: "40",
    addressCityCode: "132",
    registrationDate: "2023-10-01",
    disposalDate: "2025-12-15",
    updateDate: "2025-12-16",
    latest: "1",
  }),
  // 失効（03）
  rec({
    registratedNumber: "T2015006789012",
    process: "03",
    kind: "2",
    name: "テスト株式会社",
    address: "東京都千代田区神田1丁目1番1号",
    addressPrefectureCode: "13",
    addressCityCode: "101",
    registrationDate: "2023-10-01",
    expireDate: "2026-03-31",
    updateDate: "2026-04-01",
  }),
  // 個人事業主（設計拘束1の対象。氏名のみ公表・所在地/屋号は非公表の例）
  rec({
    registratedNumber: "T8000000000001",
    kind: "1",
    name: "納税 太郎",
    registrationDate: "2024-01-01",
    updateDate: "2024-01-01",
  }),
] as const;

/** 基準日時点で有効か（登録日以後・取消/失効日前） */
function isValidAt(r: InvRecord, day: string): boolean {
  if (!r.registrationDate || day < r.registrationDate) return false;
  const end = r.disposalDate ?? r.expireDate;
  return end === null || day < end;
}

function toJson(records: InvRecord[]): string {
  return JSON.stringify({
    lastUpdateDate: FIXTURE_LAST_UPDATE,
    count: String(records.length),
    divide_number: "1",
    divide_size: "1",
    announcement: records,
  });
}

/** fetch互換のフィクスチャ実装。/1/num と /1/valid の主要パラメータ挙動を模す */
export const invoiceFixtureFetch: typeof fetch = async (input) => {
  const urlStr =
    typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const url = new URL(urlStr);
  const params = url.searchParams;

  let hits: InvRecord[] = [];
  if (url.pathname.endsWith("/num")) {
    const numbers = (params.get("number") ?? "").split(",");
    const history = params.get("history") === "1";
    hits = INV_FIXTURE_RECORDS.filter(
      (r) => numbers.includes(r.registratedNumber) && (history || r.latest === "1"),
    );
  } else if (url.pathname.endsWith("/valid")) {
    const number = params.get("number") ?? "";
    const day = params.get("day") ?? "";
    hits = INV_FIXTURE_RECORDS.filter(
      (r) => r.registratedNumber === number && r.latest === "1" && isValidAt(r, day),
    );
  } else {
    return new Response("404 not found", { status: 404 });
  }

  return new Response(toJson(hits), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};
