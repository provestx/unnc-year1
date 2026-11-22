import { IntakeError, ModelNotSentError } from "../../lib/intake/errors";
import { requestHash } from "../../lib/intake/primitives";
import {
  advanceTextBatch,
  resolveTextBatch,
  retryNotSentTextBatch,
  verifyTextBatchState,
  type TextBatchState,
} from "./batch-state";
import type { ParsedPage } from "./ports";

// Execute at most one child per lease. `run` is the reviewed model bridge and
// `checkpoint` must be one parent-record CAS with current source/identity and
// lease predicates. A process crash can replay the same child operation; the
// executor itself fences dispatch and only reuses a verified capture.
export async function runTextBatchStep<T>(input: {
  state: TextBatchState;
  pages: readonly ParsedPage[];
  captureOnly?: boolean;
  beforeSend?: () => Promise<boolean>;
  run: (batch: {
    operationId: string;
    index: number;
    pages: readonly ParsedPage[];
    capturedOnly: boolean;
  }) => Promise<T>;
  checkpoint: (
    previous: TextBatchState,
    next: TextBatchState,
  ) => Promise<boolean>;
}): Promise<{
  state: TextBatchState;
  complete: boolean;
  deferred?: boolean;
  output?: T;
}> {
  const { state } = input;
  const { pages } = input;
  if (!(await verifyTextBatchState(state, pages)))
    throw new IntakeError("INVALID_INPUT", 422);
  const index = state.batches.findIndex((batch) => batch.state !== "complete");
  if (index === -1) return { state, complete: true };
  const capturedOnly =
    input.captureOnly === true || state.batches[index].state === "unknown";
  const batch = await resolveTextBatch(state, pages, index, capturedOnly);
  if (!capturedOnly && input.beforeSend && !(await input.beforeSend()))
    return { state, complete: false, deferred: true };
  let output: T;
  try {
    output = await input.run({ ...batch, index, capturedOnly });
  } catch (error) {
    // A verified zero-send child can be replaced once after a durable CAS.
    // The original operation remains in the executor and ledger for audit.
    if (
      !capturedOnly &&
      error instanceof ModelNotSentError &&
      error.code !== "USAGE_LIMIT" &&
      state.batches[index].retry === undefined
    ) {
      const next = await retryNotSentTextBatch(state, pages, index);
      if (!(await input.checkpoint(state, next)))
        throw new IntakeError("REVISION_CONFLICT", 409);
      return runTextBatchStep({ ...input, state: next });
    }
    if (
      error instanceof IntakeError &&
      error.code === "UNSAFE_OUTPUT" &&
      !error.retryable
    )
      throw error;
    // Anything uncertain stays fenced and can only use capture recovery.
    if (
      state.batches[index].state === "pending" &&
      (capturedOnly || !(error instanceof ModelNotSentError))
    ) {
      const next = (
        await advanceTextBatch(state, pages, index, { kind: "unknown" })
      ).state;
      if (!(await input.checkpoint(state, next)))
        throw new IntakeError("REVISION_CONFLICT", 409);
    }
    throw error;
  }
  const next = (
    await advanceTextBatch(state, pages, index, {
      kind: "complete",
      outputHash: await requestHash(output),
    })
  ).state;
  if (!(await input.checkpoint(state, next)))
    throw new IntakeError("REVISION_CONFLICT", 409);
  return {
    state: next,
    complete: next.batches.every((item) => item.state === "complete"),
    output,
  };
}
