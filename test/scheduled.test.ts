// Cron 自動化の自己テスト（T-212）: 月次メンテナンス（祝日再取得＋ログ消去）・週次分岐
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  INVOICE_LOG_RETENTION_DAYS,
  purgeInvoiceAccessLog,
  recordInvoiceAccess,
} from "../src/auth/usage";
import {
  diffHolidays,
  HOLIDAYS_R2_KEY,
  type HolidaySnapshot,
  parseHolidayCsv,
  syncHolidays,
} from "../src/ops/holidays_sync";
import { MONTHLY_CRON, runScheduled, WEEKLY_CRON } from "../src/ops/scheduled";

// "元日" の Shift-JIS バイト列
const GANJITSU = [0x8c, 0xb3, 0x93, 0xfa];

/** Shift-JIS の内閣府CSV相当のバイト列を組む（ヘッダ1行＋各行 "YYYY/M/D,name"） */
function sjisCsv(rows: [string, number[]][]): ArrayBuffer {
  const bytes: number[] = [];
  const pushAscii = (s: string) => {
    for (const ch of s) bytes.push(ch.charCodeAt(0));
  };
  pushAscii("date,name\r\n"); // ヘッダ行（parseHolidayCsv が読み飛ばす）
  for (const [date, nameBytes] of rows) {
    pushAscii(`${date},`);
    bytes.push(...nameBytes);
    pushAscii("\r\n");
  }
  return new Uint8Array(bytes).buffer;
}

/** 下限（800行）を満たす行を生成（2000-01-01 から日進で n 件） */
function manyRows(n: number): [string, number[]][] {
  const rows: [string, number[]][] = [];
  const base = Date.UTC(2000, 0, 1);
  for (let i = 0; i < n; i++) {
    const d = new Date(base + i * 86400_000);
    rows.push([`${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`, GANJITSU]);
  }
  return rows;
}

function fetchReturning(buf: ArrayBuffer, status = 200): typeof fetch {
  return (async () => new Response(buf, { status })) as unknown as typeof fetch;
}

const BUNDLED_1: HolidaySnapshot = {
  source_url: "x",
  page_url: "y",
  fetched_at: "2026-07-12T00:00:00.000Z",
  coverage: { from: "2026-01-01", to: "2026-12-31" },
  holidays: { "2026-01-01": "元日" },
};

describe("parseHolidayCsv / diffHolidays", () => {
  it("Shift-JIS CSV を日付正規化してパースし coverage を導く", () => {
    const buf = sjisCsv([
      ["2026/1/1", GANJITSU],
      ["2027/1/1", GANJITSU],
    ]);
    const snap = parseHolidayCsv(buf, "2026-07-14T00:00:00.000Z");
    expect(snap.holidays["2026-01-01"]).toBe("元日");
    expect(snap.holidays["2027-01-01"]).toBe("元日");
    expect(snap.coverage).toEqual({ from: "2026-01-01", to: "2027-12-31" });
  });

  it("差分（追加・削除・改名）を検出する", () => {
    const d = diffHolidays(
      { "2026-01-01": "元日", "2026-05-06": "旧名", "2020-01-01": "消える日" },
      { "2026-01-01": "元日", "2027-01-01": "元日", "2026-05-06": "新名" },
    );
    expect(d.added).toEqual(["2027-01-01"]);
    expect(d.removed).toEqual(["2020-01-01"]);
    expect(d.renamed).toEqual(["2026-05-06"]);
  });
});

