// 法人番号Web-APIのフィクスチャ上流（トークン未着期間のモック。D-025）
// リソース定義書準拠のCSV（type=02相当）を返し、クライアントのURL組立→CSVパース経路をそのまま通す。
// 収録は架空の法人のみ。実在の法人番号・商号とは無関係。
import { foldText } from "../core/jp_text";
import type { HbRecord } from "./houjin_bangou";

const FIXTURE_LAST_UPDATE = "2026-07-05";

/** 全30列を空文字で初期化した上で上書きするレコードビルダー */
function rec(over: Partial<HbRecord>): HbRecord {
  const base: HbRecord = {
    sequenceNumber: "",
    corporateNumber: "",
    process: "01",
    correct: "0",
    updateDate: "",
    changeDate: "",
    name: "",
    nameImageId: "",
    kind: "301",
    prefectureName: "",
    cityName: "",
    streetNumber: "",
    addressImageId: "",
    prefectureCode: "",
    cityCode: "",
    postCode: "",
    addressOutside: "",
    addressOutsideImageId: "",
    closeDate: "",
    closeCause: "",
    successorCorporateNumber: "",
    changeCause: "",
    assignmentDate: "2015-10-05",
    latest: "1",
    enName: "",
    enPrefectureName: "",
    enCityName: "",
    enAddressOutside: "",
    furigana: "",
    hihyoji: "0",
  };
  return { ...base, ...over };
}

/** 架空の法人データ（チェックディジットは有効値） */
export const FIXTURE_RECORDS: readonly HbRecord[] = [
  rec({
    corporateNumber: "4010001234567",
    name: "ホウジンチェック株式会社",
    furigana: "ホウジンチェック",
    kind: "301",
    prefectureName: "東京都",
    cityName: "千代田区",
    streetNumber: "丸の内1丁目1番1号",
    prefectureCode: "13",
    cityCode: "101",
    postCode: "1000001",
    updateDate: "2015-10-05",
  }),
  rec({
    corporateNumber: "1011002345678",
    name: "株式会社髙﨑製作所",
    furigana: "タカサキセイサクショ",
    kind: "301",
    prefectureName: "群馬県",
    cityName: "高崎市",
    streetNumber: "栄町10番地",
    prefectureCode: "10",
    cityCode: "202",
    postCode: "3700001",
    updateDate: "2016-01-12",
  }),
  rec({
    corporateNumber: "7012003456789",
    name: "有限会社さくら商店",
    furigana: "サクラショウテン",
    kind: "302",
    prefectureName: "京都府",
    cityName: "京都市中京区",
    streetNumber: "河原町通三条上る1番地",
    prefectureCode: "26",
    cityCode: "104",
    postCode: "6040001",
    process: "21",
    closeDate: "2020-06-30",
    closeCause: "01",
    updateDate: "2020-07-03",
  }),
  rec({
    corporateNumber: "5013004567890",
    name: "合同会社ミライ物流",
    furigana: "ミライブツリュウ",
    kind: "305",
    prefectureName: "大阪府",
    cityName: "大阪市北区",
    streetNumber: "梅田2丁目2番2号",
    prefectureCode: "27",
    cityCode: "127",
    postCode: "5300001",
    process: "21",
    closeDate: "2022-03-31",
    closeCause: "11",
    successorCorporateNumber: "4014005678901",
    updateDate: "2022-04-05",
  }),
  rec({
    corporateNumber: "4014005678901",
    name: "ミライ運輸株式会社",
    furigana: "ミライウンユ",
    kind: "301",
    prefectureName: "大阪府",
    cityName: "大阪市北区",
    streetNumber: "梅田2丁目2番3号",
    prefectureCode: "27",
    cityCode: "127",
    postCode: "5300001",
    updateDate: "2019-08-01",
  }),
  rec({
    corporateNumber: "2015006789012",
    name: "テスト株式会社",
    furigana: "テスト",
    kind: "301",
    prefectureName: "東京都",
    cityName: "千代田区",
    streetNumber: "神田1丁目1番1号",
    prefectureCode: "13",
    cityCode: "101",
    postCode: "1010001",
    updateDate: "2017-05-15",
  }),
  rec({
    corporateNumber: "1016007890123",
    name: "株式会社テストシステム",
    furigana: "テストシステム",
    kind: "301",
    prefectureName: "東京都",
    cityName: "港区",
    streetNumber: "芝浦3丁目3番3号",
    prefectureCode: "13",
    cityCode: "103",
    postCode: "1080023",
    updateDate: "2018-11-20",
  }),
  rec({
    corporateNumber: "8017008901234",
    name: "テスト工業株式会社",
    furigana: "テストコウギョウ",
    kind: "301",
    prefectureName: "愛知県",
    cityName: "名古屋市中村区",
    streetNumber: "名駅4丁目4番4号",
    prefectureCode: "23",
    cityCode: "105",
    postCode: "4500002",
    updateDate: "2014-03-10",
  }),
  // 商号変更履歴あり（history=1で2レコード）
  rec({
    corporateNumber: "7018009012345",
    name: "株式会社オールドライト",
    furigana: "オールドライト",
    kind: "301",
    prefectureName: "福岡県",
    cityName: "福岡市博多区",
    streetNumber: "博多駅前5丁目5番5号",
    prefectureCode: "40",
    cityCode: "132",
    postCode: "8120011",
    process: "01",
    updateDate: "2018-10-05",
    latest: "0",
  }),
  rec({
    corporateNumber: "7018009012345",
    name: "株式会社ニューホライズン",
    furigana: "ニューホライズン",
    kind: "301",
    prefectureName: "福岡県",
    cityName: "福岡市博多区",
    streetNumber: "博多駅前5丁目5番5号",
    prefectureCode: "40",
    cityCode: "132",
    postCode: "8120011",
    process: "11",
    changeDate: "2023-04-01",
    changeCause: "商号変更",
    updateDate: "2023-04-03",
    latest: "1",
  }),
] as const;

