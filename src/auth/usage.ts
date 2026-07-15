// 使用量計測と週次アクティブキー集計（REQ-009・D-015）

/** 認可成功リクエストをJST日付でカウント */
export async function recordUsage(db: D1Database, keyId: string, jstDate: string): Promise<void> {
  await db
    .prepare(
      "INSERT INTO daily_usage (key_id, date, count) VALUES (?, ?, 1) " +
        "ON CONFLICT (key_id, date) DO UPDATE SET count = count + 1",
    )
    .bind(keyId, jstDate)
    .run();
}

/**
 * インボイス公表APIアクセスログの1行（国税庁 利用手続 項番2.6=利用者把握・苦情対応義務。NTA表明②・拘束1）。
 * 記録は要求系メタのみ。氏名又は名称等の公表情報の内容は含めない（registrationNumberは照会クエリであり内容ではない）。
 */
export interface InvoiceAccessLogEntry {
  keyId: string;
  toolName: string;
  registrationNumber: string;
  /** 応答区分: active / revoked / expired / not_registered */
  responseClass: string;
  recordCount: number;
  /** 利用日時（ISO8601） */
  accessedAt: string;
}

/** インボイス公表APIのアクセスログを1行記録する（キー単位・登録番号単位の追跡が成立する） */
export async function recordInvoiceAccess(db: D1Database, e: InvoiceAccessLogEntry): Promise<void> {
  await db
    .prepare(
      "INSERT INTO invoice_access_log " +
        "(accessed_at, key_id, tool_name, registration_number, response_class, record_count) " +
        "VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(e.accessedAt, e.keyId, e.toolName, e.registrationNumber, e.responseClass, e.recordCount)
    .run();
}

/** インボイス公表APIアクセスログの保持期間（1年＝365日。NTA表明②・D-036④・拘束1の最小保持） */
export const INVOICE_LOG_RETENTION_DAYS = 365;

/**
 * 保持期間（既定1年）を過ぎた invoice_access_log を削除する（月次Cron・T-212）。
 * 対象は invoice_access_log のみ（消去対象の拡大禁止）。cutoff は accessed_at（ISO8601 UTC）比較。
 */
export async function purgeInvoiceAccessLog(
  db: D1Database,
  nowMs: number,
  retentionDays: number = INVOICE_LOG_RETENTION_DAYS,
): Promise<{ cutoff: string; deleted: number }> {
  const cutoff = new Date(nowMs - retentionDays * 86400_000).toISOString();
  const res = await db
    .prepare("DELETE FROM invoice_access_log WHERE accessed_at < ?")
    .bind(cutoff)
    .run();
  return { cutoff, deleted: res.meta.changes ?? 0 };
}

/** [weekStart, weekEnd]（両端含む・JST日付文字列）のアクティブキー数 */
export async function countActiveKeys(
  db: D1Database,
  weekStart: string,
  weekEnd: string,
): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(DISTINCT key_id) AS n FROM daily_usage WHERE date >= ? AND date <= ?")
    .bind(weekStart, weekEnd)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

const JST_OFFSET_MS = 9 * 3600_000;
const DAY_MS = 86400_000;

/** nowMs が属するJST週の前週（月曜〜日曜）を返す */
export function previousJstWeek(nowMs: number): { weekStart: string; weekEnd: string } {
  const jstDays = Math.floor((nowMs + JST_OFFSET_MS) / DAY_MS);
  const dow = (jstDays + 4) % 7; // 1970-01-01(木)=4 → 月曜=1…日曜=0
  const mondayOffset = dow === 0 ? 6 : dow - 1;
  const thisMonday = jstDays - mondayOffset;
  const prevMonday = thisMonday - 7;
  const fmt = (days: number) => new Date(days * DAY_MS).toISOString().slice(0, 10);
  return { weekStart: fmt(prevMonday), weekEnd: fmt(prevMonday + 6) };
}

/** 週次Cron本体: 前週のアクティブキー数を集計して保存（冪等・上書き） */
export async function computeAndStoreWeeklyStats(
  db: D1Database,
  nowMs: number,
): Promise<{ weekStart: string; weekEnd: string; activeKeys: number }> {
  const { weekStart, weekEnd } = previousJstWeek(nowMs);
  const activeKeys = await countActiveKeys(db, weekStart, weekEnd);
  await db
    .prepare(
      "INSERT INTO weekly_stats (week_start, active_keys, computed_at) VALUES (?, ?, ?) " +
        "ON CONFLICT (week_start) DO UPDATE SET active_keys = excluded.active_keys, computed_at = excluded.computed_at",
    )
    .bind(weekStart, activeKeys, new Date(nowMs).toISOString())
    .run();
  return { weekStart, weekEnd, activeKeys };
}
