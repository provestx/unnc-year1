import { createLearningClient, type LearningHistory } from "./client";
import {
  READ_SCOPE_REQUEST,
  scopedPrivateReadResponse,
} from "../private-read-scope";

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
  grantRevision?: string;
  csrfToken: string;
  signal: AbortSignal;
}): Promise<LearningHistory> {
  if (input.signal.aborted) return Promise.reject(new Error("Read aborted"));
  const key = JSON.stringify([
    input.accountId,
    input.grantRevision,
    input.csrfToken,
  ]);
  let entry = pending.get(key);
  if (!entry) {
    const controller = new AbortController();
    const scope =
      input.grantRevision === undefined
        ? null
        : {
            ownerId: input.accountId,
            grantRevision: input.grantRevision,
          };
    const created = {
      controller,
      consumers: 0,
      work: createLearningClient({
        accountId: input.accountId,
        csrfToken: input.csrfToken,
        signal: controller.signal,
        fetch: async (request, init) => {
          if (!scope) return fetch(request, init);
          const headers = new Headers(init?.headers);
          headers.set(READ_SCOPE_REQUEST, "1");
          const response = await fetch(request, { ...init, headers });
          if (response.status === 401 || response.status === 403)
            throw Object.assign(new Error("History access unavailable"), {
              status: response.status,
            });
          return scopedPrivateReadResponse(response, scope, () =>
            controller.signal.aborted ? null : scope,
          );
        },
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
