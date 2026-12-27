import { z } from "zod";
import { sha256, uuid } from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";
import {
  LARGE_UPLOAD_MAX_BYTES,
  LARGE_UPLOAD_PART_BYTES,
  verifiedLargeUploadMatches,
  type LargeUploadPart,
  type VerifiedLargeUpload,
} from "./large-upload-storage";

export const transferWindowMs = 20 * 60_000;

// A transition must be stored with a compare-and-swap before its R2 action.
const partSchema = z
  .object({
    partNumber: z.number().int().positive(),
    etag: z.string().min(1).max(1024),
    sha256,
    byteLength: z.number().int().positive().max(LARGE_UPLOAD_PART_BYTES),
  })
  .strict();
const schema = z
  .object({
    ownerId: uuid,
    operationId: uuid,
    requestHash: sha256,
    originalSha256: sha256,
    filename: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^\x00-\x1f\x7f/\\]+$/)
      .regex(/\.(?:pdf|pptx|docx|png|jpe?g)$/i),
    courseId: uuid,
    generateExercises: z.boolean(),
    extractText: z.literal(true).optional(),
    reviewBeforeArchive: z.boolean(),
    createdAt: z.string().datetime({ offset: true }),
    // Only the server can renew admission. Never move creation, retention
    // or accounting dates when reclaiming an expired queue position.
    queueReservedAt: z.string().datetime().optional(),
    byteLength: z.number().int().min(1).max(LARGE_UPLOAD_MAX_BYTES),
    attemptId: uuid,
    revision: uuid,
    uploadId: z.string().min(1).max(1024).nullable(),
    state: z.enum([
      "starting",
      "uploading",
      "writing",
      "completing",
      "verifying",
      "complete",
      "published",
      "unknown",
      "failed",
    ]),
    restartRequired: z.literal(true).optional(),
    publishedIntakeId: uuid.nullable(),
    parts: z.array(partSchema).max(20),
    pending: z
      .object({
        partNumber: z.number().int().positive(),
        sha256,
        byteLength: z.number().int().positive().max(LARGE_UPLOAD_PART_BYTES),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type LargeUploadState = z.infer<typeof schema>;
function invalid(): never {
  throw new IntakeError("INVALID_INPUT", 422);
}
function partLength(state: LargeUploadState, partNumber: number): number {
  return Math.min(
    LARGE_UPLOAD_PART_BYTES,
    state.byteLength - (partNumber - 1) * LARGE_UPLOAD_PART_BYTES,
  );
}
export function validateLargeUploadState(value: unknown): LargeUploadState {
  const result = schema.safeParse(value);
  if (!result.success) return invalid();
  const s = result.data,
    count = Math.ceil(s.byteLength / LARGE_UPLOAD_PART_BYTES);
  if (s.restartRequired && (s.state !== "unknown" || s.pending !== null))
    invalid();
  if (
    (s.extractText && s.generateExercises) ||
    s.parts.length > count ||
    s.parts.some(
      (part, index) =>
        part.partNumber !== index + 1 ||
        part.byteLength !== partLength(s, index + 1),
    ) ||
    (s.pending &&
      (s.pending.partNumber !== s.parts.length + 1 ||
        s.pending.partNumber > count ||
        s.pending.byteLength !== partLength(s, s.pending.partNumber))) ||
    (s.state === "starting" &&
      (s.uploadId !== null || s.parts.length !== 0 || s.pending !== null)) ||
    ([
      "uploading",
      "writing",
      "completing",
      "verifying",
      "complete",
      "published",
    ].includes(s.state) &&
      s.uploadId === null) ||
    (s.state === "published") !== (s.publishedIntakeId !== null) ||
    (s.state === "writing" && s.pending === null) ||
    (!["writing", "unknown"].includes(s.state) && s.pending !== null) ||
    (["completing", "verifying", "complete", "published"].includes(s.state) &&
      s.parts.length !== count)
  )
    invalid();
  return s;
}
function next(
  s: LargeUploadState,
  update: Partial<LargeUploadState>,
): LargeUploadState {
  const value = { ...s, ...update, revision: crypto.randomUUID() };
  // A terminal receipt has no queue position. Keep its original wire shape.
  if (value.state === "published" || value.state === "failed")
    delete value.queueReservedAt;
  return validateLargeUploadState(value);
}
export function createLargeUploadState(
  input: Pick<
    LargeUploadState,
    | "ownerId"
    | "operationId"
    | "requestHash"
    | "originalSha256"
    | "byteLength"
    | "filename"
    | "courseId"
    | "extractText"
    | "generateExercises"
    | "reviewBeforeArchive"
    | "createdAt"
  >,
): LargeUploadState {
  return validateLargeUploadState({
    ...input,
    attemptId: crypto.randomUUID(),
    revision: crypto.randomUUID(),
    uploadId: null,
    state: "starting",
    parts: [],
    pending: null,
    publishedIntakeId: null,
  });
}
export function recordMultipartStarted(
  raw: LargeUploadState,
  uploadId: string,
): LargeUploadState {
  const s = validateLargeUploadState(raw);
  if (s.state !== "starting") invalid();
  return next(s, { uploadId, state: "uploading" });
}
export function claimLargeUploadPart(
  raw: LargeUploadState,
  pending: NonNullable<LargeUploadState["pending"]>,
): LargeUploadState {
  const s = validateLargeUploadState(raw);
  if (s.state !== "uploading") invalid();
  return next(s, { state: "writing", pending });
}
export function recordLargeUploadPart(
  raw: LargeUploadState,
  part: LargeUploadPart,
): LargeUploadState {
  const s = validateLargeUploadState(raw);
  if (
    s.state !== "writing" ||
    !s.pending ||
    part.partNumber !== s.pending.partNumber ||
    part.byteLength !== s.pending.byteLength ||
    part.sha256 !== s.pending.sha256
  )
    invalid();
  return next(s, {
    state: "uploading",
    pending: null,
    parts: [...s.parts, part],
  });
}
export function claimLargeUploadCompletion(
  raw: LargeUploadState,
): LargeUploadState {
  const s = validateLargeUploadState(raw);
  if (s.state !== "uploading") invalid();
  return next(s, { state: "completing" });
}
export function recordLargeUploadCompletion(
  raw: LargeUploadState,
): LargeUploadState {
  const s = validateLargeUploadState(raw);
  if (s.state !== "completing") invalid();
  return next(s, { state: "verifying" });
}
export function recordLargeUploadVerification(
  raw: LargeUploadState,
  proof: VerifiedLargeUpload,
): LargeUploadState {
  const s = validateLargeUploadState(raw);
  if (s.state !== "verifying") invalid();
  if (
    !s.uploadId ||
    !verifiedLargeUploadMatches(proof, {
      ownerId: s.ownerId,
      operationId: s.operationId,
      attemptId: s.attemptId,
      uploadId: s.uploadId,
      byteLength: s.byteLength,
      originalSha256: s.originalSha256,
    })
  )
    invalid();
  return next(s, { state: "complete" });
}
export function recordLargeUploadVerificationFailure(
  raw: LargeUploadState,
): LargeUploadState {
  const s = validateLargeUploadState(raw);
  if (s.state !== "verifying") invalid();
  return next(s, { state: "failed" });
}
// Call only in the transaction that creates the corresponding intake; this
// transfers the quota reservation instead of counting the same bytes twice.
export function recordLargeUploadPublication(
  raw: LargeUploadState,
  intakeId: string,
): LargeUploadState {
  const s = validateLargeUploadState(raw);
  if (s.state !== "complete") invalid();
  return next(s, { state: "published", publishedIntakeId: intakeId });
}
// An uncertain part write keeps its claim. Retry that part on the same
// multipart attempt; do not discard parts that already have receipts.
export function resumeUncertainLargeUploadPart(
  raw: LargeUploadState,
): LargeUploadState {
  const s = validateLargeUploadState(raw);
  if (s.state !== "unknown" || s.restartRequired || !s.uploadId || !s.pending)
    invalid();
  return next(s, { state: "writing" });
}
// A completion whose response was lost still has every part receipt. Move it
// back to verification instead of opening a new attempt.
export function reconcileUncertainLargeUpload(
  raw: LargeUploadState,
): LargeUploadState {
  const s = validateLargeUploadState(raw);
  const count = Math.ceil(s.byteLength / LARGE_UPLOAD_PART_BYTES);
  if (
    s.state !== "unknown" ||
    s.restartRequired ||
    s.pending ||
    !s.uploadId ||
    s.parts.length !== count
  )
    invalid();
  return next(s, { state: "verifying" });
}
export function markLargeUploadUnknown(
  raw: LargeUploadState,
): LargeUploadState {
  const s = validateLargeUploadState(raw);
  if (!["starting", "writing", "completing", "verifying"].includes(s.state))
    invalid();
  // Retain a claimed part's identity after an uncertain write so a protected
  // mirror can later be checked without replaying the multipart operation.
  return next(s, {
    state: "unknown",
    pending: s.state === "writing" ? s.pending : null,
  });
}
// Restore-only transition: a backed-up R2 multipart ID must never be assumed
// valid in a restored bucket. The caller must hold the restoration fence.
export function quarantineRestoredLargeUpload(
  raw: LargeUploadState,
): LargeUploadState {
  const s = validateLargeUploadState(raw);
  if (
    ![
      "starting",
      "uploading",
      "writing",
      "completing",
      "verifying",
      "unknown",
    ].includes(s.state)
  )
    invalid();
  return next(s, {
    state: "unknown",
    pending: s.state === "writing" || s.state === "unknown" ? s.pending : null,
  });
}
// A completed or possibly completed multipart object must be reconciled and
// protected, not silently discarded as an incomplete client upload.
export function canRestartRestoredLargeUpload(raw: LargeUploadState): boolean {
  const s = validateLargeUploadState(raw);
  if (
    ["starting", "uploading", "writing"].includes(s.state) ||
    s.restartRequired
  )
    return true;
  return (
    s.state === "unknown" &&
    s.parts.length < Math.ceil(s.byteLength / LARGE_UPLOAD_PART_BYTES)
  );
}
export function markRestoredUploadRestartRequired(
  raw: LargeUploadState,
): LargeUploadState {
  const s = validateLargeUploadState(raw);
  if (!canRestartRestoredLargeUpload(s)) invalid();
  return next(s, { state: "unknown", pending: null, restartRequired: true });
}
export function restartLargeUpload(raw: LargeUploadState): LargeUploadState {
  const s = validateLargeUploadState(raw);
  if (s.state !== "unknown") invalid();
  return next(s, {
    attemptId: crypto.randomUUID(),
    uploadId: null,
    state: "starting",
    parts: [],
    pending: null,
    restartRequired: undefined,
  });
}
