// 国税庁 適格請求書発行事業者公表システムWeb-API クライアント（仕様の正=プロジェクトのデータ源仕様 §2）
// JSON対応あり（type=21）のためJSONで受ける。フィールド名は公式リソース定義書準拠の想定——実応答との突合はトークン後検証（09末尾）。
import { parseRetryAfter } from "../core/backoff";
import { ToolError } from "../core/envelope";

const BASE_URL = "https://web-api.invoice-kohyo.nta.go.jp/1";

/** 公表レコード（リソース定義書の項目のうち本件で使用する範囲。値なしはnull） */
export interface InvRecord {
  sequenceNumber: string | null;
  /** 登録番号（T+13桁） */
  registratedNumber: string;
  /** 01新規/02公表内容変更/03登録の失効/04登録の取消 */
  process: string;
  correct: string | null;
  /** 人格区分（1=個人など。区分値の実仕様はトークン後検証） */
  kind: string | null;
  latest: string | null;
  registrationDate: string | null;
  updateDate: string | null;
  /** 取消年月日（process=04系） */
  disposalDate: string | null;
  /** 失効年月日（process=03系） */
  expireDate: string | null;
  /** 氏名又は名称 */
  name: string | null;
  kana: string | null;
  /** 屋号（個人事業主・公表申出時のみ） */
  tradeName: string | null;
  /** 本店又は主たる事務所の所在地（個人は公表申出時のみ） */
  address: string | null;
  addressPrefectureCode: string | null;
  addressCityCode: string | null;
}

export interface InvResponse {
  lastUpdateDate: string | null;
  count: number;
  divideNumber: number;
  divideSize: number;
  records: InvRecord[];
}

export const INV_PROCESS_LABELS: Record<string, string> = {
  "01": "新規",
  "02": "公表内容の変更",
  "03": "登録の失効",
  "04": "登録の取消",
};

/** 人格区分（区分値はリソース定義書想定。実仕様の突合=トークン後検証） */
export const INV_KIND_LABELS: Record<string, string> = {
  "1": "個人",
  "2": "法人",
  "3": "人格のない社団等",
};

/** 個人事業主レコードか（設計拘束1: キャッシュ不保存・応答返却限定の判定に使う） */
export function isIndividual(record: InvRecord): boolean {
  return record.kind === "1";
}

function s(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function toRecord(raw: Record<string, unknown>): InvRecord {
  return {
    sequenceNumber: s(raw.sequenceNumber),
    registratedNumber: s(raw.registratedNumber) ?? "",
    process: s(raw.process) ?? "",
    correct: s(raw.correct),
    kind: s(raw.kind),
    latest: s(raw.latest),
    registrationDate: s(raw.registrationDate),
    updateDate: s(raw.updateDate),
    disposalDate: s(raw.disposalDate),
    expireDate: s(raw.expireDate),
    name: s(raw.name),
    kana: s(raw.kana),
    tradeName: s(raw.tradeName),
    address: s(raw.address),
    addressPrefectureCode: s(raw.addressPrefectureCode),
    addressCityCode: s(raw.addressCityCode),
  };
}

/** 応答JSON全体をパースする（announcement配列＝公表情報） */
export function parseInvJson(raw: unknown): InvResponse {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const list = Array.isArray(obj.announcement) ? obj.announcement : [];
  return {
    lastUpdateDate: s(obj.lastUpdateDate),
    count: Number(obj.count ?? list.length),
    divideNumber: Number(obj.divide_number ?? 1),
    divideSize: Number(obj.divide_size ?? 1),
    records: list.map((r) => toRecord((r ?? {}) as Record<string, unknown>)),
  };
}

export class InvoiceKohyoClient {
  constructor(
    private readonly appId: string,
    private readonly fetchFn: typeof fetch = (input, init) => fetch(input, init),
    private readonly baseUrl: string = BASE_URL,
  ) {}

  /** 登録番号指定（/1/num）。最大10件・history=trueで公表履歴を含む */
  async findByNumber(numbers: string[], history: boolean): Promise<InvResponse> {
    if (numbers.length === 0 || numbers.length > 10) {
      throw new ToolError("INVALID_ARGUMENT", "登録番号は1〜10件で指定してください");
    }
    return this.request("/num", { number: numbers.join(","), history: history ? "1" : "0" });
  }

  /** 登録番号＋日付指定（/1/valid）。基準日時点の公表情報 */
  async findValidAt(number: string, day: string): Promise<InvResponse> {
    return this.request("/valid", { number, day });
  }

  private async request(path: string, params: Record<string, string>): Promise<InvResponse> {
    const url = new URL(`${this.baseUrl}${path}`);
    url.searchParams.set("id", this.appId);
    url.searchParams.set("type", "21"); // JSON
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

    let res: Response;
    try {
      res = await this.fetchFn(url.toString());
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      throw new ToolError(
        "UPSTREAM_UNAVAILABLE",
        `インボイスAPI: 接続に失敗しました（${message}）`,
        true,
      );
    }
    if (!res.ok) {
      throw await this.mapError(res);
    }
    let raw: unknown;
    try {
      raw = await res.json();
    } catch {
      throw new ToolError("UPSTREAM_UNAVAILABLE", "インボイスAPI: 応答がJSONではありません", false);
    }
    return parseInvJson(raw);
  }

  private async mapError(res: Response): Promise<ToolError> {
    const excerpt = (await res.text().catch(() => "")).slice(0, 200);
    switch (res.status) {
      case 400:
        return new ToolError("INVALID_ARGUMENT", `インボイスAPI: リクエスト不正（${excerpt}）`);
      case 403:
        return new ToolError(
          "UPSTREAM_UNAVAILABLE",
          "インボイスAPI: アクセスが拒否されました（アプリケーションID無効の可能性）",
          false,
        );
      case 404:
        return new ToolError(
          "UPSTREAM_UNAVAILABLE",
          "インボイスAPI: エンドポイントが見つかりません",
          false,
        );
      case 429:
        return new ToolError(
          "UPSTREAM_RATE_LIMITED",
          "インボイスAPI: 利用制限中です",
          true,
          parseRetryAfter(res.headers.get("Retry-After"), new Date()),
        );
      default:
        return new ToolError(
          "UPSTREAM_UNAVAILABLE",
          `インボイスAPI: 上流エラー（HTTP ${res.status}）`,
          res.status >= 500,
        );
    }
  }
}
