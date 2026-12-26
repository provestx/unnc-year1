import { hasConfirmedGrade } from "./completion";
import type { Answer, LearningSession } from "./domain";
import type { LearningEvidence } from "./monitor";

// A saved answer is identified by its durable id, never by a read or a refresh.
// No recorded hint-access events exist in these sessions: conditions stay unknown.
export function answerEvidenceState(session: LearningSession, answer: Answer) {
  if (hasConfirmedGrade(answer)) return "graded" as const;
  if (answer.grade) return "unknown" as const;
  const job = session.job;
  if (!job?.answerIds.includes(answer.answerId))
    return "awaiting_grade" as const;
  if (
    job.state === "queued" ||
    job.state === "running" ||
    job.state === "validated"
  )
    return "grading" as const;
  if (job.state === "unknown" || job.delivery === "possibly_sent")
    return "unknown" as const;
  if (job.state === "failed") return "failed" as const;
  if (job.state === "cancelled") return "cancelled" as const;
  if (
    job.state === "complete" &&
    job.validatedGrade?.failures?.some(
      (item) =>
        item.answerId === answer.answerId &&
        item.questionId === answer.questionId,
    )
  )
    return "failed" as const;
  return "unknown" as const;
}
export function learningEvidence(
  sessions: readonly LearningSession[],
): LearningEvidence[] {
  const rows = new Map<string, LearningEvidence>();
  for (const session of sessions) {
    if (
      session.state !== "active" ||
      session.mode === "drill" ||
      session.mode === "understanding" ||
      session.guided
    )
      continue;
    // Append order is authoritative within one saved session, even when two
    // answers share a timestamp. Keep newer attempts first for stable ties.
    for (const answer of [...session.answers].reverse()) {
      const question = session.source.questions.find(
        (q) => q.questionId === answer.questionId,
      );
      if (!question || (!answer.text.trim() && answer.kind !== "dont_know"))
        continue;
      const grade = hasConfirmedGrade(answer) ? answer.grade : null;
      rows.set(`${session.sessionId}:${answer.answerId}`, {
        sessionId: session.sessionId,
        answerId: answer.answerId,
        questionId: answer.questionId,
        savedAt: answer.savedAt,
        ...(answer.kind ? { kind: answer.kind } : {}),
        state: answerEvidenceState(session, answer),
        verdict: grade?.verdict ?? null,
        feedback: grade?.feedback.slice(0, 300) ?? null,
        missingPoints: grade?.report?.missingPoints?.slice(0, 3) ?? null,
        omissionsLimited: (grade?.report?.missingPoints?.length ?? 0) > 3,
      });
    }
  }
  return [...rows.values()].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}
