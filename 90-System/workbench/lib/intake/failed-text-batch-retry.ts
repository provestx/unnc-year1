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
  failedAttemptId: string | null;
  sourceHash: string;
  planHash: string;
  originalSha256: string;
  grantRevision: string;
  resumeKind: "capture" | "settled" | "not_sent";
}): Promise<string> {
  return requestHash({
    namespace: "unnc-text-batch-explicit-retry-quote-v1",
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

export function failedTextBatchRetryVisible(item: { state: string }): boolean {
  return item.state === "failed" || item.state === "unknown";
}

export function failedTextBatchRetryCopy(
  quote: z.infer<typeof failedTextBatchRetryQuoteSchema>,
) {
  return {
    title: "只重做失败的这一批",
    newCharge: quote.captureRecoverable
      ? "将尝试恢复已保存结果，不会新增模型调用。"
      : quote.resumeKind === "not_sent"
        ? "上次没有发出。确认后只换这一批的新发送身份再试。取消则不发送。"
        : "确认后才会为这一批创建新的发送身份并继续整理。取消或关闭则不会新发。",
    syntax:
      quote.reason === null
        ? "无法从已保存记录还原具体语法位置。"
        : `已保存的结构类别是 ${quote.reason}。这不能证明历史响应含有未转义换行。`,
    confirm: quote.captureRecoverable
      ? "确认恢复这一批"
      : "确认只重做这一批",
    cancel: "取消",
  };
}

export function failedTextBatchRetryDialogEvent(
  event: "confirm" | "cancel",
  quote: z.infer<typeof failedTextBatchRetryQuoteSchema>,
  operationId: string,
): z.infer<typeof retryFailedTextBatchSchema> | null {
  if (event === "cancel") return null;
  return buildFailedTextBatchRetryConfirm(quote, operationId);
}

export function buildFailedTextBatchRetryConfirm(
  quote: z.infer<typeof failedTextBatchRetryQuoteSchema>,
  operationId: string,
): z.infer<typeof retryFailedTextBatchSchema> {
  if (
    !quote.eligible ||
    quote.failedOperationId === null ||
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
  };
}
