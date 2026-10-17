import { IntakeError } from "../lib/intake/errors";
import { bytesHash, requestHash } from "../lib/intake/primitives";
import { reportedModelUsage } from "../lib/model-usage.mjs";
import type { ModelUsage } from "../lib/workbench-types";
import { deepSeekUsageCostMicros } from "./intake/deepseek";
import { D1DailyUsage, DailyUsageError } from "./intake/daily-usage";
import {
  assertModelDomainPorts,
  type ModelDomainPorts,
} from "./model-domain-bridges";
import {
  createProductionDeepSeekTransport,
  validateTextModelRequest,
} from "./production-deepseek";
import { readModelResponse, modelResponseContent } from "./model-response";
const encoder = new TextEncoder();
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
const rounds = new WeakMap<object, SyntheticCompletion>();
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

// One ephemeral collector preserves legacy parsing; only quota/hash metadata persists.
export async function legacyModelRound<T>(
  env: { DB: D1Database },
  principalKey: "legacy:admin" | "legacy:preview",
  operationId: unknown,
  context: unknown,
  expectedCalls: number,
  revalidate: () => Promise<void>,
  run: (scoped: typeof env) => Promise<T>,
  questions = expectedCalls,
): Promise<T> {
  const synthetic = syntheticBindings.get(env),
    reviewed = reviewedBindings.get(env);
  // Cached followups remain readable without granting an unbound env a sender.
  if (!synthetic && !reviewed) return run(env);
  const scoped = Object.create(env),
    usage = new D1DailyUsage(env.DB);
  const pending: {
    body: ModelCompletionRequest;
    signal: AbortSignal;
    resolve: (r: Response) => void;
    reject: (e: unknown) => void;
  }[] = [];
  let failed: IntakeError | undefined;
  const failRound = () => {
    failed = new IntakeError("INVALID_INPUT");
    pending.forEach((p) => p.reject(failed));
  };
  const checkCount = () => {
    if (failed || pending.length !== expectedCalls)
      throw failed ?? new IntakeError("INVALID_INPUT");
  };
  let processing: Promise<void> | undefined;
  const dispatch = async () => {
    let reservation: Parameters<D1DailyUsage["reserve"]>[0] | undefined;
    let claimed = false,
      held = false;
    try {
      await revalidate();
      checkCount();
      const batch = [...pending];
      const prepared = await Promise.all(
        batch.map(async (p) => {
          const source = p.body.messages[1].content;
          const body = JSON.stringify({
            ...p.body,
            messages: [
              p.body.messages[0],
              {
                role: "user",
                content: JSON.stringify({
                  source,
                  originalSha256: await bytesHash(encoder.encode(source)),
                  upstreamOcrCaptureSha256: null,
                }),
              },
            ],
          });
          const bytes = encoder.encode(body).length;
          if (bytes > 256000) throw new IntakeError("INVALID_INPUT");
          return reviewed
            ? reviewed.prepare(body)
            : { body, costMicros: (bytes + 512) * 2 + p.body.max_tokens * 8 };
        }),
      );
      const digest = await requestHash({
        principalKey,
        context,
        requests: prepared.map((p) => p.body).sort(),
      });
      const idHash = await requestHash({ principalKey, context });
      const attemptId =
        operationId === undefined
          ? `${idHash.slice(0, 8)}-${idHash.slice(8, 12)}-4${idHash.slice(13, 16)}-8${idHash.slice(17, 20)}-${idHash.slice(20, 32)}`
          : operationId;
      if (typeof attemptId !== "string") throw new IntakeError("INVALID_INPUT");
      reservation = {
        principalKey,
        attemptId,
        requestHash: digest,
        purpose: "practice",
        questions,
        reservedCostMicros: prepared.reduce(
          (total, p) => total + p.costMicros,
          0,
        ),
      };
      checkCount();
      const receipt = await usage.reserve(reservation);
      if (receipt.replayed)
        throw new DailyUsageError("ATTEMPT_REPLAY", 409, receipt.remaining);
      held = true;
      checkCount();
      await usage.beforeSend(reservation);
      claimed = true;
      let transportStarted = false;
      const beforeFetch = () => {
        usage.assertSendPeriod(reservation!.attemptId);
        if (!transportStarted) {
          usage.markTransportStarted(reservation!.attemptId);
          transportStarted = true;
        }
      };
      let cost = 0;
      for (const [index, request] of batch.entries()) {
        await revalidate();
        await usage.checkSendDay(reservation);
        if (request.signal.aborted) throw new IntakeError("UNAVAILABLE", 503);
        if (
          reviewed &&
          (await requestHash(await reviewed.prepare(prepared[index].body))) !==
            (await requestHash(prepared[index]))
        )
          throw new IntakeError("MODEL_DISABLED", 503);
        checkCount();
        let response: Response;
        if (synthetic) {
          beforeFetch();
          response = await synthetic(request.body, request.signal);
        } else
          response = await reviewed!.send(
            prepared[index].body,
            request.signal,
            beforeFetch,
          );
        if (!response.ok) throw new IntakeError("UNAVAILABLE", 503);
        const body = await readModelResponse(response.clone(), request.signal);
        modelResponseContent(body, "deepseek-flash");
        const reported = reportedModelUsage(body);
        const charged = deepSeekUsageCostMicros(reported);
        if (charged === null) {
          if (pending.length > 1) throw new IntakeError("UNAVAILABLE", 503);
          await usage.settle(reservation, { billing: "unknown" });
          request.resolve(response);
          return;
        }
        cost += reviewed
          ? (await reviewed.prepare(prepared[index].body, reported!)).costMicros
          : charged;
        request.resolve(response);
      }
      await running.catch(() => undefined);
      checkCount();
      await usage.settle(reservation, {
        billing: "reported",
        chargedCostMicros: cost,
      });
    } catch (error) {
      if (held && reservation)
        await usage
          .settle(reservation, { billing: claimed ? "unknown" : "not_sent" })
          .catch(() => undefined);
      pending.forEach((p) => p.reject(error));
      throw error;
    }
  };
  rounds.set(
    scoped,
    (body, signal) =>
      new Promise((resolve, reject) => {
        pending.push({ body, signal, resolve, reject });
        if (failed || pending.length > expectedCalls) return failRound();
        signal.addEventListener("abort", failRound, { once: true });
        if (pending.length === expectedCalls) {
          processing = dispatch();
          void processing.catch(() => undefined);
        }
      }),
  );
  const running = Promise.resolve().then(() => run(scoped));
  try {
    const result = await running;
    if (pending.length) checkCount();
    if (expectedCalls === 0) {
      await revalidate();
      if (questions > 0) {
        const idHash = await requestHash({ principalKey, context });
        const attemptId =
          operationId === undefined
            ? `${idHash.slice(0, 8)}-${idHash.slice(8, 12)}-4${idHash.slice(13, 16)}-8${idHash.slice(17, 20)}-${idHash.slice(20, 32)}`
            : operationId;
        if (typeof attemptId !== "string")
          throw new IntakeError("INVALID_INPUT");
        const receipt = await usage.deterministicPractice(
          {
            principalKey,
            attemptId,
            questions,
            requestHash: await requestHash({
              principalKey,
              context,
              deterministic: true,
              questions,
            }),
          },
          await requestHash(result),
        );
        if (receipt.replayed)
          throw new DailyUsageError("ATTEMPT_REPLAY", 409, receipt.remaining);
      }
    }
    await processing;
    return result;
  } catch (error) {
    pending.forEach((p) => p.reject(error));
    if (processing) await processing.catch(() => undefined);
    throw error;
  } finally {
    pending.forEach((p) => p.signal.removeEventListener("abort", failRound));
    rounds.delete(scoped);
  }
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
  if (
    !syntheticBindings.has(env) &&
    !reviewedBindings.has(env) &&
    !rounds.has(env)
  )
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
  const send = rounds.get(env) ?? syntheticBindings.get(env);
  if (!send) throw new IntakeError("MODEL_DISABLED", 503);
  return send(structuredClone(body), signal);
}
// A reviewed binding grants only the round gate; direct credentials never send.
