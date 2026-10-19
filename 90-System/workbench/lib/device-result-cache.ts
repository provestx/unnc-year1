// Only confirmed read models belong here. Credentials, pending writes and model
// retries stay outside this cache. Every consumer still validates its schema.
const PREFIX = "unnc:device-result:v1:";
const TTL = 30 * 60 * 1000;
const MAX_ENTRIES = 20;
const MAX_ITEM = 64 * 1024;
const MAX_TOTAL = 512 * 1024;
type Entry = {
  accountId: string;
  key: string;
  savedAt: number;
  value: unknown;
};
const storage = () =>
  typeof window === "undefined" ? null : window.localStorage;
const valid = (account: string, key: string) =>
  /^[0-9a-f-]{36}$/i.test(account) && key.length > 0 && key.length <= 240;
const name = (account: string, key: string) => PREFIX + account + ":" + key;
function entries(): Array<{ name: string; entry: Entry; size: number }> {
  const target = storage();
  if (!target) return [];
  const result = [];
  for (const key of Object.keys(target)) {
    if (!key.startsWith(PREFIX)) continue;
    try {
      const raw = target.getItem(key) ?? "";
      const entry = JSON.parse(raw) as Entry;
      if (
        !valid(entry.accountId, entry.key) ||
        key !== name(entry.accountId, entry.key) ||
        !Number.isFinite(entry.savedAt) ||
        entry.savedAt > Date.now() ||
        Date.now() - entry.savedAt >= TTL ||
        new TextEncoder().encode(raw).byteLength > MAX_ITEM
      ) {
        target.removeItem(key);
        continue;
      }
      result.push({
        name: key,
        entry,
        size: new TextEncoder().encode(raw).byteLength,
      });
    } catch {
      target.removeItem(key);
    }
  }
  return result.sort((a, b) => a.entry.savedAt - b.entry.savedAt);
}
export function readDeviceResult<T>(accountId: string, key: string): T | null {
  try {
    if (!valid(accountId, key)) return null;
    const found = entries().find((item) => item.name === name(accountId, key));
    return found ? (found.entry.value as T) : null;
  } catch {
    return null;
  }
}
export function writeDeviceResult(
  accountId: string,
  key: string,
  value: unknown,
): void {
  try {
    const target = storage();
    if (!target || !valid(accountId, key)) return;
    const raw = JSON.stringify({ accountId, key, savedAt: Date.now(), value });
    // Refuse credentials accidentally passed by a caller, including nested ones.
    if (
      new TextEncoder().encode(raw).byteLength > MAX_ITEM ||
      /"(?:csrfToken|password|accessToken|refreshToken|authorization|cookie)"\s*:/i.test(
        raw,
      )
    )
      return;
    target.setItem(name(accountId, key), raw);
    const saved = entries();
    let size = saved.reduce((sum, item) => sum + item.size, 0);
    while (saved.length > MAX_ENTRIES || size > MAX_TOTAL) {
      const oldest = saved.shift()!;
      target.removeItem(oldest.name);
      size -= oldest.size;
    }
  } catch {
    /* Storage restrictions never block a confirmed operation. */
  }
}
export function removeDeviceResult(accountId: string, key: string): void {
  try {
    if (valid(accountId, key)) storage()?.removeItem(name(accountId, key));
  } catch {
    /* Optional cache. */
  }
}
export function clearDeviceResults(accountId?: string): void {
  try {
    const target = storage();
    if (target)
      for (const key of Object.keys(target))
        if (key.startsWith(accountId ? PREFIX + accountId + ":" : PREFIX))
          target.removeItem(key);
  } catch {
    /* Optional cache. */
  }
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event("workbench-device-cache-cleared"));
}

// Revalidate only queries that have actually been loaded and registered. Keep
// stale content while a single shared GET refreshes it; mutations are excluded.
type Query = {
  load: () => Promise<unknown>;
  listeners: Set<(value: unknown) => void>;
  pending?: Promise<unknown>;
  version: number;
  updatedAt: number;
  value?: unknown;
};
const queries = new Map<string, Query>();
const queryKey = (account: string, key: string) => account + ":" + key;
export function registerResultQuery<T>(
  accountId: string,
  key: string,
  load: () => Promise<T>,
  onValue?: (value: T) => void,
): () => void {
  const id = queryKey(accountId, key);
  let query = queries.get(id);
  if (!query) {
    query = { load, listeners: new Set(), version: 0, updatedAt: 0 };
    queries.set(id, query);
  } else query.load = load;
  const notify = onValue as ((value: unknown) => void) | undefined;
  if (notify) query.listeners.add(notify);
  while (queries.size > MAX_ENTRIES)
    queries.delete(queries.keys().next().value!);
  return () => {
    if (notify) query!.listeners.delete(notify);
  };
}
export async function refreshResultQuery<T>(
  accountId: string,
  key: string,
): Promise<T | null> {
  const query = queries.get(queryKey(accountId, key));
  if (!query) return null;
  if (query.pending) return query.pending as Promise<T>;
  const version = query.version;
  const work = Promise.resolve()
    .then(query.load)
    .then((value) => {
      if (
        query.version !== version ||
        queries.get(queryKey(accountId, key)) !== query
      )
        return null;
      query.value = value;
      query.updatedAt = Date.now();
      writeDeviceResult(accountId, key, value);
      if (typeof window !== "undefined")
        window.dispatchEvent(
          new CustomEvent("workbench-result-updated", {
            detail: { accountId, key, value },
          }),
        );
      for (const notify of query.listeners) notify(value);
      return value as T;
    });
  query.pending = work;
  try {
    return await work;
  } finally {
    if (query.pending === work) query.pending = undefined;
  }
}
export function revalidateResultQueries(
  accountId: string,
  prefixes: readonly string[],
): void {
  for (const [id, query] of queries) {
    if (
      !id.startsWith(accountId + ":") ||
      !prefixes.some((prefix) =>
        id.slice(accountId.length + 1).startsWith(prefix),
      )
    )
      continue;
    query.version++;
    removeDeviceResult(accountId, id.slice(accountId.length + 1));
    // An older in-flight read may finish, but cannot repopulate this version.
    const pending = query.pending;
    void Promise.resolve(pending)
      .catch(() => {})
      .then(() => refreshResultQuery(accountId, id.slice(accountId.length + 1)))
      .catch(() => {});
  }
}
export function clearResultQueries(accountId?: string): void {
  for (const [id, query] of queries)
    if (!accountId || id.startsWith(accountId + ":")) {
      query.version++;
      queries.delete(id);
    }
  clearDeviceResults(accountId);
}
export function removeResourceResults(
  accountId: string,
  resourceId: string,
): void {
  if (!resourceId) return;
  for (const [id, query] of queries)
    if (
      id.startsWith(accountId + ":") &&
      (id.slice(accountId.length + 1).includes(resourceId) ||
        JSON.stringify(query.value)?.includes(resourceId))
    ) {
      query.version++;
      query.value = undefined;
    }
  try {
    for (const item of entries())
      if (
        item.entry.accountId === accountId &&
        JSON.stringify(item.entry.value).includes(resourceId)
      )
        removeDeviceResult(accountId, item.entry.key);
  } catch {
    /* Optional cache. */
  }
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent("workbench-result-removed", {
        detail: { accountId, resourceId },
      }),
    );
}