describe("syncHolidays（祝日CSV月次同期）", () => {
  it("同梱と一致なら changed:false、初回はブートストラップ配置、2回目は非配置", async () => {
    const buf = sjisCsv([["2026/1/1", GANJITSU]]);
    const first = await syncHolidays({
      bucket: env.MASTERS,
      bundled: BUNDLED_1,
      nowIso: "2026-08-01T02:00:00.000Z",
      fetchImpl: fetchReturning(buf),
      minRows: 1,
    });
    expect(first.ok).toBe(true);
    expect(first.changed).toBe(false);
    expect(first.wrote).toBe(true); // R2未配置→ブートストラップ
    const placed = await env.MASTERS?.head(HOLIDAYS_R2_KEY);
    expect(placed).toBeTruthy();

    const second = await syncHolidays({
      bucket: env.MASTERS,
      bundled: BUNDLED_1,
      nowIso: "2026-09-01T02:00:00.000Z",
      fetchImpl: fetchReturning(buf),
      minRows: 1,
    });
    expect(second.changed).toBe(false);
    expect(second.wrote).toBe(false); // 差分なし＋配置済み→再配置しない
  });

  it("新年分の追加で changed:true・差分時にR2へ配置", async () => {
    const buf = sjisCsv([
      ["2026/1/1", GANJITSU],
      ["2027/1/1", GANJITSU],
    ]);
    const r = await syncHolidays({
      bucket: env.MASTERS,
      bundled: BUNDLED_1,
      nowIso: "2027-02-01T02:00:00.000Z",
      fetchImpl: fetchReturning(buf),
      minRows: 1,
    });
    expect(r.ok).toBe(true);
    expect(r.changed).toBe(true);
    expect(r.diff.added).toEqual(["2027-01-01"]);
    expect(r.coverage.to).toBe("2027-12-31");
    expect(r.wrote).toBe(true);
    const obj = await env.MASTERS?.get(HOLIDAYS_R2_KEY);
    const stored = (await obj?.json()) as HolidaySnapshot;
    expect(stored.holidays["2027-01-01"]).toBe("元日");
  });

  it("取得失敗は ok:false・R2非配置（既存を上書きしない）", async () => {
    const r = await syncHolidays({
      bucket: env.MASTERS,
      bundled: BUNDLED_1,
      nowIso: "2026-08-01T02:00:00.000Z",
      fetchImpl: fetchReturning(new ArrayBuffer(0), 500),
      minRows: 1,
    });
    expect(r.ok).toBe(false);
    expect(r.wrote).toBe(false);
    expect(r.reason).toContain("500");
  });

  it("行数が下限未満なら ok:false（破損取得での上書き事故を防ぐ）", async () => {
    const buf = sjisCsv([["2026/1/1", GANJITSU]]);
    const r = await syncHolidays({
      bucket: env.MASTERS,
      bundled: BUNDLED_1,
      nowIso: "2026-08-01T02:00:00.000Z",
      fetchImpl: fetchReturning(buf),
      // minRows 既定=800 → 1行は不足
    });
    expect(r.ok).toBe(false);
    expect(r.wrote).toBe(false);
    expect(r.reason).toContain("too few");
  });
});

describe("purgeInvoiceAccessLog（保持1年の自動消去）", () => {
  it("保持期間を過ぎた行のみ削除し、新しい行は残す", async () => {
    const base = {
      keyId: "key_x",
      toolName: "verify_invoice_number",
      registrationNumber: "T1234567890123",
      responseClass: "active",
      recordCount: 1,
    };
    await recordInvoiceAccess(env.DB, { ...base, accessedAt: "2024-12-31T00:00:00.000Z" }); // 古
    await recordInvoiceAccess(env.DB, { ...base, accessedAt: "2025-01-01T00:00:00.000Z" }); // 古
    await recordInvoiceAccess(env.DB, { ...base, accessedAt: "2026-07-01T00:00:00.000Z" }); // 新

    const nowMs = Date.UTC(2026, 6, 14, 2, 0, 0); // 2026-07-14
    const res = await purgeInvoiceAccessLog(env.DB, nowMs);
    expect(res.deleted).toBe(2);
    expect(res.cutoff.slice(0, 10)).toBe("2025-07-14"); // now - 365日

    const remain = await env.DB.prepare("SELECT COUNT(*) AS n FROM invoice_access_log").first<{
      n: number;
    }>();
    expect(remain?.n).toBe(1);
  });

  it("既定保持期間は365日", () => {
    expect(INVOICE_LOG_RETENTION_DAYS).toBe(365);
  });
});

describe("runScheduled（Cron分岐）", () => {
  it("月次cronで消去＋祝日同期＋住所マスターskipを実行", async () => {
    await recordInvoiceAccess(env.DB, {
      keyId: "k",
      toolName: "verify_invoice_number",
      registrationNumber: "T9999999999999",
      responseClass: "active",
      recordCount: 1,
      accessedAt: "2024-01-01T00:00:00.000Z",
    });
    const buf = sjisCsv(manyRows(900));
    const nowMs = Date.UTC(2026, 7, 1, 2, 0, 0);
    const summary = await runScheduled(env, MONTHLY_CRON, nowMs, {
      fetchImpl: fetchReturning(buf),
    });
    expect(summary.job).toBe("monthly-maintenance");
    expect((summary.invoiceLogPurge as { deleted: number }).deleted).toBe(1);
    expect((summary.holidays as { ok: boolean }).ok).toBe(true);
    expect((summary.addressMaster as { skipped: boolean }).skipped).toBe(true);
  });

  it("週次cronはアクティブキー集計（既存挙動を保持）", async () => {
    const nowMs = Date.UTC(2026, 6, 12, 1, 0, 0);
    const summary = await runScheduled(env, WEEKLY_CRON, nowMs);
    expect(summary.job).toBe("weekly-stats");
    expect(summary).toHaveProperty("activeKeys");
  });
});
