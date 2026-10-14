import { z } from "zod";
import { uuid, sha256 } from "../../lib/stage2-contracts";
import { requestHash } from "../../lib/intake/primitives";
import { chinaDate } from "../../lib/beijing-time.mjs";
import { parsePlatformBudgetState } from "./budget";

const principal = z.union([
  z.literal("legacy:admin"),
  z.literal("legacy:preview"),
  z.string().regex(/^native:[a-f0-9-]{36}$/),
]);
const input = z
  .object({
    principalKey: principal,
    attemptId: uuid,
    requestHash: sha256,
    purpose: z.enum(["practice", "upload"]),
    questions: z.number().int().min(0).max(1000),
    reservedCostMicros: z.number().int().min(1).max(100_000_000),
  })
  .strict()
  .refine((r) => r.purpose === "practice" || r.questions === 0);
export type DailyUsageRequest = z.infer<typeof input>;
export type DailyUsageRemaining = {
  day: string;
  questions: number;
  practiceCostMicros: number;
  dailyCostMicros: number;
  totalCostMicros: number;
};
type State = "reserved" | "sent" | "settled" | "unknown" | "not_sent";
export type DailyUsageReceipt = {
  attemptId: string;
  day: string;
  state: State;
  replayed: boolean;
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
type Row = {
  attempt_id: string;
  day: string;
  principal_key: string;
  purpose: string;
  request_hash: string;
  questions: number;
  reserved_cost_micros: number;
  charged_cost_micros: number | null;
  state: State;
};
export type DailyUsageCompatibility = {
  statement: D1PreparedStatement;
  assertion: D1PreparedStatement;
};
const held =
  "CASE WHEN state IN ('reserved','sent','unknown') THEN reserved_cost_micros ELSE 0 END";
const spent = "CASE WHEN state='settled' THEN charged_cost_micros ELSE 0 END";
const activeQuestions =
  "CASE WHEN state IN ('reserved','sent','unknown','settled') THEN questions ELSE 0 END";
const marker = "__legacy_budget_import__";

// Only trusted server callers supply identity, quote and question count.
export class D1DailyUsage {
  constructor(
    readonly database: D1Database,
    private readonly options: { now?: () => Date } = {},
  ) {}
  private day() {
    return chinaDate(this.options.now?.() ?? new Date());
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
      "SELECT * FROM ai_daily_usage WHERE attempt_id=?",
      id,
    ).first<Row>();
  }
  async settlementRequest(attemptId: string, requestHash: string) {
    const row = await this.row(attemptId);
    if (!row) throw new DailyUsageError("UNAVAILABLE", 503);
    const request: DailyUsageRequest = {
      principalKey: row.principal_key,
      attemptId,
      requestHash,
      purpose: row.purpose as DailyUsageRequest["purpose"],
      questions: row.questions,
      reservedCostMicros: row.reserved_cost_micros,
    };
    await this.match(request);
    return request;
  }
  private async boot() {
    const old = await this.statement(
      "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'",
    ).first<{ payload: string }>();
    if (!old) throw new DailyUsageError("UNAVAILABLE", 503);
    const state = parsePlatformBudgetState(old.payload);
    if (await this.row(marker)) return;
    const statements = state.reservations.map((r) =>
      this.statement(
        "INSERT INTO ai_daily_usage VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(attempt_id) DO NOTHING",
        r.attemptId,
        chinaDate(new Date(r.dispatchedAt ?? r.reservedAt)),
        r.ownerId ? `native:${r.ownerId}` : "legacy:admin",
        r.resource ? "practice" : "upload",
        r.requestHash,
        r.resource ? 100 : 0,
        r.reservedCostMicros,
        r.state === "consumed"
          ? (r.chargedCostMicros ?? r.reservedCostMicros)
          : null,
        r.state === "consumed"
          ? "settled"
          : r.state === "not_sent"
            ? "not_sent"
            : "unknown",
      ),
    );
    statements.push(
      this.statement(
        "INSERT INTO ai_daily_usage VALUES(?,'1970-01-01','legacy:admin','upload',?,0,0,NULL,'imported') ON CONFLICT(attempt_id) DO NOTHING",
        marker,
        await requestHash(old.payload),
      ),
      this.statement(
        "SELECT CASE WHEN EXISTS(SELECT 1 FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget' AND payload=?) THEN 1 ELSE json('USAGE_IMPORT_CONFLICT') END AS verified",
        old.payload,
      ),
    );
    await this.run(statements);
  }
  async remaining(principalKey: string): Promise<DailyUsageRemaining> {
    if (!principal.safeParse(principalKey).success)
      throw new DailyUsageError("INVALID_INPUT", 400);
    await this.boot();
    const day = this.day();
    const totals = await this.statement(
      `SELECT COALESCE(SUM(CASE WHEN principal_key=? AND day=? THEN ${activeQuestions} ELSE 0 END),0) q,COALESCE(SUM(CASE WHEN purpose='practice' THEN ${held}+CASE WHEN day=? THEN ${spent} ELSE 0 END ELSE 0 END),0) p,COALESCE(SUM(${held}+CASE WHEN day=? THEN ${spent} ELSE 0 END),0) d,COALESCE(SUM(${held}+${spent}),0) t FROM ai_daily_usage`,
      principalKey,
      day,
      day,
      day,
    ).first<{ q: number; p: number; d: number; t: number }>();
    if (
      !totals ||
      Object.values(totals).some((n) => !Number.isSafeInteger(n) || n < 0)
    )
      throw new DailyUsageError("UNAVAILABLE", 503);
    return {
      day,
      questions: Math.max(0, 100 - totals.q),
      practiceCostMicros: Math.max(
        0,
        Math.min(
          7_000_000 - totals.p,
          10_000_000 - totals.d,
          100_000_000 - totals.t,
        ),
      ),
      dailyCostMicros: Math.max(0, 10_000_000 - totals.d),
      totalCostMicros: Math.max(0, 100_000_000 - totals.t),
    };
  }
  private async match(request: DailyUsageRequest) {
    if (!input.safeParse(request).success)
      throw new DailyUsageError("INVALID_INPUT", 400);
    await this.boot();
    const row = await this.row(request.attemptId);
    if (row && row.request_hash !== (await requestHash(request)))
      throw new DailyUsageError("IDEMPOTENCY_CONFLICT", 409);
    return row;
  }
  private async receipt(
    row: Row,
    replayed: boolean,
  ): Promise<DailyUsageReceipt> {
    return {
      attemptId: row.attempt_id,
      day: row.day,
      state: row.state,
      replayed,
      remaining: await this.remaining(row.principal_key),
    };
  }
  async reserve(
    request: DailyUsageRequest,
    compat?: DailyUsageCompatibility,
  ): Promise<DailyUsageReceipt> {
    const previous = await this.match(request);
    if (previous) return this.receipt(previous, true);
    const day = this.day(),
      hash = await requestHash(request);
    const update = this.statement(
      `UPDATE ai_daily_usage SET state='reserved' WHERE attempt_id=? AND state='prepared' AND request_hash=? AND (?=0 OR (SELECT COALESCE(SUM(${activeQuestions}),0) FROM ai_daily_usage WHERE principal_key=? AND day=?) + ? <=100) AND (SELECT COALESCE(SUM(${held}+${spent}),0) FROM ai_daily_usage)+?<=100000000 AND (SELECT COALESCE(SUM(${held}+CASE WHEN day=? THEN ${spent} ELSE 0 END),0) FROM ai_daily_usage)+?<=10000000 AND (?='upload' OR ((SELECT COALESCE(SUM(${held}+CASE WHEN day=? THEN ${spent} ELSE 0 END),0) FROM ai_daily_usage WHERE purpose='practice')+?<=7000000 AND 100000000-(SELECT COALESCE(SUM(${held}+${spent}),0) FROM ai_daily_usage)>=3000000))`,
      request.attemptId,
      hash,
      request.questions,
      request.principalKey,
      day,
      request.questions,
      request.reservedCostMicros,
      day,
      request.reservedCostMicros,
      request.purpose,
      day,
      request.reservedCostMicros,
    );
    const statements = [
      this.statement(
        "INSERT INTO ai_daily_usage VALUES(?,?,?,?,?,?,?,NULL,'prepared') ON CONFLICT(attempt_id) DO NOTHING",
        request.attemptId,
        day,
        request.principalKey,
        request.purpose,
        hash,
        request.questions,
        request.reservedCostMicros,
      ),
      update,
    ];
    if (compat) statements.push(compat.statement, compat.assertion);
    statements.push(
      this.statement(
        "SELECT CASE WHEN EXISTS(SELECT 1 FROM ai_daily_usage WHERE attempt_id=? AND request_hash=? AND state='reserved') THEN 1 ELSE json('USAGE_LIMIT') END AS verified",
        request.attemptId,
        hash,
      ),
    );
    try {
      await this.run(statements);
    } catch {
      const row = await this.match(request);
      if (row) return this.receipt(row, true);
      const remaining = await this.remaining(request.principalKey);
      if (
        request.questions > remaining.questions ||
        request.reservedCostMicros >
          (request.purpose === "practice"
            ? remaining.practiceCostMicros
            : Math.min(remaining.dailyCostMicros, remaining.totalCostMicros)) ||
        (request.purpose === "practice" &&
          remaining.totalCostMicros < 3_000_000)
      )
        throw new DailyUsageError("USAGE_LIMIT", 429, remaining);
      throw new DailyUsageError("UNAVAILABLE", 503, remaining);
    }
    return this.receipt((await this.row(request.attemptId))!, false);
  }
  async beforeSend(
    request: DailyUsageRequest,
    compat?: DailyUsageCompatibility,
  ): Promise<DailyUsageReceipt> {
    const row = await this.match(request);
    if (row?.state !== "reserved")
      throw new DailyUsageError("ATTEMPT_REPLAY", 409);
    if (!row || row.day !== this.day())
      throw new DailyUsageError(
        "DAY_CHANGED",
        409,
        await this.remaining(request.principalKey),
      );
    const statements = [
      this.statement(
        "UPDATE ai_daily_usage SET state='sent' WHERE attempt_id=? AND state='reserved'",
        request.attemptId,
      ),
      this.statement(
        "SELECT CASE WHEN changes()=1 THEN 1 ELSE json('USAGE_ALREADY_SENT') END AS verified",
      ),
    ];
    if (compat) statements.push(compat.statement, compat.assertion);
    try {
      await this.run(statements);
    } catch {
      throw new DailyUsageError(
        "ATTEMPT_REPLAY",
        409,
        await this.remaining(request.principalKey),
      );
    }
    return this.receipt((await this.row(request.attemptId))!, false);
  }
  async checkSendDay(request: DailyUsageRequest): Promise<void> {
    const row = await this.match(request);
    if (!row || row.day !== this.day())
      throw new DailyUsageError("DAY_CHANGED", 409);
    if (row.state !== "sent") throw new DailyUsageError("ATTEMPT_REPLAY", 409);
  }
  async settle(
    request: DailyUsageRequest,
    outcome: {
      billing: "reported" | "unknown" | "not_sent";
      chargedCostMicros?: number;
    },
    compat?: DailyUsageCompatibility,
  ): Promise<DailyUsageReceipt> {
    const row = await this.match(request);
    if (!row) throw new DailyUsageError("UNAVAILABLE", 503);
    const cost = outcome.chargedCostMicros,
      state = outcome.billing === "reported" ? "settled" : outcome.billing;
    if (
      !["reported", "unknown", "not_sent"].includes(outcome.billing) ||
      (state === "settled" &&
        (!Number.isSafeInteger(cost) ||
          cost! < 0 ||
          cost! > row.reserved_cost_micros)) ||
      (state !== "settled" && cost !== undefined)
    )
      throw new DailyUsageError("INVALID_INPUT", 400);
    if (row.state === state && row.charged_cost_micros === (cost ?? null))
      return this.receipt(row, true);
    if (
      !(row.state === "reserved" || row.state === "sent") ||
      (state === "not_sent" && row.state !== "reserved") ||
      (state === "settled" && row.state !== "sent")
    )
      throw new DailyUsageError("ATTEMPT_REPLAY", 409);
    const statements = [
      this.statement(
        "UPDATE ai_daily_usage SET state=?,charged_cost_micros=? WHERE attempt_id=? AND state=?",
        state,
        cost ?? null,
        row.attempt_id,
        row.state,
      ),
    ];
    if (compat) statements.push(compat.statement, compat.assertion);
    statements.push(
      this.statement(
        "SELECT CASE WHEN EXISTS(SELECT 1 FROM ai_daily_usage WHERE attempt_id=? AND state=? AND charged_cost_micros IS ?) THEN 1 ELSE json('USAGE_SETTLEMENT_CONFLICT') END AS verified",
        row.attempt_id,
        state,
        cost ?? null,
      ),
    );
    await this.run(statements);
    return this.receipt((await this.row(row.attempt_id))!, false);
  }
}
