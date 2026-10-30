import type { Answer, LearningSession } from "./domain";

// One user-initiated operation grades at most this many saved responses.
export const GRADE_BATCH_LIMIT = 4;

export function answerIsDontKnow(answer?: Pick<Answer, "kind"> | null) {
  return answer?.kind === "dont_know";
}
export function hasSavedResponse(
  answer?: Pick<Answer, "kind" | "text"> | null,
) {
  return Boolean(answer && (answerIsDontKnow(answer) || answer.text.trim()));
}
export function gradableAnswers(session: LearningSession) {
  const answers = latestAnswers(session);
  return session.source.questions.flatMap((q) => {
    const answer = answers.get(q.questionId);
    return answer &&
      !answerIsDontKnow(answer) &&
      answer.text.trim() &&
      !answer.grade
      ? [answer]
      : [];
  });
}

export function latestAnswers(session: LearningSession) {
  return new Map(session.answers.map((answer) => [answer.questionId, answer]));
}

export function allQuestionsAnswered(session: LearningSession) {
  const answers = latestAnswers(session);
  return (
    session.source.questions.length > 0 &&
    session.source.questions.every((question) =>
      Boolean(answers.get(question.questionId)?.text.trim()),
    )
  );
}
