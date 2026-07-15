// verify_company — 法人番号 → 実在/商号/本店所在地/種別/閉鎖ステータス（REQ-002・D-028(仮)）
// 入力はチェックディジット検証（不正=INVALID_ARGUMENT）。0件は ok/exists:false で返す（エラーにしない）
import { z } from "zod";
import { isValidCorporateNumber, normalizeCorporateNumber } from "../core/corporate_number";
import { ok, type SourceRef, ToolError } from "../core/envelope";
import { SOURCES, TTL_SECONDS } from "../core/sources";
import { defineTool } from "../core/tool";
import { createHoujinBangouSource, MOCK_NOTICE } from "../upstream/factory";
import {
  type CompanyRecord,
  type HistoryEntry,
  toCompanyRecord,
  toHistoryEntry,
} from "./company_common";

const inputShape = {
  corporate_number: z
    .string()
    .min(1)
    .max(30)
    .describe("法人番号13桁（全角・ハイフン・空白は吸収）"),
  include_history: z
    .boolean()
    .optional()
    .default(false)
    .describe("商号変更等の履歴を含める（既定false）"),
};

interface VerifyResult {
  corporate_number: string;
  /** 法人番号システムに登録が存在するか */
  exists: boolean;
  company: CompanyRecord | null;
  history?: HistoryEntry[];
  /** フィクスチャ応答（開発モード）のときのみtrue */
  mock?: boolean;
}

export const verifyCompanyTool = defineTool({
  name: "verify_company",
  title: "法人番号の実在検証",
  description:
    "法人番号（13桁・チェックディジット検証つき）から実在・商号・本店所在地・法人種別・閉鎖ステータスを返します。include_history=trueで商号変更等の履歴も返します。データ源: 国税庁法人番号システムWeb-API。",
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

    const source = createHoujinBangouSource(ctx.env);
    const cacheKey = `hb:num:${num}:${input.include_history ? 1 : 0}`;
    const {
      value: upstream,
      retrieved_at,
      cache,
    } = await ctx.cache.getOrFetch({
      key: cacheKey,
      ttlSeconds: TTL_SECONDS["hb:num"],
      now: ctx.now,
      backoff: { source: "houjin_bangou" },
      fetcher: () => source.client.findByNumber([num], input.include_history),
    });

    const latest = upstream.records.find((r) => r.latest === "1") ?? upstream.records.at(-1);
    const result: VerifyResult = {
      corporate_number: num,
      exists: latest !== undefined,
      company: latest ? toCompanyRecord(latest) : null,
      ...(input.include_history
        ? {
            history: [...upstream.records]
              .sort((a, b) => a.updateDate.localeCompare(b.updateDate))
              .map(toHistoryEntry),
          }
        : {}),
      ...(source.mock ? { mock: true } : {}),
    };

    const sourceRef: SourceRef = {
      name: SOURCES.houjin_bangou.name,
      url: SOURCES.houjin_bangou.url,
      retrieved_at,
      cache,
    };
    const notices = [SOURCES.houjin_bangou.notice, ...(source.mock ? [MOCK_NOTICE] : [])];
    return ok(result, [sourceRef], notices);
  },
});
