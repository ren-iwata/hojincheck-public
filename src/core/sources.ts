// データ源レジストリ（名称・URL・規約所定の表示文言）。仕様の正=プロジェクトのデータ源仕様。

export interface DataSource {
  name: string;
  url: string;
  /** 規約所定の表示文言（設計拘束3）。エンベロープの notices に自動付与する */
  notice: string;
}

export const SOURCES = {
  houjin_bangou: {
    name: "国税庁法人番号システムWeb-API",
    url: "https://www.houjin-bangou.nta.go.jp/webapi/",
    notice:
      "このサービスは、国税庁法人番号システムWeb-API機能を利用して取得した情報をもとに作成していますが、サービスの内容は国税庁によって保証されたものではありません。",
  },
  invoice_kohyo: {
    name: "国税庁適格請求書発行事業者公表システムWeb-API",
    url: "https://www.invoice-kohyo.nta.go.jp/web-api/index.html",
    notice:
      "このサービスは、適格請求書発行事業者公表システムWeb-API機能を利用して取得した情報をもとに作成していますが、サービスの内容は国税庁によって保証されたものではありません。",
  },
  gbizinfo: {
    name: "Gビズインフォ REST API v2",
    url: "https://info.gbiz.go.jp/",
    notice: "出典：「Gビズインフォ」（経済産業省）（https://info.gbiz.go.jp/）を加工して作成。",
  },
  abr: {
    name: "アドレス・ベース・レジストリ（町字マスター）",
    url: "https://catalog.registries.digital.go.jp/",
    notice: "出典：アドレス・ベース・レジストリ（デジタル庁）を加工して作成。",
  },
  jp_zip: {
    name: "日本郵便 郵便番号データ",
    url: "https://www.post.japanpost.jp/zipcode/download.html",
    notice: "郵便番号データは日本郵便株式会社の公表データをもとに作成。",
  },
  cao_holidays: {
    name: "内閣府「国民の祝日」CSV",
    url: "https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html",
    notice:
      "出典：「国民の祝日」CSV（内閣府）（https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html）を加工して作成。",
  },
} as const satisfies Record<string, DataSource>;

export type SourceId = keyof typeof SOURCES;

// 源別TTL秒（D-014・02_architecture.md §6）
export const TTL_SECONDS = {
  "hb:num": 6 * 3600,
  "hb:name": 24 * 3600,
  inv: 24 * 3600, // 物理TTL。鮮度境界は公表日キー（invoicePublicationDate）で担保＝実質「翌6時JSTまで」（D-033）
  gb: 7 * 24 * 3600,
  jp_calendar: 24 * 3600,
  addr: 24 * 3600, // ローカルマスター駆動（月次同期）のため計算結果を1日保持
} as const;

/**
 * インボイス公表データの「公表日」（JST 6時更新の境界。D-014・D-033）。
 * キャッシュキーに含めることで毎朝6時JSTに自然失効させる（例: 6/12 05:59→"2026-06-11"、06:00→"2026-06-12"）。
 */
export function invoicePublicationDate(now: Date): string {
  // JST(+9h)へ変換した上で6時間戻す＝「直近の6時JST境界が属する日」
  const shifted = new Date(now.getTime() + 9 * 3600_000 - 6 * 3600_000);
  return shifted.toISOString().slice(0, 10);
}
