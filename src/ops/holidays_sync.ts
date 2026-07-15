// 祝日CSVの月次同期（Cron・T-212／02 §6・D-023）
// 内閣府「国民の祝日」CSV（Shift-JIS）を月次で再取得し、同梱スナップショット（ローカルマスター）
// との差分を検知して差分時のみ R2 へ配置する（"再取得・差分時のみ更新"＝02 §6）。
// ランタイムの祝日提供は同梱スナップショット（src/data/holidays.json）を正とし、更新反映は
// `npm run sync:holidays`＋再デプロイで行う（R2ファイルは最新取得物の配置＝運用可視化・次回反映の起点）。
import holidaysData from "../data/holidays.json";

export interface HolidaySnapshot {
  source_url: string;
  page_url: string;
  fetched_at: string;
  coverage: { from: string; to: string };
  holidays: Record<string, string>;
}

const CSV_URL = "https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv";
const PAGE_URL = "https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html";

/** R2配置キー（住所マスターの `address/` と並ぶ `holidays/` 系統） */
export const HOLIDAYS_R2_KEY = "holidays/holidays.json";

/** 取得健全性の下限（内閣府CSVは約70年分＝1000行超。破損取得での上書き事故を防ぐ） */
const MIN_ROWS = 800;

/** 同梱スナップショット（ランタイムの正・差分の基準） */
export const BUNDLED_HOLIDAYS = holidaysData as HolidaySnapshot;

/** Shift-JIS の CSV バイト列を祝日スナップショットへ変換（sync-holidays.mjs と同一規則） */
export function parseHolidayCsv(buf: ArrayBuffer, fetchedAt: string): HolidaySnapshot {
  const text = new TextDecoder("shift_jis").decode(buf);
  const holidays: Record<string, string> = {};
  for (const line of text.split(/\r?\n/).slice(1)) {
    const [rawDate, rawName] = line.split(",");
    if (!rawDate || !rawName) continue;
    const m = rawDate.trim().match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
    if (!m) continue;
    const [, y, mo, d] = m;
    if (!y || !mo || !d) continue;
    const date = `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
    holidays[date] = rawName.trim();
  }
  const dates = Object.keys(holidays).sort();
  const first = dates[0];
  const last = dates[dates.length - 1];
  const coverage =
    first !== undefined && last !== undefined
      ? { from: `${first.slice(0, 4)}-01-01`, to: `${last.slice(0, 4)}-12-31` }
      : { from: "", to: "" };
  return {
    source_url: CSV_URL,
    page_url: PAGE_URL,
    fetched_at: fetchedAt,
    coverage,
    holidays,
  };
}

export interface HolidayDiff {
  added: string[];
  removed: string[];
  renamed: string[];
}

/** base（同梱）→ next（取得）の差分。added=新規日, removed=消えた日, renamed=名称変更 */
export function diffHolidays(
  base: Record<string, string>,
  next: Record<string, string>,
): HolidayDiff {
  const added: string[] = [];
  const removed: string[] = [];
  const renamed: string[] = [];
  for (const d of Object.keys(next)) {
    if (!(d in base)) added.push(d);
    else if (base[d] !== next[d]) renamed.push(d);
  }
  for (const d of Object.keys(base)) if (!(d in next)) removed.push(d);
  return { added: added.sort(), removed: removed.sort(), renamed: renamed.sort() };
}

export interface HolidaySyncResult {
  ok: boolean;
  changed: boolean;
  wrote: boolean;
  fetched: number;
  diff: HolidayDiff;
  coverage: { from: string; to: string };
  reason?: string;
}

const EMPTY_DIFF: HolidayDiff = { added: [], removed: [], renamed: [] };

/**
 * 祝日CSVを再取得し、同梱スナップショットとの差分を検知。差分ありまたはR2未配置時のみ
 * 最新取得物を R2 へ配置する。ネットワーク・破損取得は ok:false で返し、上書きしない（安全側）。
 */
export async function syncHolidays(opts: {
  bucket?: R2Bucket;
  bundled?: HolidaySnapshot;
  nowIso: string;
  fetchImpl?: typeof fetch;
  minRows?: number;
}): Promise<HolidaySyncResult> {
  const bundled = opts.bundled ?? BUNDLED_HOLIDAYS;
  const minRows = opts.minRows ?? MIN_ROWS;
  const doFetch = opts.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await doFetch(CSV_URL);
  } catch (e) {
    return {
      ok: false,
      changed: false,
      wrote: false,
      fetched: 0,
      diff: EMPTY_DIFF,
      coverage: bundled.coverage,
      reason: `fetch error: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      changed: false,
      wrote: false,
      fetched: 0,
      diff: EMPTY_DIFF,
      coverage: bundled.coverage,
      reason: `fetch failed: HTTP ${res.status}`,
    };
  }

  const snap = parseHolidayCsv(await res.arrayBuffer(), opts.nowIso);
  const fetched = Object.keys(snap.holidays).length;
  if (fetched < minRows) {
    return {
      ok: false,
      changed: false,
      wrote: false,
      fetched,
      diff: EMPTY_DIFF,
      coverage: snap.coverage,
      reason: `too few rows: ${fetched} (< ${minRows})`,
    };
  }

  const diff = diffHolidays(bundled.holidays, snap.holidays);
  const changed =
    diff.added.length > 0 ||
    diff.removed.length > 0 ||
    diff.renamed.length > 0 ||
    snap.coverage.from !== bundled.coverage.from ||
    snap.coverage.to !== bundled.coverage.to;

  let wrote = false;
  if (opts.bucket) {
    const existing = await opts.bucket.head(HOLIDAYS_R2_KEY);
    if (changed || !existing) {
      await opts.bucket.put(HOLIDAYS_R2_KEY, JSON.stringify(snap, null, 2), {
        httpMetadata: { contentType: "application/json" },
      });
      wrote = true;
    }
  }

  return { ok: true, changed, wrote, fetched, diff, coverage: snap.coverage };
}
