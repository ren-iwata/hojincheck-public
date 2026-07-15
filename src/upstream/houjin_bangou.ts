// 国税庁 法人番号システムWeb-API クライアント（仕様の正=プロジェクトのデータ源仕様 §1）
// 応答はJSON非提供のため type=02（CSV/Unicode）を要求し自前でパースする。
// 実応答のCSV引用符・エラー本文形式は公式リソース定義書準拠の想定——実挙動はトークン後検証（09末尾）。
import { parseRetryAfter } from "../core/backoff";
import { ToolError } from "../core/envelope";

const BASE_URL = "https://api.houjin-bangou.nta.go.jp/4";

/** CSVレコードの列定義（Ver.4 リソース定義書 項番順・30列） */
const CSV_COLUMNS = [
  "sequenceNumber",
  "corporateNumber",
  "process",
  "correct",
  "updateDate",
  "changeDate",
  "name",
  "nameImageId",
  "kind",
  "prefectureName",
  "cityName",
  "streetNumber",
  "addressImageId",
  "prefectureCode",
  "cityCode",
  "postCode",
  "addressOutside",
  "addressOutsideImageId",
  "closeDate",
  "closeCause",
  "successorCorporateNumber",
  "changeCause",
  "assignmentDate",
  "latest",
  "enName",
  "enPrefectureName",
  "enCityName",
  "enAddressOutside",
  "furigana",
  "hihyoji",
] as const;

export type HbRecord = Record<(typeof CSV_COLUMNS)[number], string>;

export interface HbResponse {
  lastUpdateDate: string;
  count: number;
  divideNumber: number;
  divideSize: number;
  records: HbRecord[];
}

// コード→表示ラベル（リソース定義書の区分値）
export const KIND_LABELS: Record<string, string> = {
  "101": "国の機関",
  "201": "地方公共団体",
  "301": "株式会社",
  "302": "有限会社",
  "303": "合名会社",
  "304": "合資会社",
  "305": "合同会社",
  "399": "その他の設立登記法人",
  "401": "外国会社等",
  "499": "その他",
};

export const CLOSE_CAUSE_LABELS: Record<string, string> = {
  "01": "清算の結了等",
  "11": "合併による解散等",
  "21": "登記官による閉鎖",
  "31": "その他の清算の結了等",
};

export const PROCESS_LABELS: Record<string, string> = {
  "01": "新規",
  "11": "商号又は名称の変更",
  "12": "国内所在地の変更",
  "13": "国外所在地の変更",
  "21": "登記記録の閉鎖等",
  "22": "登記記録の復活等",
  "71": "吸収合併",
  "72": "吸収合併無効",
  "81": "商号の登記の抹消",
  "99": "削除",
};

/** 1行をCSVフィールドに分解する（ダブルクォート囲み・""エスケープ・非引用の両対応） */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

/** Web-API応答CSV全体をパースする（1行目=ヘッダ部: 最終更新年月日,総件数,分割番号,分割数） */
export function parseHbCsv(text: string): HbResponse {
  const body = text.replace(/^\uFEFF/, ""); // BOM除去
  const lines = body.split(/\r\n|\n/).filter((l) => l.length > 0);
  const header = lines[0];
  if (header === undefined) {
    throw new ToolError("UPSTREAM_UNAVAILABLE", "法人番号API: 応答が空です", true);
  }
  const meta = parseCsvLine(header);
  const response: HbResponse = {
    lastUpdateDate: meta[0] ?? "",
    count: Number(meta[1] ?? 0),
    divideNumber: Number(meta[2] ?? 1),
    divideSize: Number(meta[3] ?? 1),
    records: [],
  };
  for (const line of lines.slice(1)) {
    const fields = parseCsvLine(line);
    if (fields.length !== CSV_COLUMNS.length) {
      throw new ToolError(
        "UPSTREAM_UNAVAILABLE",
        `法人番号API: 予期しないCSV形式です（${fields.length}列。想定${CSV_COLUMNS.length}列）`,
        false,
      );
    }
    const record = {} as HbRecord;
    CSV_COLUMNS.forEach((col, i) => {
      record[col] = fields[i] as string;
    });
    response.records.push(record);
  }
  return response;
}

export interface NameSearchParams {
  /** 検索名称（呼び出し側で正規化済みの本体名を渡す） */
  name: string;
  /** 1=前方一致／2=部分一致（既定） */
  mode?: "1" | "2";
  /** 1=JIS1・2水準あいまい（既定）／2=完全一致／3=英語 */
  target?: "1" | "2" | "3";
  /** 都道府県コード2桁 or +市区町村コード3桁（計5桁） */
  address?: string;
  /** 閉鎖登記を含める（既定true=API既定close=1） */
  includeClosed?: boolean;
}

export class HoujinBangouClient {
  constructor(
    private readonly appId: string,
    private readonly fetchFn: typeof fetch = (input, init) => fetch(input, init),
    private readonly baseUrl: string = BASE_URL,
  ) {}

  /** 法人番号指定（/4/num）。最大10件・history=trueで変更履歴を含む */
  async findByNumber(numbers: string[], history: boolean): Promise<HbResponse> {
    if (numbers.length === 0 || numbers.length > 10) {
      throw new ToolError("INVALID_ARGUMENT", "法人番号は1〜10件で指定してください");
    }
    return this.request("/num", {
      number: numbers.join(","),
      history: history ? "1" : "0",
    });
  }

  /** 法人名検索（/4/name） */
  async searchByName(params: NameSearchParams): Promise<HbResponse> {
    const query: Record<string, string> = {
      name: params.name,
      mode: params.mode ?? "2",
      target: params.target ?? "1",
    };
    if (params.address) query.address = params.address;
    if (params.includeClosed === false) query.close = "0";
    return this.request("/name", query);
  }

  private async request(path: string, params: Record<string, string>): Promise<HbResponse> {
    const url = new URL(`${this.baseUrl}${path}`);
    url.searchParams.set("id", this.appId);
    url.searchParams.set("type", "02"); // CSV/Unicode（JSON非提供）
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

    let res: Response;
    try {
      res = await this.fetchFn(url.toString());
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      throw new ToolError(
        "UPSTREAM_UNAVAILABLE",
        `法人番号API: 接続に失敗しました（${message}）`,
        true,
      );
    }
    if (!res.ok) {
      throw await this.mapError(res);
    }
    return parseHbCsv(await res.text());
  }

  private async mapError(res: Response): Promise<ToolError> {
    const excerpt = (await res.text().catch(() => "")).slice(0, 200);
    switch (res.status) {
      case 400:
        return new ToolError("INVALID_ARGUMENT", `法人番号API: リクエスト不正（${excerpt}）`);
      case 403:
        return new ToolError(
          "UPSTREAM_UNAVAILABLE",
          "法人番号API: アクセスが拒否されました（アプリケーションID無効の可能性）",
          false,
        );
      case 404:
        return new ToolError(
          "UPSTREAM_UNAVAILABLE",
          "法人番号API: エンドポイントが見つかりません",
          false,
        );
      case 429:
        return new ToolError(
          "UPSTREAM_RATE_LIMITED",
          "法人番号API: 利用制限中です",
          true,
          parseRetryAfter(res.headers.get("Retry-After"), new Date()),
        );
      default:
        return new ToolError(
          "UPSTREAM_UNAVAILABLE",
          `法人番号API: 上流エラー（HTTP ${res.status}）`,
          res.status >= 500,
        );
    }
  }
}
