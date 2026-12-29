import type { Answer } from "./domain";
import { hasConfirmedGrade } from "./completion";

export function shortReviewReason(answer: Answer) {
  if (answer.kind === "dont_know") return { rank: 0, label: "上次不会" };
  if (!hasConfirmedGrade(answer)) return null;
  if (answer.grade?.verdict === "incorrect")
    return { rank: 0, label: "上次答错" };
  if (
    answer.grade?.verdict === "partial" ||
    answer.grade?.report?.missingPoints?.length
  )
    return { rank: 1, label: "有遗漏" };
  if (answer.grade?.verdict === "correct" && answer.condition === "hinted")
    return { rank: 1, label: "用过提示" };
  return null;
}

// Never move a suggestion to make up a pair. The server has already
// applied the account's daily capacity and excluded obsolete evidence.
export function shortReviewItems<T extends { answer: Answer; date: string }>(
  eligible: T[],
) {
  const ranked = eligible
    .flatMap((item) => {
      const reason = shortReviewReason(item.answer);
      return reason ? [{ ...item, reason }] : [];
    })
    .sort(
      (a, b) => a.date.localeCompare(b.date) || a.reason.rank - b.reason.rank,
    );
  return ranked.filter((item) => item.date === ranked[0]?.date).slice(0, 2);
}

export function reviewDayLabel(date: string, today: string) {
  if (date === today) return "今天";
  if (Date.parse(date) - Date.parse(today) === 86400000) return "明天";
  return date.slice(0, 4) === today.slice(0, 4)
    ? Number(date.slice(5, 7)) + " 月 " + Number(date.slice(8)) + " 日"
    : date;
}
