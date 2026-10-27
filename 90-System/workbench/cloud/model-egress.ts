import { IntakeError } from "../lib/intake/errors";
import type { ModelUsage } from "../lib/workbench-types";
import {
  assertModelDomainPorts,
  type ModelDomainPorts,
} from "./model-domain-bridges";
import {
  createProductionDeepSeekTransport,
  validateTextModelRequest,
} from "./production-deepseek";
export type ModelCompletionRequest = {
  model: "deepseek-flash";
  messages: { role: "system" | "user"; content: string }[];
  response_format: { type: "json_object" };
  thinking: { type: "enabled" };
  reasoning_effort: "low";
  max_tokens: number;
  stream: false;
};
type SyntheticCompletion = (
  body: ModelCompletionRequest,
  signal: AbortSignal,
) => Promise<Response>;
const syntheticBindings = new WeakMap<object, SyntheticCompletion>();
type PreparedLegacy = { body: string; costMicros: number };
const reviewedBindings = new WeakMap<
  object,
  {
    send: ReturnType<typeof createProductionDeepSeekTransport>;
    prepare: (body: string, usage?: ModelUsage) => Promise<PreparedLegacy>;
  }
>();
export function bindReviewedLegacyCompletion(
  env: { DB: D1Database; GRADER_API_KEY?: string },
  ports: ModelDomainPorts,
  prepare: (body: string, usage?: ModelUsage) => Promise<PreparedLegacy>,
): void {
  assertModelDomainPorts(ports, "reviewed");
  if (typeof prepare !== "function")
    throw new IntakeError("MODEL_DISABLED", 503);
  reviewedBindings.set(env, {
    send: createProductionDeepSeekTransport(env),
    prepare,
  });
}

// Server/test dependency injection only. No route, environment flag, credential
// or copied env object can acquire a binding. No endpoint/key is passed to it.
export function bindSyntheticModelCompletion(
  env: object,
  respond: SyntheticCompletion,
): void {
  if (typeof respond !== "function")
    throw new IntakeError("MODEL_DISABLED", 503);
  syntheticBindings.set(env, respond);
}
export function assertModelCompletionEnabled(env: object): void {
  if (!syntheticBindings.has(env) && !reviewedBindings.has(env))
    throw new IntakeError("MODEL_DISABLED", 503);
}
export async function modelCompletion(
  env: object,
  body: ModelCompletionRequest,
  signal: AbortSignal,
): Promise<Response> {
  assertModelCompletionEnabled(env);
  validateTextModelRequest(body);
  if (signal.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
  const send = syntheticBindings.get(env);
  if (!send) throw new IntakeError("MODEL_DISABLED", 503);
  return send(structuredClone(body), signal);
}
// Reviewed registration alone still cannot send directly.
