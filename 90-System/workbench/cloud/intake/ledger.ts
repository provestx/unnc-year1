import { z } from "zod";
import { IntakeError } from "../../lib/intake/errors";
import { uuid } from "../../lib/stage2-contracts";
import type {
  DraftAttemptLedger,
  DraftAttemptResult,
  DraftAttemptStart,
} from "./deepseek";

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable();
const usage = z
  .object({
    provider: z.enum(["deepseek", "openai", "custom"]),
    model: z.string().max(100).nullable(),
    promptTokens: count,
    completionTokens: count,
    totalTokens: count,
    cacheHitTokens: count,
    cacheMissTokens: count,
    cacheWriteTokens: count.optional(),
    reasoningTokens: count,
  })
  .strict();
const startSchema = z
  .object({
    attemptId: uuid,
    intakeId: uuid,
    provider: z.enum(["deepseek", "openai"]),
    model: z.enum(["deepseek-flash", "gpt-6-luna"]),
    priceRevision: z
      .string()
      .regex(/^[a-z0-9_.:-]{1,120}$/i)
      .optional(),
    fxRevision: z
      .string()
      .regex(/^[a-z0-9_.:-]{1,120}$/i)
      .optional(),
    fxCnyMicrosPerUsdUpper: z.number().int().positive().safe().optional(),
    startedAt: z.string().datetime({ offset: true }),
    approvalId: z.string().regex(/^[a-z0-9_.:-]{1,120}$/i),
    reservedCostMicros: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    operationId: uuid.optional(),
  })
  .strict();
const providerMatches = (v: z.infer<typeof startSchema>) =>
  v.provider === "deepseek"
    ? v.model === "deepseek-flash" &&
      v.priceRevision === undefined &&
      v.fxRevision === undefined &&
      v.fxCnyMicrosPerUsdUpper === undefined
    : v.model === "gpt-6-luna" &&
      v.priceRevision !== undefined &&
      (v.fxRevision === undefined) === (v.fxCnyMicrosPerUsdUpper === undefined);
export function validateDraftAttemptStart(
  raw: DraftAttemptStart,
): DraftAttemptStart {
  const parsed = startSchema.safeParse(raw);
  if (!parsed.success || !providerMatches(parsed.data))
    throw new IntakeError("UNAVAILABLE", 503);
  return parsed.data;
}
const resultSchema = startSchema
  .extend({
    finishedAt: z.string().datetime({ offset: true }),
    durationMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    outcome: z.enum(["succeeded", "invalid_response", "failed", "timeout"]),
    code: z
      .enum([
        "AUTH_REQUIRED",
        "FORBIDDEN",
        "NOT_FOUND",
        "INVALID_INPUT",
        "REVISION_CONFLICT",
        "IDEMPOTENCY_CONFLICT",
        "UPLOAD_REQUIRED",
        "UNSAFE_OUTPUT",
        "MODEL_DISABLED",
        "RECLAIMED",
        "UNAVAILABLE",
      ])
      .nullable(),
    billing: z.enum(["reported", "unknown", "not_sent"]),
    usage: usage.nullable(),
    providerRequestId: z
      .string()
      .regex(/^[a-z0-9_.:-]{1,120}$/i)
      .nullable(),
    providerHttpStatus: z.number().int().min(100).max(599).optional(),
  })
  .strict();

