import { AsyncLocalStorage } from "node:async_hooks";

type WaitUntil = (work: Promise<unknown>) => void;
const lifetime = new AsyncLocalStorage<WaitUntil>();
export function withCancellationCleanup<T>(
  waitUntil: WaitUntil,
  request: () => Promise<T>,
) {
  return lifetime.run(waitUntil, request);
}

export async function runCancellationCleanup(cleanup: () => Promise<void>) {
  const work = cleanup().catch(() => {
    // Indexed temporary objects remain eligible for the next reclaim pass.
  });
  const waitUntil = lifetime.getStore();
  if (waitUntil) {
    try {
      waitUntil(work);
      return;
    } catch {
      /* A local or expired context must await the same work. */
    }
  }
  await work;
}
