import {
  SYNTHETIC_CAPTURE as scope,
  syntheticCaptureActive,
} from "../lib/learning/synthetic-capture-scope";

// Server-only. Only a specific approved synthetic session and one of twenty
// approved operations may retain a bounded failed response. No route is added.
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
    reason: string;
  },
  options: { enabled?: boolean; now?: number } = {},
) {
  try {
    if (
      !syntheticCaptureActive(options.enabled === true, options.now) ||
      input.actor.kind !== "account" ||
      input.actor.accountId !== scope.ownerId ||
      input.purpose !== "private_learning_grade" ||
      input.resource.kind !== "learning_session" ||
      input.resource.id !== scope.sessionId ||
      !scope.operationIds.includes(input.operationId) ||
      input.wire.model !== "deepseek-flash" ||
      (input.wire.response_format as { type?: unknown })?.type !==
        "json_object" ||
      (input.wire.thinking as { type?: unknown })?.type !== "enabled" ||
      input.wire.reasoning_effort !== "low" ||
      (input.wire.max_tokens !== 6144 && input.wire.max_tokens !== 8192) ||
      !Array.isArray(input.wire.messages) ||
      typeof input.wire.messages[1]?.content !== "string" ||
      typeof input.content !== "string" ||
      new TextEncoder().encode(input.content).byteLength > 32768 ||
      !/^json_[a-z_]{1,40}$/.test(input.reason)
    )
      return null;
    const wrapper = JSON.parse(input.wire.messages[1].content);
    const request = JSON.parse(wrapper.source);
    if (
      request.domain !== "unnc-learning-model-v1" ||
      request.sessionId !== scope.sessionId ||
      request.operationId !== input.operationId ||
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
      request.answers[0]?.questionId !== scope.questionId ||
      request.answers[0]?.text !== scope.answer
    )
      return null;
    return {
      version: 1 as const,
      sessionId: scope.sessionId,
      operationId: input.operationId,
      sourceFingerprint: scope.sourceFingerprint,
      reason: input.reason,
      model: "deepseek-flash" as const,
      responseFormat: "json_object" as const,
      thinking: "enabled" as const,
      reasoningEffort: "low" as const,
      maxTokens: input.wire.max_tokens as 6144 | 8192,
      finishReason: "stop" as const,
      content: input.content,
    };
  } catch {
    return null;
  }
}
