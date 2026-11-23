import type { z } from "zod";
import {
  CONTRACT_VERSION,
  failedTextBatchRetryQuoteSchema,
  retryFailedTextBatchSchema,
} from "../stage2-contracts";
import { requestHash } from "./primitives";

export const FAILED_TEXT_BATCH_RETRY_ROUTE =
  "/intake/retry-failed-text-batch" as const;
export const FAILED_TEXT_BATCH_RETRY_QUOTE_PATH =
  "failed-text-batch-retry" as const;

const finishReasons = [
  "stop",
  "length",
  "content_filter",
  "tool_calls",
  "other",
] as const;
export type FailedTextBatchFinishReason = (typeof finishReasons)[number];

export type FailedTextBatchExecution = {
  state?: string;
  receipt?: unknown;
    result?: {
      billing?: string;
      code?: string;
      chargedCostMicros?: number;
      usage?: { completionTokens?: number | null };
    };
  failurePhase?: string;
  failureDiagnostic?: {
    validationStage?: string;
    reason?: string;
    finishReason?: string;
    contentChars?: number;
  };
  attemptId?: string;
};

export function settledValidationExecution(
  parsed: FailedTextBatchExecution | null | undefined,
): parsed is FailedTextBatchExecution & {
  state: "unknown";
  result: { billing: "reported"; code: "UNSAFE_OUTPUT" };
  failurePhase: "response_validation";
  attemptId: string;
} {
  return (
    !!parsed &&
    parsed.state === "unknown" &&
    parsed.result?.billing === "reported" &&
    parsed.result.code === "UNSAFE_OUTPUT" &&
    parsed.failurePhase === "response_validation" &&
    typeof parsed.attemptId === "string"
  );
}

export function recoverableCaptureExecution(
  parsed: FailedTextBatchExecution | null | undefined,
): boolean {
  return settledValidationExecution(parsed) && parsed.receipt !== undefined;
}

export function unknownBillingExecution(
  parsed: FailedTextBatchExecution | null | undefined,
): boolean {
  return (
    !!parsed &&
    parsed.receipt === undefined &&
    parsed.state === "unknown" &&
    parsed.result?.billing === "unknown"
  );
}

export async function failedTextBatchRetryFingerprint(input: {
  ownerId: string;
  intakeId: string;
  revision: string;
  parentOperationId: string;
  batchIndex: number;
  failedOperationId: string;
  failedAttemptId: string;
  sourceHash: string;
  planHash: string;
  originalSha256: string;
  grantRevision: string;
}): Promise<string> {
  return requestHash({
    namespace: "unnc-text-batch-settled-validation-quote-v1",
    ...input,
  });
}

export function safeFinishReason(
  value: unknown,
): FailedTextBatchFinishReason | null {
  if (value === "stop" || value === "length" || value === "content_filter")
    return value;
  if (value === "tool_calls") return value;
  if (typeof value === "string" && value.length > 0 && value.length <= 32)
    return "other";
  return null;
}

export function formatMicrosYuan(micros: number): string {
  if (!Number.isSafeInteger(micros) || micros < 0) return "未知";
  return `¥${(micros / 1_000_000).toFixed(2)}`;
}

export function failedTextBatchRetryCopy(
  quote: z.infer<typeof failedTextBatchRetryQuoteSchema>,
) {
  const daily =
    quote.remaining?.dailyCostMicros ?? quote.maxDailyCostMicros;
  const monthly =
    quote.remaining?.monthlyCostMicros ?? quote.maxMonthlyCostMicros;
  return {
    title: "只重做失败的这一批",
    unrefunded: "上一笔已结算费用不会退回。",
    newCharge: quote.captureRecoverable
      ? "将尝试恢复已保存结果，不会新增模型调用。"
      : "确认后才会新增一次模型调用和费用预占。取消或关闭则不会新发。",
    dailyCap: `当日剩余额度上限 ${daily} micros（${formatMicrosYuan(daily)}）`,
    monthlyCap: `本月剩余额度上限 ${monthly} micros（${formatMicrosYuan(monthly)}）`,
    previousCharge:
      quote.previousChargedMicros === null
        ? "上次已结算金额未知。"
        : `上次已结算 ${quote.previousChargedMicros} micros（${formatMicrosYuan(quote.previousChargedMicros)}）。`,
    outputCap: `文字批输出上限 ${quote.maxOutputTokens} token。低于该上限不能排除 length 截断。`,
    syntax:
      quote.reason === null
        ? "无法从已保存记录还原具体语法位置。"
        : `已保存的结构类别是 ${quote.reason}。这不能证明历史响应含有未转义换行。`,
    confirm: quote.captureRecoverable
      ? "确认恢复这一批"
      : "确认新增费用并重做这一批",
    cancel: "取消",
  };
}

export function buildFailedTextBatchRetryConfirm(
  quote: z.infer<typeof failedTextBatchRetryQuoteSchema>,
  operationId: string,
): z.infer<typeof retryFailedTextBatchSchema> {
  if (
    !quote.eligible ||
    quote.failedOperationId === null ||
    quote.failedAttemptId === null ||
    quote.batchIndex === null ||
    quote.fingerprint === null
  )
    throw new Error("INELIGIBLE");
  return {
    contractVersion: CONTRACT_VERSION,
    operationId,
    intakeId: quote.intakeId,
    expectedRevision: quote.revision,
    failedOperationId: quote.failedOperationId,
    failedAttemptId: quote.failedAttemptId,
    batchIndex: quote.batchIndex,
    fingerprint: quote.fingerprint,
    acceptNewCharge: true,
    acknowledgedUnrefunded: true,
  };
}
