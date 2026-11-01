import { z } from "zod";
import { uuid, sha256 } from "../../lib/stage2-contracts";
import { canonical, requestHash } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import type {
  PlatformBudgetLedger,
  PlatformBudgetAttemptStart,
  PlatformBudgetAttemptResult,
} from "../intake/budget";

export type LearningModelIdentityCheck = {
  sql: string;
  bindings: readonly (string | number | null)[];
};
export type ReviewedLearningModelLedgerOptions = {
  database: D1Database;
  // Server-native actor resolver must produce these checks. This callback is
  // mandatory; an owner UUID or this ledger's name is never authorization.
  transactionChecks(
    start: PlatformBudgetAttemptStart,
    signal?: AbortSignal,
  ): Promise<readonly LearningModelIdentityCheck[]>;
};
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positive = count.min(1);
const startSchema = z
  .object({
    attemptId: uuid,
    resource: z
      .object({ kind: z.literal("learning_session"), id: uuid })
      .strict(),
    ownerId: uuid,
    payloadHash: sha256,
    sourceFingerprint: sha256,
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
    fxCnyMicrosPerUsdUpper: positive.optional(),
    startedAt: z.string().datetime({ offset: true }),
    approvalId: z.literal("platform-ai-budget"),
    reservedCostMicros: positive,
    operationId: uuid,
  })
  .strict();
function providerMatches(v: z.infer<typeof startSchema>): boolean {
  return v.provider === "deepseek"
    ? v.model === "deepseek-flash" &&
        v.priceRevision === undefined &&
        v.fxRevision === undefined &&
        v.fxCnyMicrosPerUsdUpper === undefined
    : v.model === "gpt-6-luna" &&
        v.priceRevision !== undefined &&
        (v.fxRevision === undefined) ===
          (v.fxCnyMicrosPerUsdUpper === undefined);
}
const usageSchema = z
  .object({
    provider: z.enum(["deepseek", "openai"]),
    model: z.enum(["deepseek-flash", "gpt-6-luna"]),
    promptTokens: count,
    completionTokens: count.max(8192),
    totalTokens: count,
    cacheHitTokens: count.nullable(),
    cacheMissTokens: count.nullable(),
    cacheWriteTokens: count.nullable().optional(),
    reasoningTokens: count.nullable(),
  })
  .strict()
  .refine(
    (u) =>
      Number.isSafeInteger(u.promptTokens + u.completionTokens) &&
      u.totalTokens === u.promptTokens + u.completionTokens &&
      (u.reasoningTokens === null || u.reasoningTokens <= u.completionTokens) &&
      (u.cacheHitTokens === null || u.cacheHitTokens <= u.promptTokens) &&
      (u.cacheMissTokens === null || u.cacheMissTokens <= u.promptTokens) &&
      (u.cacheWriteTokens == null || u.cacheWriteTokens <= u.promptTokens) &&
      (u.cacheWriteTokens == null ||
        u.cacheHitTokens === null ||
        u.cacheWriteTokens + u.cacheHitTokens <= u.promptTokens) &&
      (u.cacheHitTokens === null ||
        u.cacheMissTokens === null ||
        (Number.isSafeInteger(u.cacheHitTokens + u.cacheMissTokens) &&
          u.cacheHitTokens + u.cacheMissTokens === u.promptTokens)),
  );
const resultSchema = startSchema
  .extend({
    finishedAt: z.string().datetime({ offset: true }),
    durationMs: count,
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
    usage: usageSchema.nullable(),
    providerRequestId: z
      .string()
      .regex(/^[a-z0-9_.:-]{1,120}$/i)
      .nullable(),
    providerHttpStatus: z.number().int().min(100).max(599).optional(),
  })
  .strict()
  .refine(
    (r) =>
      Date.parse(r.finishedAt) >= Date.parse(r.startedAt) &&
      r.durationMs === Date.parse(r.finishedAt) - Date.parse(r.startedAt) &&
      (r.outcome === "succeeded") === (r.code === null) &&
      providerMatches(r) &&
      (!r.usage ||
        (r.usage.provider === r.provider && r.usage.model === r.model)) &&
      (r.billing === "reported") === (r.usage !== null) &&
      (r.billing !== "not_sent" ||
        (r.providerRequestId === null &&
          ["failed", "timeout"].includes(r.outcome))),
  );
const recordSchema = z
  .object({
    // Frozen 0009 constrains the storage envelope to version 1. The complete
    // start/result schemas below still reject unsupported legacy payloads.
    version: z.literal(1),
    start: startSchema,
    result: resultSchema.optional(),
    resultHash: sha256.optional(),
  })
  .strict()
  .refine(
    (r) =>
      (r.result === undefined) === (r.resultHash === undefined) &&
      providerMatches(r.start),
  );
