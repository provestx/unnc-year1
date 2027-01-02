import { clearForegroundSessionMemory } from "./foreground-resume";

// Only confirmed read models belong here. Credentials, pending writes and model
// retries stay outside this cache. Every consumer still validates its schema.
const PREFIX = "unnc:device-result:v2:";
const OLD_PREFIX = "unnc:device-result:v1:";
const REVIEW_OPEN_PREFIX = "learning:review-open:v1:";
const REVIEW_PREFERENCES_PREFIX = "learning:review-preferences:v1:";
const readEpochs = new Map<string, number>();
const accountScopes = new Map<string, string>();
export const deviceReadEpoch = (accountId: string) => {
  if (!readEpochs.has(accountId)) readEpochs.set(accountId, 0);
  return readEpochs.get(accountId)!;
};
const advanceEpoch = (accountId: string) =>
  readEpochs.set(accountId, deviceReadEpoch(accountId) + 1);
const TTL = 30 * 60 * 1000;
const MAX_ENTRIES = 20;
const MAX_ITEM = 64 * 1024;
const MAX_TOTAL = 512 * 1024;
type Entry = {
  accountId: string;
  key: string;
  savedAt: number;
  value: unknown;
  scope?: string;
};
const storage = () =>
  typeof window === "undefined" ? null : window.localStorage;
const valid = (account: string, key: string) =>
  /^[0-9a-f-]{36}$/i.test(account) && key.length > 0 && key.length <= 240;
