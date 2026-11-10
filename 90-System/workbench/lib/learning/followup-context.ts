import {
  guidedBasisSchema,
  usableGuidedPrompt,
  type FollowupCandidate,
  type LearningSession,
} from "./domain";

export type FollowupBasis = FollowupCandidate["basis"];
export type FollowupContext = {
  basis: FollowupBasis;
  question: string;
  answer: string;
  feedback: string;
  prompt: string;
  candidate: FollowupCandidate | null;
};

export const sameFollowupBasis = (
  left: FollowupBasis | undefined,
  right: FollowupBasis | undefined,
) =>
  !!left &&
  !!right &&
  left.sessionId === right.sessionId &&
  left.answerId === right.answerId;

// Display context comes only from a validated, authenticated owner session row.
// The dedicated followup-context read does not re-resolve originals or call a
// model. This does not grant availability: open still performs that check.
export function followupContext(
  parent: LearningSession,
  basis: FollowupBasis,
): FollowupContext | null {
  if (
    !guidedBasisSchema.safeParse(basis).success ||
    parent.sessionId !== basis.sessionId ||
    parent.mode === "drill"
  )
    return null;
  const answer = parent.answers.find(
    (item) => item.answerId === basis.answerId,
  );
  const question = parent.source.questions.find(
    (item) => item.questionId === answer?.questionId,
  );
  if (!answer?.grade || !question) return null;
  const latest = parent.answers
    .filter((item) => item.questionId === answer.questionId && item.grade)
    .at(-1);
  const usable =
    !parent.readOnly &&
    answer.grade.verdict !== "correct" &&
    latest?.answerId === answer.answerId &&
    usableGuidedPrompt(answer.grade.nextPrompt, question.prompt);
  return {
    basis,
    question: question.prompt,
    answer: answer.text,
    feedback: answer.grade.feedback,
    prompt: answer.grade.nextPrompt,
    candidate: usable
      ? {
          basis,
          source: {
            ...parent.source.selection,
            questionIds: [question.questionId],
          },
          questionId: question.questionId,
          prompt: answer.grade.nextPrompt,
          feedback: answer.grade.feedback,
        }
      : null,
  };
}
