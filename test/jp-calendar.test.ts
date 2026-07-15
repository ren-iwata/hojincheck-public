// jp_calendar コアロジックの自己テスト（実キャッシュ・実データで検証）
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SourceCache } from "../src/core/cache";
import { ToolError } from "../src/core/envelope";
import { jpCalendarTool } from "../src/tools/jp_calendar";

function ctx() {
  return { env, cache: new SourceCache(env.CACHE), now: new Date("2026-07-12T00:00:00Z") };
}

describe("jp_calendar", () => {
  it("元日は非営業日（祝日名付き）", async () => {
    const res = await jpCalendarTool.handler(
      { op: "is_business_day", date: "2026-01-01", year_end_as_holiday: false },
      ctx(),
    );
    expect(res.ok).toBe(true);
    expect(res.result.is_business_day).toBe(false);
    expect(res.result.holiday_name).toBe("元日");
    expect(res.sources[0]?.name).toContain("内閣府");
    expect(res.sources[0]?.retrieved_at).toBeTruthy();
    expect(res.notices[0]).toContain("内閣府");
  });

  it("土曜は非営業日・平日は営業日", async () => {
    const sat = await jpCalendarTool.handler(
      { op: "is_business_day", date: "2026-07-11", year_end_as_holiday: false },
      ctx(),
    );
    expect(sat.result.is_weekend).toBe(true);
    expect(sat.result.is_business_day).toBe(false);
    const fri = await jpCalendarTool.handler(
      { op: "is_business_day", date: "2026-07-10", year_end_as_holiday: false },
      ctx(),
    );
    expect(fri.result.is_business_day).toBe(true);
  });

  it("next_business_day: 年末年始オプションの有無で分岐", async () => {
    const plain = await jpCalendarTool.handler(
      { op: "next_business_day", date: "2026-01-01", year_end_as_holiday: false },
      ctx(),
    );
    expect(plain.result.business_day).toBe("2026-01-02");
    const strict = await jpCalendarTool.handler(
      { op: "next_business_day", date: "2026-01-01", year_end_as_holiday: true },
      ctx(),
    );
    expect(strict.result.business_day).toBe("2026-01-05");
  });

  it("add_business_days: 祝日（昭和の日）をまたぐ", async () => {
    const res = await jpCalendarTool.handler(
      { op: "add_business_days", date: "2026-04-28", days: 2, year_end_as_holiday: false },
      ctx(),
    );
    // 4/29=昭和の日, 4/30(木)=+1, 5/1(金)=+2
    expect(res.result.business_day).toBe("2026-05-01");
  });

  it("add_business_days: 負数で遡る・0は基準日を返す", async () => {
    const back = await jpCalendarTool.handler(
      { op: "add_business_days", date: "2026-05-07", days: -1, year_end_as_holiday: false },
      ctx(),
    );
    // 5/6=振替休日, 5/5,5/4,5/3=祝日, 5/2(土), 5/1(金)が直前営業日
    expect(back.result.business_day).toBe("2026-05-01");
    const zero = await jpCalendarTool.handler(
      { op: "add_business_days", date: "2026-05-07", days: 0, year_end_as_holiday: false },
      ctx(),
    );
    expect(zero.result.business_day).toBe("2026-05-07");
  });

  it("list_holidays: 2026年5月は4件（振替休日含む）", async () => {
    const res = await jpCalendarTool.handler(
      { op: "list_holidays", from: "2026-05-01", to: "2026-05-31", year_end_as_holiday: false },
      ctx(),
    );
    expect(res.result.count).toBe(4);
    expect(res.result.holidays?.map((h: { date: string }) => h.date)).toEqual([
      "2026-05-03",
      "2026-05-04",
      "2026-05-05",
      "2026-05-06",
    ]);
  });

  it("収録範囲外はINVALID_ARGUMENT", async () => {
    await expect(
      jpCalendarTool.handler(
        { op: "is_business_day", date: "2030-01-01", year_end_as_holiday: false },
        ctx(),
      ),
    ).rejects.toThrowError(ToolError);
  });

  it("2回目はキャッシュヒット（stale=false）", async () => {
    const input = {
      op: "is_business_day" as const,
      date: "2026-02-11",
      year_end_as_holiday: false,
    };
    const first = await jpCalendarTool.handler(input, ctx());
    expect(first.sources[0]?.cache?.hit).toBe(false);
    const second = await jpCalendarTool.handler(input, ctx());
    expect(second.sources[0]?.cache?.hit).toBe(true);
    expect(second.sources[0]?.cache?.stale).toBe(false);
  });
});
