import { CONTRACT_VERSION, uuid, type IntakeStatus } from "../stage2-contracts";
import { IntakeClientError, validatedIntakeStatus } from "../intake/client";
import { z } from "zod";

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
        ]),
        retryable: z.boolean(),
        requestId: z.string().min(1),
      })
      .strict(),
  })
  .strict();

export async function regenerateQuestions(input: {
  accountId: string;
  csrfToken: string;
  operationId: string;
  materialVersionId: string;
  signal: AbortSignal;
}): Promise<IntakeStatus> {
  if (
    !input.csrfToken ||
    ![input.accountId, input.operationId, input.materialVersionId].every(
      (value) => uuid.safeParse(value).success,
    )
  )
    throw new IntakeClientError("INVALID_INPUT");
  let response: Response;
  try {
    response = await fetch("/api/local/v2/materials/regenerate-questions", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Workbench-CSRF": input.csrfToken,
      },
      body: JSON.stringify({
        contractVersion: CONTRACT_VERSION,
        operationId: input.operationId,
        materialVersionId: input.materialVersionId,
      }),
      signal: AbortSignal.any([input.signal, AbortSignal.timeout(30000)]),
    });
  } catch {
    throw new IntakeClientError("NETWORK_ERROR", true);
  }
  if (input.signal.aborted) throw new IntakeClientError("NETWORK_ERROR", true);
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
      (status.modelJob?.operationId !== input.operationId ||
        status.modelJob.intent !== "recall_questions"))
  )
    throw invalid();
  return status;
}
