import { z } from "zod";
import { sha256, uuid } from "../../lib/stage2-contracts";
import { requestHash } from "../../lib/intake/primitives";
import { IntakeError, ModelNotSentError } from "../../lib/intake/errors";
import { chinaDate } from "../../lib/beijing-time.mjs";
import {
  D1DailyUsage,
  DailyUsageError,
  type DailyUsageRequest,
} from "./daily-usage";
import {
  DEEPSEEK_MODEL,
  DEEPSEEK_REQUEST_LIMITS,
  deepSeekUsageCostMicros,
  validDeepSeekUsage,
  type ApprovalRequest,
  type DraftAttemptLedger,
  type DraftAttemptResult,
  type DraftAttemptStart,
  type LiveApproval,
} from "./deepseek";
import {
  quoteLunaSynthetic,
  reviewedLunaUsageCost,
  validLunaUsage,
  type ReviewedLunaPricing,
} from "../openai-luna-offline";

const positive = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const resourceScope = z
  .object({ kind: z.literal("learning_session"), id: uuid })
  .strict();
type ResourceScope = z.infer<typeof resourceScope>;
export type ResourceApprovalRequest = Omit<ApprovalRequest, "intakeId"> & {
  resource: ResourceScope;
  ownerId: string;
  payloadHash: string;
  sourceFingerprint: string;
};
export type PlatformBudgetAttemptStart = Omit<DraftAttemptStart, "intakeId"> & {
  resource: ResourceScope;
  ownerId: string;
  payloadHash: string;
  sourceFingerprint: string;
};
export type PlatformBudgetAttemptResult = PlatformBudgetAttemptStart &
  Omit<DraftAttemptResult, keyof DraftAttemptStart>;
export interface PlatformBudgetLedger {
  begin(input: PlatformBudgetAttemptStart): Promise<void>;
  beforeSend?(
    input: PlatformBudgetAttemptStart,
    signal?: AbortSignal,
  ): Promise<void>;
  finish(input: PlatformBudgetAttemptResult): Promise<void>;
}
type BudgetStart = Omit<DraftAttemptStart, "intakeId"> & {
  intakeId?: string;
  resource?: ResourceScope;
  ownerId?: string;
  payloadHash?: string;
  sourceFingerprint?: string;
};
type BudgetResult = BudgetStart &
  Omit<DraftAttemptResult, keyof DraftAttemptStart>;
// Historical finite-policy ceilings. The configured runtime uses code defaults
// and the current Beijing day/month in the shared D1 ledger.
export const APPROVED_PLATFORM_AI_LIMITS = {
  approvalId: "platform-ai-budget",
  currency: "CNY",
  maxDailyCostMicros: 10_000_000,
  maxTotalCostMicros: 100_000_000,
  maxAcceptanceCostMicros: 20_000_000,
  timeZone: "Asia/Shanghai",
} as const;
const budgetDay = (iso: string) => chinaDate(new Date(iso));
const checkActive = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
};
const policySchema = z
  .object({
    approvalId: z.string().regex(/^[a-z0-9_.:-]{1,120}$/i),
    currency: z.enum(["CNY", "USD", "XTS"]),
    model: z.literal(DEEPSEEK_MODEL),
    intakeIds: z.array(uuid).max(1000),
    resourceScopes: z.array(resourceScope).min(1).max(1000).optional(),
    expiresAt: z.string().datetime({ offset: true }),
    maxCalls: positive.max(1000),
    maxTotalCostMicros: positive,
    maxDailyCostMicros: positive.optional(),
    maxAcceptanceCostMicros: positive.optional(),
    perCallCostMicros: positive,
    maxInputBytes: positive.max(DEEPSEEK_REQUEST_LIMITS.requestBytes),
    maxOutputTokens: positive.max(DEEPSEEK_REQUEST_LIMITS.outputTokens),
  })
  .strict();
export type FiniteBudgetPolicy = z.infer<typeof policySchema>;
const requestSchema = z
  .object({
    attemptId: uuid,
    intakeId: uuid.optional(),
    resource: resourceScope.optional(),
    ownerId: uuid.optional(),
    payloadHash: sha256.optional(),
    sourceFingerprint: sha256.optional(),
    operationId: uuid.optional(),
    budgetStage: z.enum(["acceptance", "standard"]).default("standard"),
    model: z.enum([DEEPSEEK_MODEL, "gpt-6-luna"]),
    budgetCurrency: z.literal("USD").optional(),
    quoteCostMicros: positive.optional(),
    priceRevision: z
      .string()
      .regex(/^[a-z0-9_.:-]{1,120}$/i)
      .optional(),
    fxRevision: z
      .string()
      .regex(/^[a-z0-9_.:-]{1,120}$/i)
      .optional(),
    fxCnyMicrosPerUsdUpper: positive.optional(),
    inputBytes: positive.max(DEEPSEEK_REQUEST_LIMITS.requestBytes),
    maxOutputTokens: positive.max(DEEPSEEK_REQUEST_LIMITS.outputTokens),
  })
  .strict();
