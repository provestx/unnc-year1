import { requestHash } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import { sha256, uuid } from "../../lib/stage2-contracts";
import type { SourceBatchSlice } from "../../lib/intake/batch-planning";
import type { ParsedPage } from "./ports";

// This private state is bound to the parent job and immutable source. It must
// be saved with the parent record's revision/lease CAS before any dispatch.
export type TextBatchState = {
  version: 1;
  // Absent on legacy plans; chosen only by trusted server-side plan creation.
  promptFormat?: "flat-v2";
  ownerId: string;
  intakeId: string;
  parentOperationId: string;
  workingRevision: string;
  originalSha256: string;
  sourceHash: string;
  planHash: string;
  batches: Array<{
    operationId: string;
    // A single replacement is allowed only after the previous child is proved not sent.
    retry?: 1;
    slices: Array<Omit<SourceBatchSlice, "text">>;
    state: "pending" | "complete" | "unknown";
    outputHash?: string;
  }>;
};

const reject = (): never => {
  throw new IntakeError("INVALID_INPUT", 422);
};
const childId = async (binding: unknown) => {
  const hash = await requestHash(binding);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
};

export async function createTextBatchState(input: {
  ownerId: string;
  intakeId: string;
  parentOperationId: string;
  workingRevision: string;
  originalSha256: string;
  promptFormat?: "flat-v2";
  pages: readonly ParsedPage[];
  batches: readonly (readonly SourceBatchSlice[])[];
}): Promise<TextBatchState> {
  if (
    ![
      input.ownerId,
      input.intakeId,
      input.parentOperationId,
      input.workingRevision,
    ].every((id) => uuid.safeParse(id).success) ||
    !sha256.safeParse(input.originalSha256).success ||
    (input.promptFormat !== undefined && input.promptFormat !== "flat-v2") ||
    !input.pages.length ||
    !input.batches.length ||
    input.batches.length > 5000
  )
    reject();
  const byPage = new Map(input.pages.map((page) => [page.page, page]));
  if (byPage.size !== input.pages.length) reject();
  let pageIndex = 0;
  let offset = 0;
  const slices = input.batches.map((batch) => {
    if (!batch.length) reject();
    return batch.map((slice) => {
      const page = input.pages[pageIndex];
      if (
        !page ||
        page.page !== slice.page ||
        page.unit !== slice.unit ||
        slice.start !== offset ||
        !Number.isSafeInteger(slice.end) ||
        slice.end < slice.start ||
        slice.end > page.text.length ||
        slice.text !== page.text.slice(slice.start, slice.end) ||
        (slice.end < page.text.length &&
          /[\uD800-\uDBFF]/u.test(page.text[slice.end - 1] ?? "") &&
          /[\uDC00-\uDFFF]/u.test(page.text[slice.end] ?? "")) ||
        (slice.end === slice.start && page.text.length !== 0)
      )
        reject();
      offset = slice.end;
      if (offset === page.text.length) {
        pageIndex++;
        offset = 0;
      }
      const { text: _text, ...position } = slice;
      return position;
    });
  });
  if (pageIndex !== input.pages.length || offset !== 0) reject();
  const sourceHash = await requestHash(input.pages);
  const planHash = await requestHash(slices);
  const binding = {
    namespace: "unnc-intake-text-batch-v1",
    ownerId: input.ownerId,
    intakeId: input.intakeId,
    parentOperationId: input.parentOperationId,
    workingRevision: input.workingRevision,
    originalSha256: input.originalSha256,
    sourceHash,
    planHash,
    ...(input.promptFormat ? { promptFormat: input.promptFormat } : {}),
  };
  return {
    version: 1,
    ...binding,
    batches: await Promise.all(
      slices.map(async (positions, index) => ({
        operationId: await childId({ ...binding, index }),
        slices: positions,
        state: "pending" as const,
      })),
    ),
  };
}