type Stored = z.infer<typeof recordSchema>;
type Row = {
  attempt_id: string;
  owner_id: string;
  session_id: string;
  state: string;
  payload: string;
};
const ledgerDatabases = new WeakMap<object, D1Database>();
// Instance/database binding only. It grants neither actor access nor live/model
// approval; the native checks and independent production assembly remain required.
export function assertLearningModelLedgerDatabase(
  ledger: PlatformBudgetLedger,
  database: D1Database,
): void {
  if (ledgerDatabases.get(ledger) !== database)
    throw new IntakeError("MODEL_DISABLED", 503);
}
const fail = (
  code:
    "MODEL_DISABLED" | "UNAVAILABLE" | "IDEMPOTENCY_CONFLICT" = "UNAVAILABLE",
): never => {
  throw new IntakeError(
    code,
    code === "IDEMPOTENCY_CONFLICT" ? 409 : 503,
    code === "UNAVAILABLE",
  );
};
const checkActive = (signal?: AbortSignal) => {
  if (signal?.aborted) return fail();
};
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  return r.success ? r.data : fail();
}
// Read-only SELECT lexer, not a general SQL sandbox. SQL comes only from a
// reviewed native server check port; values remain parameter bindings.
function selectOnly(sql: string): string {
  if (typeof sql !== "string" || sql.length > 16000)
    return fail("MODEL_DISABLED");
  let cleaned = "",
    quote = "";
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (quote) {
      if (c === quote) {
        if (sql[i + 1] === quote) i++;
        else quote = "";
      }
      continue;
    }
    if (["'", '"', "`"].includes(c)) {
      quote = c;
      cleaned += " ";
      continue;
    }
    if (
      c === ";" ||
      (c === "-" && sql[i + 1] === "-") ||
      (c === "/" && sql[i + 1] === "*")
    )
      return fail("MODEL_DISABLED");
    cleaned += c;
  }
  if (
    quote ||
    !/^\s*SELECT\b/i.test(cleaned) ||
    /\b(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|LOAD_EXTENSION|READFILE|WRITEFILE)\b/i.test(
      cleaned,
    )
  )
    return fail("MODEL_DISABLED");
  return cleaned;
}
const jobWhere =
  "owner_id=? AND session_id=? AND state='active' AND json_extract(payload,'$.job.state')='running' AND json_extract(payload,'$.job.attemptId')=? AND json_extract(payload,'$.job.operationId')=? AND json_extract(payload,'$.job.requestHash')=? AND json_extract(payload,'$.source.fingerprint')=?";