const validResource = (r: z.infer<typeof requestSchema>) => {
  return r.resource
    ? !r.intakeId && !!r.ownerId && !!r.payloadHash && !!r.sourceFingerprint
    : !!r.intakeId && !r.ownerId && !r.payloadHash && !r.sourceFingerprint;
};
const bindingSchema = z
  .object({
    request: requestSchema,
    policyHash: sha256.optional(),
    accounting: z.literal("external").optional(),
  })
  .strict();
export const parseBudgetRequest = (r: unknown) =>
  requestSchema.strip().parse(r);
export const encodeBudgetBinding = (r: unknown, policyHash?: string) =>
  JSON.stringify({ request: parseBudgetRequest(r), policyHash });
const reservationSchema = requestSchema
  .extend({
    requestHash: sha256,
    reservedCostMicros: positive.or(z.literal(0)),
    reservedAt: z.string().datetime({ offset: true }),
    dispatchedAt: z.string().datetime({ offset: true }).nullable(),
    settledAt: z.string().datetime({ offset: true }).nullable(),
    state: z.enum(["reserved", "unknown", "consumed", "not_sent"]),
    resultHash: sha256.nullable(),
    chargedCostMicros: z
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .optional(),
  })
  .strict()
  .superRefine(async (reservation) => {
    const {
      requestHash: digest,
      reservedCostMicros,
      state,
      resultHash,
      chargedCostMicros,
      reservedAt,
      dispatchedAt,
      settledAt,
      ...r
    } = reservation;
    if (
      (chargedCostMicros !== undefined &&
        ((state !== "consumed" &&
          !(state === "not_sent" && chargedCostMicros === 0)) ||
          chargedCostMicros > reservedCostMicros)) ||
      !validResource(r) ||
      digest !== (await requestHash(r)) ||
      !Number.isFinite(Date.parse(reservedAt)) ||
      (state === "reserved") !== (resultHash === null) ||
      (state === "reserved") !== (settledAt === null) ||
      (dispatchedAt !== null &&
        Date.parse(dispatchedAt) < Date.parse(reservedAt)) ||
      (settledAt !== null &&
        Date.parse(settledAt) <
          Math.max(
            Date.parse(reservedAt),
            Date.parse(dispatchedAt ?? reservedAt),
          )) ||
      (state === "not_sent" && dispatchedAt !== null)
    )
      throw new IntakeError("UNAVAILABLE", 503);
  });
const stateSchema = z
  .object({
    schemaVersion: z.literal("platform-ai-budget-v2"),
    policyHash: sha256,
    revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    reservations: z.array(reservationSchema).max(1000),
  })
  .strict()
  .refine(
    (s) =>
      new Set(s.reservations.map((r) => r.attemptId)).size ===
      s.reservations.length,
  );
type BudgetState = z.infer<typeof stateSchema>;
export const parsePlatformBudgetState = async (raw: string) => {
  try {
    if (raw.length > 1_000_000) throw new IntakeError("UNAVAILABLE", 503);
    return await stateSchema.parseAsync(JSON.parse(raw));
  } catch {
    throw new DailyUsageError("UNAVAILABLE", 503);
  }
};
const budgetCost = (r: BudgetState["reservations"][number]) =>
  BigInt(
    r.state === "not_sent"
      ? 0
      : r.state === "consumed"
        ? (r.chargedCostMicros ?? r.reservedCostMicros)
        : r.reservedCostMicros,
  );

export interface BudgetStateStore {
  read(approvalId: string): Promise<string | null>;
  compareAndSwap(
    approvalId: string,
    previous: string | null,
    next: string,
  ): Promise<boolean>;
}

// Existing supplied D1 only, separate private keys, no schema/resource creation.
const d1Stores = new WeakMap<object, D1Database>();
export function budgetStoreDatabase(
  store: BudgetStateStore,
): D1Database | undefined {
  return d1Stores.get(store);
}
const guardBindings = new WeakMap<
  object,
  {
    policy: FiniteBudgetPolicy | null;
    policyHash: Promise<string> | null;
    store?: BudgetStateStore;
  }
