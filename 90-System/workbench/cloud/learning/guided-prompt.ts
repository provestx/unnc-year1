import type { LearningModelRequest } from "./ports";

// Keep the original template catalogue and the exact provider envelope of
// pre-existing jobs intact for receipt recovery. Only versioned drill answers
// use this rule. Student text is never interpolated into the instruction.
export function guidedPrompt(
  guided: LearningModelRequest["guided"],
  versioned: boolean,
) {
  return (
    guided && {
      prompt: guided.prompt,
      questionId: guided.questionId,
      state: guided.state,
      ...(versioned
        ? {
            gradingRule:
              "When guided.priorAnswers exists, these are verbatim previous student responses to THIS small question. Grade them together in order with the current answer text as ONE answer. Recheck each claim against sourceText. Give credit for earlier correct points without requiring repetition. Never infer missing student claims from the source or resolve contradictions silently. Explain unresolved contradictions and do not pass them. Without priorAnswers assess only the current answer text. Always include 1–3 keyPoints and nextPrompt on the item. For a partial guided verdict also include guidedPoints inside that same item, with two nonempty arrays of short strings, passed (specific points the student already got right) and missing (what is still missing or incorrect), up to 5 per list, 300 characters per point. Omit guidedPoints on other verdicts. Never treat a missing point as already answered.",
            priorAnswers: guided.priorAnswers,
          }
        : {}),
    }
  );
}
