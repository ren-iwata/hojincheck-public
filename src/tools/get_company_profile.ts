// get_company_profile — 法人番号 → gBizINFO属性＋出典・鮮度メタ（REQ-005）
// V2の項目別メタ（source/last_acquisition_date等）をresultへ透過し（02 §5）、
// gBizINFO規約（政府標準利用規約2.0準拠）の出典表示文字列（利用日付き）を応答に含める。
import { z } from "zod";
import { isValidCorporateNumber, normalizeCorporateNumber } from "../core/corporate_number";
import { ok, type SourceRef, ToolError } from "../core/envelope";
import { SOURCES, TTL_SECONDS } from "../core/sources";
import { defineTool } from "../core/tool";
import { createGBizInfoSource, MOCK_NOTICE } from "../upstream/factory";
import type { GbFieldMeta, GbHojinInfo } from "../upstream/gbizinfo";

const inputShape = {
  corporate_number: z
    .string()
    .min(1)
    .max(30)
    .describe("法人番号13桁（全角・ハイフン・空白は吸収。チェックディジット検証あり）"),
};

type GbProfile = Omit<GbHojinInfo, "metadata">;

interface CompanyProfileResult {
  corporate_number: string;
  /** gBizINFOに掲載があるか。なし=found:false（エラーにしない） */
  found: boolean;
  profile: GbProfile | null;
  /** 項目別の出典・鮮度メタ（V2 metadata_flg=trueの透過。REQ-007） */
  metadata: Record<string, GbFieldMeta> | null;
  /** gBizINFO規約に基づく出典表示（利用日付き） */
  attribution: string;
  /** フィクスチャ応答（開発モード）のときのみtrue */
  mock?: boolean;
}

/** 規約例示の形式: 出典：「Gビズインフォ」（経済産業省）（URL)（○年○月○日に利用） */
export function gbizAttribution(retrievedAt: string): string {
  const jst = new Date(Date.parse(retrievedAt) + 9 * 3600_000);
  const dateText = `${jst.getUTCFullYear()}年${jst.getUTCMonth() + 1}月${jst.getUTCDate()}日`;
  return `出典：「Gビズインフォ」（経済産業省）（https://info.gbiz.go.jp/）（${dateText}に利用）を加工して作成。`;
}

export const getCompanyProfileTool = defineTool({
  name: "get_company_profile",
  title: "法人プロファイル取得（gBizINFO）",
  description:
    "法人番号（13桁・チェックディジット検証つき）からgBizINFOの法人プロファイル（所在地・代表者・資本金・従業員数等）を、項目別の出典・最終取得日メタとあわせて返します。データ源: Gビズインフォ REST API v2（経済産業省）。",
  inputShape,
  handler: async (input, ctx) => {
    const num = normalizeCorporateNumber(input.corporate_number);
    if (!/^\d{13}$/.test(num)) {
      throw new ToolError(
        "INVALID_ARGUMENT",
        `法人番号は13桁の数字で指定してください: ${input.corporate_number}`,
      );
    }
    if (!isValidCorporateNumber(num)) {
      throw new ToolError(
        "INVALID_ARGUMENT",
        `法人番号のチェックディジットが不正です（入力誤りの可能性）: ${num}`,
      );
    }

    const source = createGBizInfoSource(ctx.env);
    const {
      value: info,
      retrieved_at,
      cache,
    } = await ctx.cache.getOrFetch({
      key: `gb:${num}`,
      ttlSeconds: TTL_SECONDS.gb,
      now: ctx.now,
      backoff: { source: "gbizinfo" },
      fetcher: () => source.client.findByNumber(num),
    });

    let profile: GbProfile | null = null;
    let metadata: Record<string, GbFieldMeta> | null = null;
    if (info) {
      const { metadata: meta, ...rest } = info;
      profile = rest;
      metadata = meta;
    }
    const result: CompanyProfileResult = {
      corporate_number: num,
      found: info !== null,
      profile,
      metadata,
      attribution: gbizAttribution(retrieved_at),
      ...(source.mock ? { mock: true } : {}),
    };

    const sourceRef: SourceRef = {
      name: SOURCES.gbizinfo.name,
      url: SOURCES.gbizinfo.url,
      retrieved_at,
      cache,
    };
    const notices = [SOURCES.gbizinfo.notice, ...(source.mock ? [MOCK_NOTICE] : [])];
    return ok(result, [sourceRef], notices);
  },
});
