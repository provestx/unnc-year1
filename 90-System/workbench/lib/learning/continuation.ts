import type { LearningSession } from "./domain";
import { latestAnswers, hasSavedResponse, gradableAnswers } from "./completion";
import {
  learningHistoryStatus,
  learningHistoryStatusLabels,
} from "./history-status";

// Position comes from saved answers, never from a count or an invented cursor.
export function nextSavedQuestion(session: LearningSession) {
  const answers = latestAnswers(session);
  return session.source.questions.findIndex(
    (question) => !hasSavedResponse(answers.get(question.questionId)),
  );
}

export function learningContinuation(session: LearningSession) {
  const status = learningHistoryStatus(session);
  const next = nextSavedQuestion(session);
  const total = session.source.questions.length;
  const answers = latestAnswers(session);
  const answered = session.source.questions.filter((question) =>
    hasSavedResponse(answers.get(question.questionId)),
  ).length;
  const report =
    ["queued", "grading", "unknown", "graded", "needs_correction"].includes(
      status,
    ) ||
    (status === "not_known" && next < 0) ||
    (status === "partial" &&
      (Boolean(session.job?.validatedGrade?.failures?.length) ||
        gradableAnswers(session).length === 0));
  const guidedCorrection =
    session.guided?.state === "needs_correction" &&
    status === "needs_correction";
  return {
    status,
    label: learningHistoryStatusLabels[status],
    detail: `已确认保存 ${answered}/${total} 题${session.source.questions.some((q) => answers.get(q.questionId)?.kind === "dont_know") ? ` · 不会 ${session.source.questions.filter((q) => answers.get(q.questionId)?.kind === "dont_know").length} 题` : ""}`,
    position: !report && next >= 0 ? `第 ${next + 1}/${total} 题` : null,
    action:
      session.readOnly || session.state !== "active"
        ? "history"
        : guidedCorrection
          ? "resume"
          : report
            ? "report"
            : "resume",
    actionLabel: guidedCorrection
      ? "继续补答"
      : status === "not_known" && report

        ? "查看本轮结果"
        : report
          ? ["graded", "needs_correction"].includes(status)
            ? "查看批改报告"
            : "查看本轮批改状态"
          : next >= 0
            ? "继续作答"
            : "返回本轮核对并批改",
  } as const;
}
