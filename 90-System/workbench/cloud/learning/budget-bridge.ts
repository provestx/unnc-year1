import { z } from "zod";
import {
  capabilities,
  sha256,
  uuid,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { canonical, requestHash } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import { isolatedAccountMode, type AccountEnv } from "../accounts";
import type { AccessIdentityPort } from "../access/identity";
import {
  APPROVED_PLATFORM_AI_LIMITS,
  D1BudgetStateStore,
  FiniteBudgetGuard,
  type PlatformBudgetAttemptResult,
  type PlatformBudgetAttemptStart,
  type PlatformBudgetLedger,
} from "../intake/budget";
import type { LearningBudgetRequest, LearningModelBudgetPort } from "./ports";

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positive = count.min(1);
const resourceSchema = z
  .object({ kind: z.literal("learning_session"), id: uuid })
  .strict();
const actorSchema = z
  .object({
    kind: z.literal("account"),
    accountId: uuid,
    dataOwner: uuid,
    username: z.string().min(1).max(120),
    role: z.enum(["user", "administrator", "platform_owner"]),
    capabilities: z.array(z.enum(capabilities)).max(capabilities.length),
    grantRevision: z.string().min(1).max(120),
  })
  .strict()
  .refine(
    (actor) =>
      actor.accountId === actor.dataOwner &&
      new Set(actor.capabilities).size === actor.capabilities.length,
  );
const budgetRequestSchema = z
  .object({
    actor: actorSchema,
    purpose: z.literal("private_learning_grade"),
    resource: resourceSchema,
    operationId: uuid,
    attemptId: uuid,
    requestHash: sha256,
    sourceFingerprint: sha256,
    contextCharacters: positive.max(64_000),
    maxOutputTokens: positive.max(8192),
    stage: z.enum(["acceptance", "normal"]),
  })
  .strict();
const bindingSchema = z
  .object({
    purpose: z.literal("private_learning_grade"),
    budgetStage: z.enum(["acceptance", "standard"]),
    contextCharacters: positive.max(64_000),
    inputBytes: positive.max(256_000),
    maxOutputTokens: positive.max(8192),
    grantRevision: z.string().min(1).max(120),
    actorHash: sha256,
    budgetRequestHash: sha256,
  })
  .strict()
  .refine((binding) => binding.inputBytes === binding.contextCharacters * 4);
type Binding = z.infer<typeof bindingSchema>;
const startSchema = z
  .object({
    attemptId: uuid,
    resource: resourceSchema,
    ownerId: uuid,
    payloadHash: sha256,
    sourceFingerprint: sha256,
    provider: z.literal("deepseek"),
    model: z.literal("deepseek-flash"),
    startedAt: z.string().datetime({ offset: true }),
    approvalId: z.literal(APPROVED_PLATFORM_AI_LIMITS.approvalId),
    reservedCostMicros: z.literal(1_000_000),
    operationId: uuid,
  })
  .strict();
const usageSchema = z
  .object({
    provider: z.literal("deepseek"),
    model: z.literal("deepseek-flash"),
    promptTokens: count,
    completionTokens: count.max(8192),
    totalTokens: count,
    cacheHitTokens: z.null(),
    cacheMissTokens: z.null(),
    reasoningTokens: z.null(),
  })
  .strict()
  .refine(
    (usage) =>
      Number.isSafeInteger(usage.promptTokens + usage.completionTokens) &&
      usage.totalTokens === usage.promptTokens + usage.completionTokens,
  );
const resultSchema = startSchema
  .extend({
    finishedAt: z.string().datetime({ offset: true }),
    durationMs: count,
    outcome: z.enum(["succeeded", "failed"]),
    code: z.union([z.literal("UNAVAILABLE"), z.null()]),
    billing: z.enum(["reported", "unknown", "not_sent"]),
    usage: usageSchema.nullable(),
    providerRequestId: z.null(),
  })
  .strict()
  .refine(
    (result) =>
      Date.parse(result.finishedAt) >= Date.parse(result.startedAt) &&
      result.durationMs ===
        Date.parse(result.finishedAt) - Date.parse(result.startedAt) &&
      (result.billing === "reported") === (result.usage !== null) &&
      (result.billing === "reported") === (result.outcome === "succeeded") &&
      (result.billing === "reported") === (result.code === null),
  );
const recordSchema = z
  .object({
    version: z.literal(1),
    start: startSchema,
    binding: bindingSchema,
    result: resultSchema.optional(),
    resultHash: sha256.optional(),
  })
  .strict()
  .refine(
    (record) =>
      (record.result === undefined) === (record.resultHash === undefined),
  );
type StoredRecord = z.infer<typeof recordSchema>;
type StoredRow = {
  attempt_id: string;
  owner_id: string;
  session_id: string;
  state: "pending" | "complete" | "unknown";
  payload: string;
};
type ReadRecord = { row: StoredRow; record: StoredRecord };
const outcomeSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("not_sent") }).strict(),
  z.object({ state: z.literal("unknown") }).strict(),
  z
    .object({
      state: z.literal("reported"),
      usage: z
        .object({ inputTokens: count, outputTokens: count.max(8192) })
        .strict()
        .refine((usage) =>
          Number.isSafeInteger(usage.inputTokens + usage.outputTokens),
        ),
    })
    .strict(),
]);

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new IntakeError("INVALID_INPUT");
  return parsed.data;
}
function assertSyntheticEnvironment(env: AccountEnv): void {
  let origin: URL;
  try {
    origin = new URL(env.ACCOUNT_PREVIEW_HTTP_ORIGIN ?? "");
  } catch {
    throw new IntakeError("MODEL_DISABLED", 503);
  }
  if (
    !isolatedAccountMode(env) ||
    env.STAGE2_ACCESS_ENABLED !== "true" ||
    !["http:", "https:"].includes(origin.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname) ||
    origin.username ||
    origin.password ||
    origin.origin !== env.ACCOUNT_PREVIEW_HTTP_ORIGIN
  )
    throw new IntakeError("MODEL_DISABLED", 503);
}
const actorAuthority = (actor: z.infer<typeof actorSchema>) => ({
  accountId: actor.accountId,
  dataOwner: actor.dataOwner,
  role: actor.role,
  capabilities: [...actor.capabilities].sort(),
  grantRevision: actor.grantRevision,
});
function approvalRequest(start: PlatformBudgetAttemptStart, binding: Binding) {
  return {
    attemptId: start.attemptId,
    operationId: start.operationId,
    budgetStage: binding.budgetStage,
    resource: { kind: "learning_session" as const, id: start.resource.id },
    ownerId: start.ownerId,
    payloadHash: start.payloadHash,
    sourceFingerprint: start.sourceFingerprint,
    model: "deepseek-flash" as const,
    inputBytes: binding.inputBytes,
    maxOutputTokens: binding.maxOutputTokens,
  };
}
function startOf(
  result: PlatformBudgetAttemptResult,
): PlatformBudgetAttemptStart {
  return startSchema.strip().parse(result);
}

