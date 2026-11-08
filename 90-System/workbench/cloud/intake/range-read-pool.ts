import { IntakeError } from "../../lib/intake/errors";

// Both PDF.js text extraction and the browser renderer share a bounded pool.
// At most four authenticated 1 MiB range reads are in flight per isolate.
let active = 0;
const waiting: Array<() => void> = [];
export async function boundedRangeRead<T>(
  signal: AbortSignal,
  read: () => Promise<T>,
  onError?: () => void,
): Promise<T> {
  if (signal.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
  if (active >= 4) {
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => {
        const index = waiting.indexOf(done);
        if (index >= 0) waiting.splice(index, 1);
        reject(new IntakeError("UNAVAILABLE", 503, true));
      };
      waiting.push(done);
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
    });
  } else active++;
  try {
    if (signal.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
    return await read();
  } catch (error) {
    onError?.();
    throw error;
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}
