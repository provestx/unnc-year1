import type { LearningSession } from "./domain";
import { latestAnswers } from "./completion";
import {
  learningHistoryStatus,
  learningHistoryStatusLabels,
} from "./history-status";

// Position comes from saved answers, never from a count or an invented cursor.
export function nextSavedQuestion(session: LearningSession) {
  const answers = latestAnswers(session);
  return session.source.questions.findIndex(
    (question) => !answers.get(question.questionId)?.text.trim(),
  );
}

export function learningContinuation(session: LearningSession) {
  const status = learningHistoryStatus(session);
  const next = nextSavedQuestion(session);
  const total = session.source.questions.length;
  const answers = latestAnswers(session);
  const answered = session.source.questions.filter((question) =>
    answers.get(question.questionId)?.text.trim(),
  ).length;
  const report = [
    "queued",
    "grading",
    "unknown",
    "graded",
    "needs_correction",
  ].includes(status);
  return {
    status,
    label: learningHistoryStatusLabels[status],
    detail: `已确认保存 ${answered}/${total} 题`,
    position: !report && next >= 0 ? `第 ${next + 1}/${total} 题` : null,
    action:
      session.readOnly || session.state !== "active"
        ? "history"
        : report
          ? "report"
          : "resume",
    actionLabel: report
      ? ["graded", "needs_correction"].includes(status)
        ? "查看批改报告"
        : "查看本轮批改状态"
      : next >= 0
        ? "继续作答"
        : "返回本轮核对并批改",
  } as const;
}