// ApprovalGuard is a separate, mandatory, finite reservation port. This ledger
// records observations and unknown billing; it does not invent prices or grant
// approval. The new table is an integration proposal, never auto-created here.
const ledgerDatabases = new WeakMap<object, D1Database>();
export function assertDraftLedgerDatabase(
  ledger: DraftAttemptLedger,
  database: D1Database,
): void {
  if (ledgerDatabases.get(ledger) !== database)
    throw new IntakeError("MODEL_DISABLED", 503);
}
export class D1DraftAttemptLedger implements DraftAttemptLedger {
  constructor(private readonly db: D1Database) {
    ledgerDatabases.set(this, db);
  }
  async begin(raw: DraftAttemptStart): Promise<void> {
    const parsed = startSchema.safeParse(raw);
    if (!parsed.success || !providerMatches(parsed.data))
      throw new IntakeError("UNAVAILABLE", 503);
    const input = parsed.data;
    try {
      const r = await this.db
        .prepare(
          "INSERT INTO material_model_calls(attempt_id,intake_id,state,payload) SELECT ?,?,'pending',? WHERE EXISTS(SELECT 1 FROM material_intakes WHERE intake_id=? AND json_extract(payload,'$.workDeadline')>? AND ((state='awaiting_confirmation' AND (? IS NULL OR json_extract(payload,'$.status.modelJob.operationId')=?)) OR (state='committed' AND json_extract(payload,'$.status.modelJob.state')='running' AND json_extract(payload,'$.status.modelJob.intent')='recall_questions' AND ? IS NOT NULL AND json_extract(payload,'$.status.modelJob.operationId')=?) OR (state IN ('awaiting_confirmation','committed') AND json_extract(payload,'$.status.modelJob.state')='running' AND json_extract(payload,'$.status.modelJob.operationId')=json_extract(payload,'$.textBatches.parentOperationId') AND json_extract(payload,'$.status.modelJob.revision')=json_extract(payload,'$.status.revision') AND json_extract(payload,'$.status.modelJob.attempt')=json_extract(payload,'$.status.attempt') AND EXISTS(SELECT 1 FROM json_each(payload,'$.textBatches.batches') b WHERE json_extract(b.value,'$.operationId')=? AND json_extract(b.value,'$.state')='pending' AND NOT EXISTS(SELECT 1 FROM json_each(payload,'$.textBatches.batches') earlier WHERE CAST(earlier.key AS INTEGER)<CAST(b.key AS INTEGER) AND json_extract(earlier.value,'$.state')!='complete'))) OR (state='awaiting_confirmation' AND json_extract(payload,'$.status.modelJob.state')='running' AND json_extract(payload,'$.status.modelJob.operationId')=json_extract(payload,'$.visualBatches.parentOperationId') AND json_extract(payload,'$.status.modelJob.revision')=json_extract(payload,'$.status.revision') AND json_extract(payload,'$.status.modelJob.attempt')=json_extract(payload,'$.status.attempt') AND EXISTS(SELECT 1 FROM json_each(payload,'$.visualBatches.batches') b WHERE json_extract(b.value,'$.operationId')=? AND json_extract(b.value,'$.state')='pending' AND NOT EXISTS(SELECT 1 FROM json_each(payload,'$.visualBatches.batches') earlier WHERE CAST(earlier.key AS INTEGER)<CAST(b.key AS INTEGER) AND json_extract(earlier.value,'$.state')!='complete')))))",
        )
        .bind(
          input.attemptId,
          input.intakeId,
          JSON.stringify(input),
          input.intakeId,
          new Date().toISOString(),
          input.operationId ?? null,
          input.operationId ?? null,
          input.operationId ?? null,
          input.operationId ?? null,
          input.operationId ?? null,
          input.operationId ?? null,
        )
        .run();
      if (!r.success || r.meta.changes !== 1)
        throw new IntakeError("UNAVAILABLE", 503);
    } catch {
      throw new IntakeError("UNAVAILABLE", 503, true);
    }
  }
  async finish(raw: DraftAttemptResult): Promise<void> {
    const parsed = resultSchema.safeParse(raw);
    if (
      !parsed.success ||
      !providerMatches(parsed.data) ||
      (parsed.data.provider === "openai" &&
        parsed.data.usage &&
        (parsed.data.usage.provider !== parsed.data.provider ||
          parsed.data.usage.model !== parsed.data.model))
    )
      throw new IntakeError("UNAVAILABLE", 503);
    const input = parsed.data;
    try {
      const previous = await this.db
        .prepare(
          "SELECT payload,state FROM material_model_calls WHERE attempt_id=? AND intake_id=?",
        )
        .bind(input.attemptId, input.intakeId)
        .first<{ payload: string; state: string }>();
      if (!previous) throw new IntakeError("UNAVAILABLE", 503);
      const p = JSON.parse(previous.payload) as DraftAttemptStart;
      if (
        p.provider !== input.provider ||
        p.model !== input.model ||
        p.priceRevision !== input.priceRevision ||
        p.fxRevision !== input.fxRevision ||
        p.fxCnyMicrosPerUsdUpper !== input.fxCnyMicrosPerUsdUpper ||
        p.startedAt !== input.startedAt ||
        p.approvalId !== input.approvalId ||
        p.reservedCostMicros !== input.reservedCostMicros ||
        p.operationId !== input.operationId ||
        Date.parse(input.finishedAt) < Date.parse(input.startedAt)
      )
        throw new IntakeError("UNAVAILABLE", 503);
      if (previous.state === "complete") {
        if (previous.payload !== JSON.stringify(input))
          throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
        return;
      }
      const r = await this.db
        .prepare(
          "UPDATE material_model_calls SET state='complete',payload=? WHERE attempt_id=? AND intake_id=? AND state IN ('pending','unknown') AND payload=?",
        )
        .bind(
          JSON.stringify(input),
          input.attemptId,
          input.intakeId,
          previous.payload,
        )
        .run();
      if (!r.success || r.meta.changes !== 1)
        throw new IntakeError("UNAVAILABLE", 503);
    } catch (error) {
      if (error instanceof IntakeError) throw error;
      throw new IntakeError("UNAVAILABLE", 503, true);
    }
  }
  // Worker loss/cancellation does not mean zero usage or a free retry. Keep the
  // original reservation metadata; a late verified provider result may settle it.
  async recoverPending(
    dryRun = true,
    now = new Date().toISOString(),
  ): Promise<readonly string[]> {
    const result = await this.db
      .prepare(
        "SELECT c.attempt_id,c.intake_id,c.payload FROM material_model_calls c JOIN material_intakes i ON i.intake_id=c.intake_id WHERE c.state='pending' AND (i.state IN ('cancelled','reclaim_pending','reclaimed','failed') OR json_extract(i.payload,'$.workDeadline') IS NULL OR json_extract(i.payload,'$.workDeadline')<=?) LIMIT 100",
      )
      .bind(now)
      .all<{ attempt_id: string; intake_id: string; payload: string }>();
    if (!result.success) throw new IntakeError("UNAVAILABLE", 503, true);
    const affected: string[] = [];
    for (const row of result.results) {
      const parsed = startSchema.safeParse(JSON.parse(row.payload));
      if (
        !parsed.success ||
        !providerMatches(parsed.data) ||
        parsed.data.attemptId !== row.attempt_id ||
        parsed.data.intakeId !== row.intake_id
      )
        throw new IntakeError("UNAVAILABLE", 503);
      if (!dryRun)
        await this.db
          .prepare(
            "UPDATE material_model_calls SET state='unknown' WHERE attempt_id=? AND state='pending' AND payload=?",
          )
          .bind(row.attempt_id, row.payload)
          .run();
      affected.push(row.attempt_id);
    }
    return affected;
  }
}