async function readRecord(
  db: D1Database,
  attemptId: string,
): Promise<ReadRecord | null> {
  try {
    const row = await db
      .prepare(
        "SELECT attempt_id,owner_id,session_id,state,payload FROM private_learning_model_calls WHERE attempt_id=?",
      )
      .bind(attemptId)
      .first<StoredRow>();
    if (!row) return null;
    if (typeof row.payload !== "string" || row.payload.length > 32_000)
      throw new IntakeError("UNAVAILABLE", 503);
    const parsed = recordSchema.safeParse(JSON.parse(row.payload));
    if (!parsed.success) throw new IntakeError("UNAVAILABLE", 503);
    const record = parsed.data;
    if (
      row.attempt_id !== attemptId ||
      record.start.attemptId !== row.attempt_id ||
      record.start.ownerId !== row.owner_id ||
      record.start.resource.id !== row.session_id ||
      record.binding.budgetRequestHash !==
        (await requestHash(approvalRequest(record.start, record.binding))) ||
      (row.state === "pending") !== (record.result === undefined) ||
      (record.result !== undefined &&
        (canonical(startOf(record.result)) !== canonical(record.start) ||
          record.resultHash !== (await requestHash(record.result)) ||
          (row.state === "unknown") !== (record.result.billing === "unknown") ||
          (row.state !== "unknown" && row.state !== "complete") ||
          (record.result.usage !== null &&
            record.result.usage.completionTokens >
              record.binding.maxOutputTokens)))
    )
      throw new IntakeError("UNAVAILABLE", 503);
    return { row, record };
  } catch (error) {
    if (error instanceof IntakeError) throw error;
    throw new IntakeError("UNAVAILABLE", 503, true);
  }
}

