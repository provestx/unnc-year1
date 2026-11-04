import { test } from "node:test";
import assert from "node:assert/strict";
import { settledUsdLimitDecision as decide } from "../cloud/intake/settled-usd-limit.mjs";

const now = new Date("2026-11-30T16:00:00Z");
const report = () => ({
  currency: "USD",
  day: "2026-12-01",
  month: "2026-12",
  completeThrough: now.getTime(),
  dailyCostMicros: 4_999_999,
  monthlyCostMicros: 99_999_999,
  unresolvedAttempts: 0,
});

test("settled costs below both limits allow, and either exact limit blocks", () => {
  assert.equal(decide(report(), now), "allow");
  assert.equal(
    decide({ ...report(), dailyCostMicros: 5_000_000 }, now),
    "limit",
  );
  assert.equal(
    decide({ ...report(), monthlyCostMicros: 100_000_000 }, now),
    "limit",
  );
});

test("missing, stale, inconsistent or unresolved evidence fails closed", () => {
  for (const value of [
    null,
    { ...report(), day: "2026-11-30" },
    { ...report(), month: "2026-11" },
    { ...report(), completeThrough: now.getTime() - 1 },
    { ...report(), currency: "CNY" },
    { ...report(), unresolvedAttempts: 1 },
    { ...report(), dailyCostMicros: -1 },
    { ...report(), dailyCostMicros: 1.5 },
    { ...report(), dailyCostMicros: 10, monthlyCostMicros: 9 },
  ])
    assert.equal(decide(value, now), "unavailable");
  assert.equal(decide(report(), new Date(NaN)), "unavailable");
});
