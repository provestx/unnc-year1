import { IntakeClientError } from "../intake/client";
import type { ArchivedOcrProgress } from "../stage2-contracts";

// Only image preparation overlaps. Uploads remain strictly ordered and each
// returned checkpoint is authoritative, including when another tab advances it.
export async function stageArchivedPdfPages(options: {
  initial: ArchivedOcrProgress;
  signal: AbortSignal;
  prepare: (firstPage: number, signal: AbortSignal) => Promise<File[]>;
  stage: (
    revisionId: string,
    page: number,
    image: File,
  ) => Promise<ArchivedOcrProgress>;
  progress: (state: ArchivedOcrProgress) => void;
}): Promise<ArchivedOcrProgress> {
  let state = options.initial;
  let pending:
    | {
        first: number;
        controller: AbortController;
        result: Promise<
          { images: File[]; error?: never } | { images?: never; error: unknown }
        >;
      }
    | undefined;
  const start = (first: number) => {
    const controller = new AbortController();
    const signal = AbortSignal.any([options.signal, controller.signal]);
    return {
      first,
      controller,
      result: options.prepare(first, signal).then(
        (images) => ({ images }),
        (error: unknown) => ({ error }),
      ),
    };
  };
  try {
    while (state.stagedPages < state.pageCount) {
      options.signal.throwIfAborted();
      const first = state.stagedPages + 1;
      if (pending && pending.first !== first) {
        pending.controller.abort();
        pending = undefined;
      }
      const current = pending ?? start(first);
      pending = undefined;
      const result = await current.result;
      if ("error" in result) throw result.error;
      const images = result.images;
      if (images.length !== Math.min(8, state.pageCount - first + 1))
        throw new IntakeClientError("INVALID_RESPONSE", true);
      const next = first + images.length;
      if (next <= state.pageCount) pending = start(next);
      for (const [index, image] of images.entries()) {
        options.signal.throwIfAborted();
        state = await options.stage(state.revisionId, first + index, image);
        options.progress(state);
      }
    }
    return state;
  } finally {
    pending?.controller.abort();
  }
}
