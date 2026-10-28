import type { LearningSession } from "./domain";

export const learningHistoryStatuses = [
  "awaiting_answers",
  "awaiting_grade",
  "queued",
  "grading",
  "failed",
  "unknown",
  "cancelled",
  "partial",
  "graded",
  "needs_correction",
  "not_known",
] as const;
export type LearningHistoryStatus = (typeof learningHistoryStatuses)[number];

export const learningHistoryStatusLabels: Record<
  LearningHistoryStatus,
  string
> = {
  awaiting_answers: "待继续作答",
  awaiting_grade: "待提交批改",
  queued: "排队批改中",
  grading: "批改中",
  failed: "批改失败",
  unknown: "批改结果待确认",
  cancelled: "批改已取消",
  partial: "部分已批改",
  graded: "已批改完成",
  needs_correction: "已批改 · 待补答",
  not_known: "已记录不会",
};

// Project only persisted state. A previous grade cannot settle a newer job or
// a newer answer; validated output is not complete until its commit succeeds.
export function learningHistoryStatus(
  session: LearningSession,
): LearningHistoryStatus {
  const job = session.job;
  if (job?.state === "queued") return "queued";
  if (job?.state === "running" || job?.state === "validated") return "grading";
  if (job?.state === "unknown" || job?.delivery === "possibly_sent")
    return "unknown";
  if (job?.state === "failed") return "failed";
  if (job?.state === "cancelled") return "cancelled";
  const latest = new Map(
    session.answers.map((answer) => [answer.questionId, answer]),
  );
  const answers = session.source.questions.map((question) =>
    latest.get(question.questionId),
  );
  if (
    job?.state === "complete" &&
    job.validatedGrade?.failures?.some(
      (item) => latest.get(item.questionId)?.answerId === item.answerId,
    )
  )
    return answers.some((answer) => answer?.grade) ? "partial" : "failed";
  const allGraded =
    answers.length > 0 &&
    answers.every((answer) => answer?.text.trim() && answer.grade);
  if (allGraded && job?.state === "complete")
    return session.guided?.state === "needs_correction"
      ? "needs_correction"
      : "graded";
  if (allGraded) return "unknown";
  if (answers.some((answer) => answer?.grade)) return "partial";
  if (
    answers.some((answer) => answer?.kind === "dont_know") &&
    !answers.some(
      (answer) => answer?.kind !== "dont_know" && answer?.text.trim(),
    )
  )
    return "not_known";
  return answers.length > 0 && answers.every((answer) => answer?.text.trim())
    ? "awaiting_grade"
    : "awaiting_answers";
}
