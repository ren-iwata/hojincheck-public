// キー単位レート制限（NFR-005・D-015）。キーIDごとに1つのDurable Objectを割り当てる。
// 日次（JST日界）＋分間バーストの2カウンタを単一キー状態で保持する。
import { DurableObject } from "cloudflare:workers";

export interface ConsumeLimits {
  daily: number;
  burstPerMin: number;
}

export interface ConsumeResult {
  allowed: boolean;
  reason?: "daily" | "burst";
  remainingDay: number;
  retryAfterSeconds?: number;
}

interface DailyState {
  date: string;
  count: number;
}

interface BurstState {
  window: number;
  count: number;
}

interface MetricState {
  window: number;
  count: number;
}

const JST_OFFSET_MS = 9 * 3600_000;

export function jstDateString(nowMs: number): string {
  return new Date(nowMs + JST_OFFSET_MS).toISOString().slice(0, 10);
}

function secondsUntilNextJstMidnight(nowMs: number): number {
  const jst = nowMs + JST_OFFSET_MS;
  const nextMidnight = (Math.floor(jst / 86400_000) + 1) * 86400_000;
  return Math.max(1, Math.ceil((nextMidnight - jst) / 1000));
}

export class RateLimiterDO extends DurableObject {
  async consume(limits: ConsumeLimits, nowMs: number): Promise<ConsumeResult> {
    const date = jstDateString(nowMs);
    const window = Math.floor(nowMs / 60_000);

    let daily = (await this.ctx.storage.get<DailyState>("daily")) ?? { date, count: 0 };
    if (daily.date !== date) daily = { date, count: 0 };
    let burst = (await this.ctx.storage.get<BurstState>("burst")) ?? { window, count: 0 };
    if (burst.window !== window) burst = { window, count: 0 };

    if (daily.count >= limits.daily) {
      return {
        allowed: false,
        reason: "daily",
        remainingDay: 0,
        retryAfterSeconds: secondsUntilNextJstMidnight(nowMs),
      };
    }
    if (burst.count >= limits.burstPerMin) {
      const retryAfter = Math.max(1, 60 - Math.floor((nowMs % 60_000) / 1000));
      return {
        allowed: false,
        reason: "burst",
        remainingDay: limits.daily - daily.count,
        retryAfterSeconds: retryAfter,
      };
    }

    daily = { date, count: daily.count + 1 };
    burst = { window, count: burst.count + 1 };
    await this.ctx.storage.put({ daily, burst });
    return { allowed: true, remainingDay: limits.daily - daily.count };
  }

  /**
   * 異常検知用の汎用固定窓カウンタ（T-403）。`guard:{metric}` 名のインスタンスで使用する
   * （キー別レート制限とはインスタンスが異なるため consume の状態と衝突しない）。
   * DOの直列実行により増分は原子的＝同一窓内で戻り値は一意（しきい値の「ちょうど交差」判定に使う）。
   */
  async track(windowMs: number, nowMs: number): Promise<number> {
    const window = Math.floor(nowMs / windowMs);
    let m = (await this.ctx.storage.get<MetricState>("metric")) ?? { window, count: 0 };
    if (m.window !== window) m = { window, count: 0 };
    m = { window, count: m.count + 1 };
    await this.ctx.storage.put("metric", m);
    return m.count;
  }
}
