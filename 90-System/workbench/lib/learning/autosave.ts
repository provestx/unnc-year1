import type { LearningSession } from "./domain";
import { latestAnswers } from "./completion";

export const ANSWER_DEBOUNCE_MS = 250;
export const answerEditorText = (text?: string) => (text?.trim() ? text : "");

export type RecallDraftSnapshot = {
  revision: string;
  drafts: Record<string, string>;
  kinds: Record<string, "text" | "dont_know">;
  conditions: Record<string, "unknown" | "independent" | "hinted">;
  ids: string[];
};

function submittedKind(
  answer: { kind?: string; text?: string } | undefined,
): "text" | "dont_know" {
  return answer?.kind === "dont_know" ? "dont_know" : "text";
}

function hasSubmittedAnswer(
  answer: { kind?: string; text?: string } | undefined,
) {
  return Boolean(
    answer && (answer.kind === "dont_know" || answerEditorText(answer.text)),
  );
}

// Restore only in-progress edits for the current revision. A later confirmed
// snapshot must keep its submitted answers, even if an older tab draft remains.
export function shouldRestoreRecallDraft(
  restored: RecallDraftSnapshot | null | undefined,
  questionId: string,
  sessionRevision: string,
  saved: Map<string, { kind?: string; text?: string; condition?: string }>,
) {
  if (!restored?.ids.includes(questionId)) return false;
  const confirmed = saved.get(questionId);
  if (!hasSubmittedAnswer(confirmed)) return true;
  if (restored.revision !== sessionRevision) return false;
  const kind = restored.kinds[questionId];
  const condition = restored.conditions[questionId] ?? "unknown";
  if (
    kind === submittedKind(confirmed) &&
    condition === (confirmed?.condition ?? "unknown") &&
    (kind === "dont_know" ||
      answerEditorText(restored.drafts[questionId]) ===
        answerEditorText(confirmed?.text))
  )
    return false;
  return true;
}

// One revision-bound write at a time, but debounce belongs to the edit, not
// to its position in the queue. Already settled edits drain without another
// full debounce after every confirmed answer. Only the newest text is sent.
export function nextAnswerSave(
  session: LearningSession,
  drafts: Record<string, string>,
  editedAt: ReadonlyMap<string, number>,
  now: number,
  kinds: Record<string, "text" | "dont_know"> = {},
  conditions: Record<string, "unknown" | "independent" | "hinted"> = {},
) {
  const saved = latestAnswers(session);
  const dirty = session.source.questions
    .filter(
      ({ questionId }) =>
        (kinds[questionId] ?? "text") !==
          (saved.get(questionId)?.kind === "dont_know"
            ? "dont_know"
            : "text") ||
        (conditions[questionId] ?? "unknown") !==
          (saved.get(questionId)?.condition ?? "unknown") ||
        (kinds[questionId] !== "dont_know" &&
          answerEditorText(drafts[questionId]) !==
            answerEditorText(saved.get(questionId)?.text)),
    )
    .map(({ questionId }) => ({
      questionId,
      readyAt: (editedAt.get(questionId) ?? now) + ANSWER_DEBOUNCE_MS,
    }))
    .sort((a, b) => a.readyAt - b.readyAt);
  const next = dirty[0];
  return (
    next && {
      questionId: next.questionId,
      delay: Math.max(0, next.readyAt - now),
    }
  );
}
