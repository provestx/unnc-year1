import { requestHash } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import { sha256, uuid } from "../../lib/stage2-contracts";

// Private candidate state. A plan is usable only after its source and every
// image have been verified and durably staged by the owning intake service.
export type VisualBatchImage = {
  page: number;
  sha256: string;
  byteLength: number;
  mediaType: "image/png" | "image/jpeg";
};
export type VisualBatchState = {
  version: 1;
  ocrPagesPerBatch?: 4;
  ownerId: string;
  intakeId: string;
  parentOperationId: string;
  workingRevision: string;
  originalSha256: string;
  originalByteLength: number;
  sourceHash: string;
  manifestHash: string;
  batches: Array<{
    operationId: string;
    images: VisualBatchImage[];
    state: "pending" | "unknown" | "not_sent" | "complete";
    retry?: number;
    outputHash?: string;
  }>;
};
const reject = (): never => {
  throw new IntakeError("INVALID_INPUT", 422);
};
const childId = async (value: unknown) => {
  const hash = await requestHash(value);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
};
export async function createVisualBatchState(input: {
  ocrPagesPerBatch?: 4;
  ownerId: string;
  intakeId: string;
  parentOperationId: string;
  workingRevision: string;
  originalSha256: string;
  sourceHash: string;
  originalByteLength: number;
  images: readonly VisualBatchImage[];
}): Promise<VisualBatchState> {
  if (
    ![
      input.ownerId,
      input.intakeId,
      input.parentOperationId,
      input.workingRevision,
    ].every((id) => uuid.safeParse(id).success) ||
    !sha256.safeParse(input.originalSha256).success ||
    !sha256.safeParse(input.sourceHash).success ||
    !Number.isSafeInteger(input.originalByteLength) ||
    input.originalByteLength < 1 ||
    input.originalByteLength > 100_000_000 ||
    (input.ocrPagesPerBatch !== undefined && input.ocrPagesPerBatch !== 4) ||
    input.images.length < 1 ||
    input.images.length > 2000 ||
    input.images.some(
      (image, index) =>
        image.page !== index + 1 ||
        !sha256.safeParse(image.sha256).success ||
        !Number.isSafeInteger(image.byteLength) ||
        image.byteLength < 1 ||
        !["image/png", "image/jpeg"].includes(image.mediaType),
    )
  )
    reject();
  const groups: VisualBatchImage[][] = [];
  // Existing plans keep their exact identities. Only compact transcription
  // jobs use four pages, never the eight-image transport maximum.
  const width = input.ocrPagesPerBatch ?? 2;
  const profile = input.ocrPagesPerBatch ? { ocrPagesPerBatch: 4 as const } : {};
  for (let index = 0; index < input.images.length; index += width) {
    const group = input.images
      .slice(index, index + width)
      .map((image) => ({ ...image }));
    const bytes = group.reduce((sum, image) => sum + image.byteLength, 0);
    if (
      bytes > 8 * 1024 * 1024 ||
      bytes + input.originalByteLength >
        (input.originalByteLength >= 20 * 1024 * 1024
          ? 100 * 1024 * 1024
          : 20 * 1024 * 1024)
    )
      reject();
    groups.push(group);
  }
  const manifestHash = await requestHash(groups);
  const binding = {
    ...profile,
    namespace: "unnc-intake-visual-batch-v1",
    ownerId: input.ownerId,
    intakeId: input.intakeId,
    parentOperationId: input.parentOperationId,
    workingRevision: input.workingRevision,
    originalSha256: input.originalSha256,
    originalByteLength: input.originalByteLength,
    sourceHash: input.sourceHash,
    manifestHash,
  };
  return {
    version: 1,
    ...profile,
    ownerId: input.ownerId,
    intakeId: input.intakeId,
    parentOperationId: input.parentOperationId,
    workingRevision: input.workingRevision,
    originalSha256: input.originalSha256,
    originalByteLength: input.originalByteLength,
    sourceHash: input.sourceHash,
    manifestHash,
    batches: await Promise.all(
      groups.map(async (images, index) => ({
        operationId: await childId({ ...binding, index }),
        images,
        state: "pending" as const,
      })),
    ),
  };
}

