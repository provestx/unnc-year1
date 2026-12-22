import { account } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import type { TrustedPrincipal } from "../../lib/stage2-contracts";
import {
  validateLargeUploadState,
  type LargeUploadState,
} from "./large-upload-state";
import {
  LARGE_UPLOAD_PART_BYTES,
  R2LargeUploadStorage,
  type LargeUploadSession,
} from "./large-upload-storage";
import { D1LargeUploadRepository } from "./large-upload-repository";
import { LargeUploadService } from "./large-upload-service";
import { inspectMirroredUploadSnapshot } from "./large-upload-mirror-snapshot";

// Restore-only candidate, intentionally not exposed by routes or production
// assembly. The caller must verify the encrypted backup, restore its exact D1
// row and mirrored objects, keep the target closed, and hold a durable restore
// fence for every database and R2 mutation. Do not retry an uncertain action:
// stop and read the durable state and original backup before reconciliation.
export async function rebuildRestoredMirroredUpload(input: {
  principal: TrustedPrincipal;
  snapshot: LargeUploadState;
  repository: D1LargeUploadRepository;
  storage: R2LargeUploadStorage;
  service: LargeUploadService;
  assertRestoreFence(): Promise<void>;
}) {
  const state = validateLargeUploadState(input.snapshot),
    owner = account(input.principal, "own:uploads:write");
  if (
    state.ownerId !== owner ||
    typeof input.assertRestoreFence !== "function" ||
    !input.service.matchesRecoveryPorts(input.repository, input.storage)
  )
    throw new IntakeError("FORBIDDEN", 403);
  await input.assertRestoreFence();
  const current = await input.repository.read(owner, state.operationId);
  if (!current || JSON.stringify(current) !== JSON.stringify(state))
    throw new IntakeError("REVISION_CONFLICT", 409);
  const checked = await inspectMirroredUploadSnapshot(state, input.storage);
  const oldSession: LargeUploadSession | null = state.uploadId
    ? {
        ownerId: state.ownerId,
        operationId: state.operationId,
        attemptId: state.attemptId,
        uploadId: state.uploadId,
        byteLength: state.byteLength,
        originalSha256: state.originalSha256,
      }
    : null;
  await input.assertRestoreFence();
  const quarantined = await input.repository.quarantineRestored(state);
  await input.assertRestoreFence();
  const request = {
    operationId: state.operationId,
    filename: state.filename,
    byteLength: state.byteLength,
    originalSha256: state.originalSha256,
    courseId: state.courseId,
    generateExercises: state.generateExercises,
    ...(state.extractText ? { extractText: true as const } : {}),
    reviewBeforeArchive: state.reviewBeforeArchive,
  };
  const starting = await input.repository.restart(quarantined);
  if (starting.attemptId === state.attemptId)
    throw new IntakeError("UNAVAILABLE", 503);
  let recovered: LargeUploadState;
  try {
    await input.assertRestoreFence();
    const session = await input.storage.begin({
      ownerId: starting.ownerId,
      operationId: starting.operationId,
      attemptId: starting.attemptId,
      byteLength: starting.byteLength,
      originalSha256: starting.originalSha256,
    });
    if (session.uploadId === state.uploadId)
      throw new IntakeError("UNAVAILABLE", 503);
    await input.assertRestoreFence();
    recovered = await input.repository.started(starting, session.uploadId);
  } catch (error) {
    try {
      await input.assertRestoreFence();
      await input.repository.unknown(starting);
    } catch {
      /* Preserve an uncertain or newer state. */
    }
    throw error;
  }
  if (
    recovered.attemptId === state.attemptId ||
    !recovered.uploadId ||
    recovered.uploadId === state.uploadId
  )
    throw new IntakeError("UNAVAILABLE", 503);
  for (let index = 0; index < checked.references.length; index++) {
    if (!oldSession) throw new IntakeError("UNAVAILABLE", 503);
    const ref = checked.references[index],
      bytes = await input.storage.readMirroredPart(
        oldSession,
        index + 1,
        ref.sha256,
      );
    if (bytes.length !== ref.byteLength)
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    await input.assertRestoreFence();
    recovered = await input.service.part(
      input.principal,
      request,
      index + 1,
      ref.sha256,
      bytes,
    );
  }
  if (
    checked.references.length ===
    Math.ceil(state.byteLength / LARGE_UPLOAD_PART_BYTES)
  ) {
    await input.assertRestoreFence();
    recovered = await input.service.finish(input.principal, request);
  }
  await input.assertRestoreFence();
  return recovered;
}
