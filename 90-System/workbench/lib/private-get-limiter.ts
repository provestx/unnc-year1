export const PRIVATE_TODAY_GET_LIMIT = 8;

const TODAY_UNLIMITED_GETS = new Set([
  "/api/local/v2/learning/task-deadlines",
  "/api/local/v2/learning/calendar",
  "/api/local/v2/learning/calendar-provenance",
  "/api/local/v2/learning/review-plan",
  "/api/local/v2/learning/review-preferences",
]);

export function isLimitedPrivateGet(pathname: string) {
  return (
    pathname.startsWith("/api/local/") &&
    pathname !== "/api/local/v2/me" &&
    !TODAY_UNLIMITED_GETS.has(pathname)
  );
}

export function createPrivateGetLimiter(limit: number) {
  let active = 0;
  const waiters: Array<() => void> = [];
  const observers = new Set<() => void>();
  return {
    acquire(): Promise<void> {
      if (active < limit) {
        active += 1;
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        waiters.push(resolve);
      });
    },
    release(): void {
      const next = waiters.shift();
      // A queued foreground request inherits the slot before speculative
      // readers can be notified. Observers never acquire a slot themselves.
      if (next) return next();
      active = Math.max(0, active - 1);
      for (const notify of observers) notify();
    },
    onReleaseBelow(threshold: number, wake: () => void) {
      let cancelled = false;
      const notify = () => {
        if (active >= threshold || waiters.length) return;
        observers.delete(notify);
        queueMicrotask(() => {
          if (!cancelled) wake();
        });
      };
      observers.add(notify);
      return () => {
        cancelled = true;
        observers.delete(notify);
      };
    },
    get active() {
      return active;
    },
    get waiting() {
      return waiters.length;
    },
  };
}

export async function runLimited<T>(
  limiter: { acquire(): Promise<void>; release(): void },
  work: () => Promise<T>,
): Promise<T> {
  await limiter.acquire();
  try {
    return await work();
  } finally {
    limiter.release();
  }
}

export const privateGetLimiter = createPrivateGetLimiter(
  PRIVATE_TODAY_GET_LIMIT,
);
