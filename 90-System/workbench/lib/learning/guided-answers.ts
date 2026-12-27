import { z } from "zod";
import { hasConfirmedGrade } from "./completion";
import {
  guidedSchema,
  LearningError,
  type Answer,
  type GuidedSubmission,
  type LearningSession,
} from "./domain";

export const guidedModelSchema = guidedSchema.extend({
  // Assembled on the server from this session only. Never accept prior text
  // in a save or a grade request, or persist a second copy in each answer.
  priorAnswers: z.array(z.string().min(1).max(8000)).min(1).max(99).optional(),
});

export function defaultGuidedTarget(
  answers: readonly Answer[],
): GuidedSubmission {
  const last = answers.findLast((answer) => answer.grade);
  return last?.grade?.verdict === "partial" && hasConfirmedGrade(last)
    ? { mode: "supplement", baseAnswerId: last.answerId }
    : { mode: "full" };
}

export function sameGuidedTarget(a: GuidedSubmission, b: GuidedSubmission) {
  return a.mode === "full"
    ? b.mode === "full"
    : b.mode === "supplement" && a.baseAnswerId === b.baseAnswerId;
}

export function validGuidedVersions(session: {
  answers: readonly Answer[];
  guided?: { questionId: string; state?: string };
  guidedDraft?: LearningSession["guidedDraft"];
}) {
  let lastGraded: Answer | undefined;
  const ids = new Set<string>();
  const valid = (target: GuidedSubmission) =>
    target.mode === "full" ||
    (lastGraded?.answerId === target.baseAnswerId &&
      lastGraded.grade?.verdict === "partial" &&
      hasConfirmedGrade(lastGraded));
  for (const answer of session.answers) {
    if (
      ids.has(answer.answerId) ||
      ((answer.grade?.keyPoints?.length ?? 0) > 3 &&
        !answer.guidedSubmission) ||
      (answer.grade?.guidedPoints && !session.guided)
    )
      return false;
    ids.add(answer.answerId);
    if (
      answer.guidedSubmission &&
      (!session.guided ||
        answer.questionId !== session.guided.questionId ||
        answer.condition !== "hinted" ||
        !answer.text.trim() ||
        !valid(answer.guidedSubmission))
    )
      return false;
    if (answer.grade) lastGraded = answer;
  }
  return (
    !session.guidedDraft ||
    Boolean(
      session.guided &&
      session.guided.state !== "passed" &&
      session.guidedDraft.text.trim() &&
      valid(session.guidedDraft.target),
    )
  );
}

// Follow only the approved partial-answer chain. A full rewrite deliberately
// breaks the chain. Neither feedback, key points nor the parent recall answer
// are student contributions to this small question.
export function guidedPriorAnswers(
  answers: readonly Answer[],
  target: GuidedSubmission | undefined,
) {
  const prior: Answer[] = [];
  for (
    let i = answers.length - 1;
    i >= 0 && target?.mode === "supplement";
    i--
  ) {
    const answer = answers[i];
    if (answer.answerId !== target.baseAnswerId) continue;
    if (answer.grade?.verdict !== "partial" || !hasConfirmedGrade(answer))
      throw new LearningError("INVALID_INPUT", 422);
    prior.unshift(answer);
    target = answer.guidedSubmission;
  }
  if (target?.mode === "supplement")
    throw new LearningError("INVALID_INPUT", 422);
  return prior;
}

export function guidedForModel(session: LearningSession) {
  if (!session.guided) return undefined;
  const prior = guidedPriorAnswers(
    session.answers,
    session.answers.at(-1)?.guidedSubmission,
  );
  return prior.length
    ? { ...session.guided, priorAnswers: prior.map((answer) => answer.text) }
    : session.guided;
}
