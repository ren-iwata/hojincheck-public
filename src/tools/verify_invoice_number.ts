// verify_invoice_number — 適格請求書発行事業者登録番号 → 登録有無・登録日・取消/失効（REQ-003）
// 設計拘束1: 個人事業主の公表情報は登録番号確認の応答返却に限定。キャッシュ不保存（storeIf）・
// 氏名等による検索面は存在しない（入力は登録番号のみ）。
import { z } from "zod";
import { recordInvoiceAccess } from "../auth/usage";
import { ok, type SourceRef, ToolError } from "../core/envelope";
import { invoicePublicationDate, SOURCES, TTL_SECONDS } from "../core/sources";
import { defineTool } from "../core/tool";
import { createInvoiceKohyoSource, MOCK_NOTICE } from "../upstream/factory";
import {
  INV_KIND_LABELS,
  INV_PROCESS_LABELS,
  type InvRecord,
  type InvResponse,
  isIndividual,
} from "../upstream/invoice_kohyo";
import type { CodeLabel } from "./company_common";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const inputShape = {
  registration_number: z
    .string()
    .min(1)
    .max(30)
    .describe("適格請求書発行事業者登録番号（T+13桁。Tなし13桁・全角・ハイフン空白は吸収）"),
  on_date: z
    .string()
    .regex(DATE_RE)
    .optional()
    .describe("基準日 YYYY-MM-DD（指定時はその日時点で登録が有効だったかを as_of で返す）"),
  include_history: z
    .boolean()
    .optional()
    .default(false)
    .describe("公表履歴（新規登録・変更・取消・失効）を含める（既定false）"),
};

export const KOJIN_NOTICE =
  "個人事業主の公表情報は、登録番号の確認応答の返却に限定しています（検索・一覧化・逆引きには使用できません）。";

interface InvoiceHistoryEntry {
  process: CodeLabel;
  registration_date: string | null;
  update_date: string | null;
  disposal_date: string | null;
  expire_date: string | null;
  name: string | null;
  latest: boolean;
}

interface InvoiceVerifyResult {
  registration_number: string;
  /** 公表システムに登録（公表情報）が存在するか。取消・失効後も公表情報は存在する */
  registered: boolean;
  /** active=有効／revoked=登録の取消／expired=登録の失効／null=未登録 */
  status: "active" | "revoked" | "expired" | null;
  kind: CodeLabel | null;
  name: string | null;
  trade_name: string | null;
  address: string | null;
  /** 法人の場合は登録番号のT以降が法人番号 */
  corporate_number: string | null;
  registration_date: string | null;
  update_date: string | null;
  disposal_date: string | null;
  expire_date: string | null;
  /** on_date指定時: 基準日時点で登録が有効だったか */
  as_of?: { date: string; registered: boolean };
  history?: InvoiceHistoryEntry[];
  /** フィクスチャ応答（開発モード）のときのみtrue */
  mock?: boolean;
}

/** 入力を T+13桁 に正規化（Tなし13桁も受理。検証は形式のみ——チェックディジット規則は適用しない=D-033） */
export function normalizeRegistrationNumber(input: string): string {
  const stripped = input
    .normalize("NFKC")
    .replace(/[\s‐‑‒–—―−﹣-]/g, "")
    .toUpperCase();
  return /^\d{13}$/.test(stripped) ? `T${stripped}` : stripped;
}

function deriveStatus(r: InvRecord): "active" | "revoked" | "expired" {
  if (r.process === "04" || r.disposalDate !== null) return "revoked";
  if (r.process === "03" || r.expireDate !== null) return "expired";
  return "active";
}

function toHistoryEntry(r: InvRecord): InvoiceHistoryEntry {
  return {
    process: { code: r.process, label: INV_PROCESS_LABELS[r.process] ?? "不明" },
    registration_date: r.registrationDate,
    update_date: r.updateDate,
    disposal_date: r.disposalDate,
    expire_date: r.expireDate,
    name: r.name,
    latest: r.latest === "1",
  };
}

/** 個人事業主を含む応答は保存しない（設計拘束1） */
function storableResponse(res: InvResponse): boolean {
  return res.records.every((r) => !isIndividual(r));
}

