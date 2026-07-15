// jp_calendar — 祝日・営業日計算（REQ-006・トークン不要の無償同梱ツール）
// データ: 内閣府「国民の祝日」CSV同梱スナップショット（更新手順: npm run sync:holidays）
import { z } from "zod";
import { ok, type SourceRef, ToolError } from "../core/envelope";
import { SOURCES, TTL_SECONDS } from "../core/sources";
import { defineTool } from "../core/tool";
import holidaysData from "../data/holidays.json";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
/** add_business_days の探索上限（暦日）。カバレッジ超えの無限走査を防ぐ */
const MAX_WALK_DAYS = 3660;

const holidays: Record<string, string> = holidaysData.holidays;
const coverage = holidaysData.coverage;

const inputShape = {
  op: z
    .enum([
      "is_business_day",
      "next_business_day",
      "prev_business_day",
      "add_business_days",
      "list_holidays",
    ])
    .describe("操作種別"),
  date: z
    .string()
    .regex(DATE_RE)
    .optional()
    .describe("基準日 YYYY-MM-DD（list_holidays以外で必須）"),
  days: z
    .number()
    .int()
    .min(-1000)
    .max(1000)
    .optional()
    .describe("加算する営業日数（add_business_daysで必須。負数=遡り、0=基準日をそのまま返す）"),
  from: z.string().regex(DATE_RE).optional().describe("期間開始日（list_holidaysで必須）"),
  to: z.string().regex(DATE_RE).optional().describe("期間終了日（list_holidaysで必須）"),
  year_end_as_holiday: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "12/29〜1/3を非営業日として扱う（官公庁・銀行休業の慣行。既定false=祝日法と土日のみ）",
    ),
};

function parseUtc(date: string): Date {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) {
    throw new ToolError("INVALID_ARGUMENT", `不正な日付です: ${date}`);
  }
  return d;
}

function fmt(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function assertCoverage(date: string): void {
  if (date < coverage.from || date > coverage.to) {
    throw new ToolError(
      "INVALID_ARGUMENT",
      `日付 ${date} は祝日データの収録範囲（${coverage.from}〜${coverage.to}）外です。内閣府CSVは毎年2月頃に翌年分が追加されます。`,
    );
  }
}

function isYearEnd(d: Date): boolean {
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  return (m === 12 && day >= 29) || (m === 1 && day <= 3);
}

interface DayInfo {
  date: string;
  weekday: (typeof WEEKDAYS)[number];
  is_weekend: boolean;
  is_holiday: boolean;
  holiday_name: string | null;
  is_year_end: boolean;
  is_business_day: boolean;
}

function dayInfo(d: Date, yearEndAsHoliday: boolean): DayInfo {
  const date = fmt(d);
  const weekday = WEEKDAYS[d.getUTCDay()] as (typeof WEEKDAYS)[number];
  const isWeekend = d.getUTCDay() === 0 || d.getUTCDay() === 6;
  const holidayName = holidays[date] ?? null;
  const yearEnd = isYearEnd(d);
  return {
    date,
    weekday,
    is_weekend: isWeekend,
    is_holiday: holidayName !== null,
    holiday_name: holidayName,
    is_year_end: yearEnd,
    is_business_day: !isWeekend && holidayName === null && !(yearEndAsHoliday && yearEnd),
  };
}

function step(d: Date, dir: 1 | -1): Date {
  return new Date(d.getTime() + dir * 86400_000);
}

function walkToBusinessDay(start: Date, dir: 1 | -1, yearEndAsHoliday: boolean): Date {
  let cur = step(start, dir);
  for (let i = 0; i < MAX_WALK_DAYS; i++) {
    assertCoverage(fmt(cur));
    if (dayInfo(cur, yearEndAsHoliday).is_business_day) return cur;
    cur = step(cur, dir);
  }
  throw new ToolError("INTERNAL", "営業日探索が上限に達しました");
}

/** op別の結果を1つの広い形で返す（op以外は該当opのみ設定） */
interface CalendarResult extends Partial<DayInfo> {
  op:
    | "is_business_day"
    | "next_business_day"
    | "prev_business_day"
    | "add_business_days"
    | "list_holidays";
  from?: string;
  to?: string;
  days?: number;
  business_day?: string;
  count?: number;
  holidays?: { date: string; name: string }[];
}

function compute(input: z.objectOutputType<typeof inputShape, z.ZodTypeAny>): CalendarResult {
  const yearEnd = input.year_end_as_holiday;
  switch (input.op) {
    case "is_business_day": {
      if (!input.date) throw new ToolError("INVALID_ARGUMENT", "date は必須です");
      assertCoverage(input.date);
      return { op: input.op, ...dayInfo(parseUtc(input.date), yearEnd) };
    }
    case "next_business_day":
    case "prev_business_day": {
      if (!input.date) throw new ToolError("INVALID_ARGUMENT", "date は必須です");
      assertCoverage(input.date);
      const dir = input.op === "next_business_day" ? 1 : -1;
      const found = walkToBusinessDay(parseUtc(input.date), dir, yearEnd);
      return { op: input.op, from: input.date, business_day: fmt(found) };
    }
    case "add_business_days": {
      if (!input.date) throw new ToolError("INVALID_ARGUMENT", "date は必須です");
      if (input.days === undefined) throw new ToolError("INVALID_ARGUMENT", "days は必須です");
      assertCoverage(input.date);
      let cur = parseUtc(input.date);
      const dir: 1 | -1 = input.days >= 0 ? 1 : -1;
      for (let remaining = Math.abs(input.days); remaining > 0; remaining--) {
        cur = walkToBusinessDay(cur, dir, yearEnd);
      }
      return { op: input.op, from: input.date, days: input.days, business_day: fmt(cur) };
    }
    case "list_holidays": {
      const { from, to } = input;
      if (!from || !to) throw new ToolError("INVALID_ARGUMENT", "from / to は必須です");
      if (from > to) throw new ToolError("INVALID_ARGUMENT", "from は to 以前の日付にしてください");
      assertCoverage(from);
      assertCoverage(to);
      parseUtc(from);
      parseUtc(to);
      const list = Object.entries(holidays)
        .filter(([date]) => date >= from && date <= to)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([date, name]) => ({ date, name }));
      return { op: input.op, from, to, count: list.length, holidays: list };
    }
  }
}

export const jpCalendarTool = defineTool({
  name: "jp_calendar",
  title: "日本の祝日・営業日計算",
  description:
    "日本の祝日判定と営業日計算（内閣府「国民の祝日」CSV準拠）。営業日=土日・祝日以外。year_end_as_holiday=trueで12/29〜1/3も非営業日扱い。",
  inputShape,
  handler: async (input, ctx) => {
    const cacheKey = `cal:${input.op}:${input.date ?? ""}:${input.days ?? ""}:${input.from ?? ""}:${input.to ?? ""}:${input.year_end_as_holiday ? 1 : 0}`;
    const { value, cache } = await ctx.cache.getOrFetch({
      key: cacheKey,
      ttlSeconds: TTL_SECONDS.jp_calendar,
      now: ctx.now,
      fetcher: async () => compute(input),
    });
    const source: SourceRef = {
      name: SOURCES.cao_holidays.name,
      url: SOURCES.cao_holidays.url,
      // 同梱スナップショットの取得日時（鮮度メタ）。キャッシュメタはKV層の状態
      retrieved_at: holidaysData.fetched_at,
      cache,
    };
    return ok(
      { ...value, coverage: { from: coverage.from, to: coverage.to } },
      [source],
      [SOURCES.cao_holidays.notice],
    );
  },
});
