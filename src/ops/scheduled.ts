// Cron スケジュール・ディスパッチャ（T-212／02 §6・9）
// 週次: アクティブキー集計（既存）。月次: invoice_access_log 保持1年の消去＋祝日CSV再取得（差分時R2配置）。
// 住所マスター（ABR町字・郵便番号）の再生成は解凍/GB級CSV解析でWorkers制約を超えるため、
// オペレータ職務（`npm run sync:address`＋R2配置）に残す（本ハンドラでは実行しない）。
import { computeAndStoreWeeklyStats, purgeInvoiceAccessLog } from "../auth/usage";
import type { Env } from "../env";
import { releaseExpiredGuards } from "./guard";
import { syncHolidays } from "./holidays_sync";

/** 週次アクティブキー集計（JST月曜10時 = UTC月曜1時） */
export const WEEKLY_CRON = "0 1 * * 1";
/** 月次メンテナンス（毎月1日 UTC2時 = JST11時） */
export const MONTHLY_CRON = "0 2 1 * *";

export interface ScheduledSummary {
  job: string;
  cron: string;
  [key: string]: unknown;
}

/**
 * Cron 本体の分岐。controller.cron で週次／月次を判定（想定外値は後方互換で週次集計）。
 * fetchImpl はテスト用の注入口（既定はグローバル fetch）。秘匿値は扱わない。
 */
export async function runScheduled(
  env: Env,
  cron: string | undefined,
  nowMs: number,
  opts?: { fetchImpl?: typeof fetch },
): Promise<ScheduledSummary> {
  // 共通: 期限切れ防御フラグの解除記帳スイープ（T-403。実効解除は until 経過で即時、
  // 解除イベントのD1記帳を本スイープで確定させる）
  let guardSweep: unknown;
  try {
    guardSweep = await releaseExpiredGuards(env, nowMs);
  } catch (e) {
    guardSweep = { error: e instanceof Error ? e.message : String(e) };
  }

  if (cron === MONTHLY_CRON) {
    const summary: ScheduledSummary = { job: "monthly-maintenance", cron: cron ?? "", guardSweep };

    // ① invoice_access_log 保持1年の自動消去（D-036④・消去対象はこの表のみ）
    try {
      summary.invoiceLogPurge = await purgeInvoiceAccessLog(env.DB, nowMs);
    } catch (e) {
      summary.invoiceLogPurge = { error: e instanceof Error ? e.message : String(e) };
    }

    // ② 祝日CSVの月次再取得・差分時のみR2配置（ネットワーク失敗は上書きせず継続）
    try {
      summary.holidays = await syncHolidays({
        bucket: env.MASTERS,
        nowIso: new Date(nowMs).toISOString(),
        fetchImpl: opts?.fetchImpl,
      });
    } catch (e) {
      summary.holidays = { error: e instanceof Error ? e.message : String(e) };
    }

    // ③ 住所マスターはWorkers制約超のためオペレータ職務（実行せず記録のみ）
    summary.addressMaster = {
      skipped: true,
      reason: "operator job: npm run sync:address（ABR/郵便のGB級CSV解凍・解析はWorkers制約超）",
    };
    return summary;
  }

  // 既定＝週次（WEEKLY_CRON および想定外 cron 値の後方互換）
  const stats = await computeAndStoreWeeklyStats(env.DB, nowMs);
  return { job: "weekly-stats", cron: cron ?? "", guardSweep, ...stats };
}
