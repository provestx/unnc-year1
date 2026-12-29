import type { LearningSession } from "./domain";
import { latestAnswers, hasSavedResponse, gradableAnswers } from "./completion";
import { learningProgress } from "./progress";
import {
  learningHistoryStatus,
  learningAnswerCounts,
  recordedDontKnow,
  followupStateLabel,
  learningHistoryStatusLabels,
} from "./history-status";

// Position comes from saved answers, never from a count or an invented cursor.
export function nextSavedQuestion(session: LearningSession) {
  const answers = latestAnswers(session);
  return session.source.questions.findIndex(
    (question) =>
      !hasSavedResponse(answers.get(question.questionId)) &&
      !recordedDontKnow(answers.get(question.questionId), !!session.guided),
  );
}

export function learningContinuation(session: LearningSession) {
  const status = learningHistoryStatus(session);
  const next = nextSavedQuestion(session);
  const total = session.source.questions.length;
  const { answeredQuestions, dontKnowQuestions } =
    learningAnswerCounts(session);
  const answered = answeredQuestions + dontKnowQuestions;
  // A partial result can be a perfectly valid subset. Keep blank questions
  // resumable, but never treat invalid feedback as an unsubmitted answer.
  const needsReview =
    status === "partial" && learningProgress(session)?.needsReview;
  const resultsOnly =
    next < 0 &&
    (status === "not_known" ||
      (status === "partial" &&
        !needsReview &&
        !gradableAnswers(session).length));
  const report =
    ["queued", "grading", "unknown", "graded", "needs_correction"].includes(
      status,
    ) ||
    resultsOnly ||
    needsReview;
  const guidedCorrection =
    session.guided?.state === "needs_correction" &&
    status === "needs_correction";
  return {
    status,
    label:
      followupStateLabel(session.followupState) ||
      learningHistoryStatusLabels[status],
    detail: `已确认保存 ${answered}/${total} 题${dontKnowQuestions ? ` · 不会 ${dontKnowQuestions} 题` : ""}`,
    position: !report && next >= 0 ? `第 ${next + 1}/${total} 题` : null,
    action:
      session.readOnly || session.state !== "active"
        ? "history"
        : session.followupState ||
            guidedCorrection ||
            (session.guided && (status === "not_known" || status === "unknown"))
          ? "resume"
          : report
            ? "report"
            : "resume",
    actionLabel:
      session.followupState === "ended"
        ? "查看已结束的练习"
        : session.followupState === "paused" ||
            (session.guided && status === "not_known")
          ? "继续错题追问"
          : session.guided && status === "unknown"
            ? "查看检查进度"
            : guidedCorrection
              ? "继续补答"
              : resultsOnly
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
