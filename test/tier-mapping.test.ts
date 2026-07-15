// ティア→レート制限マッピング（ティアv0.2）＋402エンベロープ基本形の自己テスト。T-302・D-060/D-061。
// 対外の公表値は docs_pages.ts `PRICING` が正・本表は技術ガード値の正。両者の整合はここで担保する。
import { describe, expect, it } from "vitest";
import { limitsForTier, nextTierUp, TIER_ORDER, TIER_SPECS, type TierSpec } from "../src/auth/keys";
import { ERROR_STATUS } from "../src/core/envelope";

/** noUncheckedIndexedAccess 下で TierSpec を確定的に引く（未定義は即失敗） */
function spec(tier: string): TierSpec {
  const s = TIER_SPECS[tier];
  if (!s) throw new Error(`未定義ティア: ${tier}`);
  return s;
}

describe("ティア定義: v0.2の5ティアが揃う", () => {
  it("Free/Starter/Pro/Business/Enterprise が定義され、昇順TIER_ORDERと一致する", () => {
    expect(Object.keys(TIER_SPECS).sort()).toEqual(
      ["business", "enterprise", "free", "pro", "starter"].sort(),
    );
    expect([...TIER_ORDER]).toEqual(["free", "starter", "pro", "business", "enterprise"]);
  });
});

describe("ティア→レート制限マッピング", () => {
  it("Freeは既定どおり 100req/日・60req/分（回帰）", () => {
    expect(limitsForTier("free")).toMatchObject({ daily: 100, burstPerMin: 60 });
  });

  it("日次ガード・バーストは上位ほど大きい（優先レートの実体）", () => {
    const daily = TIER_ORDER.map((t) => spec(t).daily);
    const burst = TIER_ORDER.map((t) => spec(t).burstPerMin);
    for (let i = 1; i < daily.length; i++) {
      expect(daily[i]).toBeGreaterThan(daily[i - 1] as number);
      expect(burst[i]).toBeGreaterThanOrEqual(burst[i - 1] as number);
    }
  });

  it("優先レートは Pro 以上に付く", () => {
    expect(spec("free").priority).toBe(false);
    expect(spec("starter").priority).toBe(false);
    expect(spec("pro").priority).toBe(true);
    expect(spec("business").priority).toBe(true);
    expect(spec("enterprise").priority).toBe(true);
  });

  it("月間含有枠は公表値と一致（Free/Enterpriseは枠なし=null）", () => {
    expect(spec("free").monthlyQuota).toBeNull();
    expect(spec("starter").monthlyQuota).toBe(10_000);
    expect(spec("pro").monthlyQuota).toBe(100_000);
    expect(spec("business").monthlyQuota).toBe(500_000);
    expect(spec("enterprise").monthlyQuota).toBeNull();
  });

  it("日次ガードは月間枠を偶等分した日次相当より厚い（バースト利用を許容）", () => {
    for (const t of ["starter", "pro", "business"] as const) {
      const q = spec(t).monthlyQuota as number;
      expect(spec(t).daily).toBeGreaterThan(q / 30);
    }
  });

  it("有償3ティアには Stripe lookup_key が付き、Free/Enterpriseには付かない", () => {
    expect(spec("free").stripeLookupKey).toBeNull();
    expect(spec("starter").stripeLookupKey).toBe("hojincheck_starter_monthly");
    expect(spec("pro").stripeLookupKey).toBe("hojincheck_pro_monthly");
    expect(spec("business").stripeLookupKey).toBe("hojincheck_business_monthly");
    expect(spec("enterprise").stripeLookupKey).toBeNull();
  });

  it("未知ティアは Free の制限へ倒す（安全側）", () => {
    expect(limitsForTier("bogus")).toMatchObject({ daily: 100, burstPerMin: 60 });
  });
});

describe("超過時の上位案内先（nextTierUp）", () => {
  it("1つ上位を返し、最上位・未知は null", () => {
    expect(nextTierUp("free")).toBe("starter");
    expect(nextTierUp("starter")).toBe("pro");
    expect(nextTierUp("pro")).toBe("business");
    expect(nextTierUp("business")).toBe("enterprise");
    expect(nextTierUp("enterprise")).toBeNull();
    expect(nextTierUp("bogus")).toBeNull();
  });
});

describe("402エンベロープ基本形（課金開始時の超過上位案内用に整備）", () => {
  it("PAYMENT_REQUIRED が 402 にマップされる（現行は未配線＝超過は429のまま）", () => {
    expect(ERROR_STATUS.PAYMENT_REQUIRED).toBe(402);
    expect(ERROR_STATUS.RATE_LIMITED).toBe(429);
  });
});