// This schema is an unregistered integration proposal. The bridge never creates
// tables and never treats a learning session as an intake ID.
class D1LearningBudgetLedger implements PlatformBudgetLedger {
  constructor(
    private readonly db: D1Database,
    private readonly binding: Binding,
  ) {}
  private sameStart(record: StoredRecord, start: PlatformBudgetAttemptStart) {
    if (
      canonical(record.start) !== canonical(start) ||
      canonical(record.binding) !== canonical(this.binding)
    )
      throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
  }
  async begin(raw: PlatformBudgetAttemptStart): Promise<void> {
    const start = parse(startSchema, raw);
    const previous = await readRecord(this.db, start.attemptId);
    if (previous) {
      this.sameStart(previous.record, start);
      if (previous.row.state !== "pending")
        throw new IntakeError("MODEL_DISABLED", 503);
      return;
    }
    const payload = canonical({ version: 1, start, binding: this.binding });
    let written: D1Result;
    try {
      written = await this.db
        .prepare(
          "INSERT INTO private_learning_model_calls(attempt_id,owner_id,session_id,state,payload) SELECT ?,?,?,'pending',? WHERE EXISTS(SELECT 1 FROM private_learning_sessions WHERE owner_id=? AND session_id=? AND state='active' AND json_extract(payload,'$.job.state')='running' AND json_extract(payload,'$.job.attemptId')=? AND json_extract(payload,'$.job.operationId')=? AND json_extract(payload,'$.job.requestHash')=? AND json_extract(payload,'$.source.fingerprint')=?) ON CONFLICT(attempt_id) DO NOTHING",
        )
        .bind(
          start.attemptId,
          start.ownerId,
          start.resource.id,
          payload,
          start.ownerId,
          start.resource.id,
          start.attemptId,
          start.operationId,
          start.payloadHash,
          start.sourceFingerprint,
        )
        .run();
    } catch {
      throw new IntakeError("UNAVAILABLE", 503, true);
    }
    if (!written.success || ![0, 1].includes(written.meta.changes))
      throw new IntakeError("UNAVAILABLE", 503, true);
    const saved = await readRecord(this.db, start.attemptId);
    if (!saved) throw new IntakeError("UNAVAILABLE", 503, true);
    this.sameStart(saved.record, start);
    if (saved.row.state !== "pending")
      throw new IntakeError("MODEL_DISABLED", 503);
  }
  async beforeSend(raw: PlatformBudgetAttemptStart): Promise<void> {
    const start = parse(startSchema, raw);
    const previous = await readRecord(this.db, start.attemptId);
    if (!previous || previous.row.state !== "pending")
      throw new IntakeError("MODEL_DISABLED", 503);
    this.sameStart(previous.record, start);
    let eligible: { session_id: string } | null;
    try {
      eligible = await this.db
        .prepare(
          "SELECT session_id FROM private_learning_sessions WHERE owner_id=? AND session_id=? AND state='active' AND json_extract(payload,'$.job.state')='running' AND json_extract(payload,'$.job.attemptId')=? AND json_extract(payload,'$.job.operationId')=? AND json_extract(payload,'$.job.requestHash')=? AND json_extract(payload,'$.source.fingerprint')=?",
        )
        .bind(
          start.ownerId,
          start.resource.id,
          start.attemptId,
          start.operationId,
          start.payloadHash,
          start.sourceFingerprint,
        )
        .first<{ session_id: string }>();
    } catch {
      throw new IntakeError("UNAVAILABLE", 503, true);
    }
    if (eligible?.session_id !== start.resource.id)
      throw new IntakeError("MODEL_DISABLED", 503);
  }
  async finish(raw: PlatformBudgetAttemptResult): Promise<void> {
    const result = parse(resultSchema, raw);
    const previous = await readRecord(this.db, result.attemptId);
    if (!previous) throw new IntakeError("UNAVAILABLE", 503);
    this.sameStart(previous.record, startOf(result));
    const resultHash = await requestHash(result);
    if (previous.record.result !== undefined) {
      if (previous.record.resultHash !== resultHash)
        throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      return;
    }
    const payload = canonical({ ...previous.record, result, resultHash });
    let written: D1Result;
    try {
      written = await this.db
        .prepare(
          "UPDATE private_learning_model_calls SET state=?,payload=? WHERE attempt_id=? AND owner_id=? AND session_id=? AND state='pending' AND payload=?",
        )
        .bind(
          result.billing === "unknown" ? "unknown" : "complete",
          payload,
          result.attemptId,
          result.ownerId,
          result.resource.id,
          previous.row.payload,
        )
        .run();
    } catch {
      throw new IntakeError("UNAVAILABLE", 503, true);
    }
    if (!written.success || ![0, 1].includes(written.meta.changes))
      throw new IntakeError("UNAVAILABLE", 503, true);
    const saved = await readRecord(this.db, result.attemptId);
    if (!saved || saved.record.resultHash !== resultHash)
      throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
  }
}

