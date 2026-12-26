import test from "node:test";
import assert from "node:assert/strict";
import {
  orderReviewQueue,
  projectReview,
  reviewKindFromReason,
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
  assert.equal(projectReview([a, same]).evidenceId, same.id);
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
test("queue ranks longer overdue and weaker items first, then interleaves sources", () => {
  const items = [
    {
      id: "a-fresh",
      date: "2026-10-12",
      originalDate: "2026-10-12",
      kind: "dont_know",
      source: "A",
      minutes: 2.5,
    },
    {
      id: "a-old-weak",
      date: "2026-10-01",
      originalDate: "2026-10-01",
      kind: "incorrect",
      source: "A",
      minutes: 2.5,
    },
    {
      id: "a-old-ok",
      date: "2026-10-01",
      originalDate: "2026-10-01",
      kind: "other",
      source: "A",
      minutes: 2.5,
    },
    {
      id: "b-old-partial",
      date: "2026-10-01",
      originalDate: "2026-10-01",
      kind: "partial",
      source: "B",
      minutes: 2.5,
    },
  ];
  assert.deepEqual(
    orderReviewQueue(items, "2026-10-13").map((item) => item.id),
    ["a-old-weak", "a-fresh", "b-old-partial", "a-old-ok"],
  );
  const daily = selectDailyReviews(items, "2026-10-13", 3, 25);
  assert.deepEqual(
    daily.selected.map((item) => item.id),
    ["a-old-weak", "a-fresh", "b-old-partial"],
  );
  assert.deepEqual(
    daily.deferred.map((item) => item.id),
    ["a-old-ok"],
  );
  const shuffled = [items[3], items[2], items[0], items[1]];
  assert.deepEqual(
    orderReviewQueue(shuffled, "2026-10-13").map((item) => item.id),
    orderReviewQueue(items, "2026-10-13").map((item) => item.id),
  );
});
test("reason copy maps onto weakness ranks used by the queue", () => {
  assert.equal(reviewKindFromReason("上次标记了不会"), "dont_know");
  assert.equal(reviewKindFromReason("上次没有答对"), "incorrect");
  assert.equal(reviewKindFromReason("上次有遗漏"), "partial");
  assert.equal(reviewKindFromReason("上次使用了提示，需要独立确认"), "hinted");
  assert.equal(reviewKindFromReason("到了建议复习时间"), "other");
});
test("overdue and weak items stay ahead of source rotation, including 不会", () => {
  const items = [
    {
      id: "seminar-carried-older",
      date: "2026-11-10",
      originalDate: "2026-10-20",
      reason: "到了建议复习时间",
      source: "seminar",
      minutes: 2.5,
    },
    {
      id: "e2e-uncarried",
      date: "2026-11-10",
      originalDate: "2026-10-28",
      reason: "到了建议复习时间",
      source: "e2e",
      minutes: 2.5,
    },
    {
      id: "seminar-carried-newer",
      date: "2026-11-10",
      originalDate: "2026-10-22",
      reason: "到了建议复习时间",
      source: "seminar",
      minutes: 2.5,
    },
    {
      id: "seminar-dont-know",
      date: "2026-11-10",
      originalDate: "2026-11-09",
      reason: "上次标记了不会",
      source: "seminar",
      minutes: 2.5,
    },
  ];
  assert.deepEqual(
    orderReviewQueue(items, "2026-11-10").map((item) => item.id),
    [
      "seminar-dont-know",
      "seminar-carried-older",
      "seminar-carried-newer",
      "e2e-uncarried",
    ],
  );
  const samePriority = [
    {
      id: "s-a",
      date: "2026-10-01",
      originalDate: "2026-10-01",
      kind: "other",
      source: "A",
      minutes: 2.5,
    },
    {
      id: "s-a2",
      date: "2026-10-01",
      originalDate: "2026-10-01",
      kind: "other",
      source: "A",
      minutes: 2.5,
    },
    {
      id: "s-b",
      date: "2026-10-01",
      originalDate: "2026-10-01",
      kind: "other",
      source: "B",
      minutes: 2.5,
    },
  ];
  assert.deepEqual(
    orderReviewQueue(samePriority, "2026-10-13").map((item) => item.id),
    ["s-a", "s-b", "s-a2"],
  );
});
