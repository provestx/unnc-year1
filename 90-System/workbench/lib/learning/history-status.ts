import { hasConfirmedGrade, latestAnswers } from "./completion";
import {
  isGuidedUnknownAnswer,
  type Answer,
  type LearningSession,
} from "./domain";

export function recordedDontKnow(answer: Answer | undefined, guided: boolean) {
  return (
    answer?.kind === "dont_know" || (guided && isGuidedUnknownAnswer(answer))
  );
}

export function followupStateLabel(state?: LearningSession["followupState"]) {
  return state === "paused" ? "稍后继续" : state === "ended" ? "已结束" : "";
}

export function learningAnswerCounts(session: LearningSession) {
  const latest = latestAnswers(session);
  let answeredQuestions = 0,
    dontKnowQuestions = 0,
    incorrectQuestions = 0,
    gradedQuestions = 0;
  for (const { questionId } of session.source.questions) {
    const answer = latest.get(questionId);
    if (recordedDontKnow(answer, !!session.guided)) dontKnowQuestions++;
    else if (answer?.text.trim()) {
      answeredQuestions++;
      if (hasConfirmedGrade(answer)) {
        gradedQuestions++;
        if (answer.grade?.verdict === "incorrect") incorrectQuestions++;
      }
    }
  }
  const totalQuestions = session.source.questions.length;
  return {
    answeredQuestions,
    dontKnowQuestions,
    gradedQuestions,
    totalQuestions,
    incorrectQuestions,
    hasFeedback: totalQuestions > 0 && gradedQuestions === totalQuestions,
  };
}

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

export function pendingGradeLabel(status?: LearningHistoryStatus) {
  if (status === "unknown") return "暂无反馈";
  if (status === "failed" || status === "cancelled") return "未批改";
  return ["awaiting_grade", "awaiting_answers", "queued", "grading"].includes(
    status ?? "",
  )
    ? "待批改"
    : "待核对";
}

export const learningHistoryStatusLabels: Record<
  LearningHistoryStatus,
  string
> = {
  awaiting_answers: "待继续作答",
  awaiting_grade: "待提交批改",
  queued: "排队批改中",
  grading: "批改中",
  failed: "批改失败",
  unknown: "暂未收到反馈",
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
  if (session.guided && recordedDontKnow(session.answers.at(-1), true))
    return "not_known";
  if (
    job?.state === "unknown" ||
    job?.delivery === "possibly_sent" ||
    job?.failureCode === "GRADE_UNCERTAIN"
  )
    return "unknown";
  if (job?.state === "failed") return "failed";
  if (job?.state === "cancelled") return "cancelled";
  const latest = latestAnswers(session);
  const answers = session.source.questions.map((question) =>
    latest.get(question.questionId),
  );
  if (
    job?.state === "complete" &&
    job.validatedGrade?.failures?.some(
      (item) => latest.get(item.questionId)?.answerId === item.answerId,
    )
  )
    return answers.some(hasConfirmedGrade) ? "partial" : "failed";
  const allGraded =
    answers.length > 0 &&
    answers.every((answer) => answer?.text.trim() && hasConfirmedGrade(answer));
  if (allGraded && job?.state === "complete")
    return session.guided?.state === "needs_correction"
      ? "needs_correction"
      : "graded";
  if (allGraded) return "unknown";
  if (answers.some(hasConfirmedGrade)) return "partial";
  if (answers.some((answer) => answer?.grade?.formatIssues?.length))
    return "unknown";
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
