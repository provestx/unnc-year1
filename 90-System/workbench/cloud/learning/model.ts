import { LearningError } from "../../lib/learning/domain";
import { strictGradeValidator } from "../../lib/learning/validation";
import { canonical, requestHash } from "../../lib/intake/primitives";
import type {
  LearningModelBudgetPort,
  LearningEgressPort,
  LearningGradeValidatorPort,
  LearningModelPort,
  LearningModelRequest,
  LearningBudgetRequest,
} from "./ports";

export const disabledLearningModel: LearningModelPort = Object.freeze({
  enabled: false,
  async grade() {
    throw new LearningError("MODEL_DISABLED", 503);
  },
});
export class LearningNotSentError extends Error {}
export class LearningModelFailure extends LearningError {
  constructor(
    readonly outcome: "not_sent" | "unknown" | "reported",
    code?: LearningError["code"],
    status = 503,
  ) {
    super(
      code ?? (outcome === "not_sent" ? "UNAVAILABLE" : "GRADE_UNCERTAIN"),
      status,
    );
  }
}
export type SyntheticLearningTransport = {
  // Explicit injection only; this module contains no fetch, secrets or provider URL.
  send(
    request: ReturnType<typeof modelPayload>,
    signal?: AbortSignal,
  ): Promise<{
    output: unknown;
    usage?: { inputTokens: number; outputTokens: number };
  }>;
};
export type LearningModelOptions = {
  mode: "disabled" | "synthetic";
  budget: LearningModelBudgetPort;
  egress: LearningEgressPort;
  validator: LearningGradeValidatorPort;
  transport: SyntheticLearningTransport;
  stage: "normal" | "acceptance";
  maxContextCharacters: number;
  maxOutputTokens: number;
};
export const modelPayload = (r: LearningModelRequest) => ({
  sessionId: r.sessionId,
  operationId: r.operationId,
  attemptId: r.attemptId,
  source: structuredClone(r.source),
  ...(r.guided ? { guided: structuredClone(r.guided) } : {}),
  ...(r.understanding
    ? { understanding: structuredClone(r.understanding) }
    : {}),
  answers: r.answers.map((a) => ({
    answerId: a.answerId,
    questionId: a.questionId,
    text: a.text,
    ...(a.guidedSubmission ? { guidedSubmission: a.guidedSubmission } : {}),
  })),
});
export const learningModelHash = (r: LearningModelRequest) =>
  requestHash(modelPayload(r));

// Only offline synthetic execution is supported in this delivery. approved_live
// cannot be selected by a client or enabled accidentally by adding credentials.
export function createLearningModel(
  options?: LearningModelOptions,
): LearningModelPort {
  if (!options || options.mode === "disabled") return disabledLearningModel;
  if (
    options.mode !== "synthetic" ||
    ![options.maxContextCharacters, options.maxOutputTokens].every(
      (v) => Number.isSafeInteger(v) && v > 0,
    ) ||
    !["normal", "acceptance"].includes(options.stage)
  )
    throw new LearningError("MODEL_DISABLED", 503);
  return {
    enabled: true,
    async grade(request, signal, authorizeExecution) {
      // The service owns the UUID actor and all source/answer selection. Freeze a
      // separate snapshot so transports cannot alter the later commit context.
      const payload = structuredClone(request);
      // Preserve the authentic actor object for identity-bound server ports,
      // while each external adapter receives its own independent data context.
      const context = (): LearningModelRequest => ({
        ...structuredClone(payload),
        actor: request.actor,
      });
      const contextCharacters = canonical(modelPayload(payload)).length;
      if (
        !authorizeExecution ||
        contextCharacters > options.maxContextCharacters ||
        (await learningModelHash(payload)) !== payload.requestHash
      )
        throw new LearningModelFailure("not_sent");
      await authorizeExecution();
      await options.egress.authorize(context());
      if (signal?.aborted) throw new LearningModelFailure("not_sent");
      const budgetRequest: LearningBudgetRequest = {
        actor: request.actor,
        purpose: "private_learning_grade",
        resource: { kind: "learning_session", id: payload.sessionId },
        operationId: payload.operationId,
        attemptId: payload.attemptId,
        requestHash: payload.requestHash,
        sourceFingerprint: payload.source.fingerprint,
        contextCharacters,
        maxOutputTokens: options.maxOutputTokens,
        stage: options.stage,
      };
      const budgetContext = () => ({
        ...structuredClone(budgetRequest),
        actor: request.actor,
      });
      const reservation = await options.budget.reserve(budgetContext());
      if (!reservation || !reservation.reservationId)
        throw new LearningModelFailure("unknown");
      let response: Awaited<ReturnType<SyntheticLearningTransport["send"]>>;
      try {
        // Recheck explicit egress immediately before sending after budget await.
        await options.egress.authorize(context());
        await options.budget.authorizeSend(
          reservation.reservationId,
          budgetContext(),
        );
        await authorizeExecution();
        if (signal?.aborted) throw new LearningNotSentError();
      } catch {
        try {
          await options.budget.settle(reservation.reservationId, {
            state: "not_sent",
          });
        } catch {
          throw new LearningModelFailure("unknown");
        }
        throw new LearningModelFailure("not_sent");
      }
      try {
        response = await options.transport.send(modelPayload(payload), signal);
      } catch (error) {
        const outcome =
          error instanceof LearningNotSentError ? "not_sent" : "unknown";
        try {
          await options.budget.settle(reservation.reservationId, {
            state: outcome,
          });
        } catch {
          throw new LearningModelFailure("unknown");
        }
        throw new LearningModelFailure(outcome);
      }
      if (
        !response ||
        typeof response !== "object" ||
        Array.isArray(response)
      ) {
        try {
          await options.budget.settle(reservation.reservationId, {
            state: "unknown",
          });
        } catch {
          /* Retain the financial reservation as uncertain. */
        }
        throw new LearningModelFailure("unknown");
      }
      const usage = response.usage;
      if (
        usage !== undefined &&
        (!usage ||
          typeof usage !== "object" ||
          Array.isArray(usage) ||
          Object.keys(usage).sort().join(",") !== "inputTokens,outputTokens" ||
          ![usage.inputTokens, usage.outputTokens].every(
            (v) => Number.isSafeInteger(v) && v >= 0,
          ) ||
          usage.outputTokens > options.maxOutputTokens)
      ) {
        try {
          await options.budget.settle(reservation.reservationId, {
            state: "unknown",
          });
        } catch {
          /* A failed ledger cannot downgrade uncertainty. */
        }
        throw new LearningModelFailure("unknown");
      }
      try {
        await options.budget.settle(reservation.reservationId, {
          state: usage ? "reported" : "unknown",
          ...(usage ? { usage } : {}),
        });
      } catch {
        throw new LearningModelFailure("unknown");
      }
      try {
        const strict = await strictGradeValidator.validate(
          response.output,
          payload,
        );
        const validated = await options.validator.validate(strict, context());
        return await strictGradeValidator.validate(validated, payload);
      } catch {
        throw new LearningModelFailure(
          usage ? "reported" : "unknown",
          "UNSAFE_OUTPUT",
        );
      }
    },
  };
}
