import type { ModelUsage } from "../lib/workbench-types";
import { bytesHash, requestHash } from "../lib/intake/primitives";
import {
  IntakeError,
  ProviderHttpError,
  ModelNotSentError,
  logIntakeFailure,
} from "../lib/intake/errors";
import { reportedModelUsage } from "../lib/model-usage.mjs";
import { parseStrictModelJson, modelResponseContent } from "./model-response";
import {
  APPROVED_PLATFORM_AI_LIMITS,
  assertBudgetStoreDatabase,
  platformBudgetGuardBinding,
  type BudgetStateStore,
  type FiniteBudgetGuard,
  type PlatformBudgetLedger,
  type PlatformBudgetAttemptStart,
  type PlatformBudgetAttemptResult,
} from "./intake/budget";
import type {
  DraftAttemptLedger,
  DraftAttemptStart,
  DraftAttemptResult,
} from "./intake/deepseek";
import { assertDraftLedgerDatabase } from "./intake/ledger";
import { DEEPSEEK_IMAGE_STOP_KEY } from "./intake/deepseek";
import { assertLearningModelLedgerDatabase } from "./learning/model-ledger";
import {
  checkModelExecutionProof,
  recheckConsumedModelPermit,
  requirePreparedModelRequest,
  revalidatePreparedModelAuthority,
  modelActorHash,
  type PreparedModelRequest,
  type ModelRequestQuote,
  type ModelExecutionPermit,
  type RequestState,
  type VerifiedOcrSource,
} from "./model-request-proof";

export type ModelExecutionStore = BudgetStateStore;
export type ModelCapture = {
  requestHash: string;
  requestBodySha256: string;
  sourceSha256: string;
  originalSha256: string;
  responseSha256: string;
  rawResponse: string;
  outputSha256: string;
  providerRequestId: string | null;
  evidenceRef: string;
  settlementRef: string | null;
  chargedCostMicros: number | null;
};
export type ModelExecutionReceipt = {
  requestHash: string;
  attemptId: string;
  output: Record<string, unknown>;
  capture: ModelCapture;
  realm: "synthetic" | "reviewed";
};
type Start = DraftAttemptStart | PlatformBudgetAttemptStart;
type Result = DraftAttemptResult | PlatformBudgetAttemptResult;
type RecordState = {
  requestHash: string;
  actorHash: string;
  attemptId: string;
  state:
    | "claimed"
    | "reserved"
    | "dispatch_intent"
    | "captured"
    | "complete"
    | "not_sent"
    | "unknown";
  start?: Start;
  result?: Result;
  receipt?: ModelExecutionReceipt;
  failurePhase?:
    "send_authorization" | "identity_revalidation" | "image_policy";
};
export type ModelExecutionOptions = {
  store: ModelExecutionStore;
  guard: FiniteBudgetGuard;
  intakeLedger?: DraftAttemptLedger;
  learningLedger?: PlatformBudgetLedger;
  // Trusted server ports must check current grant/source/operation/lifecycle;
  // they receive the original actor object, never a client role declaration.
  revalidate(
    request: PreparedModelRequest,
    actor: RequestState["actor"],
  ): Promise<void>;
  validateOutput(
    output: Record<string, unknown>,
    request: PreparedModelRequest,
  ): Promise<Record<string, unknown>>;
  transport?: (
    body: string,
    signal: AbortSignal,
    beforeSend?: () => void,
  ) => Promise<Response>;
  verifySettlement?: (input: {
    requestHash: string;
    captureHash: string;
    usage: ModelUsage;
    providerRequestId: string | null;
    upperCostMicros: number;
  }) => Promise<{
    currency: "CNY";
    chargedCostMicros: number;
    settlementRef: string;
  } | null>;
  now?: () => number;
  timeoutMs?: number;
  budgetStage?: "acceptance" | "standard";
};
export interface ModelExecutor {
  execute(
    request: PreparedModelRequest,
    quote: ModelRequestQuote,
    permit: ModelExecutionPermit,
    control?: { signal?: AbortSignal },
  ): Promise<ModelExecutionReceipt>;
}
const executors = new WeakMap<
  object,
  Readonly<{
    realm: "synthetic" | "reviewed";
    instanceId: string;
    timeoutMs: number;
    budgetStage: "acceptance" | "standard";
    transportPresent: boolean;
    settlementVerifierPresent: boolean;
  }>
