import type { ModelUsage } from "../lib/workbench-types";
import {
  recoverSettledScanSlot,
  type DurableScanOperationIdentity,
} from "./intake/durable-batch-slots";
import { bytesHash, requestHash } from "../lib/intake/primitives";
import {
  IntakeError,
  ProviderHttpError,
  ModelNotSentError,
} from "../lib/intake/errors";
import {
  reportedModelUsage,
  promptCacheCounters,
} from "../lib/model-usage.mjs";
import { lunaResponseContent, lunaUsage } from "./openai-luna-offline";
import { unparsedGradeOutput } from "../lib/learning/raw-model-format";
import {
  parseStrictModelJson,
  parseIntakeModelJson,
  parseUploadedImageJson,
  parseScanBatchJson,
  parsePlainScan,
  parseGradeModelJson,
  modelResponseContent,
  GRADE_MODEL_JSON_MAX_BYTES,
  INTAKE_MODEL_JSON_MAX_BYTES,
  INTAKE_MODEL_RESPONSE_MAX_BYTES,
  GRADE_MODEL_RESPONSE_MAX_BYTES,
} from "./model-response";
import {
  modelOutputDiagnostic,
  registerModelOutputDiagnostic,
  unsafeModelOutput,
} from "../lib/model-output-diagnostics";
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
import { DailyUsageError } from "./intake/daily-usage";
import { LearningError } from "../lib/learning/domain";
import { timeLearning } from "./learning/timing";
import { assertLearningModelLedgerDatabase } from "./learning/model-ledger";
import {
  checkModelExecutionProof,
  recheckConsumedModelPermit,
  requirePreparedModelRequest,
  revalidatePreparedModelAuthority,
  ModelPermitExpiredError,
  modelActorHash,
  type PreparedModelRequest,
  type ModelRequestQuote,
  type ModelExecutionPermit,
  type RequestState,
  type VerifiedOcrSource,
} from "./model-request-proof";
import { sha256, uuid } from "../lib/stage2-contracts";

export type ModelExecutionStore = BudgetStateStore;
export type ModelCapture = {
  requestHash: string;
  requestBodySha256: string;
  // Diagnostic fields from the exact hashed transport body; older captures
  // omit them. They never grant execution or settlement authority.
  requestParameters?: {
    model: "deepseek-flash";
    thinkingType: "enabled" | "disabled";
    reasoningEffort?: "low";
  };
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
type ExecutionPhase =
  | "send_authorization"
  | "identity_revalidation"
  | "preflight_timeout"
  | "permit_expiry"
  | "image_policy"
  | "transport"
  | "response_read"
  | "response_validation"
  | "capture_persist"
  | "ledger_finish"
  | "receipt_identity";
type ValidationStage =
  | "outer_json"
  | "usage"
  | "settlement"
  | "envelope"
  | "inner_json"
  | "business"
  | "output_bound";
type FailureDiagnostic = NonNullable<
  ReturnType<typeof modelOutputDiagnostic>
> & { validationStage: ValidationStage };
// Private, unvalidated provider bytes. This record grants neither disclosure
// nor permission to send again; recovery must recheck bindings and validation.
type ReturnedLearningCapture = {
  requestHash: string;
  attemptId: string;
  requestBodySha256: string;
  sourceSha256: string;
  originalSha256: string;
  responseSha256: string;
  rawResponse: string;
  providerRequestId: string | null;
  usage: ModelUsage;
  settlement: {
    currency: "CNY" | "USD";
    chargedCostMicros: number;
    settlementRef: string;
  };
};
type RecordState = {
  requestHash: string;
  actorHash: string;
  attemptId: string;
  state:
    | "claimed"
    | "reserved"
    | "dispatch_intent"
    | "returned"
    | "captured"
    | "complete"
    | "not_sent"
    | "unknown";
  start?: Start;
  result?: Result;
  receipt?: ModelExecutionReceipt;
  returnedLearningCapture?: ReturnedLearningCapture;
  failurePhase?: ExecutionPhase;
  // Optional private metadata only; never an execution or settlement proof.
  failureDiagnostic?: FailureDiagnostic;
};
// Only these product routes may be emitted. Do not log a template, ID,
// dynamic model name or a caller-provided string.
const cachePurposes = [
  "exam_plan",
  "exam_notes",
  "exam_mock",
  "exam_language",
  "intake_text",
  "intake_visual",
  "archived_ocr",
  "scan",
  "recall_questions",
  "recall",
  "guided",
  "understanding",
  "understanding_check",
] as const;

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
    signal?: AbortSignal,
  ): Promise<void>;
  // Called only for a new transport, after identity checks and before send.
  // Capture-only recovery never calls this hook.
  beforeNewSend?(
    request: PreparedModelRequest,
    actor: RequestState["actor"],
    signal?: AbortSignal,
  ): Promise<void>;
  isImageUpload?(request: PreparedModelRequest): boolean;
  isScanBatch?(request: PreparedModelRequest): boolean;
  // Optional domain-specific cleanup before strict decoding. The capture,
  // its hash and the provider usage always refer to the original response.
  normalizeIntakeContent?(content: string): string;
  cachePurpose?(request: PreparedModelRequest): (typeof cachePurposes)[number];
  validateOutput(
    output: Record<string, unknown>,
    request: PreparedModelRequest,
  ): Promise<Record<string, unknown>>;
  transport?: (
    body: string,
    signal: AbortSignal,
    beforeSend?: () => void,
  ) => Promise<Response>;
  externalAccounting?: boolean;
  verifySettlement?: (input: {
    priorRef?: string | null;
    requestHash: string;
    captureHash: string;
    usage: ModelUsage;
    providerRequestId: string | null;
    upperCostMicros: number;
  }) => Promise<{
    currency: "CNY" | "USD";
    chargedCostMicros: number;
    settlementRef: string;
  } | null>;
  now?: () => number;
  timeoutMs?: number;
  intakeTimeoutMs?: number;
  // Opt-in learning-only bound for local send authorization. Network/response
  // time then starts immediately before transport, after the D1 checks finish.
  learningPreflightTimeoutMs?: number;
  budgetStage?: "acceptance" | "standard";
  // Production runtime records per-call reservedCostMicros for the ledger.
  // It must not refuse send because the token quote exceeds that record.
  skipQuoteCostCeiling?: boolean;
};
export interface ModelExecutor {
  execute(
    request: PreparedModelRequest,
    quote: ModelRequestQuote,
    permit: ModelExecutionPermit,
    control?: {
      signal?: AbortSignal;
      capturedOnly?: boolean;
      recoveryOnly?: boolean;
    },
  ): Promise<ModelExecutionReceipt>;
}
const executors = new WeakMap<
  object,
  Readonly<{
    realm: "synthetic" | "reviewed";
    instanceId: string;
    timeoutMs: number;
    intakeTimeoutMs: number;
    learningPreflightTimeoutMs?: number;
    budgetStage: "acceptance" | "standard";
    transportPresent: boolean;
    settlementVerifierPresent: boolean;
  }>