>();
export function assertBudgetStoreDatabase(
  store: BudgetStateStore,
  database: D1Database,
): void {
  if (d1Stores.get(store) !== database)
    throw new IntakeError("MODEL_DISABLED", 503);
}
export async function platformBudgetGuardBinding(
  guard: FiniteBudgetGuard,
  database: D1Database,
) {
  const binding = guardBindings.get(guard);
  if (
    !binding?.policy ||
    binding.policy.currency !== "CNY" ||
    binding.policy.approvalId !== APPROVED_PLATFORM_AI_LIMITS.approvalId ||
    !binding.store ||
    !binding.policyHash
  )
    throw new IntakeError("MODEL_DISABLED", 503);
  assertBudgetStoreDatabase(binding.store, database);
  return Object.freeze({
    approvalId: binding.policy.approvalId,
    currency: binding.policy.currency,
    poolKey: `stage2-budget:${binding.policy.approvalId}`,
    policyHash: await binding.policyHash,
    scopeDigest: await requestHash(binding.policy),
  });
}
export class D1BudgetStateStore implements BudgetStateStore {
  constructor(private readonly db: D1Database) {
    d1Stores.set(this, db);
  }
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
  prepareCompareAndSwap(id: string, previous: string | null, next: string) {
    // A terminal upload may have been quarantined between slot claim and
    // execution. Enforce both replay fences even on paths without a scan slot.
    if (previous === null && id.startsWith("execution.")) {
      const operation = id.slice("execution.".length);
      return this.db.prepare(
        `INSERT INTO workbench_snapshot(id,payload) SELECT ?,?
         WHERE NOT EXISTS (SELECT 1 FROM workbench_snapshot WHERE id IN
          (?, 'stage2-budget:scan-reconcile-attempt.'||json_extract(?,'$.attemptId')))
         ON CONFLICT(id) DO NOTHING`,
      ).bind(this.key(id),next,"stage2-budget:scan-reconcile-operation."+operation,next);
    }
    return previous === null
      ? this.db
          .prepare(
            "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
          )
          .bind(this.key(id), next)
      : this.db
          .prepare(
            "UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=?",
          )
          .bind(next, this.key(id), previous);
  }
  async compareAndSwap(id: string, previous: string | null, next: string) {
    const result = await this.prepareCompareAndSwap(id, previous, next).run();
    if (!result.success || ![0, 1].includes(result.meta.changes))
      throw new IntakeError("UNAVAILABLE", 503, true);
    return result.meta.changes === 1;
  }
}

