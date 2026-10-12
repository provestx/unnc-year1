import { IntakeError } from "../lib/intake/errors";
export type ModelCompletionRequest = {
  model: "deepseek-flash";
  messages: { role: "system" | "user"; content: string }[];
  response_format: { type: "json_object" };
  thinking: { type: "disabled" };
  max_tokens: number;
  stream: false;
};
type SyntheticCompletion = (
  body: ModelCompletionRequest,
  signal: AbortSignal,
) => Promise<Response>;
const syntheticBindings = new WeakMap<object, SyntheticCompletion>();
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
  if (!syntheticBindings.has(env)) throw new IntakeError("MODEL_DISABLED", 503);
}
export async function modelCompletion(
  env: object,
  body: ModelCompletionRequest,
  signal: AbortSignal,
): Promise<Response> {
  assertModelCompletionEnabled(env);
  if (
    body.model !== "deepseek-flash" ||
    body.stream !== false ||
    body.thinking?.type !== "disabled" ||
    body.response_format?.type !== "json_object" ||
    !Number.isSafeInteger(body.max_tokens) ||
    body.max_tokens < 1 ||
    body.max_tokens > 8192 ||
    !Array.isArray(body.messages) ||
    body.messages.length !== 2 ||
    body.messages.some(
      (m) =>
        !["system", "user"].includes(m.role) || typeof m.content !== "string",
    ) ||
    new TextEncoder().encode(JSON.stringify(body)).byteLength > 256_000
  )
    throw new IntakeError("INVALID_INPUT");
  if (signal.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
  return syntheticBindings.get(env)!(structuredClone(body), signal);
}
// Intentionally no live transport registration. A future live executor must
// consume a verified CNY quote and the singleton platform budget/ledger before
// any fetch. Current candidate cannot bypass those missing prerequisites.
