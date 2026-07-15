// normalize_address — 日本住所の正規化・要素分解・郵便番号照合（REQ-004）
// v1粒度（拘束2・裁定2026-07-12）: ABR町字マスター＋郵便番号照合の範囲。
// 町字=大字・町名＋丁目まで。地番・住居番号・街区符号・小字・京都の通り名は解析対象外（残余で返す）。
import { z } from "zod";
import { ADDRESS_MOCK_NOTICE, createAddressMaster } from "../core/address_master";
import { type AddressParseResult, parseJpAddress } from "../core/address_match";
import { ok, type SourceRef } from "../core/envelope";
import { fnv1a } from "../core/hash";
import { SOURCES, TTL_SECONDS } from "../core/sources";
import { defineTool } from "../core/tool";

const inputShape = {
  address: z
    .string()
    .min(1)
    .max(200)
    .describe("日本の住所文字列（郵便番号含み可。全半角・漢数字/算用数字・旧字体の表記ゆれ可）"),
  postal_code: z
    .string()
    .regex(/^\d{3}-?\d{4}$/)
    .optional()
    .describe("郵便番号を別引数で渡す場合に指定（住所文字列内の記載より優先して照合）"),
};

interface NormalizeAddressOut extends AddressParseResult {
  /** 使用したマスターのデータ日付（透明性のため付与） */
  master_versions: { abr: string; kenall: string };
  /** フィクスチャ応答（開発モード・収録地域限定）のときのみtrue */
  mock?: boolean;
}

export const normalizeAddressTool = defineTool({
  name: "normalize_address",
  title: "日本住所の正規化・要素分解・郵便番号照合",
  description:
    "日本の住所を正規化し、都道府県／市区町村／町字（大字・町名＋丁目）に分解して町字ID（アドレス・ベース・レジストリ）を解決し、郵便番号と照合します（不一致は不一致として明示）。" +
    "【v1の粒度と限界】分解は町字（大字・丁目）まで。街区符号・住居番号・地番・小字・京都の通り名は解析対象外で、未解析部分は残余文字列としてそのまま返します（推測補完なし）。" +
    "データ源: アドレス・ベース・レジストリ町字マスター（デジタル庁）＋日本郵便郵便番号データ（ローカルマスター駆動・政府API停止の影響なし）。",
  inputShape,
  handler: async (input, ctx) => {
    const master = createAddressMaster(ctx.env);
    const meta = await master.meta();
    const cacheKey = `addr:${fnv1a(JSON.stringify([input.address, input.postal_code ?? ""]))}`;
    const { value, cache } = await ctx.cache.getOrFetch({
      key: cacheKey,
      ttlSeconds: TTL_SECONDS.addr,
      now: ctx.now,
      fetcher: () => parseJpAddress(input.address, input.postal_code ?? null, master),
    });

    const result: NormalizeAddressOut = {
      ...value,
      master_versions: { abr: meta.abr.file_date, kenall: meta.kenall.file_date },
      ...(master.mock ? { mock: true } : {}),
    };
    const sources: SourceRef[] = [
      {
        name: SOURCES.abr.name,
        url: SOURCES.abr.url,
        retrieved_at: meta.fetched_at,
        cache,
      },
      {
        name: SOURCES.jp_zip.name,
        url: SOURCES.jp_zip.url,
        retrieved_at: meta.fetched_at,
        cache,
      },
    ];
    const notices = [
      SOURCES.abr.notice,
      SOURCES.jp_zip.notice,
      ...(master.mock ? [ADDRESS_MOCK_NOTICE] : []),
    ];
    return ok(result, sources, notices);
  },
});
