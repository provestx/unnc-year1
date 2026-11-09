export function createPrivateGetLimiter(limit: number) {
  let active = 0;
  const waiters: Array<() => void> = [];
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
      if (next) next();
      else active = Math.max(0, active - 1);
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
