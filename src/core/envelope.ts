// 共通レスポンスエンベロープ（REQ-007・D-017・02_architecture.md §5）

// PAYMENT_REQUIRED（402）は課金開始時（M4）の超過上位案内用に整備した基本形（T-302・D-061）。
// 現行の超過応答は RATE_LIMITED（429）のまま＝有償ティア未発行のため未配線。課金開始時に
// 月間含有枠の超過を daily_usage 集計で検出し、本コードで上位ティア案内を返す。
export type ErrorCode =
  | "INVALID_ARGUMENT"
  | "UNAUTHORIZED"
  | "PAYMENT_REQUIRED"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "UPSTREAM_UNAVAILABLE"
  | "UPSTREAM_RATE_LIMITED"
  | "INTERNAL";

export const ERROR_STATUS: Record<ErrorCode, 400 | 401 | 402 | 404 | 429 | 500 | 503> = {
  INVALID_ARGUMENT: 400,
  UNAUTHORIZED: 401,
  PAYMENT_REQUIRED: 402,
  NOT_FOUND: 404,
  RATE_LIMITED: 429,
  UPSTREAM_UNAVAILABLE: 503,
  UPSTREAM_RATE_LIMITED: 503,
  INTERNAL: 500,
};

export interface CacheMeta {
  hit: boolean;
  stored_at?: string;
  stale?: boolean;
}

export interface SourceRef {
  name: string;
  url: string;
  /** 上流（データ源）から実際に取得した日時。キャッシュ応答でも取得時点を保持する（鮮度メタ） */
  retrieved_at: string;
  cache?: CacheMeta;
}

export interface OkEnvelope<T> {
  ok: true;
  result: T;
  sources: SourceRef[];
  /** 規約所定の表示文言（設計拘束3）を自動付与 */
  notices: string[];
}

export interface ErrEnvelope {
  ok: false;
  error: { code: ErrorCode; message: string; retryable: boolean };
  sources: SourceRef[];
}

export type Envelope<T> = OkEnvelope<T> | ErrEnvelope;

export function ok<T>(result: T, sources: SourceRef[], notices: string[]): OkEnvelope<T> {
  return { ok: true, result, sources, notices };
}

export function err(
  code: ErrorCode,
  message: string,
  retryable: boolean,
  sources: SourceRef[] = [],
): ErrEnvelope {
  return { ok: false, error: { code, message, retryable }, sources };
}

/** ツール実装が投げる業務エラー。アダプタ（REST/MCP）がエンベロープへ変換する */
export class ToolError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  /** 上流が返した Retry-After（秒）。バックオフのクールダウン幅に使う（任意・UPSTREAM_RATE_LIMITED向け） */
  readonly retryAfterSeconds?: number;
  constructor(code: ErrorCode, message: string, retryable = false, retryAfterSeconds?: number) {
    super(message);
    this.name = "ToolError";
    this.code = code;
    this.retryable = retryable;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function toErrEnvelope(e: unknown): ErrEnvelope {
  if (e instanceof ToolError) return err(e.code, e.message, e.retryable);
  const message = e instanceof Error ? e.message : String(e);
  return err("INTERNAL", message, false);
}
