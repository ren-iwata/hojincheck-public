import type { RateLimiterDO } from "./auth/rate-limiter";

export interface Env {
  ENVIRONMENT?: string;
  CACHE: KVNamespace;
  DB: D1Database;
  RATE_LIMITER: DurableObjectNamespace<RateLimiterDO>;
  /** マスターデータ格納R2（ABR町字・郵便番号。sync:address の生成物を配置） */
  MASTERS?: R2Bucket;
  /** 住所マスターの供給源の明示指定（"fixture"|"r2"。未指定は環境で自動: dev=fixture/prod=r2） */
  ADDRESS_MASTER_SOURCE?: string;
  /** 法人番号Web-APIのアプリケーションID（Workers Secrets。未設定時はdev=モック/prod=503。D-025） */
  HOJIN_BANGOU_APP_ID?: string;
  /** インボイス公表Web-APIのアプリケーションID（Workers Secrets。切替はD-025と同様） */
  INVOICE_KOHYO_APP_ID?: string;
  /** gBizINFOのAPIトークン（Workers Secrets。切替はD-025と同様） */
  GBIZINFO_API_TOKEN?: string;
  /**
   * 無料キー自己申込フローの公開可否（"true"|"1" でのみ有効化）。**既定OFF**＝法務文書（T-208）の
   * CEO確定まで本番の自己申込を無効化する切替（利用規約なしでの公開受付を防ぐ。T-206）。
   */
  SIGNUP_ENABLED?: string;
  /**
   * 問い合わせ窓口メール（公開ページ・docs・llms.txt に表示）。本番は vars で注入。
   * 未設定時はソース既定の自ドメイン汎用アドレスへフォールバック（個人アドレスをソースに埋めない）。
   */
  SIGNUP_CONTACT_EMAIL?: string;
}

export type Environment = "development" | "production";

// 不正値・未設定は development に倒す（安全側既定。D-021）
export function resolveEnvironment(env: Env): Environment {
  return env.ENVIRONMENT === "production" ? "production" : "development";
}
