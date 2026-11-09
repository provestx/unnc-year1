import type { CourseMonitoring, LearningEvidence } from "./monitor";

export type MonitorMaterial = CourseMonitoring["materials"][number];
export type QuestionStatus =
  "dont_know" | "review" | "feedback" | "pending" | "unpracticed" | "unknown";

// Points cover the current source; evidence is a capped list of saved answers.
// Never infer an unpracticed question from absence in that capped list.
export function projectMonitorMaterial(material: MonitorMaterial) {
  const questions = material.points.map((point) => {
    const records = material.evidence
      .filter((row) => row.questionId === point.questionId)
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    const latest = records[0] as
      (LearningEvidence & { kind?: "text" | "dont_know" }) | undefined;
    const current = records.find((row) => row.answerId === point.answerId);
    const latestHidden = Boolean(
      (material.evidenceLimited &&
        latest &&
        point.answerId &&
        latest.answerId !== point.answerId) ||
      (point.pending &&
        (!latest || (latest.state === "graded" && latest.verdict))) ||
      (material.evidenceLimited &&
        !latest &&
        point.state === "pending" &&
        !point.pending &&
        point.answerId),
    );
    const currentBlank = Boolean(
      point.state === "untested" && !point.pending && point.answerId,
    );
    let status: QuestionStatus = "unknown";
    if (material.available) {
      if (point.state === "untested" && !point.pending && point.answerId)
        status = "unpracticed";
      else if (latestHidden) status = "unknown";
      else if (latest?.kind === "dont_know") status = "dont_know";
      else if (
        point.pending ||
        (latest && (latest.state !== "graded" || !latest.verdict))
      )
        status = "pending";
      else if (latest?.state === "graded" && latest.verdict)
        status =
          latest.verdict !== "correct" || latest.missingPoints?.length
            ? "review"
            : "feedback";
      else if (point.state === "review") status = "review";
      else if (point.state === "initial") status = "feedback";
      else if (point.state === "pending") status = "pending";
      else if (point.state === "untested") status = "unpracticed";
    }
    // The summary can refer to a graded answer older than a pending attempt.
    const report =
      currentBlank || latestHidden
        ? null
        : status === "pending"
          ? latest && (latest.state !== "graded" || !latest.verdict)
            ? latest
            : null
          : (latest ?? current ?? null);
    return {
      point,
      status,
      records,
      history: records.filter(
        (row) =>
          !report ||
          row.answerId !== report.answerId ||
          row.sessionId !== report.sessionId,
      ),
      report,
      feedback:
        status === "review" || status === "feedback"
          ? (report?.feedback ?? point.feedback)
          : null,
      missingPoints:
        status === "review" ? (report?.missingPoints ?? null) : null,
      // Only use the summary target when it describes the displayed result.
      target: currentBlank
        ? null
        : (report ??
          (!latestHidden &&
          status !== "pending" &&
          point.sessionId &&
          point.answerId
            ? { sessionId: point.sessionId, answerId: point.answerId }
            : null)),
    };
  });
  const counts = {
    practiced: questions.filter((q) =>
      ["review", "feedback", "pending"].includes(q.status),
    ).length,
    review: questions.filter(
      (q) => q.status === "review" || q.status === "dont_know",
    ).length,
    dontKnow: questions.filter((q) => q.status === "dont_know").length,
    pending: questions.filter((q) => q.status === "pending").length,
    unpracticed: questions.filter((q) => q.status === "unpracticed").length,
  };
  return { material, questions, counts };
}

export function monitorReadMessage(status: number, code = "") {
  if (status === 401 || (status === 403 && code === "FORBIDDEN"))
    return "没有权限读取掌握情况。";
  return "掌握情况读取失败，请重试。";
}

export const pendingLabels: Record<LearningEvidence["state"], string> = {
  graded: "反馈不完整",
  awaiting_grade: "待提交批改",
  grading: "批改中",
  failed: "该题批改未完成",
  unknown: "批改结果未知",
  cancelled: "批改已取消",
};
