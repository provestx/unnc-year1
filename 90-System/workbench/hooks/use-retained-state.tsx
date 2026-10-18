"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

// One verified document identity owns this memory. No disk storage, global map,
// pending promises, authorization decisions, question sets or mutation retries.
export class ViewReadCache {
  readonly entries = new Map<string, unknown>();
  revision = 0;
  invalidate() {
    this.revision++;
    for (const key of this.entries.keys())
      if (!key.startsWith("ui:")) this.entries.delete(key);
  }
  clear() {
    this.revision++;
    this.entries.clear();
  }
}
const Context = createContext<ViewReadCache | null>(null);
function BoundReadCache({ children }: { children: ReactNode }) {
  const [cache] = useState(() => new ViewReadCache());
  useEffect(() => {
    const invalidate = () => cache.invalidate();
    window.addEventListener("workbench-private-write", invalidate);
    return () => {
      window.removeEventListener("workbench-private-write", invalidate);
      cache.clear();
    };
  }, [cache]);
  return <Context.Provider value={cache}>{children}</Context.Provider>;
}
export function ViewReadCacheProvider({
  scope,
  children,
}: {
  scope: string;
  children: ReactNode;
}) {
  return <BoundReadCache key={scope}>{children}</BoundReadCache>;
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
