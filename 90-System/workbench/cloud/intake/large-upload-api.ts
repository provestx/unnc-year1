import { z } from "zod";
import {
  CONTRACT_VERSION,
  sha256,
  uuid,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";
import { LARGE_UPLOAD_PART_BYTES } from "./large-upload-storage";
import {
  LargeUploadService,
  type LargeUploadInput,
} from "./large-upload-service";
import type { LargeUploadState } from "./large-upload-state";

const operation = z
  .object({ contractVersion: z.literal(CONTRACT_VERSION), operationId: uuid })
  .strict();
const start = operation
  .extend({
    filename: z.string().min(1).max(200),
    byteLength: z.number().int().positive(),
    originalSha256: sha256,
    courseId: uuid,
    generateExercises: z.boolean().optional(),
    extractText: z.literal(true).optional(),
    reviewBeforeArchive: z.boolean(),
  })
  .strict();
function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new IntakeError("INVALID_INPUT");
  return result.data;
}

async function boundedBody(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array> {
  const length = request.headers.get("Content-Length");
  if (
    length !== null &&
    (!/^\d+$/.test(length) ||
      !Number.isSafeInteger(Number(length)) ||
      Number(length) > maxBytes)
  )
    throw new IntakeError("INVALID_INPUT", 413);
  if (!request.body) throw new IntakeError("INVALID_INPUT");
  const output = new Uint8Array(maxBytes),
    reader = request.body.getReader();
  let total = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      if (total + item.value.byteLength > maxBytes) {
        await reader.cancel();
        throw new IntakeError("INVALID_INPUT", 413);
      }
      output.set(item.value, total);
      total += item.value.byteLength;
    }
    if (length !== null && Number(length) !== total)
      throw new IntakeError("INVALID_INPUT");
    // The service takes its own immutable copy before hashing and writing.
    return output.subarray(0, total);
  } finally {
    reader.releaseLock();
  }
}
function mediaType(request: Request) {
  // MIME type and subtype are case-insensitive. Keep the upload protocol's
  // exact allowlist independent of the original file's reported type.
  return request.headers
    .get("content-type")
    ?.split(";", 1)[0]
    .trim()
    .toLowerCase();
}
async function jsonBody(request: Request): Promise<unknown> {
  if (mediaType(request) !== "application/json")
    throw new IntakeError("INVALID_INPUT", 415);
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await boundedBody(request, 16 * 1024),
      ),
    );
  } catch (error) {
    if (error instanceof IntakeError) throw error;
    throw new IntakeError("INVALID_INPUT");
  }
}
function uploadProgress(state: LargeUploadState, includeIntent: boolean) {
  return {
    contractVersion: CONTRACT_VERSION,
    operationId: state.operationId,
    revision: state.revision,
    state: state.state === "complete" ? "verified" : state.state,
    byteLength: state.byteLength,
    originalSha256: state.originalSha256,
    completedParts: state.parts.length,
    filename: state.filename,
    courseId: state.courseId,
    generateExercises: state.generateExercises,
    ...(includeIntent ? { extractText: state.extractText ?? null } : {}),
    reviewBeforeArchive: state.reviewBeforeArchive,
    ...(state.restartRequired ? { restartRequired: true } : {}),
    totalParts: Math.ceil(state.byteLength / LARGE_UPLOAD_PART_BYTES),
  };
}

// The caller resolves and authorizes the principal and runs the normal
// same-origin/CSRF mutation guard before invoking this dispatcher.
export async function dispatchLargeUpload(
  request: Request,
  principal: TrustedPrincipal,
  service: LargeUploadService,
): Promise<unknown> {
  const url = new URL(request.url);
  const progress = (state: LargeUploadState) =>
    uploadProgress(
      state,
      request.headers.get("X-Workbench-Queue-Summary") === "facts-v3",
    );
  if (url.pathname.endsWith("/large-status") && request.method === "GET") {
    const keys = [...url.searchParams.keys()];
    if (keys.length !== 1 || keys[0] !== "operationId")
      throw new IntakeError("INVALID_INPUT");
    return progress(
      await service.statusByOperation(
        principal,
        checked(uuid, url.searchParams.get("operationId")),
      ),
    );
  }
  if (request.method !== "POST" || url.search)
    throw new IntakeError("INVALID_INPUT");
  if (url.pathname.endsWith("/large-start")) {
    const { contractVersion: _, ...input } = checked(
      start,
      await jsonBody(request),
    );
    return progress(
      await service.start(
        principal,
        input.generateExercises === undefined
          ? { ...input, generateExercises: false, extractText: true }
          : (input as LargeUploadInput),
      ),
    );
  }
  if (url.pathname.endsWith("/large-part")) {
    if (mediaType(request) !== "application/octet-stream")
      throw new IntakeError("INVALID_INPUT", 415);
    const operationId = checked(
      uuid,
      request.headers.get("X-Upload-Operation"),
    );
    const hash = checked(sha256, request.headers.get("X-Upload-Part-Sha256"));
    const rawNumber = request.headers.get("X-Upload-Part-Number");
    if (
      !rawNumber ||
      !/^[1-9][0-9]*$/.test(rawNumber) ||
      !Number.isSafeInteger(Number(rawNumber))
    )
      throw new IntakeError("INVALID_INPUT");
    return progress(
      await service.partByOperation(
        principal,
        operationId,
        Number(rawNumber),
        hash,
        await boundedBody(request, LARGE_UPLOAD_PART_BYTES),
      ),
    );
  }
  const input = checked(operation, await jsonBody(request));
  if (url.pathname.endsWith("/large-publish"))
    return service.publishByOperation(principal, input.operationId);
  if (url.pathname.endsWith("/large-finish"))
    return progress(
      await service.finishByOperation(principal, input.operationId),
    );
  if (url.pathname.endsWith("/large-restart"))
    return progress(
      await service.restartByOperation(principal, input.operationId),
    );
  throw new IntakeError("NOT_FOUND", 404);
}
