import { IntakeError } from "../../lib/intake/errors";
import {
  validateLargeUploadState,
  type LargeUploadState,
} from "./large-upload-state";
import {
  largeUploadPartMirrorKey,
  type LargeUploadSession,
  R2LargeUploadStorage,
} from "./large-upload-storage";

// Read-only candidate. A caller must take a fenced D1 snapshot, capture these
// exact objects into the protected backup and quarantine stale multipart IDs
// during restore. This function alone does not make a backup restorable.
export async function inspectMirroredUploadSnapshot(
  raw: LargeUploadState,
  storage: R2LargeUploadStorage,
) {
  const state = validateLargeUploadState(raw);
  if (
    !(storage instanceof R2LargeUploadStorage) ||
    ![
      "starting",
      "uploading",
      "writing",
      "completing",
      "verifying",
      "unknown",
    ].includes(state.state)
  )
    throw new IntakeError("INVALID_INPUT");
  if (state.state === "starting") return { state, references: [] };
  // Old unknown rows may have discarded the pending claim; they cannot prove
  // which accepted bytes exist and therefore fail closed until reconciled.
  if (!state.uploadId || (state.state === "unknown" && !state.pending))
    throw new IntakeError("UNAVAILABLE", 503);
  const session: LargeUploadSession = {
    ownerId: state.ownerId,
    operationId: state.operationId,
    attemptId: state.attemptId,
    uploadId: state.uploadId,
    byteLength: state.byteLength,
    originalSha256: state.originalSha256,
  };
  const parts = [...state.parts, ...(state.pending ? [state.pending] : [])],
    references = [];
  for (const part of parts) {
    const bytes = await storage.readMirroredPart(
      session,
      part.partNumber,
      part.sha256,
    );
    if (bytes.length !== part.byteLength)
      throw new IntakeError("UNAVAILABLE", 503);
    references.push({
      key: largeUploadPartMirrorKey(session, part.partNumber),
      sha256: part.sha256,
      byteLength: part.byteLength,
    });
  }
  return { state, references };
}