>();
const executorResources = new WeakMap<
  object,
  Readonly<ModelExecutionOptions>
>();
// Read and settle an existing reported failure only; this never prepares or
// dispatches a model request. The caller must hold the intake authority fence.
export async function recoverSettledIntakeAttempt(
  executor: ModelExecutor,
  actor: RequestState["actor"],
  identity: {
    ownerId: string;
    intakeId: string;
    operationId: string;
    attemptId: string;
  },
): Promise<"UNSAFE_OUTPUT" | "UNAVAILABLE"> {
  const options = executorResources.get(executor);
  if (
    !options?.intakeLedger ||
    actor.kind !== "account" ||
    actor.accountId !== identity.ownerId
  )
    throw new IntakeError("FORBIDDEN", 403);
  const record = snapshot(
    await options.store.read(
      `execution.${identity.ownerId}.${identity.operationId}`,
    ),
  );
  const result = record?.result as DraftAttemptResult | undefined;
  if (
    !record ||
    record.state !== "unknown" ||
    record.actorHash !== (await modelActorHash(actor)) ||
    record.attemptId !== identity.attemptId ||
    !result ||
    result.attemptId !== identity.attemptId ||
    result.intakeId !== identity.intakeId ||
    result.operationId !== identity.operationId ||
    result.billing !== "reported" ||
    result.outcome === "succeeded" ||
    !result.usage
  )
    throw new IntakeError("UNAVAILABLE", 503, true);
  await options.guard.wrapLedger(options.intakeLedger).finish(result);
  return result.code === "UNSAFE_OUTPUT" ? "UNSAFE_OUTPUT" : "UNAVAILABLE";
}

// Capture-only: return a stored complete receipt without preparing today's
// prompt. A template-body change must not block merge of already-paid children.
export async function recoverCompletedIntakeCapture(
  executor: ModelExecutor,
  actor: RequestState["actor"],
  identity: {
    ownerId: string;
    intakeId: string;
    operationId: string;
    originalSha256: string;
  },
): Promise<ModelExecutionReceipt> {
  const options = executorResources.get(executor);
  if (
    !options?.store ||
    actor.kind !== "account" ||
    actor.accountId !== identity.ownerId ||
    !uuid.safeParse(identity.intakeId).success ||
    !uuid.safeParse(identity.operationId).success ||
    !sha256.safeParse(identity.originalSha256).success
  )
    throw new IntakeError("FORBIDDEN", 403);
  const record = snapshot(
    await options.store.read(
      `execution.${identity.ownerId}.${identity.operationId}`,
    ),
  );
  const receipt = record?.receipt as ModelExecutionReceipt | undefined;
  const result = record?.result as DraftAttemptResult | undefined;
  if (
    !record ||
    record.state !== "complete" ||
    !receipt ||
    typeof receipt.output !== "object" ||
    receipt.output === null ||
    record.actorHash !== (await modelActorHash(actor)) ||
    receipt.capture?.originalSha256 !== identity.originalSha256 ||
    (typeof result?.intakeId === "string" &&
      result.intakeId !== identity.intakeId) ||
    (typeof result?.operationId === "string" &&
      result.operationId !== identity.operationId)
  )
    throw new IntakeError("UNAVAILABLE", 503, true);
  return structuredClone(receipt);
}
export async function recoverSettledIntakeScanSlot(
  executor: ModelExecutor,
  actor: RequestState["actor"],
  identity: DurableScanOperationIdentity,
) {
  const options = executorResources.get(executor);
  if (!options) throw new IntakeError("MODEL_DISABLED", 503);
  let code: "UNSAFE_OUTPUT" | "UNAVAILABLE" = "UNAVAILABLE";
  const transition = await recoverSettledScanSlot(
    options.store,
    identity,
    async (attemptId) => {
      code = await recoverSettledIntakeAttempt(executor, actor, {
        ...identity,
        attemptId,
      });
    },
  );
  return { code, transition };
}
type ReportedFailure = Readonly<{
  executor: ModelExecutor;
  request: PreparedModelRequest;
  requestHash: string;
  attemptId: string;
  actorHash: string;
  realm: "synthetic" | "reviewed";
  code: LearningError["code"];
  status: number;
}>;
const reportedFailures = new WeakMap<object, ReportedFailure>();
const settledIntakeFailures = new WeakMap<
  object,
  { executor: ModelExecutor; request: PreparedModelRequest }
