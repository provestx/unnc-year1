import { IntakeError, ModelNotSentError } from "../../lib/intake/errors";
import { requestHash } from "../../lib/intake/primitives";
import {
  advanceTextBatch,
  resolveTextBatch,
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
}): Promise<{ state: TextBatchState; complete: boolean; output?: T }> {
  const { state, pages } = input;
  if (!(await verifyTextBatchState(state, pages)))
    throw new IntakeError("INVALID_INPUT", 422);
  const index = state.batches.findIndex((batch) => batch.state !== "complete");
  if (index === -1) return { state, complete: true };
  const capturedOnly = state.batches[index].state === "unknown";
  const batch = await resolveTextBatch(state, pages, index, capturedOnly);
  let output: T;
  try {
    output = await input.run({ ...batch, index, capturedOnly });
  } catch (error) {
    // Preserve pending on a proved not-sent failure; the caller must inspect
    // whether its executor record is terminal before choosing a new attempt.
    // Anything else stays fenced and can only use capture recovery.
    if (!capturedOnly && !(error instanceof ModelNotSentError)) {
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
