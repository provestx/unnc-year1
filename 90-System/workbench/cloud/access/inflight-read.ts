// In-flight coalescing only. Completed reads are not cached, so a later
// session revoke, grant change or quota write is observed by the next caller.
const objects = new WeakMap<object, Promise<unknown>>();
const nested = new WeakMap<object, Map<string, Promise<unknown>>>();

export function inflightReadFor<T extends object, R>(
  key: T,
  run: () => Promise<R>,
): Promise<R> {
  const existing = objects.get(key);
  if (existing) return existing as Promise<R>;
  const work = Promise.resolve()
    .then(run)
    .finally(() => {
      if (objects.get(key) === work) objects.delete(key);
    });
  objects.set(key, work);
  return work;
}

export function inflightReadOn<T>(
  owner: object,
  key: string,
  run: () => Promise<T>,
): Promise<T> {
  let slots = nested.get(owner);
  if (!slots) {
    slots = new Map();
    nested.set(owner, slots);
  }
  const existing = slots.get(key);
  if (existing) return existing as Promise<T>;
  const work = Promise.resolve()
    .then(run)
    .finally(() => {
      if (slots.get(key) === work) slots.delete(key);
    });
  slots.set(key, work);
  return work;
}