>();
// This in-process proof is minted only after the execution state and native
// ledger acknowledge a reported-charge failure for this exact request.
export function consumeSettledIntakeFailure(
  error: unknown,
  executor: ModelExecutor,
  request: PreparedModelRequest,
): boolean {
  if (!error || typeof error !== "object") return false;
  const proof = settledIntakeFailures.get(error);
  if (!proof || proof.executor !== executor || proof.request !== request)
    return false;
  settledIntakeFailures.delete(error);
  return true;
}
// Only an acknowledged execution/ledger failure can supply this provenance.
// Copied errors, public billing fields and another request/executor cannot.
export function consumeReportedModelFailure(
  error: unknown,
  executor: ModelExecutor,
  request: PreparedModelRequest,
): Pick<ReportedFailure, "code" | "status"> | null {
  if (!error || typeof error !== "object") return null;
  const failure = reportedFailures.get(error);
  if (!failure || failure.executor !== executor || failure.request !== request)
    return null;
  const state = requirePreparedModelRequest(request);
  if (
    failure.realm !== executors.get(executor)?.realm ||
    failure.realm !== state.authority.realm ||
    failure.requestHash !== request.requestHash ||
    failure.attemptId !== state.attemptId ||
    failure.actorHash !== state.actorHash
  )
    return null;
  reportedFailures.delete(error);
  return { code: failure.code, status: failure.status };
}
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
const failureCodes = new Set([
  "AUTH_REQUIRED",
  "FORBIDDEN",
  "NOT_FOUND",
  "INVALID_INPUT",
  "REVISION_CONFLICT",
  "IDEMPOTENCY_CONFLICT",
  "UPLOAD_REQUIRED",
  "UNSAFE_OUTPUT",
  "MODEL_DISABLED",
  "USAGE_LIMIT",
  "RECLAIMED",
  "UNAVAILABLE",
  "SOURCE_UNAVAILABLE",
  "GRADE_UNCERTAIN",
]);
function logExecutionFailure(
  phase: ExecutionPhase,
  error: unknown,
  validationStage?: ValidationStage,
  operationId?: string,
) {
  let code = "UNAVAILABLE",
    status: number | undefined;
  try {
    if (error && typeof error === "object") {
      const candidate = Object.getOwnPropertyDescriptor(error, "code")?.value;
      if (failureCodes.has(candidate)) code = candidate;
      const observed = Object.getOwnPropertyDescriptor(error, "status")?.value;
      if (Number.isInteger(observed) && observed >= 100 && observed <= 599)
        status = observed;
    }
  } catch {
    /* Unknown errors and getters never enter diagnostic output. */
  }
  console.error(
    JSON.stringify({
      step: "model_execution",
      phase,
      code,
      ...(status ? { status } : {}),
      ...(error instanceof ProviderHttpError && error.providerCategory
        ? { providerCategory: error.providerCategory }
        : {}),
      ...(error instanceof ProviderHttpError && error.providerRequestId
        ? { providerRequestId: error.providerRequestId }
        : {}),
      ...(operationId && /^[a-f0-9-]{36}$/.test(operationId)
        ? { operationId }
        : {}),
      ...(phase === "response_validation" && validationStage
        ? { validationStage, ...modelOutputDiagnostic(error) }
        : {}),
    }),
  );
}
function sessionFailure(error: unknown): IntakeError | undefined {
  try {
    if (error && typeof error === "object") {
      const code = Object.getOwnPropertyDescriptor(error, "code")?.value;
      const status = Object.getOwnPropertyDescriptor(error, "status")?.value;
      if (
        (code === "AUTH_REQUIRED" && status === 401) ||
        (code === "FORBIDDEN" && status === 403)
      )
        return new IntakeError(code, status, false);
    }
  } catch {
    /* Reject only; unknown metadata never grants authority. */
  }
}
const executionSignal = (timeout: number, signal?: AbortSignal) => {
  const deadline = AbortSignal.timeout(timeout);
  return signal ? AbortSignal.any([deadline, signal]) : deadline;
};
async function beforeDeadline<T>(
  work: () => Promise<T>,
  signal: AbortSignal,
  onInterrupted = () => {},
) {
  const expired = () => {
    onInterrupted();
    return new IntakeError("UNAVAILABLE", 503, true);
  };
  if (signal.aborted) throw expired();
  let abort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    abort = () => reject(expired());
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    // A late identity/storage acknowledgment cannot resume the return/send path.
    const result = await Promise.race([work(), aborted]);
    if (signal.aborted) throw expired();
    return result;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
async function rawResponse(
  response: Response,
  signal: AbortSignal,
  maxBytes = GRADE_MODEL_RESPONSE_MAX_BYTES,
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
      if (size > maxBytes) throw new IntakeError("UNSAFE_OUTPUT");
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
      beforeSend?(start: Start, signal?: AbortSignal): Promise<void>;
      finish(result: Result): Promise<void>;
    };
  }
  if (!options.learningLedger) return disabled();
  return options.guard.wrapResourceLedger(options.learningLedger) as {
    begin(start: Start): Promise<void>;
    beforeSend?(start: Start, signal?: AbortSignal): Promise<void>;
    finish(result: Result): Promise<void>;
  };
}
function snapshot(raw: string | null, maxDepth = 12): RecordState | null {
  if (raw === null) return null;
  if (raw.length > 600000) return uncertain();
  // A stored receipt wraps the already bounded grading output; its wrapper
  // adds levels beyond the provider response's ordinary depth-8 limit.
  const parsed = parseStrictModelJson(
    raw,
    600000,
    false,
    maxDepth,
  ) as RecordState;
  if (
    !/^[a-f0-9]{64}$/.test(parsed.requestHash) ||
    !/^[a-f0-9]{64}$/.test(parsed.actorHash) ||
    ![
      "claimed",
      "reserved",
      "dispatch_intent",
      "returned",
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
  const defaultTimeout = options.timeoutMs ?? 15000;
  const intakeTimeout = options.intakeTimeoutMs ?? defaultTimeout;
  const learningPreflightTimeout = options.learningPreflightTimeoutMs;
  if (
    [
      defaultTimeout,
      intakeTimeout,
      ...(learningPreflightTimeout === undefined
        ? []
        : [learningPreflightTimeout]),
    ].some(
      (value) => !Number.isSafeInteger(value) || value < 1 || value > 150000,
    ) ||
    !["acceptance", "standard"].includes(options.budgetStage ?? "acceptance")
  )
    return disabled();
  const port: ModelExecutor = Object.freeze({
    async execute(
      request: PreparedModelRequest,
      quote: ModelRequestQuote,
      permit: ModelExecutionPermit,
      control?: {
        signal?: AbortSignal;
        capturedOnly?: boolean;
        recoveryOnly?: boolean;
      },
    ): Promise<ModelExecutionReceipt> {
      const state = requirePreparedModelRequest(request);
      // Realm lives in the opaque authority, never in a caller-controlled field.
      if (state.authority.realm !== realm) return disabled();
      const isOpenAI = state.authority.evidence.provider === "openai";
      if (isOpenAI && realm === "reviewed") {
        const s = state.authority.evidence.settlement;
        if (
          s.currency === "CNY" &&
          (!s.fxRevision || !s.fxCnyMicrosPerUsdUpper)
        )
          return disabled();
        options.guard.assertReviewedLunaPricing({
          priceRevision: state.authority.evidence.priceVersion,
          ...(s.currency === "USD"
            ? { currency: "USD" as const }
            : {
                fxRevision: s.fxRevision,
                fxCnyMicrosPerUsdUpper: s.fxCnyMicrosPerUsdUpper,
              }),
          peakUncachedInputMicrosPerMillion:
            s.peakUncachedInputMicrosPerMillion,
          peakOutputMicrosPerMillion: s.peakOutputMicrosPerMillion,
          roundingQuantumMicros: s.roundingQuantumMicros,
          minimumChargeMicros: s.minimumChargeMicros,
          fixedRequestChargeMicros: s.fixedRequestChargeMicros,
        });
      }
      const model = isOpenAI
        ? ("gpt-6-luna" as const)
        : ("deepseek-flash" as const);
      const priceBinding = isOpenAI
        ? {
            priceRevision: state.authority.evidence.priceVersion,
            ...(state.authority.evidence.settlement.fxRevision
              ? {
                  fxRevision: state.authority.evidence.settlement.fxRevision,
                  fxCnyMicrosPerUsdUpper:
                    state.authority.evidence.settlement.fxCnyMicrosPerUsdUpper,
                }
              : {}),
          }
        : {};
      const contentOf = (value: Record<string, unknown>) =>
        isOpenAI
          ? lunaResponseContent(value, state.purpose === "intake_draft")
          : modelResponseContent(
              value,
              model,
              state.purpose === "intake_draft" ? 48_000 + 64_000 : 48_000,
              state.purpose === "intake_draft" && !state.plainScan,
            );
      const usageOf = (value: Record<string, unknown>) => {
        if (!isOpenAI) return reportedModelUsage(value);
        const observed = lunaUsage(value);
        return observed
          ? {
              provider: "openai" as const,
              model: observed.model,
              promptTokens: observed.promptTokens,
              completionTokens: observed.completionTokens,
              totalTokens: observed.totalTokens,
              cacheHitTokens: observed.cacheReadTokens,
              cacheMissTokens: null,
              cacheWriteTokens: observed.cacheWriteTokens,
              reasoningTokens: observed.reasoningTokens,
            }
          : null;
      };
      const timeout =
        state.resource.kind === "intake" ? intakeTimeout : defaultTimeout;
      const separateLearningPreflight =
        state.resource.kind === "learning_session" &&
        learningPreflightTimeout !== undefined;
      const learningDeadline = separateLearningPreflight
        ? AbortSignal.timeout(learningPreflightTimeout)
        : undefined;
      const learningPreflightSignal = learningDeadline
        ? control?.signal
          ? AbortSignal.any([learningDeadline, control.signal])
          : learningDeadline
        : undefined;
      const checkActive = (signal?: AbortSignal) => {
        if (signal?.aborted) return uncertain();
      };
      const checkIdentity = async (signal = control?.signal) =>
        timeLearning("model_auth", async () => {
          checkActive(signal);
          await revalidatePreparedModelAuthority(request, signal);
          checkActive(signal);
          const actorHash = await modelActorHash(state.actor);
          checkActive(signal);
          if (actorHash !== state.actorHash)
            throw new IntakeError("FORBIDDEN", 403);
          await options.revalidate(request, state.actor, signal);
          checkActive(signal);
        });
      if (learningPreflightSignal) {
        try {
          await beforeDeadline(
            () => checkIdentity(learningPreflightSignal),
            learningPreflightSignal,
          );
        } catch (error) {
          logExecutionFailure(
            learningDeadline?.aborted
              ? "preflight_timeout"
              : "identity_revalidation",
            error,
          );
          throw error;
        }
      } else await checkIdentity();
      const key = `execution.${state.actor.kind === "account" ? state.actor.accountId : ""}.${state.operationId}`;
      let raw = await options.store.read(key),
        // A saved translation draft wraps chapter chart point pairs one
        // level deeper than the regular receipt. The wire limit stays 8.
        record = snapshot(raw, options.normalizeIntakeContent ? 13 : 12);
      if (
        record &&
        (record.requestHash !== request.requestHash ||
          record.actorHash !== state.actorHash ||
          record.attemptId !== state.attemptId)
      )
        throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      const ledger = ledgerFor(options, state);
      const observed = async <T>(
        phase: ExecutionPhase,
        work: () => Promise<T>,
      ) => {
        try {
          return await timeLearning(
            phase === "capture_persist" ? "capture" : "ledger",
            work,
          );
        } catch (error) {
          logExecutionFailure(phase, error);
          throw error instanceof IntakeError
            ? error
            : new IntakeError("UNAVAILABLE", 503, true);
        }
      };
      const persistExecution = (previous: string, next: string) =>
        observed("capture_persist", async () => {
          const persistLimit =
            state.purpose === "intake_draft"
              ? INTAKE_MODEL_RESPONSE_MAX_BYTES + 200_000
              : 600000;
          if (
            next.length > persistLimit ||
            !(await options.store.compareAndSwap(key, previous, next))
          )
            return uncertain();
        });
      const parseContent = (content: string) => {
        if (state.purpose === "intake_draft" && state.plainScan)
          return parsePlainScan(content);
        if (state.purpose === "intake_draft" && options.isImageUpload?.(request))
          return parseUploadedImageJson(content);
        if (state.purpose === "intake_draft")
          return options.isScanBatch?.(request)
            ? parseScanBatchJson(content)
            : parseIntakeModelJson(content, options.normalizeIntakeContent);
        if (state.purpose !== "private_learning_grade")
          return parseStrictModelJson(content);
        try {
          return parseGradeModelJson(content, GRADE_MODEL_JSON_MAX_BYTES);
        } catch {
          // No answer mapping or verdict can be inferred from malformed JSON.
          return unparsedGradeOutput(content);
        }
      };
      const registerReceipt = async (
        receipt: ModelExecutionReceipt,
        signal = executionSignal(timeout, control?.signal),
        mark = true,
      ) => {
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
        const raw = parseStrictModelJson(
          receipt.capture.rawResponse,
          state.purpose === "intake_draft"
            ? INTAKE_MODEL_RESPONSE_MAX_BYTES
            : GRADE_MODEL_RESPONSE_MAX_BYTES,
        );
        const output = await options.validateOutput(
          parseContent(contentOf(raw)),
          request,
        );
        if ((await requestHash(output)) !== receipt.capture.outputSha256)
          return uncertain();
        // Durable capture and usage settlement do not authorize disclosure.
        // Replays pass this same current identity/source check before returning.
        try {
          await beforeDeadline(() => checkIdentity(signal), signal);
        } catch (error) {
          logExecutionFailure("receipt_identity", error);
          throw error;
        }
        if (mark) markReceipt(receipt);
        return receipt;
      };
      const markReceipt = (receipt: ModelExecutionReceipt) => {
        receipts.set(receipt, {
          purpose: state.purpose,
          realm,
          text: receipt.output.text,
          captureHash: receipt.capture.responseSha256,
          originalSha256: request.originalSha256,
        });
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
        signal?: AbortSignal,
      ): Promise<ModelExecutionReceipt> => {
        if (
          !entry.result ||
          !entry.receipt ||
          entry.result.billing !== "reported" ||
          entry.receipt.requestHash !== request.requestHash
        )
          return uncertain();
        // Verify the captured response and source before settling. In
        // particular, a stored result cannot supply usage unrelated to the
        // captured provider envelope or alter the original reservation.
        const receipt = structuredClone(entry.receipt);
        await registerReceipt(receipt, signal, false);
        if (!entry.start || !options.verifySettlement) return uncertain();
        const result = entry.result;
        const start = entry.start;
        const envelope = parseStrictModelJson(
          receipt.capture.rawResponse,
          state.purpose === "intake_draft"
            ? INTAKE_MODEL_RESPONSE_MAX_BYTES
            : GRADE_MODEL_RESPONSE_MAX_BYTES,
        );
        const usage = usageOf(envelope);
        if (
          start.attemptId !== state.attemptId ||
          start.operationId !== state.operationId ||
          start.provider !== (isOpenAI ? "openai" : "deepseek") ||
          start.model !== model ||
          (state.resource.kind === "intake"
            ? !("intakeId" in start) || start.intakeId !== state.resource.id
            : !("resource" in start) ||
              start.resource.kind !== "learning_session" ||
              start.resource.id !== state.resource.id ||
              start.ownerId !==
                (state.actor.kind === "account" ? state.actor.accountId : "") ||
              start.payloadHash !==
                (state.domainBinding?.requestHash ?? request.requestHash) ||
              start.sourceFingerprint !==
                (state.domainBinding?.sourceFingerprint ??
                  request.sourceSha256)) ||
          Object.entries(start).some(
            ([key, value]) =>
              JSON.stringify(
                (result as unknown as Record<string, unknown>)[key],
              ) !== JSON.stringify(value),
          ) ||
          !(
            (result.outcome === "succeeded" && result.code === null) ||
            (state.purpose === "private_learning_grade" &&
              entry.failurePhase === "response_validation" &&
              result.outcome === "failed" &&
              typeof result.code === "string")
          ) ||
          result.providerRequestId !== receipt.capture.providerRequestId ||
          !usage ||
          (await requestHash(usage)) !== (await requestHash(result.usage)) ||
          usage.promptTokens === null ||
          usage.completionTokens === null ||
          usage.totalTokens === null ||
          !Number.isSafeInteger(usage.promptTokens + usage.completionTokens) ||
          usage.promptTokens > quote.inputUpperTokens ||
          usage.completionTokens > request.maxOutputTokens ||
          usage.totalTokens !== usage.promptTokens + usage.completionTokens ||
          (usage.reasoningTokens !== null &&
            usage.reasoningTokens > usage.completionTokens) ||
          receipt.capture.evidenceRef !== quote.evidenceRef
        )
          return uncertain();
        const settled = await options.verifySettlement({
          requestHash: request.requestHash,
          captureHash: receipt.capture.responseSha256,
          usage,
          priorRef: receipt.capture.settlementRef,
          providerRequestId: receipt.capture.providerRequestId,
          upperCostMicros: quote.costMicros,
        });
        if (
          !settled ||
          settled.currency !== state.authority.evidence.settlement.currency ||
          settled.chargedCostMicros !== receipt.capture.chargedCostMicros ||
          settled.settlementRef !== receipt.capture.settlementRef ||
          !Number.isSafeInteger(settled.chargedCostMicros) ||
          settled.chargedCostMicros < 0 ||
          (!(
            options.externalAccounting &&
            receipt.capture.settlementRef?.startsWith("usage.")
          ) &&
            settled.chargedCostMicros > quote.costMicros)
        )
          return uncertain();
        await observed("ledger_finish", () => ledger.finish(result));
        const next = JSON.stringify({ ...entry, state: "complete" });
        await persistExecution(previous, next);
        return registerReceipt(receipt, signal);
      };
      if (record?.state === "captured" && raw)
        return finishCaptured(record, raw);
      if (
        (record?.state === "returned" ||
          (record?.state === "unknown" &&
            control?.recoveryOnly === true &&
            record.result?.billing === "reported" &&
            record.returnedLearningCapture)) &&
        raw
      ) {
        const capture = record.returnedLearningCapture;
        const start = record.start;
        if (
          state.purpose !== "private_learning_grade" ||
          !capture ||
          !start ||
          !("resource" in start) ||
          start.resource.kind !== "learning_session" ||
          start.resource.id !== state.resource.id ||
          start.ownerId !==
            (state.actor.kind === "account" ? state.actor.accountId : "") ||
          start.operationId !== state.operationId ||
          start.attemptId !== state.attemptId ||
          start.payloadHash !==
            (state.domainBinding?.requestHash ?? request.requestHash) ||
          start.sourceFingerprint !==
            (state.domainBinding?.sourceFingerprint ?? request.sourceSha256) ||
          capture.requestHash !== request.requestHash ||
          capture.attemptId !== state.attemptId ||
          capture.requestBodySha256 !== request.bodySha256 ||
          capture.sourceSha256 !== request.sourceSha256 ||
          capture.originalSha256 !== request.originalSha256 ||
          (capture.providerRequestId !== null &&
            (typeof capture.providerRequestId !== "string" ||
              !/^[a-z0-9_.:-]{1,120}$/i.test(capture.providerRequestId))) ||
          typeof capture.rawResponse !== "string" ||
          capture.rawResponse.length > 256000 ||
          (await bytesHash(new TextEncoder().encode(capture.rawResponse))) !==
            capture.responseSha256 ||
          !options.verifySettlement
        )
          return uncertain();
        const envelope = parseStrictModelJson(capture.rawResponse, 256000);
        const observedUsage = isOpenAI
          ? (() => {
              const u = lunaUsage(envelope);
              return u
                ? {
                    provider: "openai" as const,
                    model: u.model,
                    promptTokens: u.promptTokens,
                    completionTokens: u.completionTokens,
                    totalTokens: u.totalTokens,
                    cacheHitTokens: u.cacheReadTokens,
                    cacheMissTokens: null,
                    cacheWriteTokens: u.cacheWriteTokens,
                    reasoningTokens: u.reasoningTokens,
                  }
                : null;
            })()
          : reportedModelUsage(envelope);
        if (
          !observedUsage ||
          (await requestHash(observedUsage)) !==
            (await requestHash(capture.usage)) ||
          observedUsage.promptTokens === null ||
          observedUsage.completionTokens === null ||
          observedUsage.totalTokens === null ||
          !Number.isSafeInteger(
            observedUsage.promptTokens + observedUsage.completionTokens,
          ) ||
          observedUsage.promptTokens > quote.inputUpperTokens ||
          observedUsage.completionTokens > request.maxOutputTokens ||
          observedUsage.totalTokens !==
            observedUsage.promptTokens + observedUsage.completionTokens ||
          (observedUsage.reasoningTokens !== null &&
            observedUsage.reasoningTokens > observedUsage.completionTokens)
        )
          return uncertain();
        if (record.state === "unknown") {
          const prior = record.result;
          if (
            !prior ||
            prior.billing !== "reported" ||
            prior.providerRequestId !== capture.providerRequestId ||
            !prior.usage ||
            (await requestHash(prior.usage)) !==
              (await requestHash(observedUsage)) ||
            Object.entries(start).some(
              ([key, value]) =>
                JSON.stringify(
                  (prior as unknown as Record<string, unknown>)[key],
                ) !== JSON.stringify(value),
            )
          )
            return uncertain();
        }
        const settlement = await options.verifySettlement({
          requestHash: request.requestHash,
          captureHash: capture.responseSha256,
          usage: observedUsage,
          priorRef: capture.settlement.settlementRef,
          providerRequestId: capture.providerRequestId,
          upperCostMicros: quote.costMicros,
        });
        if (
          !settlement ||
          (await requestHash(settlement)) !==
            (await requestHash(capture.settlement)) ||
          settlement.currency !==
            state.authority.evidence.settlement.currency ||
          !Number.isSafeInteger(settlement.chargedCostMicros) ||
          settlement.chargedCostMicros < 0 ||
          (!(
            options.externalAccounting &&
            capture.settlement.settlementRef?.startsWith("usage.")
          ) &&
            settlement.chargedCostMicros > quote.costMicros) ||
          !/^[a-z0-9_.:-]{1,120}$/i.test(settlement.settlementRef)
        )
          return uncertain();
        const output = await options.validateOutput(
          parseContent(contentOf(envelope)),
          request,
        );
        const serialized =
          output && typeof output === "object" && !Array.isArray(output)
            ? JSON.stringify(output)
            : "";
        const outputBudget =
          state.purpose === "private_learning_grade"
            ? GRADE_MODEL_JSON_MAX_BYTES
            : state.purpose === "intake_draft"
              ? INTAKE_MODEL_JSON_MAX_BYTES
              : 64_000;
        if (
          !output ||
          typeof output !== "object" ||
          Array.isArray(output) ||
          new TextEncoder().encode(serialized).byteLength > outputBudget
        )
          return uncertain();
        const wire = JSON.parse(state.body);
        const receipt: ModelExecutionReceipt = {
          requestHash: request.requestHash,
          attemptId: state.attemptId,
          output: structuredClone(output),
          realm,
          capture: {
            requestHash: request.requestHash,
            requestBodySha256: request.bodySha256,
            ...(!isOpenAI
              ? {
                  requestParameters: {
                    model: wire.model,
                    thinkingType: wire.thinking.type,
                    ...(wire.reasoning_effort !== undefined
                      ? { reasoningEffort: wire.reasoning_effort }
                      : {}),
                  },
                }
              : {}),
            sourceSha256: request.sourceSha256,
            originalSha256: request.originalSha256,
            responseSha256: capture.responseSha256,
            rawResponse: capture.rawResponse,
            outputSha256: await requestHash(output),
            providerRequestId: capture.providerRequestId,
            evidenceRef: quote.evidenceRef,
            settlementRef: settlement.settlementRef,
            chargedCostMicros: settlement.chargedCostMicros,
          },
        };
        const finishedAt = new Date(now()).toISOString();
        const result: Result =
          record.state === "unknown" && record.result
            ? record.result
            : {
                ...start,
                finishedAt,
                durationMs: Math.max(
                  0,
                  Date.parse(finishedAt) - Date.parse(start.startedAt),
                ),
                outcome: "succeeded",
                code: null,
                billing: "reported",
                usage: observedUsage,
                providerRequestId: capture.providerRequestId,
              };
        const { returnedLearningCapture: _returned, ...rest } = record;
        const entry: RecordState = {
          ...rest,
          state: "captured",
          receipt,
          result,
        };
        const saved = JSON.stringify(entry);
        await persistExecution(raw, saved);
        return finishCaptured(entry, saved);
      }
      if (
        state.purpose === "intake_draft" &&
        record?.state === "unknown" &&
        record.result?.billing === "reported"
      ) {
        await observed("ledger_finish", () => ledger.finish(record!.result!));
        const error =
          record.failurePhase === "response_validation" &&
          record.result.code === "UNSAFE_OUTPUT"
            ? new IntakeError("UNSAFE_OUTPUT", 422)
            : new IntakeError("UNAVAILABLE", 503, true);
        if (error.code === "UNSAFE_OUTPUT" && record.failureDiagnostic)
          registerModelOutputDiagnostic(error, record.failureDiagnostic.reason);
        settledIntakeFailures.set(error, { executor: port, request });
        throw error;
      }
      if (control?.capturedOnly || control?.recoveryOnly) return uncertain();
      // A pre-send crash, lost reserve/dispatch acknowledgment or unknown charge
      // never authorizes another provider attempt on this operation.
      if (
        (record?.state === "unknown" || record?.state === "not_sent") &&
        record.result
      ) {
        await observed("ledger_finish", () => ledger.finish(record!.result!));
        if (record.state === "not_sent") throw new ModelNotSentError();
        return uncertain();
      }
      if (record) return uncertain();
      if (control?.recoveryOnly) return uncertain();
      if (!options.transport || !options.verifySettlement) return disabled();
      const wire = JSON.parse(state.body);
      const hasImages = Array.isArray(wire.messages[1].content);
      if (hasImages && (await options.store.read(DEEPSEEK_IMAGE_STOP_KEY)))
        return disabled();
      checkActive(learningPreflightSignal);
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
      checkActive(learningPreflightSignal);
      const base = {
        attemptId: state.attemptId,
        operationId: state.operationId,
        budgetStage: options.budgetStage ?? "acceptance",
        model,
        ...priceBinding,
        ...(state.authority.evidence.settlement.currency === "USD"
          ? {
              budgetCurrency: "USD" as const,
              ...(!options.externalAccounting
                ? { quoteCostMicros: quote.costMicros }
                : {}),
            }
          : {}),
        inputBytes: request.inputBytes,
        maxOutputTokens: request.maxOutputTokens,
      };
      const approval =
        state.resource.kind === "intake"
          ? await timeLearning("model_budget", () =>
              options.guard.approveRequest({
                ...base,
                intakeId: state.resource.id,
              }),
            )
          : await timeLearning("model_budget", () =>
              options.guard.approveResourceRequest({
                ...base,
                resource: { kind: "learning_session", id: state.resource.id },
                ownerId:
                  state.actor.kind === "account" ? state.actor.accountId : "",
                payloadHash:
                  state.domainBinding?.requestHash ?? request.requestHash,
                sourceFingerprint:
                  state.domainBinding?.sourceFingerprint ??
                  request.sourceSha256,
              }),
            );
      if (
        !approval ||
        approval.currency !== state.authority.evidence.settlement.currency ||
        approval.approvalId !== APPROVED_PLATFORM_AI_LIMITS.approvalId ||
        (!options.skipQuoteCostCeiling &&
          approval.reservedCostMicros < quote.costMicros)
      )
        return disabled();
      const start: Start = {
        attemptId: state.attemptId,
        operationId: state.operationId,
        provider: isOpenAI ? "openai" : "deepseek",
        model,
        ...priceBinding,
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
      const prepareDispatch = async () =>
        timeLearning("model_prepare", async () => {
          // Await write acknowledgments even after cancellation. Once money is
          // reserved, the catch path must retain an auditable unknown outcome.
          await ledger.begin(start);
          if (learningPreflightSignal)
            await beforeDeadline(
              () => checkIdentity(learningPreflightSignal),
              learningPreflightSignal,
            );
          else await checkIdentity();
          checkModelExecutionProof(request, quote, permit, realm, now());
          const intentRecord: RecordState = {
            ...record!,
            state: "dispatch_intent",
          };
          const intent = JSON.stringify(intentRecord);
          if (!(await options.store.compareAndSwap(key, raw, intent)))
            return uncertain();
          raw = intent;
          record = intentRecord;
          checkActive(learningPreflightSignal);
          // Consume before the final budget CAS. Ambiguous CAS cannot reuse permit.
          checkModelExecutionProof(request, quote, permit, realm, now(), true);
          if (!ledger.beforeSend) return disabled();
        });
      // Intake retains its original preparation and deadline boundaries.
      if (!separateLearningPreflight) await prepareDispatch();
      let receipt: ModelExecutionReceipt | undefined,
        usage: ModelUsage | null = null;
      let providerRequestId: string | null = null;
      let usageSettled = false;
      let transportStarted = false;
      let interrupted = false;
      let preflightPhase: RecordState["failurePhase"] = "send_authorization";
      let validationStage: ValidationStage | undefined;
      let failureDiagnostic: FailureDiagnostic | undefined;
      let observedFinishReason:
        | "stop"
        | "length"
        | "content_filter"
        | "tool_calls"
        | "other"
        | undefined;
      let observedContentChars: number | undefined;
      const preflightSignal =
        learningPreflightSignal ?? executionSignal(timeout, control?.signal);
      let signal = preflightSignal;
      const preflight = (work: () => Promise<void>) =>
        beforeDeadline(work, preflightSignal, () => {
          interrupted = true;
        });
      let result: Result;
      let blocked: IntakeError | undefined;
      let reportedFailure: Pick<ReportedFailure, "code" | "status"> = {
        code: "UNAVAILABLE",
        status: 503,
      };
      try {
        if (separateLearningPreflight) await prepareDispatch();
        await timeLearning("model_prepare", () =>
          preflight(() => ledger.beforeSend!(start, preflightSignal)),
        );
        // Identity/source checks and the dispatch acknowledgment can cross a
        // Beijing day or month while the provider has still received nothing.
        preflightPhase = "identity_revalidation";
        await preflight(() => checkIdentity(preflightSignal));
        recheckConsumedModelPermit(request, permit, now());
        preflightPhase = "image_policy";
        await preflight(async () => {
          if (hasImages && (await options.store.read(DEEPSEEK_IMAGE_STOP_KEY)))
            return disabled();
        });
        preflightPhase = "send_authorization";
        if (options.beforeNewSend)
          await preflight(() =>
            options.beforeNewSend!(request, state.actor, preflightSignal),
          );
        // No await may separate the final Beijing day/month check from the
        // provider call: identity, source and image checks can cross midnight.
        preflightPhase = "transport";
        try {
          options.guard.assertSendPeriod(start);
        } catch (error) {
          // This synchronous refusal precedes transport. Refund still requires
          // the same ledger's independent, acknowledged zero-send proof below.
          if (
            error instanceof DailyUsageError &&
            ((error.code === "DAY_CHANGED" && error.status === 409) ||
              (error.code === "USAGE_LIMIT" && error.status === 429))
          )
            throw new ModelNotSentError();
          throw error;
        }
        // Configured learning starts its network/response clock here, so local
        // D1 authorization cannot consume the provider's wait. Intake retains
        // its existing shared deadline. Both remain bounded by caller abort.
        if (separateLearningPreflight)
          signal = executionSignal(timeout, control?.signal);
        const dispatch = () =>
          options.transport!(state.body, signal, () => {
            if (separateLearningPreflight) {
              if (preflightSignal.aborted || signal.aborted) {
                interrupted = true;
                throw new IntakeError("UNAVAILABLE", 503, true);
              }
              recheckConsumedModelPermit(request, permit, now());
            }
            options.guard.assertSendPeriod(start);
            options.guard.markTransportStarted(start);
            transportStarted = true;
          });
        const response = await timeLearning("provider_headers", () =>
          separateLearningPreflight
            ? beforeDeadline(dispatch, signal)
            : dispatch(),
        );
        preflightPhase = "response_read";
        const responseMaxBytes =
          state.purpose === "intake_draft"
            ? INTAKE_MODEL_RESPONSE_MAX_BYTES
            : GRADE_MODEL_RESPONSE_MAX_BYTES;
        const bytes = await timeLearning("provider_body", () =>
          rawResponse(response, signal, responseMaxBytes),
        );
        preflightPhase = "response_validation";
        validationStage = "outer_json";
        const rawText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        const envelope = parseStrictModelJson(rawText, responseMaxBytes);
        validationStage = "usage";
        usage = usageOf(envelope);
        if (
          usage &&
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
          !usage ||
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
        providerRequestId =
          candidateId && /^[a-z0-9_.:-]{1,120}$/i.test(candidateId)
            ? candidateId
            : null;
        validationStage = "settlement";
        const settled = await timeLearning("settlement", () =>
          options.verifySettlement!({
            requestHash: request.requestHash,
            captureHash: responseSha256,
            usage: usage!,
            providerRequestId,
            upperCostMicros: quote.costMicros,
          }),
        );
        if (
          !settled ||
          settled.currency !== state.authority.evidence.settlement.currency ||
          !Number.isSafeInteger(settled.chargedCostMicros) ||
          settled.chargedCostMicros < 0 ||
          settled.chargedCostMicros > quote.costMicros ||
          !/^[a-z0-9_.:-]{1,120}$/i.test(settled.settlementRef)
        )
          return uncertain();
        usageSettled = true;
        // Observe the provider response once, never a readback/replay. No
        // identifiers, arbitrary strings or prompt/output data cross this boundary.
        if (realm === "reviewed") {
          try {
            const purpose = options.cachePurpose?.(request);
            console.info(
              JSON.stringify({
                step: "model_prompt_cache",
                provider: isOpenAI ? "openai" : "deepseek",
                purpose:
                  purpose && cachePurposes.includes(purpose)
                    ? purpose
                    : state.purpose,
                ...promptCacheCounters(usage),
              }),
            );
          } catch {
            // Diagnostic delivery cannot change a paid request's outcome.
          }
        }
        if (state.purpose === "private_learning_grade") {
          const returned: RecordState = {
            ...record!,
            state: "returned",
            returnedLearningCapture: {
              requestHash: request.requestHash,
              attemptId: state.attemptId,
              requestBodySha256: request.bodySha256,
              sourceSha256: request.sourceSha256,
              originalSha256: request.originalSha256,
              responseSha256,
              rawResponse: rawText,
              providerRequestId,
              usage,
              settlement: settled,
            },
          };
          const savedReturned = JSON.stringify(returned);
          await persistExecution(raw, savedReturned);
          raw = savedReturned;
          record = returned;
        }
        validationStage = "envelope";
        const choice = Array.isArray(envelope.choices)
          ? envelope.choices[0]
          : undefined;
        if (choice && typeof choice === "object" && choice !== null) {
          const finish = (choice as { finish_reason?: unknown }).finish_reason;
          if (
            finish === "stop" ||
            finish === "length" ||
            finish === "content_filter" ||
            finish === "tool_calls"
          )
            observedFinishReason = finish;
          else if (typeof finish === "string" && finish.length > 0)
            observedFinishReason = "other";
          const message = (choice as { message?: unknown }).message;
          if (
            message &&
            typeof message === "object" &&
            message !== null &&
            typeof (message as { content?: unknown }).content === "string"
          )
            observedContentChars = (message as { content: string }).content
              .length;
        }
        const content = contentOf(envelope);
        validationStage = "inner_json";
        const decoded = parseContent(content);
        validationStage = "business";
        const output = await options.validateOutput(decoded, request);
        validationStage = "output_bound";
        if (
          !output ||
          typeof output !== "object" ||
          Array.isArray(output) ||
          new TextEncoder().encode(JSON.stringify(output)).byteLength >
            (state.purpose === "intake_draft"
              ? INTAKE_MODEL_JSON_MAX_BYTES
              : state.purpose === "private_learning_grade"
                ? GRADE_MODEL_JSON_MAX_BYTES
                : 48000)
        )
          unsafeModelOutput("output_bound");
        receipt = {
          requestHash: request.requestHash,
          attemptId: state.attemptId,
          output: structuredClone(output),
          realm,
          capture: {
            requestHash: request.requestHash,
            requestBodySha256: request.bodySha256,
            ...(!isOpenAI
              ? {
                  requestParameters: {
                    model: wire.model,
                    thinkingType: wire.thinking.type,
                    ...(wire.reasoning_effort !== undefined
                      ? { reasoningEffort: wire.reasoning_effort }
                      : {}),
                  },
                }
              : {}),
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
        if (preflightPhase === "response_validation" && validationStage) {
          const diagnostic = modelOutputDiagnostic(error);
          if (diagnostic)
            failureDiagnostic = {
              validationStage,
              reason: diagnostic.reason,
              ...(diagnostic.schemaPath === undefined
                ? {}
                : { schemaPath: diagnostic.schemaPath }),
              ...(diagnostic.schemaIssue === undefined
                ? {}
                : { schemaIssue: diagnostic.schemaIssue }),
              ...(diagnostic.received === undefined
                ? {}
                : { received: diagnostic.received }),
              ...(observedFinishReason
                ? { finishReason: observedFinishReason }
                : {}),
              ...(Number.isSafeInteger(observedContentChars)
                ? { contentChars: observedContentChars }
                : {}),
            };
        }
        if (error instanceof ProviderHttpError && error.providerRequestId)
          providerRequestId = error.providerRequestId;
        if (error instanceof LearningError)
          reportedFailure = { code: error.code, status: error.status };
        else if (error instanceof IntakeError && error.code === "UNSAFE_OUTPUT")
          reportedFailure = { code: error.code, status: error.status };
        if (!transportStarted && learningDeadline?.aborted)
          preflightPhase = "preflight_timeout";
        else if (error instanceof ModelPermitExpiredError)
          preflightPhase = "permit_expiry";
        logExecutionFailure(
          preflightPhase,
          error,
          validationStage,
          state.operationId,
        );
        if (!transportStarted) blocked = sessionFailure(error);
        const finishedAt = new Date(now()).toISOString();
        let notSent = false;
        if (
          !interrupted &&
          !usageSettled &&
          !transportStarted &&
          error instanceof ModelNotSentError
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
        result = {
          ...start,
          finishedAt,
          durationMs: Math.max(
            0,
            Date.parse(finishedAt) - Date.parse(start.startedAt),
          ),
          outcome: "failed",
          code:
            blocked?.code ??
            (reportedFailure.code === "UNSAFE_OUTPUT"
              ? "UNSAFE_OUTPUT"
              : "UNAVAILABLE"),
          billing: usageSettled ? "reported" : notSent ? "not_sent" : "unknown",
          usage: usageSettled ? usage : null,
          providerRequestId,
          ...(error instanceof ProviderHttpError
            ? { providerHttpStatus: error.status }
            : {}),
        };
      }
      // A successful receipt already carries the same raw bytes. Do not store
      // two copies or double the bounded record size.
      const { returnedLearningCapture: _returned, ...withoutReturned } = record;
      const entry: RecordState = {
        ...(receipt ? withoutReturned : record),
        result,
        ...(!receipt
          ? {
              failurePhase: preflightPhase,
              ...(failureDiagnostic ? { failureDiagnostic } : {}),
            }
          : {}),
        ...(receipt ? { receipt } : {}),
        state: receipt
          ? "captured"
          : result.billing === "not_sent"
            ? "not_sent"
            : "unknown",
      };
      const captured = JSON.stringify(entry);
      try {
        await persistExecution(raw, captured);
        if (!receipt)
          await observed("ledger_finish", () => ledger.finish(result));
      } catch (error) {
        // A failed storage acknowledgment must not swallow session revocation.
        throw blocked ?? error;
      }
      if (!receipt) {
        if (result.billing === "not_sent") throw new ModelNotSentError();
        if (blocked) {
          if (state.purpose === "intake_draft" && result.billing === "reported")
            settledIntakeFailures.set(blocked, { executor: port, request });
          throw blocked;
        }
        // Execution and billing/native ledger acknowledgments both completed.
        // This returned validation failure grants no refund or another send.
        if (
          state.purpose === "intake_draft" &&
          result.code === "UNSAFE_OUTPUT"
        ) {
          const error = new IntakeError("UNSAFE_OUTPUT", 422);
          if (failureDiagnostic)
            registerModelOutputDiagnostic(error, failureDiagnostic.reason);
          if (result.billing === "reported")
            settledIntakeFailures.set(error, { executor: port, request });
          throw error;
        }
        if (
          state.purpose === "private_learning_grade" &&
          result.billing === "reported"
        ) {
          // Both the failed execution and the monetary/native ledger have
          // acknowledged persistence above. No lost ACK can mint this proof.
          const error = new LearningError(
            reportedFailure.code,
            reportedFailure.status,
          );
          reportedFailures.set(error, {
            executor: port,
            request,
            requestHash: request.requestHash,
            attemptId: state.attemptId,
            actorHash: state.actorHash,
            realm,
            ...reportedFailure,
          });
          throw error;
        }
        if (state.purpose === "intake_draft" && result.billing === "reported") {
          const error = new IntakeError("UNAVAILABLE", 503, true);
          settledIntakeFailures.set(error, { executor: port, request });
          throw error;
        }
        return uncertain();
      }
      return finishCaptured(entry, captured, signal);
    },
  });
  executors.set(
    port,
    Object.freeze({
      realm,
      instanceId: crypto.randomUUID(),
      timeoutMs: defaultTimeout,
      intakeTimeoutMs: intakeTimeout,
      ...(learningPreflightTimeout === undefined
        ? {}
        : { learningPreflightTimeoutMs: learningPreflightTimeout }),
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
