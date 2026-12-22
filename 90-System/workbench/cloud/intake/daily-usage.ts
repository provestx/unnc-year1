import { z } from "zod";
import type { PracticeRemaining } from "../../lib/learning/client";
import { uuid, sha256 } from "../../lib/stage2-contracts";
import { requestHash } from "../../lib/intake/primitives";
import { chinaDate } from "../../lib/beijing-time.mjs";
import {
  DISPATCH_FENCE_ID,
  DISPATCH_FENCE_PAYLOAD,
  DISPATCH_PERMIT_PREFIX,
} from "./dispatch-cutover";
import {
  parseBudgetRequest,
  parsePlatformBudgetState,
  encodeBudgetBinding,
  type FiniteBudgetPolicy,
} from "./budget";
import {
  TEMPORARY_QUOTA_SQL,
  TEMPORARY_QUOTA_UNTIL,
  temporaryQuotaActive,
  temporaryQuotaReservation,
} from "./quota-window";

const principal = z.union([
  z.enum(["legacy:admin", "legacy:preview"]),
  z.string().regex(/^native:[a-f0-9-]{36}$/),
]);
const fields = z
  .object({
    principalKey: principal,
    attemptId: uuid,
    requestHash: sha256,
    purpose: z.enum(["practice", "upload"]),
    questions: z.number().int().min(0).max(1000),
    reservedCostMicros: z.number().int().min(0).max(100_000_000),
    budgetBinding: z.string().min(1).max(4096).optional(),
  })
  .strict();
const input = fields.refine((r) => {
  if (r.purpose !== "practice" && r.questions !== 0) return false;
  if (r.reservedCostMicros !== 0) return true;
  try {
    return JSON.parse(r.budgetBinding ?? "").accounting === "external";
  } catch {
    return false;
  }
});
export type DailyUsageRequest = z.infer<typeof input>;
export type DailyUsageRemaining = PracticeRemaining;
type State = "reserved" | "sent" | "settled" | "unknown" | "not_sent";
type CommandReceipt = {
  attemptId: string;
  day: string;
  state: State;
  replayed: boolean;
};
export type DailyUsageReceipt = CommandReceipt & {
  remaining: DailyUsageRemaining;
};
export class DailyUsageError extends Error {
  constructor(
    public readonly code:
      | "USAGE_LIMIT"
      | "IDEMPOTENCY_CONFLICT"
      | "ATTEMPT_REPLAY"
      | "DAY_CHANGED"
      | "UNAVAILABLE"
      | "INVALID_INPUT",
    public readonly status: number,
    public readonly remaining?: DailyUsageRemaining,
  ) {
    super(code);
  }
}
type Row = Omit<DailyUsageRequest, "requestHash" | "budgetBinding"> & {
  day: string;
  request_hash: string;
  charged_cost_micros: number | null;
  state: State;
  budget_binding: string | null;
  reserved_at: string | null;
  sent_at: string | null;
  settled_at: string | null;
  result_hash: string | null;
};
const held =
  "CASE WHEN state IN ('reserved','sent','unknown') THEN reserved_cost_micros ELSE 0 END";
const spent = "CASE WHEN state='settled' THEN charged_cost_micros ELSE 0 END";
// Old records have no currency tag and always retain their original CNY value.
const cnyBucket =
  "COALESCE(json_extract(budget_binding,'$.request.budgetCurrency'),'CNY')='CNY'";
const usdBucket =
  "json_extract(budget_binding,'$.request.budgetCurrency')='USD'";
const activeQuestions =
  "CASE WHEN state IN ('reserved','sent','unknown','settled') THEN questions ELSE 0 END";
const marker = "__legacy_budget_import__";
const checkActive = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new DailyUsageError("UNAVAILABLE", 503);
};