// Reconstruct the complete source and identity before trusting a persisted
// plan. Unknown is a fence: callers may only try capture-only recovery.
export async function verifyTextBatchState(
  state: TextBatchState,
  pages: readonly ParsedPage[],
): Promise<boolean> {
  try {
    if (state.version !== 1) return false;
    const byPage = new Map(pages.map((page) => [page.page, page]));
    const rebuilt = await createTextBatchState({
      ...state,
      pages,
      batches: state.batches.map((batch) =>
        batch.slices.map((position) => ({
          ...position,
          text:
            byPage
              .get(position.page)
              ?.text.slice(position.start, position.end) ?? "",
        })),
      ),
    });
    if (
      rebuilt.sourceHash !== state.sourceHash ||
      rebuilt.planHash !== state.planHash
    )
      return false;
    let unfinished = false;
    for (let i = 0; i < state.batches.length; i++) {
      const batch = state.batches[i];
      if (batch.retry !== undefined && batch.retry !== 1) return false;
      const expected = batch.retry === 1
        ? await childId({ namespace: "unnc-text-batch-not-sent-retry-v1", previous: rebuilt.batches[i].operationId })
        : rebuilt.batches[i].operationId;
      if (batch.operationId !== expected) return false;
      if (batch.state === "complete") {
        if (unfinished || !sha256.safeParse(batch.outputHash).success)
          return false;
      } else if (batch.state === "pending" || batch.state === "unknown") {
        if (
          batch.outputHash !== undefined ||
          (unfinished && batch.state === "unknown")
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

export async function resolveTextBatch(
  state: TextBatchState,
  pages: readonly ParsedPage[],
  index: number,
  capturedOnly: boolean,
) {
  if (
    !(await verifyTextBatchState(state, pages)) ||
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
  const batch = state.batches[index];
  const source = new Map(pages.map((page) => [page.page, page]));
  return {
    operationId: batch.operationId,
    pages: batch.slices.map((slice) => ({
      page: slice.page,
      ...(slice.unit ? { unit: slice.unit } : {}),
      text: source.get(slice.page)!.text.slice(slice.start, slice.end),
    })),
  };
}

// The caller must first verify a capture through the executor, then persist
// this transition atomically with the parent revision and source checks. This
// helper alone is never evidence that an output was received or settled.
export async function advanceTextBatch(
  state: TextBatchState,
  pages: readonly ParsedPage[],
  index: number,
  outcome: { kind: "complete"; outputHash: string } | { kind: "unknown" },
) {
  const selected = await resolveTextBatch(
    state,
    pages,
    index,
    outcome.kind === "complete",
  );
  const current = state.batches[index];
  if (
    current.state === "complete" ||
    (outcome.kind === "unknown" && current.state !== "pending") ||
    (outcome.kind === "complete" &&
      !sha256.safeParse(outcome.outputHash).success)
  )
    reject();
  const next = structuredClone(state);
  next.batches[index] =
    outcome.kind === "complete"
      ? { ...current, state: "complete", outputHash: outcome.outputHash }
      : { ...current, state: "unknown" };
  if (!(await verifyTextBatchState(next, pages))) reject();
  return { state: next, operationId: selected.operationId };
}

// Called only after the executor proves that this exact child did not enter
// transport and has finished its reservation. The CAS must persist this before
// the replacement child can be dispatched. A second failure stops the batch.
export async function retryNotSentTextBatch(
  state: TextBatchState, pages: readonly ParsedPage[], index: number,
): Promise<TextBatchState> {
  await resolveTextBatch(state, pages, index, false);
  const batch = state.batches[index];
  if (batch.state !== "pending" || batch.retry !== undefined) reject();
  const next = structuredClone(state);
  next.batches[index] = { ...batch, retry: 1, operationId: await childId({
    namespace: "unnc-text-batch-not-sent-retry-v1", previous: batch.operationId,
  }) };
  if (!(await verifyTextBatchState(next, pages))) reject();
  return next;
}