// This is a money reservation, not live authorization or price proof. CNY and
// XTS policies can both be tested offline; neither can enable a transport.
export class FiniteBudgetGuard {
  private readonly policy: FiniteBudgetPolicy | null;
  private readonly policyHash: Promise<string> | null;
  constructor(
    private readonly options: {
      policy?: FiniteBudgetPolicy;
      store?: BudgetStateStore;
      now?: () => Date;
      // The configured runtime uses the existing daily ledger and code limits.
      // Historical finite-policy fixtures retain their original validation.
      runtime?: boolean;
      externalAccounting?: boolean;
      dailyUsage?: {
        ledger: D1DailyUsage;
        resolve: (
          input: ApprovalRequest | ResourceApprovalRequest,
          signal?: AbortSignal,
        ) => Promise<{ principalKey: string; questions: number }>;
      };
      // Strictly synthetic: production construction has no such configuration.
      syntheticLunaPricing?: {
        priceRevision: string;
        syntheticCnyMicrosPerUsd: number;
      };
      reviewedLunaPricing?: ReviewedLunaPricing;
    } = {},
  ) {
    options = Object.freeze({
      ...options,
      ...(options.syntheticLunaPricing
        ? {
            syntheticLunaPricing: Object.freeze({
              ...options.syntheticLunaPricing,
            }),
          }
        : {}),
      ...(options.reviewedLunaPricing
        ? {
            reviewedLunaPricing: Object.freeze({
              ...options.reviewedLunaPricing,
            }),
          }
        : {}),
    });
    this.options = options;
    this.policy = options.policy ? policySchema.parse(options.policy) : null;
    if (
      ((options.runtime || options.externalAccounting) &&
        !options.dailyUsage) ||
      (options.dailyUsage &&
        (!["CNY", "USD"].includes(this.policy?.currency ?? "") ||
          d1Stores.get(options.store!) !== options.dailyUsage.ledger.database))
    )
      throw new IntakeError("MODEL_DISABLED", 503);
    if (this.policy) {
      this.policy.intakeIds = Object.freeze([
        ...this.policy.intakeIds,
      ]) as string[];
      if (this.policy.resourceScopes)
        this.policy.resourceScopes = Object.freeze(
          this.policy.resourceScopes.map((scope) =>
            Object.freeze({ ...scope }),
          ),
        ) as ResourceScope[];
      Object.freeze(this.policy);
    }
    if (
      this.policy &&
      (this.policy.perCallCostMicros > this.policy.maxTotalCostMicros ||
        new Set(this.policy.intakeIds).size !== this.policy.intakeIds.length ||
        (!options.runtime &&
          !this.policy.intakeIds.length &&
          !this.policy.resourceScopes?.length) ||
        (this.policy.resourceScopes &&
          new Set(this.policy.resourceScopes.map((r) => r.kind + ":" + r.id))
            .size !== this.policy.resourceScopes.length) ||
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
    if (monetaryPolicy)
      delete (monetaryPolicy as Partial<FiniteBudgetPolicy>).resourceScopes;
    this.policyHash = monetaryPolicy ? requestHash(monetaryPolicy) : null;
    guardBindings.set(this, {
      policy: this.policy,
      policyHash: this.policyHash,
      store: options.store,
    });
  }
  private now() {
    return (this.options.now?.() ?? new Date()).toISOString();
  }
  assertReviewedLunaPricing(expected: ReviewedLunaPricing): void {
    const actual = this.options.reviewedLunaPricing;
    if (
      !actual ||
      Object.keys(expected).some(
        (key) =>
          actual[key as keyof ReviewedLunaPricing] !==
          expected[key as keyof ReviewedLunaPricing],
      ) ||
      Object.keys(actual).length !== Object.keys(expected).length
    )
      throw new IntakeError("MODEL_DISABLED", 503);
  }
  private dailyCost(state: BudgetState, now: string) {
    const day = budgetDay(now);
    return state.reservations.reduce((total, r) => {
      // In-flight/unknown usage holds every current day. Once settled, charge
      // every touched Beijing date, including dispatch and delayed settlement.
      // This deliberately over-reserves a cross-midnight request, never loses
      // its actual send/completion day or relies on a caller's timestamps.
      const held =
        r.state !== "not_sent" &&
        (["reserved", "unknown"].includes(r.state) ||
          (budgetDay(r.reservedAt) <= day && day <= budgetDay(r.settledAt!)));
      return total + (held ? budgetCost(r) : BigInt(0));
    }, BigInt(0));
  }
  private async read(attemptId?: string, signal?: AbortSignal) {
    checkActive(signal);
    const policy = this.policy;
    if (!policy || !this.options.store)
      throw new IntakeError("MODEL_DISABLED", 503);
    const hash = (await this.policyHash)!;
    checkActive(signal);
    const raw = this.options.dailyUsage
      ? null
      : await this.options.store.read(policy.approvalId);
    checkActive(signal);
    let state: BudgetState =
      raw === null
        ? {
            schemaVersion: "platform-ai-budget-v2",
            policyHash: hash,
            revision: 0,
            reservations: [],
          }
        : await parsePlatformBudgetState(raw);
    checkActive(signal);
    if (this.options.dailyUsage) {
      const row = await this.options.dailyUsage.ledger.budgetAttempt(
        attemptId!,
        signal,
      );
      checkActive(signal);
      let binding: z.infer<typeof bindingSchema>;
      try {
        binding = bindingSchema.parse(JSON.parse(row.budget_binding!));
      } catch {
        throw new IntakeError("UNAVAILABLE", 503);
      }
      if (
        (binding.accounting === "external") !==
        (row.reservedCostMicros === 0)
      )
        throw new IntakeError("UNAVAILABLE", 503);
      const r = binding.request;
      const digest = await requestHash(r);
      checkActive(signal);
      state = await stateSchema.parseAsync({
        schemaVersion: "platform-ai-budget-v2",
        policyHash: binding.policyHash ?? hash,
        revision: 0,
        reservations: [
          {
            ...r,
            requestHash: digest,
            reservedCostMicros: row.reservedCostMicros,
            reservedAt: row.reserved_at!,
            dispatchedAt: row.sent_at,
            settledAt: row.settled_at,
            state:
              row.state === "settled"
                ? "consumed"
                : row.state === "sent"
                  ? "reserved"
                  : row.state,
            resultHash: row.result_hash,
            ...(row.charged_cost_micros !== null
              ? { chargedCostMicros: row.charged_cost_micros }
              : {}),
          },
        ],
      });
      checkActive(signal);
    }
    if (
      !this.options.runtime &&
      (state.policyHash !== hash ||
        state.reservations.length > policy.maxCalls ||
        (!this.options.externalAccounting &&
          state.reservations.reduce(
            (total, r) => total + budgetCost(r),
            BigInt(0),
          ) > BigInt(policy.maxTotalCostMicros)) ||
        state.reservations.some(
          (r) =>
            (!this.options.externalAccounting &&
              r.reservedCostMicros !== policy.perCallCostMicros) ||
            r.inputBytes > policy.maxInputBytes ||
            r.maxOutputTokens > policy.maxOutputTokens,
        ))
    )
      throw new IntakeError("UNAVAILABLE", 503);
    return { raw, state };
  }
  approveRequest = async (
    input: ApprovalRequest,
  ): Promise<LiveApproval | null> => {
    try {
      return await this.approve(input);
    } catch (error) {
      // reserve() checks the same attempt and confirms it is not reserved or
      // sent before returning a quota refusal. No model transport was reached.
      // Keep this proof distinct from an unknown provider/ledger outcome.
      if (error instanceof DailyUsageError && error.code === "USAGE_LIMIT")
        throw new ModelNotSentError("USAGE_LIMIT", 429, true);
      throw error;
    }
  };
  approveResourceRequest = async (
    input: ResourceApprovalRequest,
  ): Promise<LiveApproval | null> => this.approve(input);
  private async usage(
    input: z.infer<typeof requestSchema>,
    digest: string,
    signal?: AbortSignal,
  ): Promise<DailyUsageRequest> {
    checkActive(signal);
    const request: DailyUsageRequest = {
      ...(await this.options.dailyUsage!.resolve(
        input as ApprovalRequest | ResourceApprovalRequest,
        signal,
      )),
      attemptId: input.attemptId,
      requestHash: digest,
      purpose: input.resource ? "practice" : "upload",
      reservedCostMicros: this.options.externalAccounting
        ? 0
        : input.budgetCurrency === "USD"
          ? input.quoteCostMicros!
          : this.policy!.perCallCostMicros,
      budgetBinding: this.options.externalAccounting
        ? JSON.stringify({ request: input, accounting: "external" })
        : encodeBudgetBinding(
            input,
            this.options.runtime ? undefined : (await this.policyHash)!,
          ),
    };
    checkActive(signal);
    return this.options.runtime || this.options.externalAccounting
      ? this.options.dailyUsage!.ledger.preserveBudgetBinding(request, signal)
      : request;
  }
  private async write(
    raw: string | null,
    state: BudgetState,
    reservation: BudgetState["reservations"][number],
    action: "reserve" | "beforeSend" | "settle",
    billing?: BudgetResult["billing"],
    signal?: AbortSignal,
  ) {
    checkActive(signal);
    if (!this.options.dailyUsage)
      return this.options.store!.compareAndSwap(
        this.policy!.approvalId,
        raw,
        JSON.stringify(state),
      );
    const request =
      action === "settle"
        ? await this.options.dailyUsage.ledger.settlementRequest(
            reservation.attemptId,
            reservation.requestHash,
          )
        : await this.usage(
            parseBudgetRequest(reservation),
            reservation.requestHash,
            signal,
          );
    checkActive(signal);
    const ledger = this.options.dailyUsage.ledger;
    if (action === "settle")
      await ledger.settle(
        request,
        {
          billing: billing!,
          ...(reservation.chargedCostMicros !== undefined
            ? { chargedCostMicros: reservation.chargedCostMicros }
            : {}),
          resultHash: reservation.resultHash!,
        },
        false,
      );
    else if (action === "beforeSend")
      await ledger.beforeSend(request, signal, false);
    else await ledger.reserve(request, undefined, false);
    return true;
  }
  private async approve(
    input: ApprovalRequest | ResourceApprovalRequest,
  ): Promise<LiveApproval | null> {
    const policy = this.policy;
    const now = this.now();
    const parsed = requestSchema.safeParse(input);
    if (
      !policy ||
      !this.options.store ||
      !parsed.success ||
      (parsed.success &&
        (this.policy.currency === "USD"
          ? parsed.data.model !== "gpt-6-luna" ||
            parsed.data.budgetCurrency !== "USD" ||
            (this.options.externalAccounting
              ? parsed.data.quoteCostMicros !== undefined
              : !parsed.data.quoteCostMicros) ||
            (!this.options.runtime && parsed.data.quoteCostMicros! > 5_000_000)
          : parsed.data.budgetCurrency !== undefined ||
            parsed.data.quoteCostMicros !== undefined)) ||
      (parsed.success &&
        (parsed.data.model === "gpt-6-luna"
          ? !(
              this.options.reviewedLunaPricing ||
              (!this.options.runtime && this.options.syntheticLunaPricing)
            ) ||
            parsed.data.priceRevision !==
              (
                this.options.reviewedLunaPricing ??
                this.options.syntheticLunaPricing
              )?.priceRevision ||
            (this.options.reviewedLunaPricing &&
              (parsed.data.fxRevision !==
                this.options.reviewedLunaPricing.fxRevision ||
                parsed.data.fxCnyMicrosPerUsdUpper !==
                  this.options.reviewedLunaPricing.fxCnyMicrosPerUsdUpper))
          : parsed.data.priceRevision !== undefined ||
            parsed.data.fxRevision !== undefined ||
            parsed.data.fxCnyMicrosPerUsdUpper !== undefined)) ||
      (!this.options.runtime &&
        Date.parse(policy.expiresAt) <= Date.parse(now)) ||
      !validResource(parsed.data) ||
      (parsed.data.resource
        ? !policy.resourceScopes?.some(
            (r) =>
              r.kind === parsed.data.resource!.kind &&
              r.id === parsed.data.resource!.id,
          )
        : !policy.intakeIds.includes(parsed.data.intakeId!)) ||
      parsed.data.inputBytes > policy.maxInputBytes ||
      parsed.data.maxOutputTokens > policy.maxOutputTokens
    )
      return null;
    const digest = await requestHash(parsed.data);
    if (this.options.dailyUsage) {
      const usage = await this.usage(parsed.data, digest);
      const receipt = await this.options.dailyUsage.ledger.reserve(
        usage,
        this.options.runtime ? undefined : policy,
        false,
      );
      if (receipt.state !== "reserved") return null;
      return {
        ...this.approval(),
        reservedCostMicros: usage.reservedCostMicros,
      };
    }
    for (let tries = 0; tries < 8; tries++) {
      const { raw, state } = await this.read();
      const previous = state.reservations.find(
        (r) => r.attemptId === parsed.data.attemptId,
      );
      if (previous && previous.requestHash !== digest)
        throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      if (!previous) {
        const held = state.reservations.reduce(
          (total, r) => total + budgetCost(r),
          BigInt(0),
        );
        const daily = this.dailyCost(state, now);
        const acceptance = state.reservations.reduce(
          (total, r) =>
            total +
            (r.state !== "not_sent" && r.budgetStage === "acceptance"
              ? budgetCost(r)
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
          dispatchedAt: null,
          settledAt: null,
          state: "reserved",
          resultHash: null,
        });
        state.revision++;
        if (
          !(await this.write(raw, state, state.reservations.at(-1)!, "reserve"))
        )
          continue;
      } else if (previous.state !== "reserved") return null;
      return this.approval();
    }
    throw new IntakeError("UNAVAILABLE", 503, true);
  }
  private approval(): LiveApproval {
    return {
      approved: true,
      currency: this.policy!.currency,
      approvalId: this.policy!.approvalId,
      reservedCostMicros: this.policy!.perCallCostMicros,
      expiresAt: this.policy!.expiresAt,
    };
  }
  private matching(state: BudgetState, input: BudgetStart) {
    const reservation = state.reservations.find(
      (r) => r.attemptId === input.attemptId,
    );
    if (
      !reservation ||
      input.approvalId !== this.policy?.approvalId ||
      reservation.intakeId !== input.intakeId ||
      reservation.resource?.kind !== input.resource?.kind ||
      reservation.resource?.id !== input.resource?.id ||
      reservation.ownerId !== input.ownerId ||
      reservation.payloadHash !== input.payloadHash ||
      reservation.sourceFingerprint !== input.sourceFingerprint ||
      reservation.operationId !== input.operationId ||
      reservation.reservedCostMicros !== input.reservedCostMicros ||
      reservation.model !== input.model ||
      reservation.priceRevision !== input.priceRevision ||
      reservation.fxRevision !== input.fxRevision ||
      reservation.fxCnyMicrosPerUsdUpper !== input.fxCnyMicrosPerUsdUpper ||
      (input.model === DEEPSEEK_MODEL
        ? input.provider !== "deepseek"
        : input.provider !== "openai" ||
          !(
            this.options.reviewedLunaPricing ||
            (!this.options.runtime && this.options.syntheticLunaPricing)
          ))
    )
      throw new IntakeError("UNAVAILABLE", 503);
    return reservation;
  }
  private async settle(input: BudgetResult) {
    const digest = await requestHash(input);
    for (let tries = 0; tries < 8; tries++) {
      const { raw, state } = await this.read(input.attemptId);
      const reservation = this.matching(state, input);
      if (reservation.resultHash !== null) {
        if (reservation.resultHash !== digest)
          throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
        return;
      }
      if (
        !["not_sent", "reported", "unknown"].includes(input.billing) ||
        state.revision === Number.MAX_SAFE_INTEGER ||
        (input.billing === "not_sent" && reservation.dispatchedAt !== null)
      )
        throw new IntakeError("UNAVAILABLE", 503);
      const now = this.now();
      if (
        Date.parse(now) <
        Math.max(
          Date.parse(reservation.reservedAt),
          Date.parse(reservation.dispatchedAt ?? reservation.reservedAt),
        )
      )
        throw new IntakeError("UNAVAILABLE", 503);
      reservation.state =
        input.billing === "reported" ? "consumed" : input.billing;
      if (
        input.billing === "reported" &&
        ["CNY", "USD"].includes(this.policy!.currency)
      ) {
        const u = input.usage;
        // D1 v12 requires numeric columns on completion. The external binding
        // distinguishes these structural zeros from a provider charge of zero.
        const cost = reservation.reservedCostMicros === 0
          ? (input.provider === "openai" ? validLunaUsage(u) : validDeepSeekUsage(u)) ? 0 : null
          : this.options.reviewedLunaPricing && input.provider === "openai"
            ? reviewedLunaUsageCost(u, this.options.reviewedLunaPricing)
            : input.provider === "openai" &&
                input.model === "gpt-6-luna" &&
                this.options.syntheticLunaPricing &&
                u?.provider === "openai" &&
                u.model === "gpt-6-luna" &&
                u.promptTokens !== null &&
                u.completionTokens !== null &&
                u.totalTokens !== null &&
                Number.isSafeInteger(u.promptTokens + u.completionTokens) &&
                u.totalTokens === u.promptTokens + u.completionTokens &&
                (u.reasoningTokens === null ||
                  (Number.isSafeInteger(u.reasoningTokens) &&
                    u.reasoningTokens >= 0 &&
                    u.reasoningTokens <= u.completionTokens)) &&
                (u.cacheHitTokens === null ||
                  (Number.isSafeInteger(u.cacheHitTokens) &&
                    u.cacheHitTokens >= 0 &&
                    u.cacheHitTokens <= u.promptTokens)) &&
                (u.cacheWriteTokens == null ||
                  (Number.isSafeInteger(u.cacheWriteTokens) &&
                    u.cacheWriteTokens >= 0 &&
                    u.cacheWriteTokens <= u.promptTokens &&
                    (u.cacheHitTokens === null ||
                      u.cacheWriteTokens + u.cacheHitTokens <=
                        u.promptTokens))) &&
                u.cacheMissTokens === null
              ? quoteLunaSynthetic({
                  inputUpperTokens: Math.max(1, u.promptTokens),
                  outputUpperTokens: Math.max(1, u.completionTokens),
                  syntheticCnyMicrosPerUsd:
                    this.options.syntheticLunaPricing.syntheticCnyMicrosPerUsd,
                }).costMicros
              : deepSeekUsageCostMicros(input.usage);
        if (cost === null || cost > reservation.reservedCostMicros)
          throw new IntakeError("UNAVAILABLE", 503);
        reservation.chargedCostMicros = cost;
      }
      reservation.resultHash = digest;
      reservation.settledAt = now;
      state.revision++;
      if (await this.write(raw, state, reservation, "settle", input.billing))
        return;
    }
    throw new IntakeError("UNAVAILABLE", 503, true);
  }
  private async dispatch(input: BudgetStart, signal?: AbortSignal) {
    for (let tries = 0; tries < 8; tries++) {
      const { raw, state } = await this.read(input.attemptId, signal);
      checkActive(signal);
      const reservation = this.matching(state, input);
      const now = this.now();
      if (
        reservation.state !== "reserved" ||
        reservation.dispatchedAt !== null ||
        Date.parse(now) < Date.parse(reservation.reservedAt) ||
        (!this.options.runtime &&
          Date.parse(this.policy!.expiresAt) <= Date.parse(now)) ||
        state.revision === Number.MAX_SAFE_INTEGER ||
        (!this.options.dailyUsage &&
          this.policy!.maxDailyCostMicros !== undefined &&
          this.dailyCost(state, now) > BigInt(this.policy!.maxDailyCostMicros))
      )
        throw new IntakeError("MODEL_DISABLED", 503);
      reservation.dispatchedAt = now;
      state.revision++;
      const written = await this.write(
        raw,
        state,
        reservation,
        "beforeSend",
        undefined,
        signal,
      );
      checkActive(signal);
      if (written) return;
    }
    throw new IntakeError("UNAVAILABLE", 503, true);
  }
  assertSendPeriod(input: { attemptId: string }): void {
    if (this.options.dailyUsage)
      this.options.dailyUsage.ledger.assertSendPeriod(input.attemptId);
  }
  markTransportStarted(input: { attemptId: string }): void {
    this.options.dailyUsage?.ledger.markTransportStarted(input.attemptId);
  }
  async confirmNotSent(input: BudgetStart): Promise<void> {
    if (!this.options.dailyUsage) throw new IntakeError("UNAVAILABLE", 503);
    const { state } = await this.read(input.attemptId);
    const reservation = this.matching(state, input);
    const request = await this.options.dailyUsage.ledger.settlementRequest(
      reservation.attemptId,
      reservation.requestHash,
    );
    await this.options.dailyUsage.ledger.confirmNotSent(request);
  }
  wrapLedger(ledger: DraftAttemptLedger): DraftAttemptLedger {
    return this.wrap<DraftAttemptStart, DraftAttemptResult>(ledger);
  }
  wrapResourceLedger(ledger: PlatformBudgetLedger): PlatformBudgetLedger {
    return this.wrap<PlatformBudgetAttemptStart, PlatformBudgetAttemptResult>(
      ledger,
    );
  }
  private wrap<S extends BudgetStart, R extends BudgetResult>(ledger: {
    begin(input: S): Promise<void>;
    beforeSend?(input: S, signal?: AbortSignal): Promise<void>;
    finish(input: R): Promise<void>;
  }) {
    return {
      begin: async (input: S) => {
        const { state } = await this.read(input.attemptId);
        const reservation = this.matching(state, input);
        if (
          reservation.state !== "reserved" ||
          reservation.dispatchedAt !== null
        )
          throw new IntakeError("UNAVAILABLE", 503);
        await ledger.begin(input);
      },
      beforeSend: async (input: S, signal?: AbortSignal) => {
        // Runs after the potentially delayed audit begin and immediately
        // before dispatch. A reservation remains held throughout the gap.
        checkActive(signal);
        await ledger.beforeSend?.(input, signal);
        checkActive(signal);
        await this.dispatch(input, signal);
      },
      finish: async (input: R) => {
        const { state } = await this.read(input.attemptId);
        const reservation = this.matching(state, input);
        if (
          reservation.resultHash !== null &&
          reservation.resultHash !== (await requestHash(input))
        )
          throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
        if (
          input.billing === "not_sent" &&
          (reservation.dispatchedAt !== null ||
            input.usage !== null ||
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

// Compatibility fields required by the older adapter contract are not runtime
// gates: RuntimePlatformBudgetGuard ignores expiry, call-count and acceptance
// limits. The live daily/monthly ledger authorizes spending.
export const RUNTIME_PLATFORM_BUDGET_POLICY: FiniteBudgetPolicy = Object.freeze(
  {
    approvalId: APPROVED_PLATFORM_AI_LIMITS.approvalId,
    currency: "CNY",
    model: DEEPSEEK_MODEL,
    intakeIds: [],
    expiresAt: "9999-12-31T23:59:59.999Z",
    maxCalls: 1000,
    maxDailyCostMicros: APPROVED_PLATFORM_AI_LIMITS.maxDailyCostMicros,
    maxTotalCostMicros: APPROVED_PLATFORM_AI_LIMITS.maxTotalCostMicros,
    maxAcceptanceCostMicros:
      APPROVED_PLATFORM_AI_LIMITS.maxAcceptanceCostMicros,
    perCallCostMicros: 1_000_000,
    maxInputBytes: DEEPSEEK_REQUEST_LIMITS.requestBytes,
    maxOutputTokens: DEEPSEEK_REQUEST_LIMITS.outputTokens,
  },
);
export const RUNTIME_USD_BUDGET_POLICY: FiniteBudgetPolicy = Object.freeze({
  ...RUNTIME_PLATFORM_BUDGET_POLICY,
  currency: "USD",
  maxDailyCostMicros: 5_000_000,
  maxTotalCostMicros: 100_000_000,
});
type GuardOptions = NonNullable<
  ConstructorParameters<typeof FiniteBudgetGuard>[0]
>;
export class RuntimePlatformBudgetGuard extends FiniteBudgetGuard {
  constructor(
    options: Omit<GuardOptions, "runtime" | "dailyUsage"> & {
      dailyUsage: NonNullable<GuardOptions["dailyUsage"]>;
    },
  ) {
    super({
      ...options,
      runtime: true,
      policy: {
        ...RUNTIME_PLATFORM_BUDGET_POLICY,
        ...options.policy,
        approvalId: RUNTIME_PLATFORM_BUDGET_POLICY.approvalId,
        currency: options.policy?.currency === "USD" ? "USD" : "CNY",
        expiresAt: RUNTIME_PLATFORM_BUDGET_POLICY.expiresAt,
        maxCalls: RUNTIME_PLATFORM_BUDGET_POLICY.maxCalls,
        maxDailyCostMicros:
          options.policy?.currency === "USD"
            ? RUNTIME_USD_BUDGET_POLICY.maxDailyCostMicros
            : RUNTIME_PLATFORM_BUDGET_POLICY.maxDailyCostMicros,
        maxTotalCostMicros: RUNTIME_PLATFORM_BUDGET_POLICY.maxTotalCostMicros,
        maxAcceptanceCostMicros:
          RUNTIME_PLATFORM_BUDGET_POLICY.maxAcceptanceCostMicros,
      },
    });
  }
}
