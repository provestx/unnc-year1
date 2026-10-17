import type { LearningSession } from "./domain";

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
