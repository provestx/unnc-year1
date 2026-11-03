import { createLearningClient, type LearningHistory } from "./client";

// Only coalesce concurrent reads for the exact authenticated browser scope.
// A completed result is never retained here and mutations do not use it.
const pending = new Map<
  string,
  {
    controller: AbortController;
    work: Promise<LearningHistory>;
    consumers: number;
  }
>();

export function readSharedLearningHistory(input: {
  accountId: string;
  csrfToken: string;
  signal: AbortSignal;
}): Promise<LearningHistory> {
  if (input.signal.aborted) return Promise.reject(new Error("Read aborted"));
  const key = JSON.stringify([input.accountId, input.csrfToken]);
  let entry = pending.get(key);
  if (!entry) {
    const controller = new AbortController();
    const created = {
      controller,
      consumers: 0,
      work: createLearningClient({
        accountId: input.accountId,
        csrfToken: input.csrfToken,
        signal: controller.signal,
      }).history(),
    };
    entry = created;
    pending.set(key, created);
    void created.work.then(
      () => {
        if (pending.get(key) === created) pending.delete(key);
      },
      () => {
        if (pending.get(key) === created) pending.delete(key);
      },
    );
  }
  const current = entry;
  current.consumers++;
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = () => {
      if (done) return false;
      done = true;
      input.signal.removeEventListener("abort", abort);
      current.consumers--;
      if (!current.consumers && pending.get(key) === current) {
        pending.delete(key);
        current.controller.abort();
      }
      return true;
    };
    const abort = () => {
      if (finish()) reject(new Error("Read aborted"));
    };
    input.signal.addEventListener("abort", abort, { once: true });
    if (input.signal.aborted) return abort();
    current.work.then(
      (history) => {
        if (finish()) resolve(history);
      },
      (error) => {
        if (finish()) reject(error);
      },
    );
  });
}
