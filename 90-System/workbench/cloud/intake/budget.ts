import { z } from "zod";
import { sha256, uuid } from "../../lib/stage2-contracts";
import { requestHash } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import {
  DEEPSEEK_MODEL,
  DEEPSEEK_REQUEST_LIMITS,
  type ApprovalRequest,
  type DraftAttemptLedger,
  type DraftAttemptResult,
  type DraftAttemptStart,
  type LiveApproval,
} from "./deepseek";

const positive = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
// User-approved monetary ceilings, not a configured policy or permission to
// send data. Every AI entry must share one platform policy/store key.
export const APPROVED_PLATFORM_AI_LIMITS = {
  approvalId: "platform-ai-budget",
  currency: "CNY",
  maxDailyCostMicros: 10_000_000,
  maxTotalCostMicros: 100_000_000,
  maxAcceptanceCostMicros: 20_000_000,
  timeZone: "Asia/Shanghai",
} as const;
const budgetDay = (iso: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: APPROVED_PLATFORM_AI_LIMITS.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
const policySchema = z
  .object({
    approvalId: z.string().regex(/^[a-z0-9_.:-]{1,120}$/i),
    currency: z.enum(["CNY", "XTS"]),
    model: z.literal(DEEPSEEK_MODEL),
    intakeIds: z.array(uuid).min(1).max(1000),
    expiresAt: z.string().datetime({ offset: true }),
    maxCalls: positive.max(1000),
    maxTotalCostMicros: positive,
    maxDailyCostMicros: positive.optional(),
    maxAcceptanceCostMicros: positive.optional(),
    perCallCostMicros: positive,
    maxInputBytes: positive.max(DEEPSEEK_REQUEST_LIMITS.inputBytes),
    maxOutputTokens: positive.max(DEEPSEEK_REQUEST_LIMITS.outputTokens),
  })
  .strict();
export type FiniteBudgetPolicy = z.infer<typeof policySchema>;
const requestSchema = z
  .object({
    attemptId: uuid,
    intakeId: uuid,
    operationId: uuid.optional(),
    budgetStage: z.enum(["acceptance", "standard"]).default("standard"),
    model: z.literal(DEEPSEEK_MODEL),
    inputBytes: positive.max(DEEPSEEK_REQUEST_LIMITS.inputBytes),
    maxOutputTokens: positive.max(DEEPSEEK_REQUEST_LIMITS.outputTokens),
  })
  .strict();
const reservationSchema = requestSchema
  .extend({
    requestHash: sha256,
    reservedCostMicros: positive,
    reservedAt: z.string().datetime({ offset: true }),
    state: z.enum(["reserved", "unknown", "consumed", "not_sent"]),
    resultHash: sha256.nullable(),
  })
  .strict();
const stateSchema = z
  .object({
    policyHash: sha256,
    revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    reservations: z.array(reservationSchema).max(1000),
  })
  .strict();
type BudgetState = z.infer<typeof stateSchema>;

export interface BudgetStateStore {
  read(approvalId: string): Promise<string | null>;
  compareAndSwap(
    approvalId: string,
    previous: string | null,
    next: string,
  ): Promise<boolean>;
}

// Existing supplied D1 only, separate private keys, no schema/resource creation.
export class D1BudgetStateStore implements BudgetStateStore {
  constructor(private readonly db: D1Database) {}
  private key(id: string) {
    if (!/^[a-z0-9_.:-]{1,120}$/i.test(id))
      throw new IntakeError("INVALID_INPUT");
    return `stage2-budget:${id}`;
  }
  async read(id: string): Promise<string | null> {
    const row = await this.db
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .bind(this.key(id))
      .first<{ payload: string }>();
    return row?.payload ?? null;
  }
  async compareAndSwap(id: string, previous: string | null, next: string) {
    const result = await (
      previous === null
        ? this.db
            .prepare(
              "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
            )
            .bind(this.key(id), next)
        : this.db
            .prepare(
              "UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=?",
            )
            .bind(next, this.key(id), previous)
    ).run();
    if (!result.success || ![0, 1].includes(result.meta.changes))
      throw new IntakeError("UNAVAILABLE", 503, true);
    return result.meta.changes === 1;
  }
}

// No default policy, prices, credential discovery or live registration. The
// trusted caller must supply an approved policy and a conservative per-call
// upper cost in its explicit currency. This module never prices token usage.
export class FiniteBudgetGuard {
  private readonly policy: FiniteBudgetPolicy | null;
  private readonly policyHash: Promise<string> | null;
  constructor(
    private readonly options: {
      policy?: FiniteBudgetPolicy;
      store?: BudgetStateStore;
      now?: () => Date;
    } = {},
  ) {
    this.policy = options.policy ? policySchema.parse(options.policy) : null;
    if (
      this.policy &&
      (this.policy.perCallCostMicros > this.policy.maxTotalCostMicros ||
        new Set(this.policy.intakeIds).size !== this.policy.intakeIds.length ||
        (this.policy.currency === "CNY" &&
          (this.policy.approvalId !== APPROVED_PLATFORM_AI_LIMITS.approvalId ||
            !this.policy.maxDailyCostMicros ||
            !this.policy.maxAcceptanceCostMicros ||
            this.policy.maxDailyCostMicros >
              APPROVED_PLATFORM_AI_LIMITS.maxDailyCostMicros ||
            this.policy.maxTotalCostMicros >
              APPROVED_PLATFORM_AI_LIMITS.maxTotalCostMicros ||
            this.policy.maxAcceptanceCostMicros >
              APPROVED_PLATFORM_AI_LIMITS.maxAcceptanceCostMicros)))
    )
      throw new IntakeError("INVALID_INPUT");
    // Per-request data scopes may differ by account/AI adapter, but money must
    // use the same policy hash and singleton key. Scopes never mint new credit.
    const monetaryPolicy = this.policy ? { ...this.policy } : null;
    if (monetaryPolicy)
      delete (monetaryPolicy as Partial<FiniteBudgetPolicy>).intakeIds;
    this.policyHash = monetaryPolicy ? requestHash(monetaryPolicy) : null;
  }
  private async read() {
    const policy = this.policy;
    if (!policy || !this.options.store)
      throw new IntakeError("MODEL_DISABLED", 503);
    const hash = (await this.policyHash)!;
    const raw = await this.options.store.read(policy.approvalId);
    if (raw !== null && raw.length > 1_000_000)
      throw new IntakeError("UNAVAILABLE", 503);
    const state: BudgetState =
      raw === null
        ? { policyHash: hash, revision: 0, reservations: [] }
        : stateSchema.parse(JSON.parse(raw));
    if (
      state.policyHash !== hash ||
      state.reservations.length > policy.maxCalls ||
      new Set(state.reservations.map((r) => r.attemptId)).size !==
        state.reservations.length ||
      state.reservations.reduce(
        (total, r) =>
          total +
          (r.state === "not_sent" ? BigInt(0) : BigInt(r.reservedCostMicros)),
        BigInt(0),
      ) > BigInt(policy.maxTotalCostMicros)
    )
      throw new IntakeError("UNAVAILABLE", 503);
    for (const reservation of state.reservations) {
      const {
        requestHash: digest,
        reservedCostMicros,
        state,
        resultHash,
        reservedAt,
        ...r
      } = reservation;
      if (
        reservedCostMicros !== policy.perCallCostMicros ||
        r.inputBytes > policy.maxInputBytes ||
        r.maxOutputTokens > policy.maxOutputTokens ||
        digest !== (await requestHash(r)) ||
        !Number.isFinite(Date.parse(reservedAt)) ||
        (state === "reserved") !== (resultHash === null)
      )
        throw new IntakeError("UNAVAILABLE", 503);
    }
    return { raw, state };
  }
  approveRequest = async (
    input: ApprovalRequest,
  ): Promise<LiveApproval | null> => {
    const policy = this.policy;
    const now = (this.options.now?.() ?? new Date()).toISOString();
    const parsed = requestSchema.safeParse(input);
    if (
      !policy ||
      !this.options.store ||
      !parsed.success ||
      Date.parse(policy.expiresAt) <= Date.parse(now) ||
      !policy.intakeIds.includes(parsed.data.intakeId) ||
      parsed.data.inputBytes > policy.maxInputBytes ||
      parsed.data.maxOutputTokens > policy.maxOutputTokens
    )
      return null;
    const digest = await requestHash(parsed.data);
    for (let tries = 0; tries < 8; tries++) {
      const { raw, state } = await this.read();
      const previous = state.reservations.find(
        (r) => r.attemptId === parsed.data.attemptId,
      );
      if (previous && previous.requestHash !== digest)
        throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      if (!previous) {
        const held = state.reservations.reduce(
          (total, r) =>
            total +
            (r.state === "not_sent" ? BigInt(0) : BigInt(r.reservedCostMicros)),
          BigInt(0),
        );
        const day = budgetDay(now);
        const daily = state.reservations.reduce(
          (total, r) =>
            total +
            (r.state !== "not_sent" &&
            (budgetDay(r.reservedAt) === day ||
              ["reserved", "unknown"].includes(r.state))
              ? BigInt(r.reservedCostMicros)
              : BigInt(0)),
          BigInt(0),
        );
        const acceptance = state.reservations.reduce(
          (total, r) =>
            total +
            (r.state !== "not_sent" && r.budgetStage === "acceptance"
              ? BigInt(r.reservedCostMicros)
              : BigInt(0)),
          BigInt(0),
        );
        if (
          state.reservations.length >= policy.maxCalls ||
          state.revision === Number.MAX_SAFE_INTEGER ||
          held + BigInt(policy.perCallCostMicros) >
            BigInt(policy.maxTotalCostMicros) ||
          (policy.maxDailyCostMicros !== undefined &&
            daily + BigInt(policy.perCallCostMicros) >
              BigInt(policy.maxDailyCostMicros)) ||
          (parsed.data.budgetStage === "acceptance" &&
            policy.maxAcceptanceCostMicros !== undefined &&
            acceptance + BigInt(policy.perCallCostMicros) >
              BigInt(policy.maxAcceptanceCostMicros))
        )
          return null;
        state.reservations.push({
          ...parsed.data,
          requestHash: digest,
          reservedCostMicros: policy.perCallCostMicros,
          reservedAt: now,
          state: "reserved",
          resultHash: null,
        });
        state.revision++;
        if (
          !(await this.options.store.compareAndSwap(
            policy.approvalId,
            raw,
            JSON.stringify(state),
          ))
        )
          continue;
      } else if (previous.state !== "reserved") return null;
      return {
        approved: true,
        approvalId: policy.approvalId,
        reservedCostMicros: policy.perCallCostMicros,
        expiresAt: policy.expiresAt,
      };
    }
    throw new IntakeError("UNAVAILABLE", 503, true);
  };
  private matching(state: BudgetState, input: DraftAttemptStart) {
    const reservation = state.reservations.find(
      (r) => r.attemptId === input.attemptId,
    );
    if (
      !reservation ||
      input.approvalId !== this.policy?.approvalId ||
      reservation.intakeId !== input.intakeId ||
      reservation.operationId !== input.operationId ||
      reservation.reservedCostMicros !== input.reservedCostMicros ||
      input.provider !== "deepseek" ||
      input.model !== DEEPSEEK_MODEL
    )
      throw new IntakeError("UNAVAILABLE", 503);
    return reservation;
  }
  private async settle(input: DraftAttemptResult) {
    const digest = await requestHash(input);
    for (let tries = 0; tries < 8; tries++) {
      const { raw, state } = await this.read();
      const reservation = this.matching(state, input);
      if (reservation.resultHash !== null) {
        if (reservation.resultHash !== digest)
          throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
        return;
      }
      if (
        !["not_sent", "reported", "unknown"].includes(input.billing) ||
        state.revision === Number.MAX_SAFE_INTEGER
      )
        throw new IntakeError("UNAVAILABLE", 503);
      reservation.state =
        input.billing === "reported" ? "consumed" : input.billing;
      reservation.resultHash = digest;
      state.revision++;
      if (
        await this.options.store!.compareAndSwap(
          this.policy!.approvalId,
          raw,
          JSON.stringify(state),
        )
      )
        return;
    }
    throw new IntakeError("UNAVAILABLE", 503, true);
  }
  wrapLedger(ledger: DraftAttemptLedger): DraftAttemptLedger {
    return {
      begin: async (input) => {
        const { state } = await this.read();
        if (this.matching(state, input).state !== "reserved")
          throw new IntakeError("UNAVAILABLE", 503);
        await ledger.begin(input);
      },
      finish: async (input) => {
        if (
          input.billing === "not_sent" &&
          (input.usage !== null ||
            input.providerRequestId !== null ||
            !["failed", "timeout"].includes(input.outcome))
        )
          throw new IntakeError("UNAVAILABLE", 503);
        // If either write fails, the reservation remains conservative. Retrying
        // this identical settlement is safe, never a new provider request.
        await ledger.finish(input);
        await this.settle(input);
      },
    };
  }
}
