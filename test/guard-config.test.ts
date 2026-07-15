// 自動防御パラメータのランタイム設定（KV `guard:config`）の自己テスト。
// 目的: ①コードの DEFAULT_GUARD_CONFIG と KV 投入用 JSON（guard.config.default.json）が一致すること
//         ＝「実効値不変」の担保（--path で同JSONを投入するため）
//       ②KV 欠落・破損・部分不正時に安全側フォールバック（有効項目のみ採用）が働くこと
//       ③正当な部分上書きが反映されること（再デプロイなしの調整）
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import DEFAULT_JSON from "../guard.config.default.json";
import {
  DEFAULT_GUARD_CONFIG,
  GUARD_CONFIG_KEY,
  loadGuardConfig,
  mergeGuardConfig,
} from "../src/ops/guard_config";

describe("既定値の同期（コード⇔JSON）", () => {
  it("DEFAULT_GUARD_CONFIG は guard.config.default.json と厳密一致する（実効値不変の担保）", () => {
    expect(DEFAULT_GUARD_CONFIG).toEqual(DEFAULT_JSON);
  });

  it("現行の安全側実効値を保持する（緩和方向の変更は発令が必要＝回帰防止）", () => {
    expect(DEFAULT_GUARD_CONFIG.windowMs).toBe(600000);
    expect(DEFAULT_GUARD_CONFIG.hardenDurationMs).toBe(1_800_000);
    expect(DEFAULT_GUARD_CONFIG.closeDurationMs).toBe(86_400_000);
    expect(DEFAULT_GUARD_CONFIG.thresholds.signup_issued).toEqual({ harden: 8, close: 15 });
    expect(DEFAULT_GUARD_CONFIG.thresholds.calls).toEqual({ harden: 1200, close: null });
    expect(DEFAULT_GUARD_CONFIG.hardenDivisor).toBe(2);
    expect(DEFAULT_GUARD_CONFIG.signupHardened).toEqual({
      burstPerMin: 2,
      ipCooldownSec: 300,
      ipDailyCap: 2,
      emailLifetimeCap: 1,
    });
  });
});

describe("loadGuardConfig（KVからの読込と安全側フォールバック）", () => {
  it("KV未設定なら DEFAULT を返す", async () => {
    await env.CACHE.delete(GUARD_CONFIG_KEY);
    expect(await loadGuardConfig(env.CACHE)).toEqual(DEFAULT_GUARD_CONFIG);
  });

  it("DEFAULTと同値の投入は実効値を変えない", async () => {
    await env.CACHE.put(GUARD_CONFIG_KEY, JSON.stringify(DEFAULT_JSON));
    expect(await loadGuardConfig(env.CACHE)).toEqual(DEFAULT_GUARD_CONFIG);
    await env.CACHE.delete(GUARD_CONFIG_KEY);
  });

  it("破損JSONは握り潰して DEFAULT（防御を止めない）", async () => {
    await env.CACHE.put(GUARD_CONFIG_KEY, "not-json{");
    expect(await loadGuardConfig(env.CACHE)).toEqual(DEFAULT_GUARD_CONFIG);
    await env.CACHE.delete(GUARD_CONFIG_KEY);
  });

  it("正当な部分上書きは反映し、未指定項目は DEFAULT を保つ", async () => {
    await env.CACHE.put(
      GUARD_CONFIG_KEY,
      JSON.stringify({
        thresholds: { signup_issued: { harden: 5 } },
        signupHardened: { ipCooldownSec: 600 },
      }),
    );
    const cfg = await loadGuardConfig(env.CACHE);
    // 上書きされた項目
    expect(cfg.thresholds.signup_issued.harden).toBe(5);
    expect(cfg.signupHardened.ipCooldownSec).toBe(600);
    // 未指定の同一グループ内は DEFAULT を保持
    expect(cfg.thresholds.signup_issued.close).toBe(15);
    expect(cfg.signupHardened.burstPerMin).toBe(2);
    // 未指定の他グループは DEFAULT
    expect(cfg.windowMs).toBe(DEFAULT_GUARD_CONFIG.windowMs);
    expect(cfg.thresholds.calls).toEqual(DEFAULT_GUARD_CONFIG.thresholds.calls);
    await env.CACHE.delete(GUARD_CONFIG_KEY);
  });
});

describe("mergeGuardConfig（フィールド単位の検証）", () => {
  it("不正な型・0以下は個別にフォールバックする（全体を捨てない）", () => {
    const merged = mergeGuardConfig(DEFAULT_GUARD_CONFIG, {
      windowMs: -1, // 不正 → DEFAULT
      hardenDivisor: "x", // 不正 → DEFAULT
      closeDurationMs: 3_600_000, // 正当 → 採用
      thresholds: {
        signup_issued: { harden: 0, close: 20 }, // harden=0不正→DEFAULT(8) / close=20採用
        calls: { harden: 999 }, // 採用・close未指定→DEFAULT(null)
      },
    });
    expect(merged.windowMs).toBe(DEFAULT_GUARD_CONFIG.windowMs);
    expect(merged.hardenDivisor).toBe(DEFAULT_GUARD_CONFIG.hardenDivisor);
    expect(merged.closeDurationMs).toBe(3_600_000);
    expect(merged.thresholds.signup_issued.harden).toBe(8);
    expect(merged.thresholds.signup_issued.close).toBe(20);
    expect(merged.thresholds.calls).toEqual({ harden: 999, close: null });
  });

  it("close に明示 null を指定できる（直接閉鎖を無効化＝許容）", () => {
    const merged = mergeGuardConfig(DEFAULT_GUARD_CONFIG, {
      thresholds: { signup_issued: { close: null } },
    });
    expect(merged.thresholds.signup_issued.close).toBeNull();
    expect(merged.thresholds.signup_issued.harden).toBe(8);
  });

  it("空オブジェクトは DEFAULT と同値", () => {
    expect(mergeGuardConfig(DEFAULT_GUARD_CONFIG, {})).toEqual(DEFAULT_GUARD_CONFIG);
    expect(mergeGuardConfig(DEFAULT_GUARD_CONFIG, null)).toEqual(DEFAULT_GUARD_CONFIG);
  });
});
