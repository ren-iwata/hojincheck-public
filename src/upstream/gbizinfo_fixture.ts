// gBizINFO V2のフィクスチャ上流（トークン未着期間のモック。D-025と同方式）
// /v2/hojin/{corporate_number} のJSONを返し、クライアントの経路をそのまま通す。
// 応答形状は実応答と突合済み（2026-07-14・T-211・D-050）:
//   トップレベル={id, errors, message, hojin-infos}／値なし項目=JSON null／
//   meta-data=「次元（source等）→項目名→値」のマップ＋key_field=レコードキー（法人番号）／
//   404={"id":null,"message":"404 - Not Found.","errors":[]}
// 収録は架空の法人のみ（法人番号フィクスチャと同一の架空番号で整合）。

/** meta-data実構造を組み立てる（項目ごとの出典・取得日から次元マップへ展開） */
function metaData(
  corporateNumber: string,
  fields: Record<string, { source: string; updated: string }>,
): Record<string, unknown> {
  const source: Record<string, string> = {};
  const dataQuality: Record<string, string> = {};
  const importFrequency: Record<string, string> = {};
  const lastAcquisition: Record<string, string> = {};
  const lastUpdate: Record<string, string> = {};
  for (const [field, f] of Object.entries(fields)) {
    source[field] = f.source;
    dataQuality[field] = "政府連携データ";
    importFrequency[field] = "日次";
    lastAcquisition[field] = `${f.updated}T00:00:00+09:00`;
    lastUpdate[field] = `${f.updated}T12:00:00+09:00`;
  }
  return {
    key_field: corporateNumber,
    data_quality: dataQuality,
    source,
    import_frequency: importFrequency,
    last_acquisition_date: lastAcquisition,
    last_update_date: lastUpdate,
  };
}

/** 架空の法人プロファイル（実在の法人とは無関係） */
const FIXTURE_PROFILES: Record<string, Record<string, unknown>> = {
  // フルプロファイル
  "4010001234567": {
    corporate_number: "4010001234567",
    name: "ホウジンチェック株式会社",
    kana: "ほうじんちぇっく",
    name_en: "HojinCheck Inc.",
    postal_code: "1000001",
    location: "東京都千代田区丸の内1丁目1番1号",
    process: "01",
    aggregated_year: "0",
    status: "-",
    close_date: null,
    close_cause: null,
    kind: "301",
    representative_name: "検証 一郎",
    capital_stock: 10000000,
    employee_number: 42,
    company_size_male: null,
    company_size_female: null,
    business_summary: "法人情報の検証サービスの開発・提供",
    company_url: "https://example.com/hojincheck",
    founding_year: 2015,
    industry: ["G"],
    date_of_establishment: "2015-10-05",
    business_items: ["3921", "3999"],
    qualification_grade: null,
    update_date: "2026-06-30T00:00:00+09:00",
    "meta-data": metaData("4010001234567", {
      name: { source: "法人番号公表サイト", updated: "2026-06-28" },
      location: { source: "法人番号公表サイト", updated: "2026-06-28" },
      capital_stock: { source: "EDINET", updated: "2026-05-10" },
      employee_number: { source: "EDINET", updated: "2026-05-10" },
    }),
  },
  // 部分データ（値なし項目=JSON nullの実挙動を再現。資本金・従業員数等が未提供）
  "1016007890123": {
    corporate_number: "1016007890123",
    name: "株式会社テストシステム",
    kana: null,
    name_en: null,
    postal_code: "1080023",
    location: "東京都港区芝浦3丁目3番3号",
    process: "01",
    aggregated_year: "0",
    status: "-",
    close_date: null,
    close_cause: null,
    kind: "301",
    representative_name: null,
    capital_stock: null,
    employee_number: null,
    company_size_male: null,
    company_size_female: null,
    business_summary: null,
    company_url: null,
    founding_year: null,
    industry: null,
    date_of_establishment: null,
    business_items: null,
    qualification_grade: null,
    update_date: "2026-06-30T00:00:00+09:00",
    "meta-data": metaData("1016007890123", {
      name: { source: "法人番号公表サイト", updated: "2026-06-28" },
      location: { source: "法人番号公表サイト", updated: "2026-06-28" },
    }),
  },
};

/** fetch互換のフィクスチャ実装。/v2/hojin/{corporate_number} を模す（該当なし=404・実応答形式） */
export const gbizFixtureFetch: typeof fetch = async (input) => {
  const urlStr =
    typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const url = new URL(urlStr);
  const m = url.pathname.match(/\/v2\/hojin\/(\d{13})$/);
  const notFound = () =>
    new Response(JSON.stringify({ id: null, message: "404 - Not Found.", errors: [] }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  if (!m) return notFound();
  const num = m[1] as string;
  const profile = FIXTURE_PROFILES[num];
  if (!profile) return notFound();
  return new Response(
    JSON.stringify({ id: num, errors: null, message: "200 - OK.", "hojin-infos": [profile] }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
};
