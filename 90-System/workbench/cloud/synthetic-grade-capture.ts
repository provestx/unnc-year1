import {
  SYNTHETIC_CAPTURE as scope,
  syntheticCaptureActive,
} from "../lib/learning/synthetic-capture-scope";

// This is not a route or a general logging facility. Only a specifically
// prepared, synthetic request may emit one bounded model content record.
// The executor's existing operation CAS prevents the same operation from
// dispatching twice, including across Worker instances.
export function captureSyntheticGrade(
  input: {
    actor: { kind: string; accountId?: string | null };
    purpose: string;
    resource: { kind: string; id: string };
    operationId: string;
    wire: {
      model?: unknown;
      messages?: unknown;
      response_format?: unknown;
      thinking?: unknown;
      reasoning_effort?: unknown;
      max_tokens?: unknown;
    };
    content: string;
  },
  options: {
    enabled?: boolean;
    now?: number;
    log?: (line: string) => void;
  } = {},
): boolean {
  try {
    if (
      !syntheticCaptureActive(options.enabled === true, options.now) ||
      input.actor.kind !== "account" ||
      input.actor.accountId !== scope.ownerId ||
      input.purpose !== "private_learning_grade" ||
      input.resource.kind !== "learning_session" ||
      input.resource.id !== scope.sessionId ||
      input.operationId !== scope.operationId ||
      input.wire.model !== "deepseek-flash" ||
      !Array.isArray(input.wire.messages) ||
      typeof input.wire.messages[1]?.content !== "string" ||
      typeof input.content !== "string" ||
      new TextEncoder().encode(input.content).byteLength > 32768
    )
      return false;
    const wrapper = JSON.parse(input.wire.messages[1].content);
    const request = JSON.parse(wrapper.source);
    if (
      request.domain !== "unnc-learning-model-v1" ||
      request.sessionId !== scope.sessionId ||
      request.operationId !== scope.operationId ||
      request.source?.fingerprint !== scope.sourceFingerprint ||
      request.source?.selection?.materialVersionId !== scope.materialId ||
      !Array.isArray(request.source?.selection?.questionIds) ||
      request.source.selection.questionIds.length !== 1 ||
      request.source.selection.questionIds[0] !== scope.questionId ||
      request.guided !== undefined ||
      request.understanding !== undefined ||
      !Array.isArray(request.source?.questions) ||
      request.source.questions.length !== 1 ||
      request.source.questions[0]?.questionId !== scope.questionId ||
      request.source.questions[0]?.prompt !== scope.prompt ||
      !Array.isArray(request.source.questions[0]?.sourceText) ||
      request.source.questions[0].sourceText.length !== 1 ||
      request.source.questions[0].sourceText[0]?.text !== scope.sourceText ||
      request.source.questions[0].sourceText[0]?.excerptHash !==
        scope.excerptHash ||
      !Array.isArray(request.answers) ||
      request.answers.length !== 1 ||
      request.answers[0]?.answerId !== scope.answerId ||
      request.answers[0]?.questionId !== scope.questionId ||
      request.answers[0]?.text !== scope.answer
    )
      return false;
    (options.log ?? console.log)(
      JSON.stringify({
        step: "synthetic_grade_capture_6e88a82f",
        operationId: scope.operationId,
        model: input.wire.model,
        responseFormat: input.wire.response_format,
        thinking: input.wire.thinking,
        reasoningEffort: input.wire.reasoning_effort,
        maxTokens: input.wire.max_tokens,
        finishReason: "stop",
        content: input.content,
      }),
    );
    return true;
  } catch {
    // Diagnostics must never expose an exception or change grading behavior.
    return false;
  }
}
