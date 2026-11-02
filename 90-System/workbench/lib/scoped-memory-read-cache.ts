// Confirmed GET responses only; owned by one mounted account/session scope.
// Values and pending work are bounded, never persisted, and fenced on clear.
export function createScopedMemoryReadCache({
  maxEntries = 9,
  maxBytes = 2 * 1024 * 1024,
  ttl = 5 * 60 * 1000,
} = {}) {
  const values = new Map<
    string,
    { value: unknown; bytes: number; savedAt: number }
  >();
  const pending = new Map<
    string,
    { controller: AbortController; work: Promise<unknown> }
  >();
  let epoch = 0,
    bytes = 0;
  const drop = (key: string) => {
    const value = values.get(key);
    if (value) bytes -= value.bytes;
    values.delete(key);
  };
  function peek<T>(key: string, maxAge = ttl): T | undefined {
    const entry = values.get(key);
    if (!entry) return;
    const age = Date.now() - entry.savedAt;
    if (age < 0 || age >= ttl) {
      drop(key);
      return;
    }
    // A value can be too old for direct reuse while still providing an ETag
    // and a previous result for the subsequent conditional request.
    if (age >= maxAge) return;
    values.delete(key);
    values.set(key, entry);
    return entry.value as T;
  }
  return {
    peek,
    load<T>(
      key: string,
      read: (signal: AbortSignal) => Promise<T>,
      freshFor = 0,
    ): Promise<T> {
      const running = pending.get(key);
      if (running) return running.work as Promise<T>;
      if (freshFor > 0) {
        const warm = peek<T>(key, freshFor);
        if (warm !== undefined) return Promise.resolve(warm);
      }
      const generation = epoch,
        controller = new AbortController();
      const work = (async () => {
        await Promise.resolve();
        try {
          controller.signal.throwIfAborted();
          const value = await read(controller.signal);
          controller.signal.throwIfAborted();
          if (generation !== epoch) throw Error("Read scope invalidated");
          const size = new TextEncoder().encode(
            JSON.stringify(value),
          ).byteLength;
          drop(key);
          if (size <= maxBytes) {
            values.set(key, { value, bytes: size, savedAt: Date.now() });
            bytes += size;
            while (values.size > maxEntries || bytes > maxBytes)
              drop(values.keys().next().value!);
          }
          return value;
        } finally {
          if (pending.get(key)?.controller === controller) pending.delete(key);
        }
      })();
      pending.set(key, { controller, work });
      while (pending.size > maxEntries) {
        const first = pending.keys().next().value!;
        pending.get(first)!.controller.abort();
        pending.delete(first);
      }
      return work;
    },
    abort() {
      epoch++;
      for (const item of pending.values()) item.controller.abort();
      pending.clear();
    },
    clear() {
      epoch++;
      for (const item of pending.values()) item.controller.abort();
      pending.clear();
      values.clear();
      bytes = 0;
    },
  };
}
