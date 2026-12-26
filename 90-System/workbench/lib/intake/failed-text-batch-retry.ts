import type { z } from "zod";
import {
  CONTRACT_VERSION,
  failedTextBatchRetryQuoteSchema,
  retryFailedTextBatchSchema,
  uuid,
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

const quoteReason = /^[a-z][a-z0-9_]{0,79}$/;
const quoteValidationStages = [
  "outer_json",
  "usage",
  "settlement",
  "envelope",
  "inner_json",
  "business",
  "output_bound",
] as const;

export function safeQuoteReason(value: unknown): string | null {
  return typeof value === "string" && quoteReason.test(value) ? value : null;
}

export function safeQuoteValidationStage(
  value: unknown,
): (typeof quoteValidationStages)[number] | null {
  return quoteValidationStages.find((stage) => stage === value) ?? null;
}

export function safeQuoteAttemptId(value: unknown): string | null {
  return typeof value === "string" && uuid.safeParse(value).success
    ? value
    : null;
}

export function failedTextBatchRetryVisible(item: {
  state: string;
  errorCode?: string | null;
  failureDiagnostic?: string | null;
}): boolean {
  if (
    item.failureDiagnostic === "model_slots_busy" ||
    item.failureDiagnostic === "model_window_closed"
  )
    return false;
  if (item.state === "failed" && item.errorCode === "RECLAIMED") return false;
  return item.state === "failed" || item.state === "unknown";
}

type RetryQuote = z.infer<typeof failedTextBatchRetryQuoteSchema>;

// The wire format intentionally supports refused quotes. Never turn an
// incomplete or inconsistent quote into a one-click dispatch.
export function failedTextBatchRetryMode(quote: RetryQuote | null) {
  if (
    !quote?.eligible ||
    quote.refusal !== null ||
    !quote.fingerprint ||
    !quote.failedOperationId ||
    quote.batchIndex === null ||
    !quote.resumeKind ||
    quote.captureRecoverable !== (quote.resumeKind === "capture")
  )
    return null;
  return quote.resumeKind;
}

export function failedTextBatchRetryQuoteStatus(
  quote: RetryQuote | null,
  loadFailed = false,
): string {
  if (loadFailed) return "暂时无法确认处理进度，请稍后再查。";
  if (!quote) return "正在核对处理进度…";
  if (failedTextBatchRetryMode(quote)) return "";
  if (!quote.eligible && quote.refusal === "not_eligible") return "";
  if (quote.refusal === "running") return "资料仍在处理中，请稍后查看进度。";
  return "上次处理结果尚未确认。核对进度不会重复发送。";
}

export function failedTextBatchRetryCopy(quote: RetryQuote | null) {
  const mode = failedTextBatchRetryMode(quote);
  return {
    title: mode === "capture" ? "恢复已保存的结果" : "继续处理",
    description:
      mode === "capture"
        ? "找到了上次的结果，可以直接恢复。"
        : mode === "not_sent"
          ? "上次请求没有发出。继续处理会把未完成的内容交给 AI，已完成的内容会保留。"
          : "上次 AI 返回的内容不完整或无法使用。已完成的部分会保留。",
    newCharge:
      "继续处理会把失败的部分再次交给 AI，并产生新的费用。取消不会发送。",
    confirm: "确认继续处理",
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
    !failedTextBatchRetryMode(quote) ||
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
