// A deterministic recommendation, never a claim about long-term mastery.
// Inputs must be persisted, source-verified evidence supplied by the server.
const intervals = [3, 7, 14, 30];
const isoDay = /^\d{4}-\d{2}-\d{2}$/;
function validDay(day) {
  if (typeof day !== "string" || !isoDay.test(day)) return false;
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === day;
}
function addDays(day, days) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
/** Project one source-version/question's immutable evidence in chronological order. */
export function projectReview(events) {
  const unique = new Map();
  for (const event of events) {
    if (
      !event.id ||
      !validDay(event.day) ||
      !validDay(event.anchorDay ?? event.day) ||
      !Number.isSafeInteger(event.order)
    )
      throw new Error("Invalid review evidence");
    const previous = unique.get(event.id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(event))
      throw new Error("Conflicting review evidence");
    unique.set(event.id, event);
  }
  let stage = -1;
  let lastIndependentDay = null;
  let suggestion = null;
  for (const event of [...unique.values()].sort(
    (a, b) => a.order - b.order || a.id.localeCompare(b.id),
  )) {
    const anchorDay = event.anchorDay ?? event.day;
    if (
      event.result === "dont_know" ||
      event.result === "incorrect" ||
      event.result === "partial"
    ) {
      stage = -1;
      lastIndependentDay = null;
      suggestion = {
        date: addDays(anchorDay, 1),
        reason:
          event.result === "dont_know"
            ? "上次标记了不会"
            : event.result === "partial"
              ? "上次有遗漏"
              : "上次没有答对",
        evidenceId: event.id,
      };
    } else if (event.result === "correct" && event.condition === "hinted") {
      stage = -1;
      lastIndependentDay = null;
      suggestion = {
        date: addDays(anchorDay, 1),
        reason: "上次使用了提示，需要独立确认",
        evidenceId: event.id,
      };
    } else if (
      event.result === "correct" &&
      event.condition === "independent"
    ) {
      if (lastIndependentDay !== event.day) {
        stage = Math.min(stage + 1, intervals.length - 1);
        lastIndependentDay = event.day;
        suggestion = {
          date: addDays(anchorDay, intervals[stage]),
          reason: "到了建议复习时间",
          evidenceId: event.id,
        };
      }
    } else if (
      !["pending", "unknown", "failed", "correct"].includes(event.result)
    ) {
      throw new Error("Invalid review result");
    }
  }
  return suggestion && { ...suggestion, stage };
}
/** Limit today's suggested work without changing the original recommendation. */
export function selectDailyReviews(
  items,
  today,
  maxItems = 10,
  maxMinutes = 25,
) {
  if (
    !validDay(today) ||
    !Number.isInteger(maxItems) ||
    maxItems < 1 ||
    !Number.isFinite(maxMinutes) ||
    maxMinutes <= 0
  )
    throw new Error("Invalid daily review limits");
  const priority = { dont_know: 0, incorrect: 0, partial: 1, other: 2 };
  const due = items
    .filter((item) => validDay(item.date) && item.date <= today)
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        (priority[a.kind] ?? 2) - (priority[b.kind] ?? 2) ||
        a.id.localeCompare(b.id),
    );
  const selected = [],
    deferred = [];
  let minutes = 0;
  for (const item of due) {
    const duration =
      Number.isFinite(item.minutes) && item.minutes > 0 ? item.minutes : 2.5;
    if (selected.length < maxItems && minutes + duration <= maxMinutes) {
      selected.push(item);
      minutes += duration;
    } else deferred.push(item);
  }
  return { selected, deferred, estimatedMinutes: minutes };
}
