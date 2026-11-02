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
          "RECLAIMED",
          "UNAVAILABLE",
          "NOT_FOUND",
        ]),
        retryable: z.boolean(),
        requestId: z.string().min(1),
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
  return questionGenerationRequest(input, "POST", true);
}

export function readQuestionGenerationStatus(input: QuestionGenerationInput) {
  return questionGenerationRequest(input, "GET");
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

// At most three reads, never a replay of the paid POST. A 404 does not prove
// that the original request cannot still persist, so the caller keeps its id.
export async function reconcileQuestionGeneration(
  input: QuestionGenerationInput,
) {
  let latest: IntakeStatus | undefined;
  let failure: unknown;
  for (let read = 0; read < 3; read++) {
    if (input.signal.aborted)
      throw new IntakeClientError("NETWORK_ERROR", true);
    if (read)
      await new Promise<void>((resolve, reject) => {
        const cancel = () => {
          clearTimeout(timer);
          reject(new IntakeClientError("NETWORK_ERROR", true));
        };
        const timer = setTimeout(() => {
          input.signal.removeEventListener("abort", cancel);
          resolve();
        }, 3000);
        input.signal.addEventListener("abort", cancel, { once: true });
      });
    try {
      latest = await readQuestionGenerationStatus(input);
      if (!["queued", "running"].includes(latest.modelJob?.state ?? ""))
        return latest;
    } catch (error) {
      failure = error;
      if (
        !(error instanceof IntakeClientError) ||
        !["NETWORK_ERROR", "NOT_FOUND", "UNAVAILABLE"].includes(error.code)
      )
        throw error;
    }
  }
  if (latest) return latest;
  throw failure;
}
