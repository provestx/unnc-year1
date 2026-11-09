// Coalesce only within one request. Cloudflare Workers reuse isolates, and a
// Promise that performs D1/stream I/O belongs to the request that started it.
// Sharing that Promise across requests can hang or throw
// "Cannot perform I/O on behalf of a different request". Successful rows stay
// in this ALS map until the request ends or withLiveIdentityRead() clears them,
// so sequential resolve/authorize/revalidate share one session read. Failed
// reads are forgotten. The next request always starts a new scope.
import { AsyncLocalStorage } from "node:async_hooks";

type Scope = {
  objects: WeakMap<object, Promise<unknown>>;
  nested: WeakMap<object, Map<string, Promise<unknown>>>;
};

const scopes = new AsyncLocalStorage<Scope>();

export function withInflightReadScope<T>(work: () => Promise<T>): Promise<T> {
  return scopes.run({ objects: new WeakMap(), nested: new WeakMap() }, work);
}

function rememberString<T>(
  slots: Map<string, Promise<unknown>>,
  key: string,
  run: () => Promise<T>,
): Promise<T> {
  const existing = slots.get(key);
  if (existing) return existing as Promise<T>;
  let work!: Promise<T>;
  work = (async () => {
    try {
      return await run();
    } catch (error) {
      if (slots.get(key) === work) slots.delete(key);
      throw error;
    }
  })();
  slots.set(key, work);
  return work;
}

function rememberObject<T>(
  slots: WeakMap<object, Promise<unknown>>,
  key: object,
  run: () => Promise<T>,
): Promise<T> {
  const existing = slots.get(key);
  if (existing) return existing as Promise<T>;
  let work!: Promise<T>;
  work = (async () => {
    try {
      return await run();
    } catch (error) {
      if (slots.get(key) === work) slots.delete(key);
      throw error;
    }
  })();
  slots.set(key, work);
  return work;
}

// Drop request-scoped snapshots before a post-read identity fence. Completed
// rows must not outlive that fence, and they still never leave this ALS scope.
export function invalidateInflightReads(): void {
  const store = scopes.getStore();
  if (!store) return;
  store.objects = new WeakMap();
  store.nested = new WeakMap();
}

export async function withLiveIdentityRead<T>(
  work: () => Promise<T>,
): Promise<T> {
  invalidateInflightReads();
  try {
    return await work();
  } finally {
    invalidateInflightReads();
  }
}

export function inflightReadFor<T extends object, R>(
  key: T,
  run: () => Promise<R>,
): Promise<R> {
  const objects = scopes.getStore()?.objects;
  if (!objects) return run();
  return rememberObject(objects, key, run);
}

export function inflightReadOn<T>(
  owner: object,
  key: string,
  run: () => Promise<T>,
): Promise<T> {
  const nested = scopes.getStore()?.nested;
  if (!nested) return run();
  let slots = nested.get(owner);
  if (!slots) {
    slots = new Map();
    nested.set(owner, slots);
  }
  return rememberString(slots, key, run);
}