// Only trusted server callers supply identity, quote and question count.
export class D1DailyUsage {
  private bootPromise?: Promise<void>;
  private readonly sendPeriods = new Map<
    string,
    {
      day: string;
      sentAt: string;
      temporary: boolean;
      phase: "pending" | "started" | "cancelled";
    }
  >();
  constructor(
    readonly database: D1Database,
    private readonly options: {
      now?: () => Date;
      settledUsdLimits?: boolean;
      disableMonetaryLimits?: boolean;
    } = {},
  ) {}
  private day() {
    return chinaDate(this.options.now?.() ?? new Date());
  }
  private temporaryActive() {
    return temporaryQuotaActive(this.options.now?.() ?? new Date());
  }
  private checkTemporaryPeriod(reservedAt: string | null) {
    if (temporaryQuotaReservation(reservedAt) && !this.temporaryActive())
      throw new DailyUsageError("USAGE_LIMIT", 429);
  }
  private statement(sql: string, ...values: unknown[]) {
    return this.database.prepare(sql).bind(...values);
  }
  private async run(statements: D1PreparedStatement[]) {
    const result = await this.database.batch(statements);
    if (result.some((r) => !r.success))
      throw new DailyUsageError("UNAVAILABLE", 503);
    return result;
  }
  private async row(id: string) {
    return this.statement(
      "SELECT *,attempt_id AS attemptId,principal_key AS principalKey,reserved_cost_micros AS reservedCostMicros FROM ai_daily_usage WHERE attempt_id=?",
      id,
    ).first<Row>();
  }
  async settlementRequest(
    attemptId: string,
    requestHash: string,
    signal?: AbortSignal,
  ) {
    await this.boot(signal);
    const row = await this.row(attemptId);
    checkActive(signal);
    if (!row) throw new DailyUsageError("UNAVAILABLE", 503);
    return this.restoredRequest(row, requestHash, signal);
  }
  private async restoredRequest(
    row: Row,
    digest: string,
    signal?: AbortSignal,
  ) {
    const request = fields.strip().parse({
      ...row,
      requestHash: digest,
      ...(row.budget_binding ? { budgetBinding: row.budget_binding } : {}),
    });
    if (
      !input.safeParse(request).success ||
      row.request_hash !== (await requestHash(request))
    )
      throw new DailyUsageError("IDEMPOTENCY_CONFLICT", 409);
    checkActive(signal);
    return request;
  }
  async budgetAttempt(attemptId: string, signal?: AbortSignal) {
    await this.boot(signal);
    checkActive(signal);
    const row = await this.row(attemptId);
    checkActive(signal);
    if (!row?.budget_binding || !row.reserved_at)
      throw new DailyUsageError("UNAVAILABLE", 503);
    let original;
    try {
      original = parseBudgetRequest(JSON.parse(row.budget_binding).request);
    } catch {
      throw new DailyUsageError("UNAVAILABLE", 503);
    }
    await this.restoredRequest(row, await requestHash(original), signal);
    return row;
  }
  async preserveBudgetBinding(
    request: DailyUsageRequest,
    signal?: AbortSignal,
  ) {
    await this.boot(signal);
    checkActive(signal);
    const row = await this.row(request.attemptId);
    checkActive(signal);
    if (!row?.budget_binding) return request;
    // Old request hashes include their original policyHash. Keep those bytes
    // for idempotency; the hash no longer decides whether runtime may spend.
    try {
      const original = parseBudgetRequest(
        JSON.parse(row.budget_binding).request,
      );
      if ((await requestHash(original)) !== request.requestHash)
        throw new Error("different request");
    } catch {
      throw new DailyUsageError("IDEMPOTENCY_CONFLICT", 409);
    }
    checkActive(signal);
    return {
      ...request,
      reservedCostMicros: row.reservedCostMicros,
      budgetBinding: row.budget_binding,
    };
  }
  private async boot(signal?: AbortSignal) {
    checkActive(signal);
    this.bootPromise ??= this.importLegacy(signal).catch((error) => {
      this.bootPromise = undefined;
      throw error;
    });
    await this.bootPromise;
    checkActive(signal);
  }
  private async importLegacy(signal?: AbortSignal) {
    checkActive(signal);
    const imported = await this.row(marker);
    checkActive(signal);
    if (imported) return;
    const old = await this.statement(
      "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'",
    ).first<{ payload: string }>();
    checkActive(signal);
    if (!old) throw new DailyUsageError("UNAVAILABLE", 503);
    const state = await parsePlatformBudgetState(old.payload);
    checkActive(signal);
    const statements = await Promise.all(
      state.reservations.map(async (r) => {
        const request = fields.strip().parse({
          ...r,
          principalKey: r.ownerId ? `native:${r.ownerId}` : "legacy:admin",
          purpose: r.resource ? "practice" : "upload",
          questions: r.resource ? 100 : 0,
          budgetBinding: encodeBudgetBinding(r, state.policyHash),
        });
        return this.statement(
          "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state,budget_binding,reserved_at,sent_at,settled_at,result_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(attempt_id) DO NOTHING",
          request.attemptId,
          chinaDate(new Date(r.dispatchedAt ?? r.reservedAt)),
          request.principalKey,
          request.purpose,
          await requestHash(request),
          request.questions,
          request.reservedCostMicros,
          r.state === "consumed"
            ? (r.chargedCostMicros ?? r.reservedCostMicros)
            : null,
          r.state === "consumed"
            ? "settled"
            : r.state === "not_sent"
              ? "not_sent"
              : "unknown",
          request.budgetBinding,
          r.reservedAt,
          r.dispatchedAt,
          r.settledAt,
          r.resultHash,
        );
      }),
    );
    checkActive(signal);
    statements.push(
      this.statement(
        "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,'1970-01-01','legacy:admin','upload',?,0,0,NULL,'imported') ON CONFLICT(attempt_id) DO NOTHING",
        marker,
        await requestHash(old.payload),
      ),
      this.statement(
        "SELECT CASE WHEN EXISTS(SELECT 1 FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget' AND payload=?) THEN 1 ELSE json('USAGE_IMPORT_CONFLICT') END AS verified",
        old.payload,
      ),
    );
    checkActive(signal);
    await this.run(statements);
    checkActive(signal);
  }
  async remaining(
    principalKey: string,
    signal?: AbortSignal,
  ): Promise<DailyUsageRemaining> {
    if (!principal.safeParse(principalKey).success)
      throw new DailyUsageError("INVALID_INPUT", 400);
    await this.boot(signal);
    checkActive(signal);
    const day = this.day();
    const month = day.slice(0, 7);
    if (this.options.disableMonetaryLimits) {
      const result = await this.statement(
        `SELECT COALESCE(SUM(${activeQuestions}),0) q FROM ai_daily_usage WHERE principal_key=? AND day=?`,
        principalKey,
        day,
      ).first<{ q: number }>();
      checkActive(signal);
      if (!result || !Number.isSafeInteger(result.q) || result.q < 0)
        throw new DailyUsageError("UNAVAILABLE", 503);
      // Required numeric placeholders for strict pre-existing clients.
      return {
        day,
        month,
        questions: Math.max(0, 100 - result.q),
        practiceCostMicros: 0,
        dailyCostMicros: 0,
        totalCostMicros: 0,
        ...(this.temporaryActive()
          ? { temporaryUnlimitedUntil: TEMPORARY_QUOTA_UNTIL }
          : {}),
      };
    }
    const totals = await this.statement(
      // All four totals concern this Beijing month. Keep the exact CASE
      // predicates, but use the existing day index to exclude older history.
      `SELECT COALESCE(SUM(CASE WHEN principal_key=? AND day=? THEN ${activeQuestions} ELSE 0 END),0) q,COALESCE(SUM(CASE WHEN purpose='practice' AND day=? AND ${cnyBucket} THEN ${held}+${spent} ELSE 0 END),0) p,COALESCE(SUM(CASE WHEN day=? AND ${cnyBucket} THEN ${held}+${spent} ELSE 0 END),0) d,COALESCE(SUM(CASE WHEN substr(day,1,7)=? AND ${cnyBucket} THEN ${held}+${spent} ELSE 0 END),0) t FROM ai_daily_usage WHERE day>=? AND day<date(?,'+1 month')`,
      principalKey,
      day,
      day,
      day,
      month,
      month,
      month + "-01",
    ).first<{ q: number; p: number; d: number; t: number }>();
    checkActive(signal);
    if (
      !totals ||
      Object.values(totals).some((n) => !Number.isSafeInteger(n) || n < 0)
    )
      throw new DailyUsageError("UNAVAILABLE", 503);
    return {
      day,
      month,
      questions: Math.max(0, 100 - totals.q),
      practiceCostMicros: Math.max(
        0,
        Math.min(
          7_000_000 - totals.p,
          10_000_000 - totals.d,
          100_000_000 - totals.t - 3_000_000,
        ),
      ),
      dailyCostMicros: Math.max(0, 10_000_000 - totals.d),
      monthlyCostMicros: Math.max(0, 100_000_000 - totals.t),
      // Kept for older clients; this value now means the current natural month.
      totalCostMicros: Math.max(0, 100_000_000 - totals.t),
      ...(this.temporaryActive()
        ? { temporaryUnlimitedUntil: TEMPORARY_QUOTA_UNTIL }
        : {}),
    };
  }
  private async match(request: DailyUsageRequest, signal?: AbortSignal) {
    checkActive(signal);
    if (!input.safeParse(request).success)
      throw new DailyUsageError("INVALID_INPUT", 400);
    await this.boot(signal);
    checkActive(signal);
    const row = await this.row(request.attemptId);
    checkActive(signal);
    if (row && row.request_hash !== (await requestHash(request)))
      throw new DailyUsageError("IDEMPOTENCY_CONFLICT", 409);
    checkActive(signal);
    return row;
  }
  private async receipt(
    row: Row,
    replayed: boolean,
    signal?: AbortSignal,
  ): Promise<DailyUsageReceipt>;
  private async receipt(
    row: Row,
    replayed: boolean,
    signal: AbortSignal | undefined,
    includeRemaining: boolean,
  ): Promise<CommandReceipt | DailyUsageReceipt>;
  private async receipt(
    row: Row,
    replayed: boolean,
    signal?: AbortSignal,
    includeRemaining = true,
  ): Promise<CommandReceipt | DailyUsageReceipt> {
    return {
      attemptId: row.attemptId,
      day: row.day,
      state: row.state,
      replayed,
      ...(includeRemaining
        ? { remaining: await this.remaining(row.principalKey, signal) }
        : {}),
    };
  }
  // Deterministic practice consumes question allowance, with no money hold or
  // provider-send marker. Ordinary reserve/settle and unknown holds stay intact.
  async deterministicPractice(
    raw: Pick<
      DailyUsageRequest,
      "principalKey" | "attemptId" | "requestHash" | "questions"
    >,
    resultHash: string,
  ) {
    const parsed = fields
      .extend({
        purpose: z.literal("practice"),
        reservedCostMicros: z.literal(0),
        questions: z.number().int().min(1).max(100),
        budgetBinding: z.never().optional(),
      })
      .safeParse({ ...raw, purpose: "practice", reservedCostMicros: 0 });
    if (!parsed.success || !sha256.safeParse(resultHash).success)
      throw new DailyUsageError("INVALID_INPUT", 400);
    const request = parsed.data;
    await this.boot();
    const hash = await requestHash(request);
    const existing = async () => {
      const row = await this.row(request.attemptId);
      if (!row) return null;
      if (row.request_hash !== hash)
        throw new DailyUsageError("IDEMPOTENCY_CONFLICT", 409);
      if (
        row.state !== "settled" ||
        row.reservedCostMicros !== 0 ||
        row.charged_cost_micros !== 0 ||
        row.sent_at !== null ||
        row.result_hash !== resultHash
      )
        throw new DailyUsageError("ATTEMPT_REPLAY", 409);
      return row;
    };
    const previous = await existing();
    if (previous) return this.receipt(previous, true);
    const day = this.day(),
      stamp = (this.options.now?.() ?? new Date()).toISOString();
    const admission = `((SELECT COALESCE(SUM(${activeQuestions}),0) FROM ai_daily_usage WHERE principal_key=? AND day=?)+?<=100 OR (?=1 AND ${TEMPORARY_QUOTA_SQL}))`;
    let inserted = false;
    try {
      const result = await this.run([
        this.statement(
          `INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state,reserved_at,settled_at,result_hash)
          SELECT ?,?,?,'practice',?,?,0,0,'settled',?,?,? WHERE ${admission}
          ON CONFLICT(attempt_id) DO NOTHING`,
          request.attemptId,
          day,
          request.principalKey,
          hash,
          request.questions,
          stamp,
          stamp,
          resultHash,
          request.principalKey,
          day,
          request.questions,
          Number(this.temporaryActive()),
        ),
        this.statement(
          "SELECT CASE WHEN EXISTS(SELECT 1 FROM ai_daily_usage WHERE attempt_id=? AND request_hash=? AND state='settled' AND reserved_cost_micros=0 AND charged_cost_micros=0 AND sent_at IS NULL AND result_hash=?) THEN 1 ELSE json('USAGE_LIMIT') END AS verified",
          request.attemptId,
          hash,
          resultHash,
        ),
      ]);
      if (!Number.isInteger(result[0].meta.changes))
        throw new DailyUsageError("UNAVAILABLE", 503);
      inserted = result[0].meta.changes === 1;
    } catch {
      const winner = await existing();
      if (winner) return this.receipt(winner, true);
      const remaining = await this.remaining(request.principalKey);
      if (remaining.questions < request.questions)
        throw new DailyUsageError("USAGE_LIMIT", 429, remaining);
      throw new DailyUsageError("UNAVAILABLE", 503, remaining);
    }
    return this.receipt((await existing())!, !inserted);
  }
  async reserve(
    request: DailyUsageRequest,
    policy?: FiniteBudgetPolicy,
  ): Promise<DailyUsageReceipt>;
  async reserve(
    request: DailyUsageRequest,
    policy: FiniteBudgetPolicy | undefined,
    includeRemaining: false,
  ): Promise<CommandReceipt>;
  async reserve(
    request: DailyUsageRequest,
    policy?: FiniteBudgetPolicy,
    includeRemaining = true,
  ) {
    const previous = await this.match(request);
    if (previous && previous.state !== "not_sent")
      return this.receipt(previous, true, undefined, includeRemaining);
    const day = this.day(),
      hash = await requestHash(request);
    let isUsd = false;
    if (request.budgetBinding) {
      const binding = parseBudgetRequest(
        JSON.parse(request.budgetBinding).request,
      );
      isUsd = binding.budgetCurrency === "USD";
      if (
        isUsd &&
        (binding.model !== "gpt-6-luna" ||
          (binding.quoteCostMicros ?? 0) !== request.reservedCostMicros)
      )
        throw new DailyUsageError("INVALID_INPUT", 400);
    }
    // Runtime USD admission uses recorded settled charges, without reserving
    // this request's quote. Unsettled attempts remain in the ledger for replay
    // protection, but are not claimed to be settled provider charges.
    const settledUsd = isUsd && this.options.settledUsdLimits;
    // The production model adapter opts out of site monetary ceilings,
    // including acceptance-stage CNY SUM. Keep per-account question
    // admission, optional call-count, exact attempt records and unknown
    // outcomes unchanged.
    const noMoneyAdmission = `((?=0 OR (SELECT COALESCE(SUM(${activeQuestions}),0) FROM ai_daily_usage WHERE principal_key=? AND day=?)+?<=100 OR (?=1 AND ${TEMPORARY_QUOTA_SQL})) AND (? IS NULL OR (SELECT COUNT(*) FROM ai_daily_usage WHERE budget_binding IS NOT NULL AND state NOT IN ('prepared','imported'))<?))`;
    const admission = this.options.disableMonetaryLimits
      ? noMoneyAdmission
      : settledUsd
        ? `((?=0 OR (SELECT COALESCE(SUM(${activeQuestions}),0) FROM ai_daily_usage WHERE principal_key=? AND day=?)+?<=100) AND (SELECT COALESCE(SUM(${spent}),0) FROM ai_daily_usage WHERE ${usdBucket} AND substr(day,1,7)=?)<100000000 AND (SELECT COALESCE(SUM(${spent}),0) FROM ai_daily_usage WHERE ${usdBucket} AND day=?)<5000000 OR (?=1 AND ${TEMPORARY_QUOTA_SQL}))`
        : isUsd
          ? `((?=0 OR (SELECT COALESCE(SUM(${activeQuestions}),0) FROM ai_daily_usage WHERE principal_key=? AND day=?)+?<=100) AND (SELECT COALESCE(SUM(${held}+${spent}),0) FROM ai_daily_usage WHERE ${usdBucket} AND (substr(day,1,7)=? OR state IN ('reserved','sent','unknown')))+?<=100000000 AND (SELECT COALESCE(SUM(${held}+${spent}),0) FROM ai_daily_usage WHERE ${usdBucket} AND (day=? OR state IN ('reserved','sent','unknown')))+?<=5000000 OR (?=1 AND ${TEMPORARY_QUOTA_SQL}))`
          : `((?=0 OR (SELECT COALESCE(SUM(${activeQuestions}),0) FROM ai_daily_usage WHERE principal_key=? AND day=?) + ? <=100) AND (SELECT COALESCE(SUM(${held}+${spent}),0) FROM ai_daily_usage WHERE ${cnyBucket} AND substr(day,1,7)=?)+?<=? AND (SELECT COALESCE(SUM(${held}+${spent}),0) FROM ai_daily_usage WHERE ${cnyBucket} AND day=?)+?<=? AND (?='upload' OR ((SELECT COALESCE(SUM(${held}+${spent}),0) FROM ai_daily_usage WHERE ${cnyBucket} AND purpose='practice' AND day=?)+?<=7000000 AND 100000000-(SELECT COALESCE(SUM(${held}+${spent}),0) FROM ai_daily_usage WHERE ${cnyBucket} AND substr(day,1,7)=?)>=3000000+?)) OR (?=1 AND ${TEMPORARY_QUOTA_SQL})) AND (? IS NULL OR (SELECT COUNT(*) FROM ai_daily_usage WHERE budget_binding IS NOT NULL AND state NOT IN ('prepared','imported'))<?) AND (? IS NULL OR ?<>'acceptance' OR (SELECT COALESCE(SUM(${held}+${spent}),0) FROM ai_daily_usage WHERE ${cnyBucket} AND json_extract(budget_binding,'$.request.budgetStage')='acceptance')+?<=?)`;
    const values = this.options.disableMonetaryLimits
      ? [
          request.questions,
          request.principalKey,
          day,
          request.questions,
          Number(this.temporaryActive()),
          (isUsd ? undefined : policy?.maxCalls) ?? null,
          (isUsd ? undefined : policy?.maxCalls) ?? null,
        ]
      : settledUsd
        ? [
            request.questions,
            request.principalKey,
            day,
            request.questions,
            day.slice(0, 7),
            day,
            Number(this.temporaryActive()),
          ]
        : isUsd
          ? [
              request.questions,
              request.principalKey,
              day,
              request.questions,
              day.slice(0, 7),
              request.reservedCostMicros,
              day,
              request.reservedCostMicros,
              Number(this.temporaryActive()),
            ]
          : [
              request.questions,
              request.principalKey,
              day,
              request.questions,
              day.slice(0, 7),
              request.reservedCostMicros,
              Math.min(100_000_000, policy?.maxTotalCostMicros ?? 100_000_000),
              day,
              request.reservedCostMicros,
              Math.min(10_000_000, policy?.maxDailyCostMicros ?? 10_000_000),
              request.purpose,
              day,
              request.reservedCostMicros,
              day.slice(0, 7),
              request.reservedCostMicros,
              Number(this.temporaryActive()),
              policy?.maxCalls ?? null,
              policy?.maxCalls ?? null,
              policy?.maxAcceptanceCostMicros ?? null,
              request.budgetBinding
                ? parseBudgetRequest(JSON.parse(request.budgetBinding).request)
                    .budgetStage
                : "standard",
              request.reservedCostMicros,
              policy?.maxAcceptanceCostMicros ?? null,
            ];
    const update = this.statement(
      `UPDATE ai_daily_usage SET state='reserved',day=?,reserved_at=?,sent_at=NULL,settled_at=NULL,result_hash=NULL,charged_cost_micros=NULL WHERE attempt_id=? AND state IN ('prepared','not_sent') AND sent_at IS NULL AND request_hash=? AND ${admission}`,
      day,
      (this.options.now?.() ?? new Date()).toISOString(),
      request.attemptId,
      hash,
      ...values,
    );
    const permitId = `${DISPATCH_PERMIT_PREFIX}${request.attemptId}`;
    const permitPayload = JSON.stringify({
      version: 1,
      attemptId: request.attemptId,
      principalKey: request.principalKey,
      requestHash: hash,
    });
    const statements = [
      // Permit and first reservation share the same D1 transaction. Without a
      // cutover marker this is a no-op, preserving existing deployments.
      this.statement(
        `INSERT INTO workbench_snapshot(id,payload) SELECT ?,? WHERE
        EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?) AND
        NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?)`,
        permitId,
        permitPayload,
        DISPATCH_FENCE_ID,
        DISPATCH_FENCE_PAYLOAD,
        permitId,
      ),
      this.statement(
        `SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?) OR
        (EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?) AND
         EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?)) THEN 1
        ELSE json('DISPATCH_FENCE_CONFLICT') END AS verified`,
        DISPATCH_FENCE_ID,
        DISPATCH_FENCE_ID,
        DISPATCH_FENCE_PAYLOAD,
        permitId,
        permitPayload,
      ),
      this.statement(
        "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,budget_binding,reserved_at,state) VALUES(?,?,?,?,?,?,?,?,?,'prepared') ON CONFLICT(attempt_id) DO NOTHING",
        request.attemptId,
        day,
        request.principalKey,
        request.purpose,
        hash,
        request.questions,
        request.reservedCostMicros,
        request.budgetBinding ?? null,
        (this.options.now?.() ?? new Date()).toISOString(),
      ),
      update,
      this.statement(
        "SELECT CASE WHEN EXISTS(SELECT 1 FROM ai_daily_usage WHERE attempt_id=? AND request_hash=? AND state='reserved') THEN 1 ELSE json('USAGE_LIMIT') END AS verified",
        request.attemptId,
        hash,
      ),
    ];
    try {
      await this.run(statements);
    } catch {
      const row = await this.match(request);
      if (row && row.state !== "not_sent")
        return this.receipt(row, true, undefined, includeRemaining);
      const remaining = await this.remaining(request.principalKey);
      const decision = await this.statement(
        `SELECT (${admission}) AS allowed`,
        ...values,
      ).first<{ allowed: number }>();
      if (decision?.allowed === 0)
        throw new DailyUsageError("USAGE_LIMIT", 429, remaining);
      throw new DailyUsageError("UNAVAILABLE", 503, remaining);
    }
    return this.receipt(
      (await this.row(request.attemptId))!,
      false,
      undefined,
      includeRemaining,
    );
  }
  async beforeSend(
    request: DailyUsageRequest,
    signal?: AbortSignal,
  ): Promise<DailyUsageReceipt>;
  async beforeSend(
    request: DailyUsageRequest,
    signal: AbortSignal | undefined,
    includeRemaining: false,
  ): Promise<CommandReceipt>;
  async beforeSend(
    request: DailyUsageRequest,
    signal?: AbortSignal,
    includeRemaining = true,
  ) {
    const row = await this.match(request, signal);
    checkActive(signal);
    if (row?.state !== "reserved")
      throw new DailyUsageError("ATTEMPT_REPLAY", 409);
    if (!row || row.day !== this.day())
      throw new DailyUsageError(
        "DAY_CHANGED",
        409,
        await this.remaining(request.principalKey, signal),
      );
    this.checkTemporaryPeriod(row.reserved_at);
    const temporary = temporaryQuotaReservation(row.reserved_at);
    const sentAt = (this.options.now?.() ?? new Date()).toISOString();
    const statements = [
      this.statement(
        `UPDATE ai_daily_usage SET state='sent',sent_at=? WHERE attempt_id=? AND state='reserved' AND (?=0 OR ${TEMPORARY_QUOTA_SQL})`,
        sentAt,
        request.attemptId,
        Number(temporary),
      ),
      this.statement(
        "SELECT CASE WHEN changes()=1 THEN 1 ELSE json('USAGE_ALREADY_SENT') END AS verified",
      ),
    ];
    try {
      await this.run(statements);
    } catch {
      checkActive(signal);
      throw new DailyUsageError(
        "ATTEMPT_REPLAY",
        409,
        await this.remaining(request.principalKey, signal),
      );
    }
    this.sendPeriods.set(request.attemptId, {
      day: row.day,
      sentAt,
      temporary,
      phase: "pending",
    });
    checkActive(signal);
    const saved = (await this.row(request.attemptId))!;
    checkActive(signal);
    return this.receipt(saved, false, signal, includeRemaining);
  }
  assertSendPeriod(attemptId: string): void {
    const period = this.sendPeriods.get(attemptId);
    if (!period || period.day !== this.day())
      throw new DailyUsageError("DAY_CHANGED", 409);
    if (period.temporary && !this.temporaryActive())
      throw new DailyUsageError("USAGE_LIMIT", 429);
  }
  markTransportStarted(attemptId: string): void {
    this.assertSendPeriod(attemptId);
    const period = this.sendPeriods.get(attemptId)!;
    if (period.phase !== "pending")
      throw new DailyUsageError("ATTEMPT_REPLAY", 409);
    period.phase = "started";
  }
  // Only the executor's proven zero-send branch may call this. Its dispatch
  // proof belongs to this ledger instance and is closed beside actual fetch.
  async confirmNotSent(request: DailyUsageRequest): Promise<void> {
    const row = await this.match(request);
    if (
      row?.state === "not_sent" ||
      (row?.state === "reserved" && row.sent_at === null)
    )
      return;
    const period = this.sendPeriods.get(request.attemptId);
    if (
      row?.state !== "sent" ||
      !period ||
      period.phase !== "pending" ||
      period.day !== row.day ||
      period.sentAt !== row.sent_at
    )
      throw new DailyUsageError("ATTEMPT_REPLAY", 409);
    // Close the synchronous fetch proof before awaiting SQLite. A competing
    // dispatch cannot enter transport while this known-unsent reset runs.
    period.phase = "cancelled";
    await this.run([
      this.statement(
        "UPDATE ai_daily_usage SET state='reserved',sent_at=NULL WHERE attempt_id=? AND request_hash=? AND state='sent' AND sent_at=?",
        request.attemptId,
        row.request_hash,
        period.sentAt,
      ),
      this.statement(
        "SELECT CASE WHEN EXISTS(SELECT 1 FROM ai_daily_usage WHERE attempt_id=? AND request_hash=? AND state='reserved' AND sent_at IS NULL) THEN 1 ELSE json('USAGE_UNSENT_CONFLICT') END AS verified",
        request.attemptId,
        row.request_hash,
      ),
    ]);
    this.sendPeriods.delete(request.attemptId);
  }
  async checkSendDay(request: DailyUsageRequest): Promise<void> {
    const row = await this.match(request);
    if (!row || row.day !== this.day())
      throw new DailyUsageError("DAY_CHANGED", 409);
    if (row.state !== "sent") throw new DailyUsageError("ATTEMPT_REPLAY", 409);
    this.checkTemporaryPeriod(row.reserved_at);
  }
  async settle(
    request: DailyUsageRequest,
    outcome: {
      billing: "reported" | "unknown" | "not_sent";
      chargedCostMicros?: number;
      resultHash?: string;
    },
  ): Promise<DailyUsageReceipt>;
  async settle(
    request: DailyUsageRequest,
    outcome: {
      billing: "reported" | "unknown" | "not_sent";
      chargedCostMicros?: number;
      resultHash?: string;
    },
    includeRemaining: false,
  ): Promise<CommandReceipt>;
  async settle(
    request: DailyUsageRequest,
    outcome: {
      billing: "reported" | "unknown" | "not_sent";
      chargedCostMicros?: number;
      resultHash?: string;
    },
    includeRemaining = true,
  ) {
    const row = await this.match(request);
    if (!row) throw new DailyUsageError("UNAVAILABLE", 503);
    const cost = outcome.chargedCostMicros,
      state = outcome.billing === "reported" ? "settled" : outcome.billing;
    if (
      !["reported", "unknown", "not_sent"].includes(outcome.billing) ||
      (state === "settled" &&
        (!Number.isSafeInteger(cost) ||
          cost! < 0 ||
          cost! > row.reservedCostMicros)) ||
      (state !== "settled" && cost !== undefined) ||
      (outcome.resultHash !== undefined &&
        !sha256.safeParse(outcome.resultHash).success)
    )
      throw new DailyUsageError("INVALID_INPUT", 400);
    const chargedCost = state === "not_sent" ? 0 : (cost ?? null);
    if (
      row.state === state &&
      (row.charged_cost_micros === chargedCost ||
        (state === "not_sent" && row.charged_cost_micros === null)) &&
      row.result_hash === (outcome.resultHash ?? null)
    )
      return this.receipt(row, true, undefined, includeRemaining);
    if (
      !(row.state === "reserved" || row.state === "sent") ||
      (state === "not_sent" && row.state !== "reserved") ||
      (state === "settled" && row.state !== "sent")
    )
      throw new DailyUsageError("ATTEMPT_REPLAY", 409);
    await this.run([
      this.statement(
        "UPDATE ai_daily_usage SET state=?,charged_cost_micros=?,result_hash=?,settled_at=? WHERE attempt_id=? AND state=?",
        state,
        chargedCost,
        outcome.resultHash ?? null,
        (this.options.now?.() ?? new Date()).toISOString(),
        row.attemptId,
        row.state,
      ),
      this.statement(
        "SELECT CASE WHEN EXISTS(SELECT 1 FROM ai_daily_usage WHERE attempt_id=? AND state=? AND charged_cost_micros IS ? AND result_hash IS ?) THEN 1 ELSE json('USAGE_SETTLEMENT_CONFLICT') END AS verified",
        row.attemptId,
        state,
        chargedCost,
        outcome.resultHash ?? null,
      ),
    ]);
    this.sendPeriods.delete(request.attemptId);
    return this.receipt(
      (await this.row(row.attemptId))!,
      false,
      undefined,
      includeRemaining,
    );
  }
}
