import {
  createModelExecutor,
  consumeSettledIntakeFailure,
} from "../model-execution";
import { createProductionDeepSeekTransport } from "../production-deepseek";
import { createProductionOpenAITransport } from "../production-openai";
import {
  createConfiguredModelEvidenceRoot,
  createReviewedModelProofAuthority,
  issueModelExecutionPermit,
  prepareModelRequest,
  quoteModelRequest,
  reviewedLunaPricing,
} from "../model-request-proof";
import { validLunaUsage } from "../openai-luna-offline";
import {
  validDeepSeekUsage,
  type DraftAttemptLedger,
} from "../intake/deepseek";
import {
  D1BudgetStateStore,
  RuntimePlatformBudgetGuard,
  RUNTIME_PLATFORM_BUDGET_POLICY,
  RUNTIME_USD_BUDGET_POLICY,
} from "../intake/budget";
import { D1DailyUsage } from "../intake/daily-usage";
import { account, requestHash } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import type { TrustedPrincipal } from "../../lib/stage2-contracts";
import type { Batch } from "../../lib/exams/contract";
import { normalizeExamContent } from "./fractions";
import { templates, languageTemplates, type generation } from "./generate";

export type ExamEnvironment = {
  DB: D1Database;
  MODEL_PROVIDER?: string;
  GRADER_API_KEY?: string;
  OPENAI_API_KEY?: string;
};
const settled = new WeakSet<object>();
const deny = (): never => {
  throw new IntakeError("FORBIDDEN", 403);
};

// These are source-derived drafts, never grades. The executor's intake resource
// is the server-resolved batch, with its own ledger, never a material intake ID.
export async function executeExam(
  env: ExamEnvironment,
  actor: TrustedPrincipal,
  batch: Batch,
  work: ReturnType<typeof generation>,
  authorize: () => Promise<void>,
  beforeSend: () => Promise<void>,
  recover: boolean,
) {
  const db = env.DB,
    owner = account(actor),
    attempt = batch.attempt!;
  const provider = env.MODEL_PROVIDER ?? "deepseek";
  if (provider !== "openai" && provider !== "deepseek")
    throw new IntakeError("MODEL_DISABLED", 503);
  const translating = work.templateId === "exam-language-v1";
  const authority = createReviewedModelProofAuthority(
    await createConfiguredModelEvidenceRoot(
      translating ? languageTemplates : templates,
      provider,
    ),
  );
  const luna = provider === "openai" ? reviewedLunaPricing(authority) : null;
  const request = await prepareModelRequest(authority, {
    actor,
    purpose: "intake_draft",
    templateId: work.templateId,
    operationId: attempt.operation,
    attemptId: attempt.id,
    resource: { kind: "intake", id: batch.id },
    source: {
      kind: "text",
      text: work.source,
      originalSha256: await requestHash(batch.sources.map((s) => s.digest)),
    },
    maxOutputTokens: translating
      ? Math.min(8192, Math.max(512, work.source.length * 2))
      : 8192,
  });
  const store = new D1BudgetStateStore(db);
  const guard = new RuntimePlatformBudgetGuard({
    store,
    externalAccounting: true,
    policy: {
      ...(luna ? RUNTIME_USD_BUDGET_POLICY : RUNTIME_PLATFORM_BUDGET_POLICY),
      intakeIds: [batch.id],
    },
    ...(luna ? { reviewedLunaPricing: luna } : {}),
    dailyUsage: {
      ledger: new D1DailyUsage(db, {
        settledUsdLimits: true,
        disableMonetaryLimits: true,
      }),
      async resolve(input) {
        if (
          !("intakeId" in input) ||
          input.intakeId !== batch.id ||
          input.attemptId !== attempt.id ||
          input.operationId !== attempt.operation
        )
          return deny();
        return { principalKey: "native:" + owner, questions: 0 };
      },
    },
  });
  const ledger: DraftAttemptLedger = {
    async begin(start) {
      if (
        start.attemptId !== attempt.id ||
        start.operationId !== attempt.operation ||
        start.intakeId !== batch.id
      )
        deny();
      const r = await db
        .prepare(
          `INSERT INTO exam_attempts(owner_id,batch_id,attempt_id,operation_id,started)
       SELECT owner_id,batch_id,?,?,? FROM exam_batches WHERE owner_id=? AND batch_id=? AND revision=?`,
        )
        .bind(
          attempt.id,
          attempt.operation,
          JSON.stringify(start),
          owner,
          batch.id,
          batch.revision,
        )
        .run();
      if (r.meta.changes !== 1) deny();
    },
    async finish(result) {
      const value = JSON.stringify(result);
      const r = await db
        .prepare(
          `UPDATE exam_attempts SET result=? WHERE owner_id=? AND batch_id=? AND attempt_id=? AND operation_id=? AND (result IS NULL OR result=?)`,
        )
        .bind(
          value,
          owner,
          batch.id,
          result.attemptId,
          result.operationId,
          value,
        )
        .run();
      if (r.meta.changes !== 1) deny();
    },
  };
  const executor = createModelExecutor({
    store,
    guard,
    intakeLedger: ledger,
    externalAccounting: true,
    budgetStage: "standard",
    skipQuoteCostCeiling: true,
    intakeTimeoutMs: 90000,
    transport: luna
      ? createProductionOpenAITransport(env)
      : createProductionDeepSeekTransport(env),
    revalidate: authorize,
    beforeNewSend: beforeSend,
    normalizeIntakeContent: normalizeExamContent,
    cachePurpose: () =>
      translating
        ? "exam_language"
        : !work.unit
          ? "exam_plan"
          : batch.input.mode === "mock"
            ? "exam_mock"
            : "exam_notes",
    async validateOutput(raw) {
      return work.validate(raw, true);
    },
    async verifySettlement({ usage, captureHash }) {
      if (luna ? !validLunaUsage(usage) : !validDeepSeekUsage(usage))
        return null;
      return {
        currency: luna ? "USD" : "CNY",
        chargedCostMicros: 0,
        settlementRef: "external." + captureHash,
      };
    },
  });
  const quote = quoteModelRequest(request, Date.now(), true);
  try {
    const receipt = await executor.execute(
      request,
      quote,
      issueModelExecutionPermit(
        quote,
        new Date(Date.now() + 120000).toISOString(),
      ),
      { capturedOnly: recover },
    );
    return receipt.output as ReturnType<typeof work.validate>;
  } catch (err) {
    if (
      err instanceof Error &&
      consumeSettledIntakeFailure(err, executor, request)
    )
      settled.add(err);
    throw err;
  }
}

export function settledExamFailure(error: unknown) {
  return error instanceof Error && settled.has(error);
}

// Only definitive pre-dispatch or settled invalid responses permit a new
// attempt. A lost acknowledgment recovers from the original capture only.
export async function mayRetry(
  db: D1Database,
  owner: string,
  batch: Batch,
  error: unknown,
) {
  if (settledExamFailure(error)) return true;
  const raw = await new D1BudgetStateStore(db).read(
    "execution." + owner + "." + batch.attempt!.operation,
  );
  if (!raw) return true;
  const record = JSON.parse(raw);
  return (
    record.attemptId === batch.attempt!.id &&
    ["not_sent", "claimed", "reserved"].includes(record.state)
  );
}
