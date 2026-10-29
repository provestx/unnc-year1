import test from "node:test";
import assert from "node:assert/strict";
import {
  projectReview,
  selectDailyReviews,
} from "../lib/learning/review-scheduler.mjs";
const ev = (
  id,
  day,
  result,
  condition = "independent",
  order = Number(id),
) => ({ id, day, result, condition, order });
test("only independent feedback advances across separate days; bad outcomes restart", () => {
  const a = ev("1", "2026-10-01", "correct");
  const same = ev("2", "2026-10-01", "correct");
  const b = ev("3", "2026-10-04", "correct");
  assert.equal(projectReview([a, same]).date, "2026-10-04");
  assert.equal(projectReview([b, a, same]).date, "2026-10-11");
  assert.equal(
    projectReview([a, b, ev("4", "2026-10-05", "incorrect")]).date,
    "2026-10-06",
  );
  assert.equal(
    projectReview([
      a,
      b,
      ev("4", "2026-10-05", "incorrect"),
      ev("5", "2026-10-06", "correct"),
    ]).date,
    "2026-10-09",
  );
});
test("pending and unknown conditions do not imply correct or incorrect", () => {
  const a = ev("1", "2026-10-01", "correct");
  assert.equal(
    projectReview([a, ev("2", "2026-10-02", "pending")]).date,
    "2026-10-04",
  );
  assert.equal(
    projectReview([ev("1", "2026-10-01", "correct", "unknown")]),
    null,
  );
  assert.equal(
    projectReview([a, ev("2", "2026-10-02", "correct", "hinted")]).date,
    "2026-10-03",
  );
  assert.equal(
    projectReview([ev("1", "2026-10-01", "dont_know")]).date,
    "2026-10-02",
  );
});
test("replays are idempotent, conflicting ids are rejected", () => {
  const a = ev("1", "2026-10-01", "correct");
  assert.deepEqual(projectReview([a, a]), projectReview([a]));
  assert.throws(() => projectReview([a, { ...a, result: "incorrect" }]));
});
test("load cap retains overflow and original dates", () => {
  const items = Array.from({ length: 12 }, (_, i) => ({
    id: String(i).padStart(2, "0"),
    date: "2026-10-01",
    kind: "other",
    minutes: 2.5,
  }));
  const result = selectDailyReviews(items, "2026-10-02");
  assert.equal(result.selected.length, 10);
  assert.equal(result.deferred.length, 2);
  assert.equal(result.deferred[0].date, "2026-10-01");
});
