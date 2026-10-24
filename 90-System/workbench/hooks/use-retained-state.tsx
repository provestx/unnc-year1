"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  readDeviceResult,
  writeDeviceResult,
  registerResultQuery,
  refreshResultQuery,
} from "../lib/device-result-cache";

// One verified document identity owns this memory. Optional device read models
// are account scoped; credentials, authorization and write retries stay separate.
export class ViewReadCache {
  constructor(readonly accountId?: string) {}
  readonly entries = new Map<string, unknown>();
  readonly operations = new Map<
    string,
    { value: unknown; dispose: () => void }
  >();
  revision = 0;
  private disposalEpoch = 0;
  attach() {
    return ++this.disposalEpoch;
  }
  disposeIfDetached(epoch: number) {
    if (this.disposalEpoch === epoch) this.clear();
  }
  invalidate() {
    this.revision++;
    // Keep confirmed content visible. The revision still fences late reads;
    // registered queries revalidate in the background after confirmed writes.
  }
  clear() {
    for (const operation of this.operations.values()) operation.dispose();
    this.operations.clear();
    this.revision++;
    this.entries.clear();
  }
}

// A consumer supplies one bounded, schema-validating GET loader. Loaded queries
// remain registered after unmount so related mutations can refresh them quietly.
export function useRetainedQuery<T>(
  key: string,
  initial: T | (() => T),
  load: () => Promise<T>,
) {
  const cache = useContext(Context);
  const [value, setValue] = useRetainedState(key, initial);
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  }, [load]);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);
  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (cache?.accountId) await refreshResultQuery<T>(cache.accountId, key);
      else setValue(await loader.current());
      setError(false);
    } catch {
      setError(true);
    } finally {
      setRefreshing(false);
    }
  }, [cache, key, setValue]);
  useEffect(() => {
    const unsubscribe = cache?.accountId
      ? registerResultQuery<T>(
          cache.accountId,
          key,
          () => loader.current(),
          setValue,
        )
      : () => {};
    void Promise.resolve().then(refresh);
    return unsubscribe;
  }, [cache, key, refresh, setValue]);
  return [value, { refresh, refreshing, error }] as const;
}
const Context = createContext<ViewReadCache | null>(null);
function BoundReadCache({
  children,
  accountId,
}: {
  children: ReactNode;
  accountId?: string;
}) {
  const [cache] = useState(() => new ViewReadCache(accountId));
  useEffect(() => {
    const epoch = cache.attach();
    const invalidate = () => cache.invalidate();
    const updated = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (cache.accountId && detail?.accountId === cache.accountId)
        cache.entries.set(detail.key, detail.value);
    };
    const removed = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (!cache.accountId || detail?.accountId !== cache.accountId) return;
      for (const [key, value] of cache.entries)
        if (
          !key.startsWith("ui:") &&
          JSON.stringify(value)?.includes(detail.resourceId)
        )
          cache.entries.delete(key);
    };
    window.addEventListener("workbench-private-write", invalidate);
    window.addEventListener("workbench-result-updated", updated);
    window.addEventListener("workbench-result-removed", removed);
    return () => {
      window.removeEventListener("workbench-private-write", invalidate);
      window.removeEventListener("workbench-result-updated", updated);
      window.removeEventListener("workbench-result-removed", removed);
      // React StrictMode reattaches effects in the same turn. Abort retained
      // writes only when this identity provider was actually removed.
      queueMicrotask(() => {
        cache.disposeIfDetached(epoch);
      });
    };
  }, [cache]);
  return <Context.Provider value={cache}>{children}</Context.Provider>;
}
export function ViewReadCacheProvider({
  scope,
  children,
  accountId,
}: {
  scope: string;
  children: ReactNode;
  accountId?: string;
}) {
  return (
    <BoundReadCache key={scope} accountId={accountId}>
      {children}
    </BoundReadCache>
  );
}

// Retain confirmed read models and view preferences only. Effects still re-read
// on every mount; failures leave confirmed content visible with an error.
export function useRetainedState<T>(
  key: string,
  initial: T | (() => T),
): [T, Dispatch<SetStateAction<T>>, () => Dispatch<SetStateAction<T>>] {
  const cache = useContext(Context);
  const create = () =>
    cache?.entries.has(key)
      ? (cache.entries.get(key) as T)
      : cache?.accountId &&
          /^(ui:|queue:|courses:|materials:|tasks:|learning:reports:)/.test(
            key,
          ) &&
          readDeviceResult<T>(cache.accountId, key) !== null
        ? (readDeviceResult<T>(cache.accountId, key) as T)
        : typeof initial === "function"
          ? (initial as () => T)()
          : initial;
  const [state, setState] = useState(() => ({ key, value: create() }));
  if (state.key !== key) setState({ key, value: create() });
  const commit = useCallback(
    (update: SetStateAction<T>, revision: number | undefined) => {
      setState((previous) => {
        if (previous.key !== key || (cache && cache.revision !== revision))
          return previous;
        const value =
          typeof update === "function"
            ? (update as (value: T) => T)(previous.value)
            : update;
        // A response started before a write cannot repopulate invalidated reads.
        if (cache && (key.startsWith("ui:") || cache.revision === revision)) {
          cache.entries.delete(key);
          cache.entries.set(key, value);
          if (
            cache.accountId &&
            /^(ui:|queue:|courses:|materials:|tasks:|learning:reports:)/.test(
              key,
            )
          )
            writeDeviceResult(cache.accountId, key, value);
          if (cache.entries.size > 100)
            cache.entries.delete(cache.entries.keys().next().value!);
        }
        return { key, value };
      });
    },
    [cache, key],
  );
  const set = useCallback<Dispatch<SetStateAction<T>>>(
    (update) => commit(update, cache?.revision),
    [cache, commit],
  );
  // Call once when starting a read, then confirm its result with that setter.
  // Confirmed mutations and UI edits use the ordinary current-revision setter.
  const beginRead = useCallback(() => {
    const revision = cache?.revision;
    return (update: SetStateAction<T>) => commit(update, revision);
  }, [cache, commit]);
  return [state.key === key ? state.value : create(), set, beginRead];
}

// Pending writes live only within the verified document identity. Unlike read
// models, these objects are never serialized to the optional device cache.
// Keeping a queue through navigation preserves its exact operation ID/body.
export function useRetainedOperation<T>(
  key: string,
  create: () => T,
  dispose: (value: T) => void,
): T {
  const cache = useContext(Context);
  const [value] = useState(() => {
    const retained = cache?.operations.get(key);
    if (retained) return retained.value as T;
    const value = create();
    cache?.operations.set(key, { value, dispose: () => dispose(value) });
    return value;
  });
  const disposalEpoch = useRef({ epoch: 0 });
  useEffect(() => {
    const lifetime = disposalEpoch.current;
    const epoch = ++lifetime.epoch;
    return () => {
      if (!cache)
        queueMicrotask(() => {
          if (lifetime.epoch === epoch) dispose(value);
        });
    };
  }, [cache, value, dispose]);
  return value;
}
