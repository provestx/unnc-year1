import { requestHash } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import { sha256 } from "../../lib/stage2-contracts";
import {
  createVisualBatchState,
  verifyVisualBatchState,
  type VisualBatchImage,
  type VisualBatchState,
} from "../intake/visual-batch-state";
import type { OcrRevision } from "./ocr-revision";

export type OcrVisualCheckpoint = {
  version: 1;
  pageCount: number;
  originalByteLength: number;
  images: Array<VisualBatchImage & { privateRef: string }>;
  plan: VisualBatchState | null;
};

const invalid = (): never => {
  throw new IntakeError("INVALID_INPUT", 422);
};
const imageDescriptor = ({
  page,
  sha256,
  byteLength,
  mediaType,
}: VisualBatchImage) => ({ page, sha256, byteLength, mediaType });
export function ocrImageRef(
  revision: OcrRevision,
  image: VisualBatchImage,
): string {
  if (
    !Number.isSafeInteger(image.page) ||
    image.page < 1 ||
    image.page > 2000 ||
    !sha256.safeParse(image.sha256).success
  )
    return invalid();
  return `visual/${revision.ownerId}/ocr/${revision.revisionId}/${image.page}-${image.sha256}`;
}

// The screenshot manifests are persisted in order. The caller must first stage
// each object durably and verify its bytes; a manifest is not a storage receipt.
export async function verifyOcrVisualCheckpoint(
  revision: OcrRevision,
  state: OcrVisualCheckpoint,
): Promise<boolean> {
  try {
    if (
      state.version !== 1 ||
      state.pageCount !== revision.pageCount ||
      state.originalByteLength !== revision.originalByteLength ||
      !Number.isSafeInteger(state.pageCount) ||
      state.pageCount < 1 ||
      state.pageCount > 2000 ||
      !Number.isSafeInteger(state.originalByteLength) ||
      state.originalByteLength < 1 ||
      state.originalByteLength >= 20 * 1024 * 1024 ||
      !Array.isArray(state.images) ||
      state.images.length > state.pageCount ||
      state.images.some(
        (image, index) =>
          image.page !== index + 1 ||
          image.privateRef !== ocrImageRef(revision, image) ||
          !Number.isSafeInteger(image.byteLength) ||
          image.byteLength < 1 ||
          !["image/png", "image/jpeg"].includes(image.mediaType),
      )
    )
      return false;
    if (!state.plan) return true;
    const plan = state.plan;
    const images = state.images.map(imageDescriptor);
    return (
      state.images.length === state.pageCount &&
      plan.ownerId === revision.ownerId &&
      plan.intakeId === revision.intakeId &&
      plan.parentOperationId === revision.operationId &&
      plan.workingRevision === revision.revisionId &&
      plan.originalSha256 === revision.originalSha256 &&
      plan.sourceHash === revision.sourceHash &&
      (await requestHash(plan.batches.flatMap((batch) => batch.images))) ===
        (await requestHash(images)) &&
      (await verifyVisualBatchState(plan, state.originalByteLength))
    );
  } catch {
    return false;
  }
}

export async function createOcrVisualPlan(
  revision: OcrRevision,
  state: OcrVisualCheckpoint,
): Promise<OcrVisualCheckpoint> {
  if (
    !(await verifyOcrVisualCheckpoint(revision, state)) ||
    state.plan ||
    state.images.length !== state.pageCount
  )
    return invalid();
  const plan = await createVisualBatchState({
    ownerId: revision.ownerId,
    intakeId: revision.intakeId,
    parentOperationId: revision.operationId,
    workingRevision: revision.revisionId,
    originalSha256: revision.originalSha256,
    sourceHash: revision.sourceHash,
    originalByteLength: state.originalByteLength,
    images: state.images.map(imageDescriptor),
  });
  const result = { ...state, plan };
  if (!(await verifyOcrVisualCheckpoint(revision, result))) return invalid();
  return result;
}
