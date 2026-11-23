import { requestHash } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import { sha256, uuid } from "../../lib/stage2-contracts";
import type { SourceBatchSlice } from "../../lib/intake/batch-planning";
import type { ParsedPage } from "./ports";

// This private state is bound to the parent job and immutable source. It must
// be saved with the parent record's revision/lease CAS before any dispatch.
export type TextBatchState = {
  version: 1;
  ownerId: string;
  intakeId: string;
  parentOperationId: string;
  workingRevision: string;
  originalSha256: string;
  sourceHash: string;
  planHash: string;
  batches: Array<{
    operationId: string;
    // 1 is the legacy zero-send replacement. Later values are explicit resumes only.
    retry?: number;
    // Explicit settled-validation retries only. Distinct from not_sent resume ids.
    chargedRetry?: number;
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
      const retry = batch.retry ?? 0;
      const chargedRetry = batch.chargedRetry ?? 0;
      if (
        !Number.isSafeInteger(retry) ||
        retry < 0 ||
        retry > 100 ||
        !Number.isSafeInteger(chargedRetry) ||
        chargedRetry < 0 ||
        chargedRetry > 10
      )
        return false;
      const base = rebuilt.batches[i].operationId;
      const expected =
        chargedRetry > 0
          ? await childId({
              namespace: "unnc-text-batch-settled-validation-retry-v1",
              base,
              chargedRetry,
              ...(retry > 0 ? { notSentResume: retry } : {}),
            })
          : retry === 0
            ? base
            : retry === 1
              ? await childId({
                  namespace: "unnc-text-batch-not-sent-retry-v1",
                  previous: base,
                })
              : await childId({
                  namespace: "unnc-text-batch-explicit-resume-v1",
                  base,
                  retry,
                });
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

const TEXT_NOT_SENT_RETRY_CAP = 100;
const TEXT_SETTLED_VALIDATION_RETRY_CAP = 10;

async function replacementOperationId(
  base: string,
  retry: number,
): Promise<string> {
  if (retry === 1)
    return childId({
      namespace: "unnc-text-batch-not-sent-retry-v1",
      previous: base,
    });
  return childId({
    namespace: "unnc-text-batch-explicit-resume-v1",
    base,
    retry,
  });
}

// Explicit resume only. The same-turn runner must not call this after a
// refusal: that minted a second operation and sent it into the same closed
// window. Each call consumes one generation, and 100 is the hard stop.
export async function resumeNotSentTextBatch(
  state: TextBatchState,
  pages: readonly ParsedPage[],
  index: number,
): Promise<TextBatchState> {
  await resolveTextBatch(state, pages, index, false);
  const batch = state.batches[index];
  const retry = batch.retry ?? 0;
  const chargedRetry = batch.chargedRetry ?? 0;
  if (
    batch.state !== "pending" ||
    !Number.isSafeInteger(retry) ||
    retry < 0 ||
    retry >= TEXT_NOT_SENT_RETRY_CAP ||
    !Number.isSafeInteger(chargedRetry) ||
    chargedRetry < 0 ||
    chargedRetry > TEXT_SETTLED_VALIDATION_RETRY_CAP
  )
    reject();
  const rebuilt = await createTextBatchState({
    ...state,
    pages,
    batches: state.batches.map((item) =>
      item.slices.map((position) => ({
        ...position,
        text:
          pages.find((page) => page.page === position.page)?.text.slice(
            position.start,
            position.end,
          ) ?? "",
      })),
    ),
  });
  const nextRetry = retry + 1;
  const next = structuredClone(state);
  next.batches[index] = {
    ...batch,
    retry: nextRetry,
    operationId:
      chargedRetry > 0
        ? await childId({
            namespace: "unnc-text-batch-settled-validation-retry-v1",
            base: rebuilt.batches[index].operationId,
            chargedRetry,
            notSentResume: nextRetry,
          })
        : await replacementOperationId(
            rebuilt.batches[index].operationId,
            nextRetry,
          ),
  };
  if (!(await verifyTextBatchState(next, pages))) reject();
  return next;
}

export async function resumeSettledValidationTextBatch(
  state: TextBatchState,
  pages: readonly ParsedPage[],
  index: number,
): Promise<TextBatchState> {
  await resolveTextBatch(
    state,
    pages,
    index,
    state.batches[index]?.state === "unknown",
  );
  const batch = state.batches[index];
  const chargedRetry = batch.chargedRetry ?? 0;
  if (
    (batch.state !== "pending" && batch.state !== "unknown") ||
    !Number.isSafeInteger(chargedRetry) ||
    chargedRetry < 0 ||
    chargedRetry >= TEXT_SETTLED_VALIDATION_RETRY_CAP
  )
    reject();
  const rebuilt = await createTextBatchState({
    ...state,
    pages,
    batches: state.batches.map((item) =>
      item.slices.map((position) => ({
        ...position,
        text:
          pages.find((page) => page.page === position.page)?.text.slice(
            position.start,
            position.end,
          ) ?? "",
      })),
    ),
  });
  const nextCharged = chargedRetry + 1;
  const next = structuredClone(state);
  next.batches[index] = {
    ...batch,
    state: "pending",
    chargedRetry: nextCharged,
    operationId: await childId({
      namespace: "unnc-text-batch-settled-validation-retry-v1",
      base: rebuilt.batches[index].operationId,
      chargedRetry: nextCharged,
    }),
  };
  delete next.batches[index].retry;
  delete next.batches[index].outputHash;
  if (!(await verifyTextBatchState(next, pages))) reject();
  return next;
}

// Called only after the executor proves that this exact child did not enter
// transport and has finished its reservation. Kept for the single legacy
// generation; new resumes go through resumeNotSentTextBatch.
export async function retryNotSentTextBatch(
  state: TextBatchState,
  pages: readonly ParsedPage[],
  index: number,
): Promise<TextBatchState> {
  await resolveTextBatch(state, pages, index, false);
  const batch = state.batches[index];
  if (batch.state !== "pending" || batch.retry !== undefined) reject();
  const next = structuredClone(state);
  next.batches[index] = {
    ...batch,
    retry: 1,
    operationId: await childId({
      namespace: "unnc-text-batch-not-sent-retry-v1",
      previous: batch.operationId,
    }),
  };
  if (!(await verifyTextBatchState(next, pages))) reject();
  return next;
}
