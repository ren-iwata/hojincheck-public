// gBizINFO REST API V2 クライアント（仕様の正=プロジェクトのデータ源仕様 §3）
// 認証はX-hojinInfo-api-tokenヘッダ。metadata_flg=trueで項目別メタ（出典元・最終取得日等）を取得し
// REQ-007（出典・鮮度メタ）へ透過する。フィールド名は実応答＋公式OpenAPI定義と突合済み（2026-07-14・T-211・D-050）。
// 実応答のmeta-dataは「次元（source等）→項目名→値」のマップ（＋key_field=レコードキー文字列）。
// 本クライアントは「項目名→次元」へピボットして透過する（02 §5の項目別メタ）。
import { parseRetryAfter } from "../core/backoff";
import { ToolError } from "../core/envelope";

const BASE_URL = "https://api.info.gbiz.go.jp/hojin";

/** 項目別メタデータ（source=出典元・last_acquisition_date=最終取得日 等） */
export interface GbFieldMeta {
  source: string | null;
  last_acquisition_date: string | null;
  last_update_date: string | null;
  import_frequency: string | null;
  data_quality: string | null;
}

/** 基本情報（V2 /v2/hojin/{corporate_number} のうち本件で返す範囲。"Null"はnullへ正規化） */
export interface GbHojinInfo {
  corporate_number: string;
  name: string | null;
  name_en: string | null;
  kana: string | null;
  postal_code: string | null;
  location: string | null;
  status: string | null;
  representative_name: string | null;
  capital_stock: number | null;
  employee_number: number | null;
  business_items: string[] | null;
  business_summary: string | null;
  company_url: string | null;
  date_of_establishment: string | null;
  founding_year: number | null;
  update_date: string | null;
  /** 項目別メタ（metadata_flg=true。項目名→メタ） */
  metadata: Record<string, GbFieldMeta> | null;
}

/** 値なし項目はJSON null（実応答2026-07-14）。文字列"Null"（v2変更点一覧の記載）も防御的にnullへ正規化 */
function s(v: unknown): string | null {
  if (typeof v !== "string" || v === "" || v === "Null") return null;
  return v;
}

function n(v: unknown): number | null {
  if (typeof v === "number") return v;
  const str = s(v);
  if (str === null) return null;
  const num = Number(str);
  return Number.isFinite(num) ? num : null;
}

const META_DIMENSIONS = [
  "source",
  "last_acquisition_date",
  "last_update_date",
  "import_frequency",
  "data_quality",
] as const;

/** meta-data実構造「次元→項目名→値」を「項目名→GbFieldMeta」へピボットする（key_fieldはレコードキー文字列につき非透過） */
function toMeta(raw: unknown): Record<string, GbFieldMeta> | null {
  if (raw === null || typeof raw !== "object") return null;
  const md = raw as Record<string, unknown>;
  const out: Record<string, GbFieldMeta> = {};
  for (const dim of META_DIMENSIONS) {
    const map = md[dim];
    if (map === null || typeof map !== "object") continue;
    for (const [field, value] of Object.entries(map as Record<string, unknown>)) {
      const cur = out[field] ?? {
        source: null,
        last_acquisition_date: null,
        last_update_date: null,
        import_frequency: null,
        data_quality: null,
      };
      cur[dim] = s(value);
      out[field] = cur;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function toHojinInfo(raw: Record<string, unknown>): GbHojinInfo {
  return {
    corporate_number: s(raw.corporate_number) ?? "",
    name: s(raw.name),
    name_en: s(raw.name_en),
    kana: s(raw.kana),
    postal_code: s(raw.postal_code),
    location: s(raw.location),
    status: s(raw.status),
    representative_name: s(raw.representative_name),
    capital_stock: n(raw.capital_stock),
    employee_number: n(raw.employee_number),
    business_items: Array.isArray(raw.business_items)
      ? raw.business_items.map((x) => String(x))
      : null,
    business_summary: s(raw.business_summary),
    company_url: s(raw.company_url),
    date_of_establishment: s(raw.date_of_establishment),
    founding_year: n(raw.founding_year),
    update_date: s(raw.update_date),
    metadata: toMeta(raw["meta-data"]),
  };
}

export class GBizInfoClient {
  constructor(
    private readonly token: string,
    private readonly fetchFn: typeof fetch = (input, init) => fetch(input, init),
    private readonly baseUrl: string = BASE_URL,
  ) {}

  /** 基本情報（/v2/hojin/{corporate_number}）。該当なしはnull（エラーにしない） */
  async findByNumber(corporateNumber: string): Promise<GbHojinInfo | null> {
    const url = new URL(`${this.baseUrl}/v2/hojin/${corporateNumber}`);
    url.searchParams.set("metadata_flg", "true");

    let res: Response;
    try {
      res = await this.fetchFn(url.toString(), {
        headers: { "X-hojinInfo-api-token": this.token },
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      throw new ToolError(
        "UPSTREAM_UNAVAILABLE",
        `gBizINFO: 接続に失敗しました（${message}）`,
        true,
      );
    }
    if (res.status === 404) return null; // 該当なし
    if (!res.ok) {
      throw await this.mapError(res);
    }
    let raw: unknown;
    try {
      raw = await res.json();
    } catch {
      throw new ToolError("UPSTREAM_UNAVAILABLE", "gBizINFO: 応答がJSONではありません", false);
    }
    const infos = (raw as Record<string, unknown>)["hojin-infos"];
    if (!Array.isArray(infos) || infos.length === 0) return null;
    return toHojinInfo((infos[0] ?? {}) as Record<string, unknown>);
  }

  private async mapError(res: Response): Promise<ToolError> {
    const excerpt = (await res.text().catch(() => "")).slice(0, 200);
    switch (res.status) {
      case 400:
        return new ToolError("INVALID_ARGUMENT", `gBizINFO: リクエスト不正（${excerpt}）`);
      case 401:
      case 403:
        return new ToolError(
          "UPSTREAM_UNAVAILABLE",
          "gBizINFO: アクセスが拒否されました（APIトークン無効の可能性）",
          false,
        );
      case 429:
        return new ToolError(
          "UPSTREAM_RATE_LIMITED",
          "gBizINFO: 利用制限中です",
          true,
          parseRetryAfter(res.headers.get("Retry-After"), new Date()),
        );
      default:
        return new ToolError(
          "UPSTREAM_UNAVAILABLE",
          `gBizINFO: 上流エラー（HTTP ${res.status}）`,
          res.status >= 500,
        );
    }
  }
}