export function createSyntheticLearningBudget(
  env: AccountEnv,
  identity: AccessIdentityPort,
): LearningModelBudgetPort {
  assertSyntheticEnvironment(env);
  const store = new D1BudgetStateStore(env.DB);
  const actors = new Map<string, TrustedPrincipal>();
  const guardFor = (resource: z.infer<typeof resourceSchema>) => {
    const { timeZone, ...approvedLimits } = APPROVED_PLATFORM_AI_LIMITS;
    void timeZone;
    // Fixed synthetic accounting units only; neither price proof nor a live
    // transport permission. Monetary policy matches the other synthetic adapter.
    return new FiniteBudgetGuard({
      store,
      policy: {
        ...approvedLimits,
        model: "deepseek-flash",
        intakeIds: [],
        resourceScopes: [resource],
        expiresAt: "2030-01-01T00:00:00.000Z",
        maxCalls: 1000,
        perCallCostMicros: 1_000_000,
        maxInputBytes: 256_000,
        maxOutputTokens: 8192,
      },
    });
  };
  const derive = async (raw: LearningBudgetRequest) => {
    assertSyntheticEnvironment(env);
    const request = parse(budgetRequestSchema, raw);
    const remembered = actors.get(request.attemptId);
    if (remembered && remembered !== raw.actor)
      throw new IntakeError("FORBIDDEN", 403);
    const fresh = parse(actorSchema, await identity.revalidate(raw.actor));
    if (
      canonical(actorAuthority(fresh)) !==
      canonical(actorAuthority(request.actor))
    )
      throw new IntakeError("FORBIDDEN", 403);
    const approval = {
      attemptId: request.attemptId,
      operationId: request.operationId,
      budgetStage:
        request.stage === "acceptance"
          ? ("acceptance" as const)
          : ("standard" as const),
      resource: request.resource,
      ownerId: fresh.accountId,
      payloadHash: request.requestHash,
      sourceFingerprint: request.sourceFingerprint,
      model: "deepseek-flash" as const,
      // A JavaScript UTF-16 character cannot contribute more than four UTF-8
      // bytes. This bound uses no token/price estimate or private source text.
      inputBytes: request.contextCharacters * 4,
      maxOutputTokens: request.maxOutputTokens,
    };
    const binding: Binding = {
      purpose: request.purpose,
      budgetStage: approval.budgetStage,
      contextCharacters: request.contextCharacters,
      inputBytes: approval.inputBytes,
      maxOutputTokens: request.maxOutputTokens,
      grantRevision: fresh.grantRevision,
      actorHash: await requestHash(actorAuthority(fresh)),
      budgetRequestHash: await requestHash(approval),
    };
    return { request, approval, binding };
  };
  const matches = (
    stored: StoredRecord,
    derived: Awaited<ReturnType<typeof derive>>,
  ) => {
    if (
      canonical(stored.binding) !== canonical(derived.binding) ||
      canonical(approvalRequest(stored.start, stored.binding)) !==
        canonical(derived.approval)
    )
      throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
  };
  return {
    async reserve(raw) {
      const derived = await derive(raw);
      const previous = await readRecord(env.DB, derived.request.attemptId);
      if (previous) {
        matches(previous.record, derived);
        if (previous.row.state !== "pending")
          throw new IntakeError("MODEL_DISABLED", 503);
      }
      const guard = guardFor(derived.request.resource);
      const approval = await guard.approveResourceRequest(derived.approval);
      if (!approval) throw new IntakeError("MODEL_DISABLED", 503);
      const start: PlatformBudgetAttemptStart = previous?.record.start ?? {
        ...derived.approval,
        provider: "deepseek",
        startedAt: new Date().toISOString(),
        approvalId: approval.approvalId,
        reservedCostMicros: approval.reservedCostMicros,
      };
      // Approval-only fields belong to the binding and shared financial record,
      // not to the attempt-start shape persisted by the observation ledger.
      const parsedStart = parse(startSchema, {
        attemptId: start.attemptId,
        operationId: start.operationId,
        resource: start.resource,
        ownerId: start.ownerId,
        payloadHash: start.payloadHash,
        sourceFingerprint: start.sourceFingerprint,
        provider: start.provider,
        model: start.model,
        startedAt: start.startedAt,
        approvalId: start.approvalId,
        reservedCostMicros: start.reservedCostMicros,
      });
      const ledger = guard.wrapResourceLedger(
        new D1LearningBudgetLedger(env.DB, derived.binding),
      );
      await ledger.begin(parsedStart);
      actors.set(derived.request.attemptId, raw.actor);
      return { reservationId: derived.request.attemptId };
    },
    async authorizeSend(reservationId, raw) {
      parse(uuid, reservationId);
      const derived = await derive(raw);
      if (derived.request.attemptId !== reservationId)
        throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      const stored = await readRecord(env.DB, reservationId);
      if (!stored || stored.row.state !== "pending")
        throw new IntakeError("MODEL_DISABLED", 503);
      matches(stored.record, derived);
      const guard = guardFor(derived.request.resource);
      const ledger = guard.wrapResourceLedger(
        new D1LearningBudgetLedger(env.DB, derived.binding),
      );
      if (!ledger.beforeSend) throw new IntakeError("MODEL_DISABLED", 503);
      actors.set(reservationId, raw.actor);
      // Shared budget CAS is the only dispatch transition. It is not bypassed
      // by replaying this request or by constructing another bridge instance.
      await ledger.beforeSend(stored.record.start);
    },
    async settle(reservationId, raw) {
      parse(uuid, reservationId);
      const outcome = parse(outcomeSchema, raw);
      const stored = await readRecord(env.DB, reservationId);
      if (!stored) throw new IntakeError("UNAVAILABLE", 503);
      const usage =
        outcome.state === "reported"
          ? {
              provider: "deepseek" as const,
              model: "deepseek-flash" as const,
              promptTokens: outcome.usage.inputTokens,
              completionTokens: outcome.usage.outputTokens,
              totalTokens:
                outcome.usage.inputTokens + outcome.usage.outputTokens,
              cacheHitTokens: null,
              cacheMissTokens: null,
              reasoningTokens: null,
            }
          : null;
      if (
        usage &&
        usage.completionTokens > stored.record.binding.maxOutputTokens
      )
        throw new IntakeError("INVALID_INPUT");
      let result: PlatformBudgetAttemptResult;
      if (stored.record.result) {
        if (
          stored.record.result.billing !== outcome.state ||
          canonical(stored.record.result.usage) !== canonical(usage)
        )
          throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
        result = stored.record.result;
      } else {
        const finishedAt = new Date().toISOString();
        result = parse(resultSchema, {
          ...stored.record.start,
          finishedAt,
          durationMs:
            Date.parse(finishedAt) - Date.parse(stored.record.start.startedAt),
          outcome: outcome.state === "reported" ? "succeeded" : "failed",
          code: outcome.state === "reported" ? null : "UNAVAILABLE",
          billing: outcome.state,
          usage,
          providerRequestId: null,
        });
      }
      const guard = guardFor(stored.record.start.resource);
      await guard
        .wrapResourceLedger(
          new D1LearningBudgetLedger(env.DB, stored.record.binding),
        )
        .finish(result);
    },
  };
}
