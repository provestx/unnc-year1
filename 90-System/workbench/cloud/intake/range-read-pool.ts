import { AsyncLocalStorage } from "node:async_hooks";
import { IntakeError } from "../../lib/intake/errors";

type RangeReadPool = { active: number; waiting: Array<() => void> };
const local = new AsyncLocalStorage<RangeReadPool>();
// Fallback only for unit tests that call boundedRangeRead without a request
// pool. Production parse/render must enter withRangeReadPool so waiters and
// in-flight reads cannot leak into another intake on the same isolate.
const fallback: RangeReadPool = { active: 0, waiting: [] };

function pool(): RangeReadPool {
  return local.getStore() ?? fallback;
}

export function rangeReadPoolActive(): boolean {
  return local.getStore() != null;
}

export function withRangeReadPool<T>(work: () => Promise<T>): Promise<T> {
  return local.run({ active: 0, waiting: [] }, work);
}

// Both PDF.js text extraction and the browser renderer share a bounded pool.
// At most four authenticated 1 MiB range reads are in flight per request.
export async function boundedRangeRead<T>(
  signal: AbortSignal,
  read: () => Promise<T>,
  onError?: () => void,
): Promise<T> {
  const state = pool();
  if (signal.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
  if (state.active >= 4) {
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => {
        const index = state.waiting.indexOf(done);
        if (index >= 0) state.waiting.splice(index, 1);
        reject(new IntakeError("UNAVAILABLE", 503, true));
      };
      state.waiting.push(done);
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
    });
  } else state.active++;
  try {
    if (signal.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
    return await read();
  } catch (error) {
    onError?.();
    throw error;
  } finally {
    const next = state.waiting.shift();
    if (next) next();
    else state.active--;
  }
}