>();
const executorResources = new WeakMap<
  object,
  Readonly<ModelExecutionOptions>
>();
export async function reviewedModelExecutorResourcesBinding(
  executor: ModelExecutor,
  database: D1Database,
) {
  assertModelExecutor(executor, "reviewed", true);
  const resources = executorResources.get(executor);
  if (!resources?.intakeLedger || !resources.learningLedger)
    throw new IntakeError("MODEL_DISABLED", 503);
  assertBudgetStoreDatabase(resources.store, database);
  assertDraftLedgerDatabase(resources.intakeLedger, database);
  assertLearningModelLedgerDatabase(resources.learningLedger, database);
  return platformBudgetGuardBinding(resources.guard, database);
}
export function assertModelExecutor(
  executor: ModelExecutor,
  realm: "synthetic" | "reviewed",
  requireReady = false,
): void {
  const state = executors.get(executor);
  if (
    state?.realm !== realm ||
    (requireReady &&
      (!state.transportPresent || !state.settlementVerifierPresent))
  )
    throw new IntakeError("MODEL_DISABLED", 503);
}
export function modelExecutorBinding(executor: ModelExecutor) {
  const state = executors.get(executor);
  if (!state) throw new IntakeError("MODEL_DISABLED", 503);
  return state;
}
const receipts = new WeakMap<
  object,
  {
    purpose: string;
    realm: "synthetic" | "reviewed";
    text: unknown;
    captureHash: string;
    originalSha256: string;
  }
