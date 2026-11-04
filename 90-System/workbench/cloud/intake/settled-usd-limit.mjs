import { chinaDate } from "../../lib/beijing-time.mjs";

// This decision does not establish the provenance or completeness of a report.
// Only a trusted adapter with evidence of complete settled USD costs may call it.
// It does not reserve money; concurrent requests may exceed the limits.
export function settledUsdLimitDecision(report, now) {
  const timestamp = now instanceof Date ? now.getTime() : NaN;
  if (!Number.isFinite(timestamp) || !report || typeof report !== "object")
    return "unavailable";
  const day = chinaDate(now);
  const validMoney = (value) => Number.isSafeInteger(value) && value >= 0;
  if (
    report.currency !== "USD" ||
    report.day !== day ||
    report.month !== day.slice(0, 7) ||
    report.completeThrough !== timestamp ||
    !validMoney(report.dailyCostMicros) ||
    !validMoney(report.monthlyCostMicros) ||
    report.dailyCostMicros > report.monthlyCostMicros ||
    report.unresolvedAttempts !== 0
  )
    return "unavailable";
  return report.dailyCostMicros >= 5_000_000 ||
    report.monthlyCostMicros >= 100_000_000
    ? "limit"
    : "allow";
}