export async function verifyVisualBatchState(
  state: VisualBatchState,
  originalByteLength: number,
): Promise<boolean> {
  try {
    if (
      state.version !== 1 ||
      state.originalByteLength !== originalByteLength ||
      !Array.isArray(state.batches)
    )
      return false;
    const rebuilt = await createVisualBatchState({
      ...state,
      originalByteLength,
      images: state.batches.flatMap((batch) => batch.images),
    });
    if (
      state.manifestHash !== rebuilt.manifestHash ||
      state.batches.length !== rebuilt.batches.length
    )
      return false;
    let unfinished = false;
    for (let index = 0; index < state.batches.length; index++) {
      const batch = state.batches[index];
      const retry = batch.retry ?? 0;
      if (!Number.isSafeInteger(retry) || retry < 0 || retry > 100)
        return false;
      const base = rebuilt.batches[index].operationId;
      const expected =
        retry === 0
          ? base
          : await childId({
              namespace: "unnc-visual-not-sent-retry-v1",
              base,
              retry,
            });
      if (
        batch.operationId !== expected ||
        (await requestHash(batch.images)) !==
          (await requestHash(rebuilt.batches[index].images))
      )
        return false;
      if (batch.state === "complete") {
        if (unfinished || !sha256.safeParse(batch.outputHash).success)
          return false;
      } else if (
        batch.state === "pending" ||
        batch.state === "unknown" ||
        batch.state === "not_sent"
      ) {
        if (
          batch.outputHash !== undefined ||
          (unfinished && batch.state !== "pending")
        )
          return false;
        unfinished = true;
      } else return false;
    }
    return true;
  } catch {
    return false;
  }
}

// Resolving a batch is not permission to send. The caller must separately
// prove current owner, source, lease, authorization and ledger state.
export async function resolveVisualBatch(
  state: VisualBatchState,
  originalByteLength: number,
  index: number,
  capturedOnly: boolean,
) {
  if (
    !(await verifyVisualBatchState(state, originalByteLength)) ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= state.batches.length ||
    state.batches.slice(0, index).some((batch) => batch.state !== "complete") ||
    (state.batches[index].state !== "pending" &&
      !(
        capturedOnly &&
        ["unknown", "complete"].includes(state.batches[index].state)
      ))
  )
    reject();
  return structuredClone(state.batches[index]);
}

// Final assembly is read-only. Validate a private snapshot once instead of
// rebuilding the entire manifest for every completed pair of pages. Capture
// recovery and output-hash validation still run separately for every child.
export async function completedVisualBatches(
  state: VisualBatchState,
  originalByteLength: number,
) {
  const snapshot = structuredClone(state);
  if (
    !(await verifyVisualBatchState(snapshot, originalByteLength)) ||
    snapshot.batches.some((batch) => batch.state !== "complete")
  )
    reject();
  return snapshot.batches;
}

// Only a validated, bound capture may be marked complete. An uncertain send
// stays unknown and may only be revisited through capture-only recovery.
export async function advanceVisualBatch(
  state: VisualBatchState,
  originalByteLength: number,
  index: number,
  outcome:
    | { kind: "unknown" }
    | { kind: "not_sent" }
    | { kind: "complete"; outputHash: string },
): Promise<VisualBatchState> {
  await resolveVisualBatch(
    state,
    originalByteLength,
    index,
    outcome.kind === "complete",
  );
  const current = state.batches[index];
  if (
    current.state === "complete" ||
    (outcome.kind !== "complete" && current.state !== "pending") ||
    (outcome.kind === "complete" &&
      !sha256.safeParse(outcome.outputHash).success)
  )
    reject();
  const next = structuredClone(state);
  next.batches[index] =
    outcome.kind === "complete"
      ? { ...current, state: "complete", outputHash: outcome.outputHash }
      : { ...current, state: outcome.kind };
  if (!(await verifyVisualBatchState(next, originalByteLength))) reject();
  return next;
}

// Only a persisted, executor-proved zero-send child may be replaced. Earlier
// completed children and their captured results remain bound to the same plan.
export async function retryNotSentVisualBatch(
  state: VisualBatchState,
  originalByteLength: number,
  index: number,
): Promise<VisualBatchState> {
  if (
    !(await verifyVisualBatchState(state, originalByteLength)) ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= state.batches.length ||
    state.batches[index].state !== "not_sent" ||
    state.batches.slice(0, index).some((batch) => batch.state !== "complete")
  )
    reject();
  const rebuilt = await createVisualBatchState({
    ...state,
    originalByteLength,
    images: state.batches.flatMap((batch) => batch.images),
  });
  const retry = (state.batches[index].retry ?? 0) + 1;
  if (retry > 100) reject();
  const next = structuredClone(state);
  next.batches[index] = {
    ...state.batches[index],
    state: "pending",
    retry,
    operationId: await childId({
      namespace: "unnc-visual-not-sent-retry-v1",
      base: rebuilt.batches[index].operationId,
      retry,
    }),
  };
  if (!(await verifyVisualBatchState(next, originalByteLength))) reject();
  return next;
}
