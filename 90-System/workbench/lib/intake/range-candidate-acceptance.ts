import { z } from "zod";
import { uuid } from "../stage2-contracts";
import { archivedPdfOriginal } from "../materials/archived-ocr-client";
import { createIntakeClient } from "./client";
import { hashLargeUploadFile, stageLargeUpload } from "./large-upload-client";

// The caller must supply the version-guarded candidate transport, a registered
// smoke session and a persisted operation ID. This routine does not retry an
// unconfirmed write, and reports no receipt until the original is read back.
export async function acceptRangeCandidate(input: {
  file: File;
  operationId: string;
  runId: string;
  leaseOwner: string;
  courseId: string;
  accountId: string;
  csrfToken: string;
  signal: AbortSignal;
  fetch: typeof fetch;
  resumeIntakeId?: string;
}) {
  if (
    input.file.size !== 90_000_000 ||
    !/\.pdf$/i.test(input.file.name) ||
    !uuid.safeParse(input.accountId).success ||
    !uuid.safeParse(input.operationId).success ||
    !uuid.safeParse(input.courseId).success ||
    (input.resumeIntakeId !== undefined &&
      !uuid.safeParse(input.resumeIntakeId).success) ||
    !/^[1-9][0-9]*$/.test(input.runId) ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(input.leaseOwner) ||
    !input.csrfToken
  )
    throw new Error("Candidate acceptance input invalid");
  const digest = await hashLargeUploadFile(input.file, input.signal);
  const staged = await stageLargeUpload(input.file, {
    operationId: input.operationId,
    courseId: input.courseId,
    generateExercises: false,
    reviewBeforeArchive: false,
    csrfToken: input.csrfToken,
    signal: input.signal,
    fetch: input.fetch,
    resumePublished: input.resumeIntakeId !== undefined,
  });
  if (staged.state !== "verified" && staged.state !== "published")
    throw new Error("Candidate upload not confirmed");
  const client = createIntakeClient({
    fetch: input.fetch,
    csrfToken: input.csrfToken,
    accountId: input.accountId,
  });
  let status = input.resumeIntakeId
    ? await client.status(input.resumeIntakeId)
    : await client.publishLarge(input.operationId);
  // A newly published intake is staged without an archive receipt. Validate
  // it when present; the committed receipt and full readback are mandatory below.
  if (
    status.receipt &&
    (status.receipt.byteLength !== input.file.size ||
      status.receipt.serverSha256 !== digest)
  )
    throw new Error("Candidate upload receipt differs");
  for (let i = 0; i < 50 && status.state !== "committed"; i++) {
    if (
      input.signal.aborted ||
      status.failure ||
      status.modelJob?.state === "unknown" ||
      status.modelJob?.state === "running"
    )
      throw new Error("Candidate processing requires reconciliation");
    const response = await input.fetch(
      "/api/local/v2/intake/candidate-advance",
      {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: input.signal,
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": input.csrfToken,
        },
        body: JSON.stringify({
          intakeId: status.intakeId,
          operationId: input.operationId,
          runId: input.runId,
          leaseOwner: input.leaseOwner,
        }),
      },
    );
    if (
      !response.ok ||
      Number(response.headers.get("Content-Length") ?? 0) > 2048
    )
      throw new Error("Candidate processing not confirmed");
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Candidate processing not confirmed");
    const chunks: ArrayBuffer[] = [];
    let size = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 2048) {
          await reader.cancel();
          throw new Error("Candidate processing not confirmed");
        }
        chunks.push(Uint8Array.from(part.value).buffer);
      }
    } finally {
      reader.releaseLock();
    }
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(
      await new Blob(chunks).arrayBuffer(),
    );
    const result = z
      .object({ intakeId: uuid, processed: z.boolean() })
      .strict()
      .parse(JSON.parse(raw));
    if (result.intakeId !== status.intakeId || !result.processed)
      throw new Error("Candidate processing not confirmed");
    status = await client.status(status.intakeId);
  }
  const receipt = status.receipt;
  if (
    status.state !== "committed" ||
    !receipt?.materialVersionId ||
    !receipt.committedAt ||
    receipt.byteLength !== input.file.size ||
    receipt.serverSha256 !== digest
  )
    throw new Error("Candidate archive not confirmed");
  const original = await archivedPdfOriginal({
    materialVersionId: receipt.materialVersionId,
    csrfToken: input.csrfToken,
    signal: input.signal,
    fetch: input.fetch,
  });
  if (
    original.size !== input.file.size ||
    (await hashLargeUploadFile(original, input.signal)) !== digest
  )
    throw new Error("Candidate original readback differs");
  return Object.freeze({
    uploadBytes: input.file.size,
    archived: true,
    retrieved: true,
    intakeId: status.intakeId,
    materialVersionId: receipt.materialVersionId,
    originalSha256: digest,
  });
}
