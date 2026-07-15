// 上流クライアントの生成（D-025）: アプリケーションID/トークン設定済み=実接続／
// 未設定かつdevelopment=フィクスチャ上流（モック）／未設定かつproduction=UPSTREAM_UNAVAILABLE
import { ToolError } from "../core/envelope";
import { type Env, resolveEnvironment } from "../env";
import { GBizInfoClient } from "./gbizinfo";
import { gbizFixtureFetch } from "./gbizinfo_fixture";
import { HoujinBangouClient } from "./houjin_bangou";
import { fixtureFetch } from "./houjin_bangou_fixture";
import { InvoiceKohyoClient } from "./invoice_kohyo";
import { invoiceFixtureFetch } from "./invoice_kohyo_fixture";

export interface HoujinBangouSource {
  client: HoujinBangouClient;
  /** trueならフィクスチャ応答（notices・resultで明示する） */
  mock: boolean;
}

export const MOCK_NOTICE =
  "開発環境のモックデータによる応答です（政府API未接続・架空の法人情報）。";

function assertNotProduction(env: Env, what: string): void {
  if (resolveEnvironment(env) === "production") {
    throw new ToolError("UPSTREAM_UNAVAILABLE", `${what}が未設定です（トークン投入待ち）`, false);
  }
}

export function createHoujinBangouSource(env: Env): HoujinBangouSource {
  if (env.HOJIN_BANGOU_APP_ID) {
    return { client: new HoujinBangouClient(env.HOJIN_BANGOU_APP_ID), mock: false };
  }
  assertNotProduction(env, "法人番号Web-APIのアプリケーションID");
  return { client: new HoujinBangouClient("0000000000000", fixtureFetch), mock: true };
}

export interface InvoiceKohyoSource {
  client: InvoiceKohyoClient;
  mock: boolean;
}

export function createInvoiceKohyoSource(env: Env): InvoiceKohyoSource {
  if (env.INVOICE_KOHYO_APP_ID) {
    return { client: new InvoiceKohyoClient(env.INVOICE_KOHYO_APP_ID), mock: false };
  }
  assertNotProduction(env, "インボイス公表Web-APIのアプリケーションID");
  return { client: new InvoiceKohyoClient("0000000000000", invoiceFixtureFetch), mock: true };
}

export interface GBizInfoSource {
  client: GBizInfoClient;
  mock: boolean;
}

export function createGBizInfoSource(env: Env): GBizInfoSource {
  if (env.GBIZINFO_API_TOKEN) {
    return { client: new GBizInfoClient(env.GBIZINFO_API_TOKEN), mock: false };
  }
  assertNotProduction(env, "gBizINFOのAPIトークン");
  return { client: new GBizInfoClient("fixture-token", gbizFixtureFetch), mock: true };
}