>();
const uncertain = (): never => {
  throw new IntakeError("UNAVAILABLE", 503, true);
};
const disabled = (): never => {
  throw new IntakeError("MODEL_DISABLED", 503);
};
async function rawResponse(
  response: Response,
  signal: AbortSignal,
): Promise<Uint8Array> {
  if (!response.ok || !response.body) return uncertain();
  const reader = response.body.getReader();
  const pieces: Uint8Array[] = [];
  let size = 0;
  let abort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new IntakeError("UNAVAILABLE", 503, true));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    if (signal.aborted) return uncertain();
    for (;;) {
      const chunk = await Promise.race([reader.read(), aborted]);
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > 256000) throw new IntakeError("UNSAFE_OUTPUT");
      pieces.push(chunk.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const piece of pieces) {
      bytes.set(piece, offset);
      offset += piece.length;
    }
    return bytes;
  } finally {
    signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
function ledgerFor(options: ModelExecutionOptions, state: RequestState) {
  if (state.resource.kind === "intake") {
    if (!options.intakeLedger) return disabled();
    return options.guard.wrapLedger(options.intakeLedger) as {
      begin(start: Start): Promise<void>;
      beforeSend?(start: Start): Promise<void>;
      finish(result: Result): Promise<void>;
    };
  }
  if (!options.learningLedger) return disabled();
  return options.guard.wrapResourceLedger(options.learningLedger) as {
    begin(start: Start): Promise<void>;
    beforeSend?(start: Start): Promise<void>;
    finish(result: Result): Promise<void>;
  };
}
function snapshot(raw: string | null): RecordState | null {
  if (raw === null) return null;
  if (raw.length > 600000) return uncertain();
  const parsed = parseStrictModelJson(raw, 600000) as RecordState;
  if (
    !/^[a-f0-9]{64}$/.test(parsed.requestHash) ||
    !/^[a-f0-9]{64}$/.test(parsed.actorHash) ||
    ![
      "claimed",
      "reserved",
      "dispatch_intent",
      "captured",
      "complete",
      "not_sent",
      "unknown",
    ].includes(parsed.state)
  )
    return uncertain();
  return parsed;
}
function executor(
  rawOptions: ModelExecutionOptions,
  realm: "synthetic" | "reviewed",
): ModelExecutor {
  const options = Object.freeze({ ...rawOptions });
  const now = options.now ?? Date.now;
  const timeout = options.timeoutMs ?? 15000;
  if (
    !Number.isSafeInteger(timeout) ||
    timeout < 1 ||
    timeout > 150000 ||
    !["acceptance", "standard"].includes(options.budgetStage ?? "acceptance")
  )
    return disabled();
  const port: ModelExecutor = Object.freeze({
    async execute(
      request: PreparedModelRequest,
      quote: ModelRequestQuote,
      permit: ModelExecutionPermit,
      control?: { signal?: AbortSignal },
    ): Promise<ModelExecutionReceipt> {
      const state = requirePreparedModelRequest(request);
      // Realm lives in the opaque authority, never in a caller-controlled field.
      if (state.authority.realm !== realm) return disabled();
      const checkIdentity = async () => {
        await revalidatePreparedModelAuthority(request);
        if (control?.signal?.aborted) return uncertain();
        if ((await modelActorHash(state.actor)) !== state.actorHash)
          throw new IntakeError("FORBIDDEN", 403);
        await options.revalidate(request, state.actor);
      };
      await checkIdentity();
      const key = `execution.${state.actor.kind === "account" ? state.actor.accountId : ""}.${state.operationId}`;
      let raw = await options.store.read(key),
        record = snapshot(raw);
      if (
        record &&
        (record.requestHash !== request.requestHash ||
          record.actorHash !== state.actorHash ||
          record.attemptId !== state.attemptId)
      )
        throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      const ledger = ledgerFor(options, state);
      const registerReceipt = async (receipt: ModelExecutionReceipt) => {
        if (
          receipt.realm !== realm ||
          receipt.attemptId !== state.attemptId ||
          receipt.capture.requestHash !== request.requestHash ||
          receipt.capture.requestBodySha256 !== request.bodySha256 ||
          receipt.capture.sourceSha256 !== request.sourceSha256 ||
          receipt.capture.originalSha256 !== request.originalSha256 ||
          (await bytesHash(
            new TextEncoder().encode(receipt.capture.rawResponse),
          )) !== receipt.capture.responseSha256 ||
          (await requestHash(receipt.output)) !== receipt.capture.outputSha256
        )
          return uncertain();
        const raw = parseStrictModelJson(receipt.capture.rawResponse, 256000);
        const output = await options.validateOutput(
          parseStrictModelJson(modelResponseContent(raw, "deepseek-flash")),
          request,
        );
        if ((await requestHash(output)) !== receipt.capture.outputSha256)
          return uncertain();
        receipts.set(receipt, {
          purpose: state.purpose,
          realm,
          text: receipt.output.text,
          captureHash: receipt.capture.responseSha256,
          originalSha256: request.originalSha256,
        });
        return receipt;
      };
      if (record?.state === "complete") {
        if (
          !record.receipt ||
          record.receipt.requestHash !== request.requestHash
        )
          return uncertain();
        const receipt = structuredClone(record.receipt);
        return registerReceipt(receipt);
      }
      const finishCaptured = async (
        entry: RecordState,
        previous: string,
      ): Promise<ModelExecutionReceipt> => {
        if (
          !entry.result ||
          !entry.receipt ||
          entry.result.billing !== "reported" ||
          entry.receipt.requestHash !== request.requestHash
        )
          return uncertain();
        await ledger.finish(entry.result);
        const next = JSON.stringify({ ...entry, state: "complete" });
        if (!(await options.store.compareAndSwap(key, previous, next)))
          return uncertain();
        const receipt = structuredClone(entry.receipt);
        return registerReceipt(receipt);
      };
      if (record?.state === "captured" && raw)
        return finishCaptured(record, raw);
      // A pre-send crash, lost reserve/dispatch acknowledgment or unknown charge
      // never authorizes another provider attempt on this operation.
      if (
        (record?.state === "unknown" || record?.state === "not_sent") &&
        record.result
      ) {
        await ledger.finish(record.result);
        if (record.state === "not_sent") throw new ModelNotSentError();
        return uncertain();
      }
      if (record) return uncertain();
      if (!options.transport || !options.verifySettlement) return disabled();
      const hasImages = Array.isArray(
        JSON.parse(state.body).messages[1].content,
      );
      if (hasImages && (await options.store.read(DEEPSEEK_IMAGE_STOP_KEY)))
        return disabled();
      checkModelExecutionProof(request, quote, permit, realm, now());
      record = {
        requestHash: request.requestHash,
        actorHash: state.actorHash,
        attemptId: state.attemptId,
        state: "claimed",
      };
      const claim = JSON.stringify(record);
      if (!(await options.store.compareAndSwap(key, null, claim)))
        return uncertain();
      raw = claim;
      const base = {
        attemptId: state.attemptId,
        operationId: state.operationId,
        budgetStage: options.budgetStage ?? "acceptance",
        model: "deepseek-flash" as const,
        inputBytes: request.inputBytes,
        maxOutputTokens: request.maxOutputTokens,
      };
      const approval =
        state.resource.kind === "intake"
          ? await options.guard.approveRequest({
              ...base,
              intakeId: state.resource.id,
            })
          : await options.guard.approveResourceRequest({
              ...base,
              resource: { kind: "learning_session", id: state.resource.id },
              ownerId:
                state.actor.kind === "account" ? state.actor.accountId : "",
              payloadHash:
                state.domainBinding?.requestHash ?? request.requestHash,
              sourceFingerprint:
                state.domainBinding?.sourceFingerprint ?? request.sourceSha256,
            });
      if (
        !approval ||
        approval.currency !== "CNY" ||
        approval.approvalId !== APPROVED_PLATFORM_AI_LIMITS.approvalId ||
        approval.reservedCostMicros < quote.costMicros
      )
        return disabled();
      const start: Start = {
        attemptId: state.attemptId,
        operationId: state.operationId,
        provider: "deepseek",
        model: "deepseek-flash",
        approvalId: approval.approvalId,
        reservedCostMicros: approval.reservedCostMicros,
        startedAt: new Date(now()).toISOString(),
        ...(state.resource.kind === "intake"
          ? { intakeId: state.resource.id }
          : {
              resource: {
                kind: "learning_session" as const,
                id: state.resource.id,
              },
              ownerId:
                state.actor.kind === "account" ? state.actor.accountId : "",
              payloadHash:
                state.domainBinding?.requestHash ?? request.requestHash,
              sourceFingerprint:
                state.domainBinding?.sourceFingerprint ?? request.sourceSha256,
            }),
      };
      const reserved = JSON.stringify({ ...record, start, state: "reserved" });
      if (!(await options.store.compareAndSwap(key, raw, reserved)))
        return uncertain();
      raw = reserved;
      record = { ...record, start, state: "reserved" };
      await ledger.begin(start);
      await checkIdentity();
      checkModelExecutionProof(request, quote, permit, realm, now());
      const intent = JSON.stringify({ ...record, state: "dispatch_intent" });
      if (!(await options.store.compareAndSwap(key, raw, intent)))
        return uncertain();
      raw = intent;
      record = { ...record, state: "dispatch_intent" };
      // Consume before the final budget CAS. Ambiguous CAS can never reuse permit.
      checkModelExecutionProof(request, quote, permit, realm, now(), true);
      if (!ledger.beforeSend) return disabled();
      let receipt: ModelExecutionReceipt | undefined,
        usage: ModelUsage | null = null;
      let usageSettled = false;
      let transportEntered = false;
      let transportStarted = false;
      let interrupted = false;
      let preflightPhase: RecordState["failurePhase"] = "send_authorization";
      const deadline = AbortSignal.timeout(timeout);
      const signal = control?.signal
        ? AbortSignal.any([deadline, control.signal])
        : deadline;
      const beforeDeadline = async (work: () => Promise<void>) => {
        const expired = () => {
          interrupted = true;
          return new IntakeError("UNAVAILABLE", 503, true);
        };
        if (signal.aborted) throw expired();
        let abort!: () => void;
        const aborted = new Promise<never>((_resolve, reject) => {
          abort = () => reject(expired());
          signal.addEventListener("abort", abort, { once: true });
        });
        try {
          // Abandoning a delayed D1/R2 check never resumes the caller's send
          // path. Its late acknowledgment remains financially uncertain.
          await Promise.race([work(), aborted]);
          if (signal.aborted) throw expired();
        } finally {
          signal.removeEventListener("abort", abort);
        }
      };
      let result: Result;
      try {
        await beforeDeadline(() => ledger.beforeSend!(start));
        // Identity/source checks and the dispatch acknowledgment can cross a
        // Beijing day or month while the provider has still received nothing.
        preflightPhase = "identity_revalidation";
        await beforeDeadline(checkIdentity);
        recheckConsumedModelPermit(request, permit, now());
        preflightPhase = "image_policy";
        await beforeDeadline(async () => {
          if (hasImages && (await options.store.read(DEEPSEEK_IMAGE_STOP_KEY)))
            return disabled();
        });
        // No await may separate the final Beijing day/month check from the
        // provider call: identity, source and image checks can cross midnight.
        options.guard.assertSendPeriod(start);
        transportEntered = true;
        const response = await options.transport(state.body, signal, () => {
          options.guard.assertSendPeriod(start);
          options.guard.markTransportStarted(start);
          transportStarted = true;
        });
        const bytes = await rawResponse(response, signal);
        const rawText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        const envelope = parseStrictModelJson(rawText, 256000);
        usage = reportedModelUsage(envelope);
        if (
          hasImages &&
          usage.promptTokens !== null &&
          usage.promptTokens > quote.inputUpperTokens
        )
          await options.store.compareAndSwap(
            DEEPSEEK_IMAGE_STOP_KEY,
            null,
            JSON.stringify({
              requestHash: request.requestHash,
              promptTokens: usage.promptTokens,
              inputUpperTokens: quote.inputUpperTokens,
              observedAt: new Date(now()).toISOString(),
            }),
          );
        if (
          usage.promptTokens === null ||
          usage.completionTokens === null ||
          usage.totalTokens === null ||
          !Number.isSafeInteger(usage.promptTokens + usage.completionTokens) ||
          usage.promptTokens > quote.inputUpperTokens ||
          (usage.reasoningTokens !== null &&
            usage.reasoningTokens > usage.completionTokens) ||
          usage.totalTokens !== usage.promptTokens + usage.completionTokens ||
          usage.completionTokens > request.maxOutputTokens
        )
          return uncertain();
        const responseSha256 = await bytesHash(bytes);
        const candidateId = response.headers.get("x-request-id");
        const providerRequestId =
          candidateId && /^[a-z0-9_.:-]{1,120}$/i.test(candidateId)
            ? candidateId
            : null;
        const settled = await options.verifySettlement({
          requestHash: request.requestHash,
          captureHash: responseSha256,
          usage,
          providerRequestId,
          upperCostMicros: quote.costMicros,
        });
        if (
          !settled ||
          settled.currency !== "CNY" ||
          !Number.isSafeInteger(settled.chargedCostMicros) ||
          settled.chargedCostMicros < 0 ||
          settled.chargedCostMicros > quote.costMicros ||
          !/^[a-z0-9_.:-]{1,120}$/i.test(settled.settlementRef)
        )
          return uncertain();
        usageSettled = true;
        const output = await options.validateOutput(
          parseStrictModelJson(
            modelResponseContent(envelope, "deepseek-flash"),
          ),
          request,
        );
        if (
          !output ||
          typeof output !== "object" ||
          Array.isArray(output) ||
          JSON.stringify(output).length > 48000
        )
          throw new IntakeError("UNSAFE_OUTPUT");
        await checkIdentity();
        receipt = {
          requestHash: request.requestHash,
          attemptId: state.attemptId,
          output: structuredClone(output),
          realm,
          capture: {
            requestHash: request.requestHash,
            requestBodySha256: request.bodySha256,
            sourceSha256: request.sourceSha256,
            originalSha256: request.originalSha256,
            responseSha256,
            rawResponse: rawText,
            outputSha256: await requestHash(output),
            providerRequestId,
            evidenceRef: quote.evidenceRef,
            settlementRef: settled.settlementRef,
            chargedCostMicros: settled.chargedCostMicros,
          },
        };
        const finishedAt = new Date(now()).toISOString();
        result = {
          ...start,
          finishedAt,
          durationMs: Date.parse(finishedAt) - Date.parse(start.startedAt),
          outcome: "succeeded",
          code: null,
          billing: "reported",
          usage,
          providerRequestId,
        };
      } catch (error) {
        logIntakeFailure(
          "deepseek",
          error,
          state.resource.kind === "intake" ? state.resource.id : undefined,
        );
        const finishedAt = new Date(now()).toISOString();
        let notSent = false;
        if (
          !interrupted &&
          !usageSettled &&
          !transportStarted &&
          (!transportEntered || error instanceof ModelNotSentError)
        ) {
          try {
            // The same ledger instance must prove its own acknowledged send
            // reservation has never entered transport; a lost proof holds money.
            await options.guard.confirmNotSent(start);
            notSent = true;
          } catch {
            /* Uncertain reset acknowledgments retain the reservation. */
          }
        }
        if (!notSent && !transportEntered && !interrupted) throw error;
        result = {
          ...start,
          finishedAt,
          durationMs: Math.max(
            0,
            Date.parse(finishedAt) - Date.parse(start.startedAt),
          ),
          outcome: "failed",
          code: "UNAVAILABLE",
          billing: usageSettled ? "reported" : notSent ? "not_sent" : "unknown",
          usage: usageSettled ? usage : null,
          providerRequestId: null,
          ...(error instanceof ProviderHttpError
            ? { providerHttpStatus: error.status }
            : {}),
        };
      }
      const entry: RecordState = {
        ...record,
        result,
        ...(interrupted ? { failurePhase: preflightPhase } : {}),
        ...(receipt ? { receipt } : {}),
        state: receipt
          ? "captured"
          : result.billing === "not_sent"
            ? "not_sent"
            : "unknown",
      };
      const captured = JSON.stringify(entry);
      if (
        captured.length > 600000 ||
        !(await options.store.compareAndSwap(key, raw, captured))
      )
        return uncertain();
      if (!receipt) {
        await ledger.finish(result);
        if (result.billing === "not_sent") throw new ModelNotSentError();
        return uncertain();
      }
      return finishCaptured(entry, captured);
    },
  });
  executors.set(
    port,
    Object.freeze({
      realm,
      instanceId: crypto.randomUUID(),
      timeoutMs: timeout,
      budgetStage: options.budgetStage ?? "acceptance",
      transportPresent: typeof options.transport === "function",
      settlementVerifierPresent: typeof options.verifySettlement === "function",
    }),
  );
  executorResources.set(port, options);
  return port;
}
// Production remains closed without reviewed opaque proof and an explicit server
// transport. This module contains no fetch, URL, credentials or env enable flag.
export const createModelExecutor = (options: ModelExecutionOptions) =>
  executor(options, "reviewed");
export const createSyntheticModelExecutor = (options: ModelExecutionOptions) =>
  executor(options, "synthetic");
type OcrSourceSnapshot = Readonly<{
  realm: "synthetic" | "reviewed";
  text: string;
  captureHash: string;
  originalSha256: string;
}>;
const verifiedOcrSources = new WeakMap<object, OcrSourceSnapshot>();
export function resolveVerifiedOcrSource(
  token: VerifiedOcrSource,
): OcrSourceSnapshot | null {
  return verifiedOcrSources.get(token) ?? null;
}
export function ocrSourceFromReceipt(
  receipt: ModelExecutionReceipt,
): VerifiedOcrSource {
  const source = receipts.get(receipt);
  if (
    !source ||
    source.purpose !== "ocr" ||
    typeof source.text !== "string" ||
    !source.text.length ||
    source.text.length > 32000
  )
    return disabled();
  const token = Object.freeze({}) as VerifiedOcrSource;
  verifiedOcrSources.set(
    token,
    Object.freeze({
      realm: source.realm,
      text: source.text,
      captureHash: source.captureHash,
      originalSha256: source.originalSha256,
    }),
  );
  return token;
}