const name = (account: string, key: string) => PREFIX + account + ":" + key;
function parseEntry(raw: string, entryName: string, now: number) {
  const size = new TextEncoder().encode(raw).byteLength;
  if (size > MAX_ITEM) return null;
  const entry = JSON.parse(raw) as Entry | null;
  if (
    !entry ||
    typeof entry !== "object" ||
    Array.isArray(entry) ||
    typeof entry.accountId !== "string" ||
    typeof entry.key !== "string" ||
    !valid(entry.accountId, entry.key) ||
    entryName !== name(entry.accountId, entry.key) ||
    !Number.isFinite(entry.savedAt) ||
    entry.savedAt > now ||
    now - entry.savedAt >= TTL ||
    (accountScopes.has(entry.accountId) &&
      entry.scope !== accountScopes.get(entry.accountId))
  )
    return null;
  return { name: entryName, entry, size };
}
function entries(): Array<{ name: string; entry: Entry; size: number }> {
  const target = storage();
  if (!target) return [];
  const result = [],
    now = Date.now();
  for (const key of Object.keys(target)) {
    if (key.startsWith(OLD_PREFIX)) target.removeItem(key);
    if (!key.startsWith(PREFIX)) continue;
    try {
      const item = parseEntry(target.getItem(key) ?? "", key, now);
      if (item) result.push(item);
      else target.removeItem(key);
    } catch {
      target.removeItem(key);
    }
  }
  return result.sort((a, b) => a.entry.savedAt - b.entry.savedAt);
}
// A startup scheduling hint only. Do not deserialize any private content
// until identity and the current grant have been verified.
export function mayHaveTaskWorkspace() {
  try {
    const store = storage();
    return (
      !!store &&
      Object.keys(store).some(
        (k) => k.startsWith(PREFIX) && k.endsWith(":tasks:workspace"),
      )
    );
  } catch {
    return false;
  }
}
export function readDeviceResult<T>(accountId: string, key: string): T | null {
  try {
    if (!valid(accountId, key)) return null;
    const target = storage();
    if (!target) return null;
    target.removeItem(OLD_PREFIX + accountId + ":" + key);
    const entryName = name(accountId, key),
      raw = target.getItem(entryName);
    if (raw === null) return null;
    try {
      const item = parseEntry(raw, entryName, Date.now());
      if (item) return item.entry.value as T;
    } catch {
      /* Drop only the damaged requested entry. */
    }
    target.removeItem(entryName);
    return null;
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
    const raw = JSON.stringify({
      accountId,
      key,
      savedAt: Date.now(),
      value,
      scope: accountScopes.get(accountId),
    });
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
  if (accountId) advanceEpoch(accountId);
  else
    for (const account of new Set([
      ...readEpochs.keys(),
      ...[...queries.keys()].map((key) => key.slice(0, 36)),
    ]))
      advanceEpoch(account);
  try {
    const target = storage();
    if (target)
      for (const key of Object.keys(target))
        if (
          [
            PREFIX,
            OLD_PREFIX,
            REVIEW_OPEN_PREFIX,
            REVIEW_PREFERENCES_PREFIX,
          ].some((prefix) =>
            accountId
              ? key === prefix + accountId ||
                key.startsWith(prefix + accountId + ":")
              : key.startsWith(prefix),
          )
        )
          target.removeItem(key);
  } catch {
    /* Optional cache. */
  }
  clearForegroundSessionMemory(accountId);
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
export function activateDeviceReadScope(
  accountId: string,
  grantRevision: string,
): void {
  if (accountScopes.get(accountId) === grantRevision) return;
  advanceEpoch(accountId);
  for (const [id, query] of queries)
    if (id.startsWith(accountId + ":")) {
      query.version++;
      queries.delete(id);
    }
  accountScopes.set(accountId, grantRevision);
  // Keep warm data only when its persisted scope matches this verified grant.
  // No credentials or write receipts are stored in this scope marker.
  try {
    entries();
  } catch {
    /* Optional storage cannot block identity validation. */
  }
}
const queryKey = (account: string, key: string) => account + ":" + key;
export function registerResultQuery<T>(
  accountId: string,
  key: string,
  load: () => Promise<T>,
  onValue?: (value: T) => void,
  options?: { supersedePending?: boolean },
): () => void {
  const id = queryKey(accountId, key);
  let query = queries.get(id);
  if (!query) {
    query = { load, listeners: new Set(), version: 0, updatedAt: 0 };
    queries.set(id, query);
  } else {
    if (options?.supersedePending && query.pending && query.load !== load)
      query.version++;
    query.load = load;
  }
  const notify = onValue as ((value: unknown) => void) | undefined;
  if (notify) query.listeners.add(notify);
  while (queries.size > MAX_ENTRIES)
    queries.delete(queries.keys().next().value!);
  return () => {
    if (notify) query!.listeners.delete(notify);
  };
}
// Discard only the result owned by this still-current loader and read epoch.
// An error from a replaced session or superseded read must not clear its successor.
export function discardResultQuery(
  accountId: string,
  key: string,
  load: () => Promise<unknown>,
  epoch: number,
): boolean {
  const query = queries.get(queryKey(accountId, key));
  if (!query || query.load !== load || deviceReadEpoch(accountId) !== epoch)
    return false;
  query.value = undefined;
  query.updatedAt = 0;
  removeDeviceResult(accountId, key);
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent("workbench-result-discarded", {
        detail: { accountId, key, epoch },
      }),
    );
  return true;
}
export async function refreshResultQuery<T>(
  accountId: string,
  key: string,
): Promise<T | null> {
  const query = queries.get(queryKey(accountId, key));
  if (!query) return null;
  if (query.pending) return query.pending as Promise<T>;
  const work = (async () => {
    await Promise.resolve();
    for (let attempt = 0; attempt < 3; attempt++) {
      const version = query.version,
        epoch = deviceReadEpoch(accountId);
      let value: unknown;
      try {
        value = await query.load();
      } catch (error) {
        if (queries.get(queryKey(accountId, key)) !== query) return null;
        // A write can supersede an in-flight GET before its abort arrives.
        // Reconcile only that superseded read; ordinary errors remain errors.
        if (query.version !== version || deviceReadEpoch(accountId) !== epoch)
          continue;
        throw error;
      }
      if (queries.get(queryKey(accountId, key)) !== query) return null;
      if (query.version !== version || deviceReadEpoch(accountId) !== epoch)
        continue;
      query.value = value;
      query.updatedAt = Date.now();
      writeDeviceResult(accountId, key, value);
      if (typeof window !== "undefined")
        window.dispatchEvent(
          new CustomEvent("workbench-result-updated", {
            detail: { accountId, key, value, epoch },
          }),
        );
      for (const notify of query.listeners) notify(value);
      return value as T;
    }
    throw new Error("Read superseded; verification paused");
  })();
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
    // An in-flight loader already owns a bounded serial reconciliation loop.
    // Do not start another chain with a new retry budget after it settles.
    if (!query.pending)
      void refreshResultQuery(accountId, id.slice(accountId.length + 1)).catch(
        () => {},
      );
  }
  if (typeof window !== "undefined" && prefixes.length)
    window.dispatchEvent(
      new CustomEvent("workbench-read-idle-revalidate", {
        detail: { accountId, prefixes },
      }),
    );
}
export function invalidatePrivateReads(
  accountId: string,
  prefixes: readonly string[],
  options?: { deferRefresh?: boolean; writePath?: string },
): void {
  advanceEpoch(accountId);
  for (const [id, query] of queries)
    if (id.startsWith(accountId + ":")) query.version++;
  try {
    for (const item of entries())
      if (
        item.entry.accountId === accountId &&
        (prefixes.length === 0
          ? !item.entry.key.startsWith("ui:")
          : prefixes.some((prefix) => item.entry.key.startsWith(prefix)))
      )
        storage()?.removeItem(item.name);
  } catch {
    /* Optional device storage. Epoch fencing remains active. */
  }
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent(
        options?.deferRefresh
          ? "workbench-private-write-start"
          : "workbench-private-write",
        {
          detail: {
            accountId,
            epoch: deviceReadEpoch(accountId),
            prefixes,
            deferRefresh: options?.deferRefresh === true,
            ...(options?.writePath ? { writePath: options.writePath } : {}),
          },
        },
      ),
    );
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
