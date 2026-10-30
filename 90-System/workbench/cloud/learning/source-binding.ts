import type { LearningModelRequest } from "./ports";

// Called only with the current, authorized and source-fingerprint-verified
// request. Stored references identify the original question's source and do
// not assert that the model cited or consulted any particular passage.
export function bindGradeSources(
  value: unknown,
  request: LearningModelRequest,
): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const root = value as Record<string, unknown>;
  if (!Array.isArray(root.items)) return value;
  return {
    ...root,
    items: root.items.map((entry: unknown) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry))
        return entry;
      const item = entry as Record<string, unknown>;
      // Claimed provenance stays unrecognized by the strict grade schema.
      if (Object.hasOwn(item, "sourceOrigin")) return item;
      const answers = request.answers.filter(
        (answer) =>
          answer.answerId === item.answerId &&
          answer.questionId === item.questionId,
      );
      const questions = request.source.questions.filter(
        (question) => question.questionId === item.questionId,
      );
      if (answers.length !== 1 || questions.length !== 1) return item;
      if (Object.hasOwn(item, "sources")) return item;
      if (!questions[0].sources.length) return item;
      return {
        ...item,
        sources: structuredClone(questions[0].sources),
      };
    }),
  };
}
