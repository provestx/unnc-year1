import { CONTRACT_VERSION, uuid, type IntakeStatus } from "../stage2-contracts";
import { IntakeClientError, validatedIntakeStatus } from "../intake/client";
import { z } from "zod";
import {
  QUESTION_STATUS_FORMAT,
  QUESTION_STATUS_FORMAT_HEADER,
  QUESTION_RECOVERY_HEADER,
  QUESTION_RECOVERY_FORMAT,
} from "./wire-format";

const publicFailure = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    error: z
      .object({
        code: z.enum([
          "USAGE_LIMIT",
          "MODEL_DISABLED",
          "AUTH_REQUIRED",
          "FORBIDDEN",
          "REVISION_CONFLICT",
          "SOURCE_UNAVAILABLE",
          "NO_PAGE_TEXT",
          "RECLAIMED",
          "UNAVAILABLE",
          "NOT_FOUND",
        ]),
        retryable: z.boolean(),
        requestId: z.string().min(1),
        reason: z.enum(["still-processing", "state-changed"]).optional(),
      })
      .strict(),
  })
  .strict();

type QuestionGenerationInput = {
  accountId: string;
  csrfToken: string;
  operationId: string;
  materialVersionId: string;
  signal: AbortSignal;
};
export function regenerateQuestions(input: QuestionGenerationInput) {
  return questionGenerationRequest(input, "POST");
}
export function recoverCapturedQuestions(input: QuestionGenerationInput) {
  return boundedStatusWait(input, 20_000, (signal) =>
    questionGenerationRequest({ ...input, signal }, "POST", true),
  );
}

export function readQuestionGenerationStatus(input: QuestionGenerationInput) {
  return boundedStatusWait(input, 15_000, (signal) =>
    questionGenerationRequest({ ...input, signal }, "GET"),
  );
}

// Stop waiting even if a stalled transport or response body ignores abort.
// This only abandons the read/recovery wait; the operation ID stays intact.
async function boundedStatusWait<T>(
  input: QuestionGenerationInput,
  timeoutMs: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (input.signal.aborted) throw new IntakeClientError("NETWORK_ERROR", true);
  const controller = new AbortController();
  const signal = AbortSignal.any([input.signal, controller.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  const expired = new Promise<never>((_, reject) => {
    cancel = () => reject(new IntakeClientError("NETWORK_ERROR", true));
    if (input.signal.aborted) {
      cancel();
      return;
    }
    input.signal.addEventListener("abort", cancel, { once: true });
    timer = setTimeout(() => {
      controller.abort();
      reject(new IntakeClientError("NETWORK_ERROR", true));
    }, timeoutMs);
  });
  try {
    return await Promise.race([work(signal), expired]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (cancel) input.signal.removeEventListener("abort", cancel);
  }
}

async function questionGenerationRequest(
  input: QuestionGenerationInput,
  method: "POST" | "GET",
  recovery = false,
): Promise<IntakeStatus> {
  if (
    !input.csrfToken ||
    ![input.accountId, input.operationId, input.materialVersionId].every(
      (value) => uuid.safeParse(value).success,
    )
  )
    throw new IntakeClientError("INVALID_INPUT");
  let response: Response;
  const body = {
    contractVersion: CONTRACT_VERSION,
    operationId: input.operationId,
    materialVersionId: input.materialVersionId,
  };
  const signal = AbortSignal.any([
    input.signal,
    // The model stage may run for 90s; timing out here only stops waiting.
    AbortSignal.timeout(method === "POST" ? 120000 : 30000),
  ]);
  try {
    response = await fetch(
      "/api/local/v2/materials/regenerate-questions" +
        (method === "GET" ? "?" + new URLSearchParams(body) : ""),
      {
        method,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: {
          Accept: "application/json",
          [QUESTION_STATUS_FORMAT_HEADER]: QUESTION_STATUS_FORMAT,
          ...(recovery
            ? { [QUESTION_RECOVERY_HEADER]: QUESTION_RECOVERY_FORMAT }
            : {}),
          ...(method === "POST"
            ? {
                "Content-Type": "application/json",
                "X-Workbench-CSRF": input.csrfToken,
              }
            : {}),
        },
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
        signal,
      },
    );
  } catch {
    throw new IntakeClientError("NETWORK_ERROR", true);
  }
  if (signal.aborted) throw new IntakeClientError("NETWORK_ERROR", true);
  if (response.status === 401)
    window.dispatchEvent(new Event("workbench-auth-expired"));
  if (!response.ok) {
    if (
      response.status === 503 &&
      response.headers.get("X-Workbench-Maintenance") === "1"
    )
      window.dispatchEvent(new Event("workbench-maintenance"));
  }
  const invalid = () => new IntakeClientError("INVALID_RESPONSE", true);
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw invalid();
  const reader = response.body?.getReader();
  if (!reader) throw invalid();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let value: unknown;
  try {
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      size += chunk.byteLength;
      if (size > 512 * 1024) {
        await reader.cancel();
        throw invalid();
      }
      chunks.push(chunk);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw invalid();
  } finally {
    reader.releaseLock();
  }
  if (signal.aborted) throw new IntakeClientError("NETWORK_ERROR", true);
  if (!response.ok) {
    const failure = publicFailure.safeParse(value);
    throw new IntakeClientError(
      failure.success ? failure.data.error.code : "UNAVAILABLE",
      failure.success ? failure.data.error.retryable : true,
      response.status,
    );
  }
  const status = validatedIntakeStatus(value, undefined, input.accountId);
  if (
    status.state !== "committed" ||
    status.receipt?.materialVersionId !== input.materialVersionId ||
    (!status.draft?.value.recallQuestions?.length &&
      !status.generatedQuestions?.questions.length &&
      status.modelJob?.intent !== "recall_questions") ||
    (method === "GET" &&
      (status.modelJob?.intent !== "recall_questions" ||
        status.modelJob.operationId !== input.operationId))
  )
    throw invalid();
  return status;
}

// One bounded read, never a replay of the paid POST. NOT_FOUND means this
// operation id is not stored. Callers must leave the reconcile-only state.
export function unstoredQuestionOperation(confirmed: boolean) {
  return {
    pending: false as const,
    // A page-local id can be posted again so a late commit stays one operation.
    // An id that was only remembered before any server confirmation is dropped.
    reuseUnconfirmedId: !confirmed,
  };
}
export async function reconcileQuestionGeneration(
  input: QuestionGenerationInput,
) {
  return readQuestionGenerationStatus(input);
}
