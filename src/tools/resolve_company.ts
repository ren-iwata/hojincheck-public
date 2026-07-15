// resolve_company — 法人名（表記ゆれ・かな/カナ対応）→ 法人番号候補＋確度（REQ-001）
// 候補生成=法人番号API /4/name（mode=2部分一致・target=1あいまい）→ 段階スコアリング（D-027(仮)）
import { z } from "zod";
import { type MatchResult, matchCompanyName, parseCompanyName } from "../core/company_name";
import { ok, type SourceRef, ToolError } from "../core/envelope";
import { fnv1a } from "../core/hash";
import { SOURCES, TTL_SECONDS } from "../core/sources";
import { defineTool } from "../core/tool";
import { createHoujinBangouSource, MOCK_NOTICE } from "../upstream/factory";
import { type CompanyRecord, toCompanyRecord } from "./company_common";

const inputShape = {
  name: z
    .string()
    .min(1)
    .max(100)
    .describe("法人名（(株)等の略記・全半角・かな/カナ・旧字体の表記ゆれ可）"),
  address: z
    .string()
    .regex(/^\d{2}(\d{3})?$/)
    .optional()
    .describe("所在地で絞り込み: 都道府県コード2桁（JIS X 0401）または+市区町村コード3桁の計5桁"),
  include_closed: z
    .boolean()
    .optional()
    .default(true)
    .describe("閉鎖法人を候補に含める（既定true）"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .default(10)
    .describe("返却する候補数の上限（既定10）"),
};

interface Candidate extends CompanyRecord {
  confidence: number;
  match: MatchResult;
}

interface ResolveResult {
  query: {
    input: string;
    normalized: string;
    /** 候補生成に使った検索名称（法人格を除いた本体名） */
    search_name: string;
    legal_form: string | null;
  };
  total_count: number;
  returned: number;
  /** 上流の分割応答等により全候補を走査できていない場合true */
  truncated: boolean;
  candidates: Candidate[];
  /** フィクスチャ応答（開発モード）のときのみtrue */
  mock?: boolean;
}

export const resolveCompanyTool = defineTool({
  name: "resolve_company",
  title: "法人名から法人番号を解決",
  description:
    "法人名（表記ゆれ・かな/カナ対応）から法人番号の候補と確度（0〜1＋根拠ラベル）を返します。データ源: 国税庁法人番号システムWeb-API。",
  inputShape,
  handler: async (input, ctx) => {
    const parsed = parseCompanyName(input.name);
    // 法人格なしの入力は base=folded。法人格のみ（base空）は検索不能
    const searchName = parsed.base;
    if (searchName.length === 0) {
      throw new ToolError("INVALID_ARGUMENT", "法人名の本体が空です（法人格のみは検索できません）");
    }

    const source = createHoujinBangouSource(ctx.env);
    const cacheKey = `hb:name:${fnv1a(
      JSON.stringify([searchName, input.address ?? "", input.include_closed]),
    )}`;
    const {
      value: upstream,
      retrieved_at,
      cache,
    } = await ctx.cache.getOrFetch({
      key: cacheKey,
      ttlSeconds: TTL_SECONDS["hb:name"],
      now: ctx.now,
      backoff: { source: "houjin_bangou" },
      fetcher: () =>
        source.client.searchByName({
          name: searchName,
          mode: "2",
          target: "1",
          address: input.address,
          includeClosed: input.include_closed,
        }),
    });

    const candidates: Candidate[] = upstream.records
      .map((r) => {
        const match = matchCompanyName(input.name, r.name);
        return { ...toCompanyRecord(r), confidence: match.confidence, match };
      })
      .sort(
        (a, b) =>
          b.confidence - a.confidence || a.corporate_number.localeCompare(b.corporate_number),
      )
      .slice(0, input.limit);

    const result: ResolveResult = {
      query: {
        input: input.name,
        normalized: parsed.folded,
        search_name: searchName,
        legal_form: parsed.legalForm,
      },
      total_count: upstream.count,
      returned: candidates.length,
      truncated: upstream.divideSize > 1 || upstream.count > upstream.records.length,
      candidates,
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
