import { createLearningClient, LearningClientError } from "../learning/client";
import type { InitialQuestionSet } from "../stage2-contracts";

export type InitialQuestionReader = (
  materialVersionId: string,
  signal?: AbortSignal,
) => Promise<InitialQuestionSet | null>;

// Owned by one mounted workspace identity/version/revision, never a global cache.
// Consumers cancel independently; no pending read survives its final consumer.
export function createInitialQuestionReader(input: {
  accountId: string;
  csrfToken: string;
  materialVersionId: string;
}): InitialQuestionReader {
  type Read = {
    controller: AbortController;
    consumers: Set<symbol>;
    settled: boolean;
    promise: Promise<InitialQuestionSet | null>;
  };
  let read: Read | null = null;
  const aborted = () => new DOMException("Read cancelled", "AbortError");
  return (materialVersionId, signal) => {
    if (signal?.aborted) return Promise.reject(aborted());
    if (materialVersionId !== input.materialVersionId)
      return Promise.reject(new LearningClientError("SOURCE_UNAVAILABLE"));
    if (!read) {
      const controller = new AbortController();
      const next: Read = {
        controller,
        consumers: new Set(),
        settled: false,
        promise: Promise.resolve(null),
      };
      // A stalled GET must settle so consumers can show a real retry state.
      const timeout = setTimeout(() => controller.abort(), 15000);
      next.promise = Promise.resolve()
        .then(() => {
          if (controller.signal.aborted) throw aborted();
          return createLearningClient({
            ...input,
            signal: controller.signal,
          }).initial(materialVersionId);
        })
        .then(
          (value) => {
            if (controller.signal.aborted) throw aborted();
            next.settled = true;
            return value;
          },
          (failure) => {
            if (read === next) read = null;
            throw failure;
          },
        )
        .finally(() => clearTimeout(timeout));
      read = next;
    }
    const current = read;
    const consumer = Symbol();
    current.consumers.add(consumer);
    return new Promise((resolve, reject) => {
      let active = true;
      const release = () => {
        if (!active) return false;
        active = false;
        signal?.removeEventListener("abort", cancel);
        current.consumers.delete(consumer);
        if (!current.settled && !current.consumers.size) {
          current.controller.abort();
          if (read === current) read = null;
        }
        return true;
      };
      const cancel = () => {
        if (release()) reject(aborted());
      };
      signal?.addEventListener("abort", cancel, { once: true });
      current.promise.then(
        (value) => {
          if (release()) resolve(value);
        },
        (failure) => {
          if (release()) reject(failure);
        },
      );
    });
  };
}
