export const RECALL_OUTPUT_LIMIT = 7_000;

export type ModelThinkingOperation =
  "intake_recognition" | "recall_questions" | "private_learning_grade" | "ocr";

// Native Chat Completions JSON, not an SDK extra_body wrapper.
// https://api-docs.deepseek.com/guides/thinking_mode/
// Omit reasoning_effort when disabled: low/high/max enable thinking.
export function deepSeekThinkingParameters(operation: ModelThinkingOperation) {
  return operation === "intake_recognition"
    ? ({ thinking: { type: "disabled" } } as const)
    : ({ thinking: { type: "enabled" }, reasoning_effort: "low" } as const);
}