const jobValues = (s: PlatformBudgetAttemptStart) => [
  s.ownerId,
  s.resource.id,
  s.attemptId,
  s.operationId!,
  s.payloadHash,
  s.sourceFingerprint,
];
function sameStart(record: Stored, start: PlatformBudgetAttemptStart) {
  if (canonical(record.start) !== canonical(start))
    return fail("IDEMPOTENCY_CONFLICT");
}
export function createReviewedLearningModelLedger(
  rawOptions: ReviewedLearningModelLedgerOptions,
): PlatformBudgetLedger {
  if (
    !rawOptions?.database ||
    typeof rawOptions.transactionChecks !== "function"
  )
    return fail("MODEL_DISABLED");
  const options = Object.freeze({ ...rawOptions }),
    db = options.database;
  async function read(
    attemptId: string,
    signal?: AbortSignal,
  ): Promise<{ row: Row; record: Stored } | null> {
    checkActive(signal);
    const row = await db
      .prepare(
        "SELECT attempt_id,owner_id,session_id,state,payload FROM private_learning_model_calls WHERE attempt_id=?",
      )
      .bind(attemptId)
      .first<Row>();
    checkActive(signal);
    if (!row) return null;
    if (
      typeof row.payload !== "string" ||
      new TextEncoder().encode(row.payload).length > 32000
    )
      return fail();
    checkActive(signal);
    let value: unknown;
    try {
      value = JSON.parse(row.payload);
    } catch {
      return fail();
    }
    const record = parse(recordSchema, value);
    if (
      record.start.attemptId !== row.attempt_id ||
      row.attempt_id !== attemptId ||
      record.start.ownerId !== row.owner_id ||
      record.start.resource.id !== row.session_id ||
      (row.state === "pending") !== (record.result === undefined) ||
      (record.result &&
        (canonical(startSchema.strip().parse(record.result)) !==
          canonical(record.start) ||
          (await requestHash(record.result)) !== record.resultHash ||
          row.state !==
            (record.result.billing === "unknown" ? "unknown" : "complete")))
    )
      return fail();
    checkActive(signal);
    return { row, record };
  }
  async function checks(
    start: PlatformBudgetAttemptStart,
    signal?: AbortSignal,
  ): Promise<D1PreparedStatement[]> {
    checkActive(signal);
    const list = await options.transactionChecks(
      structuredClone(start),
      signal,
    );
    checkActive(signal);
    if (!Array.isArray(list) || !list.length || list.length > 32)
      return fail("MODEL_DISABLED");
    let ownerCheck = false;
    const statements = list.map((c) => {
      const clean = selectOnly(c.sql);
      if (
        !Array.isArray(c.bindings) ||
        c.bindings.length > 100 ||
        c.bindings.some(
          (v: unknown) =>
            v !== null && typeof v !== "string" && typeof v !== "number",
        ) ||
        c.bindings.some(
          (v: unknown) =>
            typeof v === "number" &&
            (!Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER),
        )
      )
        return fail("MODEL_DISABLED");
      if (c.bindings.includes(start.ownerId) && /\bFROM\b/i.test(clean))
        ownerCheck = true;
      return db
        .prepare(
          `SELECT CASE WHEN (${c.sql})=1 THEN 1 ELSE json('MODEL_LEDGER_IDENTITY_REJECTED') END AS verified`,
        )
        .bind(...c.bindings);
    });
    if (!ownerCheck) return fail("MODEL_DISABLED");
    statements.push(
      db
        .prepare(
          `SELECT CASE WHEN EXISTS(SELECT 1 FROM private_learning_sessions WHERE ${jobWhere}) THEN 1 ELSE json('MODEL_LEDGER_JOB_REJECTED') END AS verified`,
        )
        .bind(...jobValues(start)),
    );
    return statements;
  }
  async function pendingChecks(
    start: PlatformBudgetAttemptStart,
    payload: string,
    signal?: AbortSignal,
  ) {
    const statements = await checks(start, signal);
    checkActive(signal);
    statements.push(
      db
        .prepare(
          "SELECT CASE WHEN EXISTS(SELECT 1 FROM private_learning_model_calls WHERE attempt_id=? AND owner_id=? AND session_id=? AND state='pending' AND payload=?) THEN 1 ELSE json('MODEL_LEDGER_PENDING_REJECTED') END AS verified",
        )
        .bind(start.attemptId, start.ownerId, start.resource.id, payload),
    );
    const results = await db.batch(statements);
    checkActive(signal);
    if (
      results.length !== statements.length ||
      results.some(
        (r) =>
          !r.success ||
          r.results?.length !== 1 ||
          (r.results[0] as { verified?: unknown }).verified !== 1,
      )
    )
      return fail("MODEL_DISABLED");
  }
  const ledger: PlatformBudgetLedger = Object.freeze({
    async begin(raw: PlatformBudgetAttemptStart) {
      const start = parse(startSchema, raw),
        previous = await read(start.attemptId);
      if (!providerMatches(start)) return fail();
      if (previous) {
        sameStart(previous.record, start);
        if (previous.row.state !== "pending") return fail("MODEL_DISABLED");
        await pendingChecks(start, previous.row.payload);
        return;
      }
      const payload = canonical({ version: 1, start });
      const statements = await checks(start);
      statements.push(
        db
          .prepare(
            `INSERT INTO private_learning_model_calls(attempt_id,owner_id,session_id,state,payload) SELECT ?,?,?,'pending',? WHERE EXISTS(SELECT 1 FROM private_learning_sessions WHERE ${jobWhere}) ON CONFLICT(attempt_id) DO NOTHING`,
          )
          .bind(
            start.attemptId,
            start.ownerId,
            start.resource.id,
            payload,
            ...jobValues(start),
          ),
      );
      try {
        const results = await db.batch(statements);
        if (results.some((r) => !r.success)) return fail();
      } catch {
        const saved = await read(start.attemptId);
        if (!saved) return fail();
        sameStart(saved.record, start);
        if (saved.row.state !== "pending") return fail("MODEL_DISABLED");
        await pendingChecks(start, saved.row.payload);
        return;
      }
      const saved = await read(start.attemptId);
      if (!saved) return fail();
      sameStart(saved.record, start);
      if (saved.row.state !== "pending") return fail("MODEL_DISABLED");
    },
    async beforeSend(raw: PlatformBudgetAttemptStart, signal?: AbortSignal) {
      const start = parse(startSchema, raw),
        previous = await read(start.attemptId, signal);
      if (!previous || previous.row.state !== "pending")
        return fail("MODEL_DISABLED");
      sameStart(previous.record, start);
      await pendingChecks(start, previous.row.payload, signal);
    },
    async finish(raw: PlatformBudgetAttemptResult) {
      const result = parse(resultSchema, raw),
        previous = await read(result.attemptId);
      if (!previous) return fail();
      sameStart(previous.record, startSchema.strip().parse(result));
      const resultHash = await requestHash(result);
      if (previous.record.result) {
        if (previous.record.resultHash !== resultHash)
          return fail("IDEMPOTENCY_CONFLICT");
        return;
      }
      const payload = canonical({
        version: 1,
        start: previous.record.start,
        result,
        resultHash,
      });
      try {
        const written = await db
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
        if (!written.success || ![0, 1].includes(written.meta.changes))
          return fail();
      } catch {
        const saved = await read(result.attemptId);
        if (!saved || saved.record.resultHash !== resultHash) return fail();
        return;
      }
      const saved = await read(result.attemptId);
      if (!saved || saved.record.resultHash !== resultHash)
        return fail("IDEMPOTENCY_CONFLICT");
    },
  });
  ledgerDatabases.set(ledger, db);
  return ledger;
}