export const verifyInvoiceNumberTool = defineTool({
  name: "verify_invoice_number",
  title: "適格請求書発行事業者登録番号の検証",
  description:
    "適格請求書発行事業者の登録番号（T+13桁）から登録有無・登録年月日・取消/失効を返します。on_dateで基準日時点の有効性判定、include_history=trueで公表履歴も返します。入力は登録番号のみ（氏名等による検索は提供しません）。データ源: 国税庁適格請求書発行事業者公表システムWeb-API。",
  inputShape,
  handler: async (input, ctx) => {
    const regNum = normalizeRegistrationNumber(input.registration_number);
    if (!/^T\d{13}$/.test(regNum)) {
      throw new ToolError(
        "INVALID_ARGUMENT",
        `登録番号は「T＋13桁の数字」で指定してください: ${input.registration_number}`,
      );
    }

    const source = createInvoiceKohyoSource(ctx.env);
    // 公表日（毎朝6時JST更新）をキーに含めて自然失効させる（D-014・D-033）
    const pubDate = invoicePublicationDate(ctx.now);
    const {
      value: upstream,
      retrieved_at,
      cache,
    } = await ctx.cache.getOrFetch({
      key: `inv:num:${regNum}:${input.include_history ? 1 : 0}:${pubDate}`,
      ttlSeconds: TTL_SECONDS.inv,
      now: ctx.now,
      storeIf: storableResponse,
      backoff: { source: "invoice_kohyo" },
      fetcher: () => source.client.findByNumber([regNum], input.include_history),
    });

    let asOf: { date: string; registered: boolean } | undefined;
    if (input.on_date) {
      const { value: validRes } = await ctx.cache.getOrFetch({
        key: `inv:valid:${regNum}:${input.on_date}:${pubDate}`,
        ttlSeconds: TTL_SECONDS.inv,
        now: ctx.now,
        storeIf: storableResponse,
        backoff: { source: "invoice_kohyo" },
        fetcher: () => source.client.findValidAt(regNum, input.on_date as string),
      });
      // /valid は基準日時点で有効な公表情報のみ返す（0件=その日は未登録/取消・失効後）
      asOf = { date: input.on_date, registered: validRes.records.length > 0 };
    }

    const latest = upstream.records.find((r) => r.latest === "1") ?? upstream.records.at(-1);
    const individual = latest !== undefined && isIndividual(latest);
    const result: InvoiceVerifyResult = {
      registration_number: regNum,
      registered: latest !== undefined,
      status: latest ? deriveStatus(latest) : null,
      kind: latest?.kind
        ? { code: latest.kind, label: INV_KIND_LABELS[latest.kind] ?? "不明" }
        : null,
      name: latest?.name ?? null,
      trade_name: latest?.tradeName ?? null,
      address: latest?.address ?? null,
      corporate_number: latest && !individual ? regNum.slice(1) : null,
      registration_date: latest?.registrationDate ?? null,
      update_date: latest?.updateDate ?? null,
      disposal_date: latest?.disposalDate ?? null,
      expire_date: latest?.expireDate ?? null,
      ...(asOf ? { as_of: asOf } : {}),
      ...(input.include_history
        ? {
            history: [...upstream.records]
              .sort((a, b) => (a.updateDate ?? "").localeCompare(b.updateDate ?? ""))
              .map(toHistoryEntry),
          }
        : {}),
      ...(source.mock ? { mock: true } : {}),
    };

    // アクセスログ（国税庁 利用手続 項番2.6=利用者把握・苦情対応義務。NTA表明②・拘束1）。
    // 記録は要求系メタのみ（照会された登録番号・応答区分・件数）。氏名又は名称等の公表情報の内容は記録しない。
    // 監査ログの書込失敗が本来の応答を妨げてはならない（best-effort）。
    if (ctx.keyId) {
      try {
        await recordInvoiceAccess(ctx.env.DB, {
          keyId: ctx.keyId,
          toolName: "verify_invoice_number",
          registrationNumber: regNum,
          responseClass: result.status ?? "not_registered",
          recordCount: upstream.records.length,
          accessedAt: ctx.now.toISOString(),
        });
      } catch {
        // no-op（監査ログ失敗は握りつぶす）
      }
    }

    const sourceRef: SourceRef = {
      name: SOURCES.invoice_kohyo.name,
      url: SOURCES.invoice_kohyo.url,
      retrieved_at,
      cache,
    };
    const notices = [
      SOURCES.invoice_kohyo.notice,
      ...(individual ? [KOJIN_NOTICE] : []),
      ...(source.mock ? [MOCK_NOTICE] : []),
    ];
    return ok(result, [sourceRef], notices);
  },
});