function quote(v: string): string {
  return `"${v.replaceAll('"', '""')}"`;
}

/** リソース定義書の形式でCSVを描画する（1行目=ヘッダ部、BOM付きUTF-8相当） */
function renderCsv(records: HbRecord[]): string {
  const header = [FIXTURE_LAST_UPDATE, String(records.length), "1", "1"].map(quote).join(",");
  const lines = records.map((r, i) => {
    const withSeq: HbRecord = { ...r, sequenceNumber: String(i + 1) };
    return (Object.keys(withSeq) as (keyof HbRecord)[]).map((k) => quote(withSeq[k])).join(",");
  });
  return `\uFEFF${[header, ...lines].join("\r\n")}\r\n`;
}

function matchByName(record: HbRecord, foldedQuery: string, mode: string): boolean {
  const foldedName = foldText(record.name);
  return mode === "1" ? foldedName.startsWith(foldedQuery) : foldedName.includes(foldedQuery);
}

/** fetch互換のフィクスチャ実装。/4/num と /4/name の主要パラメータ挙動を模す */
export const fixtureFetch: typeof fetch = async (input) => {
  const urlStr =
    typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const url = new URL(urlStr);
  const params = url.searchParams;

  let hits: HbRecord[] = [];
  if (url.pathname.endsWith("/num")) {
    const numbers = (params.get("number") ?? "").split(",");
    const history = params.get("history") === "1";
    hits = FIXTURE_RECORDS.filter(
      (r) => numbers.includes(r.corporateNumber) && (history || r.latest === "1"),
    );
  } else if (url.pathname.endsWith("/name")) {
    const foldedQuery = foldText(params.get("name") ?? "");
    const mode = params.get("mode") ?? "1";
    const includeClosed = (params.get("close") ?? "1") === "1";
    const address = params.get("address");
    hits = FIXTURE_RECORDS.filter((r) => {
      if (r.latest !== "1" || r.hihyoji === "1") return false;
      if (!matchByName(r, foldedQuery, mode)) return false;
      if (!includeClosed && r.closeDate !== "") return false;
      if (address) {
        const code = `${r.prefectureCode}${r.cityCode}`;
        if (!code.startsWith(address)) return false;
      }
      return true;
    });
    // 実APIのソート順: 名称昇順→法人番号昇順
    hits = [...hits].sort((a, b) =>
      a.name === b.name
        ? a.corporateNumber.localeCompare(b.corporateNumber)
        : a.name < b.name
          ? -1
          : 1,
    );
  } else {
    return new Response("404 not found", { status: 404 });
  }

  return new Response(renderCsv(hits), {
    status: 200,
    headers: { "Content-Type": "text/csv" },
  });
};
