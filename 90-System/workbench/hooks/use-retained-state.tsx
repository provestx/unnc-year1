"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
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
  deviceReadEpoch,
  invalidatePrivateReads,
} from "../lib/device-result-cache";
import {
  clearForegroundDraft,
  readForegroundDraft,
  rememberForegroundScroll,
  restoreForegroundScroll,
  retainedDraftStorage,
  subscribeForegroundPause,
  subscribeForegroundResume,
  workbenchAccountId,
  writeForegroundDraft,
} from "../lib/foreground-resume";
import {
  PRIVATE_TODAY_GET_LIMIT,
  privateGetLimiter,
} from "../lib/private-get-limiter";
import { privateWriteCoordinator } from "../lib/private-write-coordinator";

// One verified document identity owns this memory. Optional device read models
// are account scoped; credentials, authorization and write retries stay separate.
export class ViewReadCache {
  constructor(
    readonly accountId?: string,
    readonly sessionToken?: string,
  ) {}
  readonly entries = new Map<string, unknown>();
  readonly memoryReads = new Map<string, MemoryRead>();
  readonly operations = new Map<
    string,
    { value: unknown; dispose: () => void }
  >();
  revision = 0;
  disposed = false;
  scheduleColdWarm?: () => void;
  private disposalEpoch = 0;
  setColdWarmScheduler(handler?: () => void) {
    this.scheduleColdWarm = handler;
  }
  blocked(key: string) {
    return Boolean(
      this.accountId &&
      this.sessionToken &&
      privateWriteCoordinator.blocks(
        JSON.stringify([this.accountId, this.sessionToken]),
        key,
      ),
    );
  }
  attach() {
    this.disposed = false;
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
  invalidateMemory(prefixes: readonly string[]) {
    if (
      !prefixes.length ||
      prefixes.some((prefix) =>
        ["tasks:", "learning:", "materials:", "courses:"].some((scope) =>
          prefix.startsWith(scope),
        ),
      )
    )
      (
        this.operations.get("today:calendar-cache")?.value as
          { clear?: () => void } | undefined
      )?.clear?.();
    for (const [key, entry] of this.memoryReads) {
      if (prefixes.length && !prefixes.some((prefix) => key.startsWith(prefix)))
        continue;
      entry.version++;
      entry.dirty = true;
      entry.controller?.abort();
      entry.pending = undefined;
    }
  }
  clearMemory() {
    for (const key of ["today:continuation-session", "today:calendar-cache"]) {
      this.operations.get(key)?.dispose();
      this.operations.delete(key);
    }
    for (const entry of this.memoryReads.values()) {
      entry.version++;
      entry.value = undefined;
      entry.pending = undefined;
      entry.savedAt = 0;
      entry.dirty = true;
      entry.controller?.abort();
    }
  }
  clear() {
    this.disposed = true;
    for (const operation of this.operations.values()) operation.dispose();
    this.operations.clear();
    this.revision++;
    this.entries.clear();
    this.clearMemory();
    this.memoryReads.clear();
  }
}

type MemoryRead = {
  value?: unknown;
  savedAt: number;
  version: number;
  dirty: boolean;
  readers: number;
  listeners: Set<(value: unknown, error?: unknown) => void>;
  controller?: AbortController;
  pending?: Promise<unknown>;
  lastUsed: number;
  freshMs?: number;
  background?: () => void;
  coldWarm?: boolean;
  once?: boolean;
};
const MEMORY_FRESH_MS = 15_000;
const MEMORY_RETAIN_MS = 5 * 60_000;

function startMemoryRead<T>(
  cache: ViewReadCache | null,
  entry: MemoryRead,
  load: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  if (entry.pending) return entry.pending as Promise<T>;
  const controller = new AbortController();
  entry.controller = controller;
  const version = entry.version;
  let timeout: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      reject(new Error("读取超时，请重试"));
    }, timeoutMs);
  });
  const work = Promise.race([
    Promise.resolve().then(() => load(controller.signal)),
    deadline,
  ])
    .then((next) => {
      if (
        controller.signal.aborted ||
        entry.version !== version ||
        cache?.disposed
      )
        throw new Error("Read superseded");
      entry.value = next;
      entry.savedAt = Date.now();
      entry.dirty = false;
      return next;
    })
    .finally(() => {
      clearTimeout(timeout!);
      if (entry.pending === work) {
        entry.pending = undefined;
        entry.controller = undefined;
      }
    });
  entry.pending = work;
  return work;
}

// This cache belongs to the currently verified page identity only. It never
// serializes task bodies or answers and cannot survive a sign-out/remount.
export function useMemoryRead<T>(
  key: string,
  load: (signal: AbortSignal) => Promise<T>,
  options: {
    enabled: boolean;
    timeoutMs: number;
    freshMs?: number;
    // Only use fresh, confirmed data to initialize a selection. This also
    // disables speculative re-reads once its last visible reader leaves.
    freshOnVisit?: boolean;
    discardOnError?: (error: unknown) => boolean;
  },
) {
  const cache = useContext(Context);
  const loader = useRef(load);
  const discard = useRef(options.discardOnError);
  useLayoutEffect(() => {
    loader.current = load;
    discard.current = options.discardOnError;
  }, [load, options.discardOnError]);
  const [generation, setGeneration] = useState(0);
  const initial = () => {
    const entry = cache?.memoryReads.get(key);
    if (options.freshOnVisit && (entry?.dirty || cache?.blocked(key)))
      return undefined;
    return entry?.value !== undefined &&
      Date.now() - entry.savedAt <
        (options.freshOnVisit
          ? (options.freshMs ?? MEMORY_FRESH_MS)
          : MEMORY_RETAIN_MS)
      ? (entry.value as T)
      : undefined;
  };
  const initiallyLoading = () => {
    if (!options.enabled) return false;
    if (options.freshOnVisit) return initial() === undefined;
    const entry = cache?.memoryReads.get(key);
    return !entry || entry.value === undefined || Boolean(cache?.blocked(key));
  };
  const [state, setState] = useState<{
    key: string;
    value?: T;
    loading: boolean;
    error?: unknown;
  }>(() => ({
    key,
    value: initial(),
    loading: initiallyLoading(),
  }));
  useEffect(() => {
    if (!options.enabled) return;
    let current = true;
    let entry = cache?.memoryReads.get(key);
    if (!entry) {
      entry = {
        savedAt: 0,
        version: 0,
        dirty: false,
        readers: 0,
        listeners: new Set(),
        lastUsed: Date.now(),
      };
      cache?.memoryReads.set(key, entry);
      if (cache && cache.memoryReads.size > 100) {
        const oldest = [...cache.memoryReads].find(
          ([, value]) => value.readers === 0 && value.listeners.size === 0,
        )?.[0];
        const evicted = oldest ? cache.memoryReads.get(oldest) : undefined;
        if (evicted) {
          evicted.version++;
          evicted.value = undefined;
          evicted.pending = undefined;
          evicted.controller?.abort();
          for (const notify of evicted.listeners)
            notify(undefined, new Error("读取缓存已更新，请重试"));
        }
        if (oldest) cache.memoryReads.delete(oldest);
      }
    }
    entry.coldWarm = false;
    entry.lastUsed = Date.now();
    entry.freshMs = options.freshMs ?? MEMORY_FRESH_MS;
    const selectedEntry = entry;
    const loadForKey = loader.current;
    const discardForKey = discard.current;
    entry.background = () => {
      const version = selectedEntry.version;
      void startMemoryRead(cache, selectedEntry, loadForKey, options.timeoutMs)
        .then((next) => {
          if (
            selectedEntry.version !== version ||
            cache?.disposed ||
            (cache && cache.memoryReads.get(key) !== selectedEntry)
          )
            return;
          for (const notify of selectedEntry.listeners) notify(next);
        })
        .catch((error) => {
          if (
            selectedEntry.version !== version ||
            cache?.disposed ||
            (cache && cache.memoryReads.get(key) !== selectedEntry) ||
            !discardForKey?.(error)
          )
            return;
          selectedEntry.value = undefined;
          selectedEntry.savedAt = 0;
          for (const notify of selectedEntry.listeners)
            notify(undefined, error);
        });
    };
    const value = initial();
    if (cache?.blocked(key)) {
      queueMicrotask(() => {
        if (current) setState({ key, value, loading: true });
      });
      const retry = (event: Event) => {
        const detail = (event as CustomEvent).detail as
          | { accountId?: string; deferRefresh?: boolean; active?: boolean }
          | undefined;
        if (detail?.accountId && detail.accountId !== cache.accountId) return;
        if (detail?.deferRefresh) return;
        if (detail && "active" in detail && detail.active === true) return;
        setGeneration((n) => n + 1);
      };
      window.addEventListener("workbench-private-write", retry);
      window.addEventListener("workbench-write-activity", retry);
      const timeout = window.setTimeout(() => {
        if (current)
          setState({
            key,
            value,
            loading: false,
            error: new Error("读取超时，请重试"),
          });
      }, options.timeoutMs);
      return () => {
        current = false;
        window.removeEventListener("workbench-private-write", retry);
        window.removeEventListener("workbench-write-activity", retry);
        window.clearTimeout(timeout);
      };
    }
    if (
      value !== undefined &&
      !entry.dirty &&
      Date.now() - entry.savedAt < (options.freshMs ?? MEMORY_FRESH_MS) &&
      (!generation || options.freshOnVisit)
    ) {
      queueMicrotask(() => {
        if (current) setState({ key, value, loading: false });
      });
      return () => {
        current = false;
      };
    }
    queueMicrotask(() => {
      if (current)
        setState({
          key,
          value,
          loading: value === undefined || Boolean(cache?.blocked(key)),
        });
    });
    const pending = startMemoryRead(
      cache,
      entry,
      loadForKey,
      options.timeoutMs,
    );
    const active = entry;
    active.readers++;
    const awaitedVersion = entry.version;
    void pending
      .then((next) => {
        if (active.version !== awaitedVersion || cache?.disposed) return;
        for (const notify of active.listeners) notify(next);
        if (current) setState({ key, value: next as T, loading: false });
      })
      .catch((error) => {
        if (cache?.disposed) return;
        const superseded = !current || active.version !== awaitedVersion;
        const remove = superseded ? false : (discardForKey?.(error) ?? false);
        if (!superseded && remove && entry) {
          entry.value = undefined;
          entry.savedAt = 0;
        }
        if (superseded) {
          if (current)
            setState((previous) =>
              previous.key === key && previous.loading
                ? { ...previous, loading: false }
                : previous,
            );
          return;
        }
        for (const notify of active.listeners)
          notify(remove ? undefined : active.value, error);
        setState({
          key,
          value: remove ? undefined : value,
          loading: false,
          error,
        });
      });
    return () => {
      current = false;
      active.readers--;
      queueMicrotask(() => {
        if (active.readers === 0 && active.pending) {
          active.version++;
          active.controller?.abort();
          active.pending = undefined;
        }
      });
    };
  }, [
    cache,
    key,
    options.enabled,
    options.timeoutMs,
    options.freshMs,
    options.freshOnVisit,
    generation,
  ]);
  useEffect(() => {
    if (!cache || !options.enabled) return;
    const entry = cache.memoryReads.get(key);
    const notify = (value: unknown, error?: unknown) =>
      setState({ key, value: value as T | undefined, loading: false, error });
    entry?.listeners.add(notify);
    const invalidate = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.accountId && detail.accountId !== cache.accountId) return;
      const prefixes = detail?.prefixes as string[] | undefined;
      const matches =
        !prefixes?.length || prefixes.some((prefix) => key.startsWith(prefix));
      if (detail?.deferRefresh) {
        if (!matches) return;
        setState((previous) =>
          previous.key === key ? { ...previous, loading: true } : previous,
        );
        return;
      }
      if (matches) {
        setGeneration((n) => n + 1);
        return;
      }
      setState((previous) =>
        previous.key === key && previous.loading
          ? { ...previous, loading: false }
          : previous,
      );
    };
    window.addEventListener("workbench-private-write", invalidate);
    window.addEventListener("workbench-private-write-start", invalidate);
    const clear = () =>
      setState({
        key,
        loading: false,
        error: new Error("已清除读取缓存，请重试"),
      });
    window.addEventListener("workbench-device-cache-cleared", clear);
    return () => {
      entry?.listeners.delete(notify);
      if (options.freshOnVisit && entry && !entry.listeners.size)
        entry.background = undefined;
      window.removeEventListener("workbench-private-write", invalidate);
      window.removeEventListener("workbench-private-write-start", invalidate);
      window.removeEventListener("workbench-device-cache-cleared", clear);
    };
  }, [cache, key, options.enabled, options.freshOnVisit, generation]);
  const refresh = useCallback(() => {
    const entry = cache?.memoryReads.get(key);
    if (entry) {
      entry.version++;
      entry.dirty = true;
      entry.controller?.abort();
      entry.pending = undefined;
    }
    setGeneration((n) => n + 1);
  }, [cache, key]);
  return {
    ...(options.enabled
      ? state.key === key
        ? state
        : { key, value: initial(), loading: initiallyLoading() }
      : { key, value: undefined, loading: false }),
    refresh,
  };
}

// Register an unvisited read for the idle scheduler. Visible readers adopt
// the same entry and in-flight request when navigation reaches the page.
export function useIdleMemoryWarm<T>(
  key: string,
  accountId: string,
  load: (signal: AbortSignal) => Promise<T>,
  enabled: boolean,
  timeoutMs: number,
  discardOnError?: (error: unknown) => boolean,
  onDiscard?: (previous: T | undefined) => void,
  once = false,
) {
  const cache = useContext(Context);
  useEffect(() => {
    if (
      !enabled ||
      !cache ||
      cache.accountId !== accountId ||
      !cache.sessionToken
    )
      return;
    let entry = cache.memoryReads.get(key);
    if (!entry) {
      entry = {
        savedAt: 0,
        version: 0,
        dirty: false,
        readers: 0,
        listeners: new Set(),
        lastUsed: Date.now(),
        coldWarm: true,
        once,
      };
      cache.memoryReads.set(key, entry);
    }
    const selected = entry;
    const background = () => {
      selected.coldWarm = false;
      const version = selected.version;
      void startMemoryRead(cache, selected, load, timeoutMs).catch((error) => {
        if (
          cache.disposed ||
          cache.memoryReads.get(key) !== selected ||
          selected.version !== version ||
          !discardOnError?.(error)
        )
          return;
        const previous = selected.value as T | undefined;
        selected.value = undefined;
        selected.savedAt = 0;
        selected.dirty = true;
        onDiscard?.(previous);
        for (const notify of selected.listeners) notify(undefined, error);
      });
    };
    if (!selected.background) {
      selected.background = background;
      if (selected.value === undefined && !selected.pending)
        selected.coldWarm = true;
    }
    cache.scheduleColdWarm?.();
    return () => {
      if (selected.background === background) {
        selected.background = undefined;
        selected.coldWarm = false;
        if (selected.pending && !selected.readers && !selected.listeners.size) {
          selected.version++;
          selected.controller?.abort();
          selected.pending = undefined;
        }
      }
    };
  }, [
    cache,
    key,
    accountId,
    load,
    enabled,
    timeoutMs,
    discardOnError,
    onDiscard,
    once,
  ]);
}

// Hand the first library load to its existing result query. Later retries and
// write reconciliation must go to the server, even within the freshness window.
export function useTakeIdleRead<T>(key: string) {
  const cache = useContext(Context);
  return useCallback(
    async (fallback: () => Promise<T>): Promise<T> => {
      const entry = cache?.memoryReads.get(key);
      if (!cache || !entry?.once || cache.disposed || cache.blocked(key))
        return fallback();
      entry.coldWarm = false;
      entry.background = undefined;
      if (
        !entry.pending &&
        (entry.dirty ||
          entry.value === undefined ||
          Date.now() - entry.savedAt >= MEMORY_FRESH_MS)
      ) {
        cache.memoryReads.delete(key);
        return fallback();
      }
      entry.readers++;
      const version = entry.version;
      try {
        const result = await (entry.pending ?? entry.value);
        if (cache.disposed || entry.version !== version || entry.dirty)
          throw new Error("Read superseded");
        return result as T;
      } finally {
        entry.readers--;
        if (cache.memoryReads.get(key) === entry) cache.memoryReads.delete(key);
      }
    },
    [cache, key],
  );
}

// Only the exact retained object produced by the failed background source may
// be removed; a newer foreground result must survive.
export function useRetainedCompareClear(key: string) {
  const cache = useContext(Context);
  return useCallback(
    (expected: unknown) => {
      if (
        !cache ||
        cache.disposed ||
        expected === undefined ||
        cache.entries.get(key) !== expected
      )
        return;
      cache.entries.delete(key);
    },
    [cache, key],
  );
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
  sessionToken,
  navigationKey,
}: {
  children: ReactNode;
  accountId?: string;
  sessionToken?: string;
  navigationKey?: string;
}) {
  const [cache] = useState(() => new ViewReadCache(accountId, sessionToken));
  const scheduleNavigationRead = useRef<(key: string) => void>(() => {});
  useEffect(() => {
    const epoch = cache.attach();

    let writeActive = Boolean(
      cache.accountId &&
      sessionToken &&
      privateWriteCoordinator.hasActive(
        JSON.stringify([cache.accountId, sessionToken]),
      ),
    );
    // Cancelling a timer leaves unvisited reads queued on their cache entries.
    let dirty = new WeakSet<MemoryRead>();
    let visible = new WeakSet<MemoryRead>();
    let timer: number | undefined, idle: number | undefined;
    let running: MemoryRead | undefined;
    const firstReads = new Map<MemoryRead, Promise<unknown>>();
    let today = false;
    let generation = 0,
      quietUntil = 0,
      retries = 0;
    let navigation = false;
    const connection = (
      navigator as Navigator & {
        connection?: EventTarget & {
          saveData?: boolean;
          effectiveType?: string;
        };
      }
    ).connection;
    const flags = [
      "data-workbench-revalidating",
      "data-workbench-auth-recheck",
      "data-workbench-session-hidden",
      "data-workbench-maintenance",
    ];
    const editing = () => {
      const el = document.activeElement;
      return (
        el instanceof HTMLElement &&
        (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
      );
    };
    const blocked = () =>
      cache.disposed ||
      !cache.accountId ||
      !sessionToken ||
      writeActive ||
      editing() ||
      document.visibilityState !== "visible" ||
      navigator.onLine === false ||
      connection?.saveData ||
      ["slow-2g", "2g"].includes(connection?.effectiveType ?? "") ||
      flags.some((f) => document.documentElement.hasAttribute(f)) ||
      (workbenchAccountId() && workbenchAccountId() !== cache.accountId);
    let stopWaiting: (() => void) | undefined;
    function stopTimer() {
      generation++;
      stopWaiting?.();
      stopWaiting = undefined;
      window.clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
      idle = undefined;
    }
    function schedule(delay = 0) {
      stopTimer();
      const token = generation;
      timer = window.setTimeout(
        () => {
          if (token !== generation || blocked()) return;
          if (typeof window.requestIdleCallback !== "function") {
            run();
            return;
          }
          idle = window.requestIdleCallback((deadline) => {
            if (token !== generation) return;
            idle = undefined;
            if (deadline.timeRemaining() < 1) {
              if (retries++ < 4) schedule(250 * retries);
              return;
            }
            run();
          });
        },
        Math.max(
          quietUntil - performance.now(),
          delay,
          typeof window.requestIdleCallback === "function" ? 0 : 750,
        ),
      );
    }
    // Only Today gets a bounded first-load batch. These three unrelated
    // summaries share the foreground GET limiter. Check for two spare slots
    // at scheduling time and keep the serial path on slower connections.
    function startFirstReads() {
      if (!today || connection?.effectiveType === "3g" || running) return false;
      const backgroundLimit = PRIVATE_TODAY_GET_LIMIT - 2;
      const slots = backgroundLimit - privateGetLimiter.active;
      const token = generation;
      let deferred = false;
      let remaining = Math.min(slots, 3 - firstReads.size);
      const batch: Promise<unknown>[] = [];
      for (const [key, entry] of cache.memoryReads) {
        if (
          !entry.coldWarm ||
          !entry.background ||
          entry.pending ||
          entry.listeners.size ||
          entry.readers ||
          cache.blocked(key)
        )
          continue;
        const code = key === "route:core";
        if (!code) {
          if (
            ![
              "materials:library:first",
              "learning:dashboard:" + cache.accountId + ":",
              "courses:monitor:" + cache.accountId,
            ].includes(key)
          )
            continue;
          if (remaining <= 0) {
            deferred = true;
            continue;
          }
          remaining--;
        }
        entry.background();
        const work = entry.pending as Promise<unknown> | undefined;
        if (!work) continue;
        if (!code) firstReads.set(entry, work);
        const done = () => {
          if (firstReads.get(entry) !== work) return;
          firstReads.delete(entry);
          // A cache hit or a failed import can settle without acquiring a
          // network slot. In that case there is no release notification.
          if (
            deferred &&
            token === generation &&
            !cache.disposed &&
            privateGetLimiter.active < backgroundLimit
          )
            schedule();
        };
        batch.push(work.then(done, done));
      }
      // With four foreground GETs, only two of the three first reads fit.
      // Recheck on the next free slot, not when both slow reads have finished.
      // Schedule through the normal idle and identity gates, including after a
      // burst of releases. stopTimer cancels the subscription on navigation.
      if (deferred && firstReads.size < 3) {
        stopWaiting = privateGetLimiter.onReleaseBelow(backgroundLimit, () =>
          schedule(),
        );
        return true;
      }
      if (!batch.length) return false;
      void Promise.all(batch).then(() => {
        if (token === generation && !cache.disposed) schedule(100);
      });
      return true;
    }
    function run() {
      if (blocked()) return;
      retries = 0;
      if (startFirstReads()) return;
      const pending = [...cache.memoryReads.values()].flatMap((e) =>
        e.pending ? [e.pending] : [],
      );
      if (pending.length) {
        const token = generation;
        void Promise.allSettled(pending).then(() => {
          if (token === generation) schedule(100);
        });
        return;
      }
      if (privateGetLimiter.active) {
        stopWaiting = privateGetLimiter.onReleaseBelow(1, () => schedule());
        return;
      }
      const now = Date.now();
      const entries = [...cache.memoryReads].filter(
        ([key, e]) => e.background && !cache.blocked(key),
      );
      const hidden = entries.filter(([, e]) => !e.readers && !e.listeners.size);
      const recent = hidden
        .filter(
          ([key, e]) =>
            /^(tasks:|learning:|materials:|courses:)/.test(key) &&
            !e.once &&
            e.value !== undefined &&
            now - e.savedAt < MEMORY_RETAIN_MS &&
            (e.freshMs ?? MEMORY_FRESH_MS) > 0,
        )
        .sort((a, b) => b[1].lastUsed - a[1].lastUsed);
      const stale = (e: MemoryRead) =>
        now - e.savedAt >= (e.freshMs ?? MEMORY_FRESH_MS);
      let next =
        entries.find(
          ([, e]) => visible.has(e) && e.listeners.size && stale(e),
        ) ??
        hidden.find(([, e]) => dirty.has(e) && e.dirty) ??
        hidden.find(([, e]) => e.coldWarm);
      // A cold start should not schedule another read of the same data
      // immediately upon expiry. Only refresh previously visited pages.
      if (!recent.length) navigation = false;
      if (!next && navigation) {
        next = recent.find(([, e]) => stale(e));
        if (!next && recent.length) {
          const e = recent[0][1];
          schedule(
            Math.max(1, (e.freshMs ?? MEMORY_FRESH_MS) - (now - e.savedAt)),
          );
          return;
        }
        navigation = false;
      }
      if (!next) return;
      const entry = next[1];
      dirty.delete(entry);
      visible.delete(entry);
      running = entry;
      entry.background?.();
      const token = generation;
      void entry.pending
        ?.finally(() => {
          if (running === entry) running = undefined;
          if (token === generation && !cache.disposed) schedule(150);
        })
        .catch(() => {});
    }
    function pause(grace = 0) {
      stopTimer();
      // Let navigation adopt an outstanding first read, even when lazy
      // mounting takes longer than the grace period for ordinary refreshes.
      if (!grace) {
        for (const [read, work] of firstReads) {
          if (read.pending !== work || read.readers || read.listeners.size)
            continue;
          read.version++;
          read.controller?.abort();
          read.pending = undefined;
          if (read.background) read.coldWarm = true;
        }
        firstReads.clear();
      }
      const entry = running;
      running = undefined;
      if (!entry?.pending) return;
      const pending = entry.pending;
      const cancel = () => {
        if (entry.pending !== pending || entry.listeners.size || entry.readers)
          return;
        entry.version++;
        entry.controller?.abort();
        entry.pending = undefined;
        if (entry.background && entry.value === undefined)
          entry.coldWarm = true;
        else if (entry.dirty) dirty.add(entry);
        else navigation = true;
      };
      if (grace) window.setTimeout(cancel, grace);
      else cancel();
    }
    function resume() {
      retries = 0;
      schedule();
    }
    function onScroll() {
      pause();
      quietUntil = performance.now() + 1500;
      resume();
    }
    function onNavigationInteraction() {
      // A click may mount the destination and adopt this request.
      pause(100);
      quietUntil = performance.now() + 1500;
      resume();
    }
    function scheduleRecentReads(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (
        !cache.accountId ||
        detail?.accountId !== cache.accountId ||
        !detail.prefixes?.length
      )
        return;
      const candidates = [...cache.memoryReads]
        .filter(
          ([key, e]) =>
            detail.prefixes.some((prefix: string) => key.startsWith(prefix)) &&
            !e.once &&
            e.dirty &&
            e.value !== undefined &&
            Date.now() - e.savedAt < MEMORY_RETAIN_MS &&
            !e.pending &&
            !e.readers &&
            !e.listeners.size &&
            e.background,
        )
        .sort((a, b) => b[1].lastUsed - a[1].lastUsed)
        .slice(0, 2);
      for (const [, entry] of candidates) dirty.add(entry);
      resume();
    }
    scheduleNavigationRead.current = (key) => {
      today = key.startsWith("today:");
      navigation = true;
      quietUntil = Math.max(
        quietUntil,
        performance.now() + (today ? 200 : 1000),
      );
      resume();
    };
    cache.setColdWarmScheduler(() => {
      quietUntil = Math.max(
        quietUntil,
        performance.now() + (today ? 200 : 1000),
      );
      resume();
    });
    const refreshVisibleQuietly = () => {
      for (const entry of cache.memoryReads.values())
        if (entry.listeners.size && entry.background && !entry.pending)
          visible.add(entry);
      navigation = true;
      resume();
    };
    const guardChanged = () => {
      if (blocked()) pause();
      else resume();
    };
    const observer = new MutationObserver(guardChanged);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: flags,
    });
    connection?.addEventListener?.("change", guardChanged);
    window.addEventListener("offline", guardChanged);
    document.addEventListener("scroll", onScroll, true);
    const stopResume = subscribeForegroundResume((event) => {
      if (!event.visible) return;
      // Focus and reconnect can arrive long after the last tab switch. The
      // learner's current reading position then supersedes the saved one.
      if (event.reason === "visible" || event.persisted) {
        const account = cache.accountId || workbenchAccountId();
        const href = window.location.pathname + window.location.search;
        const top = account ? restoreForegroundScroll(account, href) : null;
        if (top != null) window.scrollTo({ top, behavior: "instant" });
      }
      refreshVisibleQuietly();
    });
    const stopPause = subscribeForegroundPause(() => {
      pause();
      const account = cache.accountId || workbenchAccountId();
      if (account)
        rememberForegroundScroll(
          account,
          window.location.pathname + window.location.search,
        );
    });
    const onFocus = (event: FocusEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      )
        pause();
    };
    const onBlur = () => {
      quietUntil = performance.now() + 1500;
      resume();
    };
    const onWriteActivity = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (!cache.accountId || detail?.accountId !== cache.accountId) return;
      writeActive = detail.active === true;
      if (writeActive) pause();
      else resume();
    };
    const invalidate = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.accountId) {
        if (detail.accountId === cache.accountId) {
          cache.invalidate();
          cache.invalidateMemory(detail.prefixes ?? []);
        }
      } else if (cache.accountId) invalidatePrivateReads(cache.accountId, []);
      else {
        cache.invalidate();
        cache.invalidateMemory([]);
      }
    };
    const updated = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (
        cache.accountId &&
        detail?.accountId === cache.accountId &&
        detail.epoch === deviceReadEpoch(cache.accountId)
      )
        cache.entries.set(detail.key, detail.value);
    };
    const discarded = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (
        cache.accountId &&
        detail?.accountId === cache.accountId &&
        detail.epoch === deviceReadEpoch(cache.accountId)
      )
        cache.entries.delete(detail.key);
    };
    const removed = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (!cache.accountId || detail?.accountId !== cache.accountId) return;
      cache.operations.get("today:calendar-cache")?.dispose();
      for (const [key, value] of cache.entries)
        if (
          !key.startsWith("ui:") &&
          JSON.stringify(value)?.includes(detail.resourceId)
        )
          cache.entries.delete(key);
      for (const [key, entry] of cache.memoryReads)
        if (
          key.startsWith("learning:continuation:") ||
          key.includes(detail.resourceId) ||
          JSON.stringify(entry.value)?.includes(detail.resourceId)
        ) {
          entry.version++;
          entry.value = undefined;
          entry.savedAt = 0;
          entry.dirty = true;
          entry.pending = undefined;
          entry.controller?.abort();
          for (const notify of entry.listeners)
            notify(undefined, new Error("相关资料已变化，请重新读取"));
        }
    };
    const clearMemory = () => {
      pause();
      dirty = new WeakSet<MemoryRead>();
      visible = new WeakSet<MemoryRead>();
      cache.clearMemory();
    };
    window.addEventListener("workbench-private-write", invalidate);
    window.addEventListener("workbench-private-write-start", invalidate);
    window.addEventListener("workbench-result-updated", updated);
    window.addEventListener("workbench-result-discarded", discarded);
    window.addEventListener("workbench-result-removed", removed);
    window.addEventListener("workbench-device-cache-cleared", clearMemory);
    window.addEventListener("workbench-write-activity", onWriteActivity);
    window.addEventListener(
      "workbench-read-idle-revalidate",
      scheduleRecentReads,
    );
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", onBlur);
    document.addEventListener("pointerdown", onNavigationInteraction);
    document.addEventListener("keydown", onNavigationInteraction);
    return () => {
      cache.setColdWarmScheduler();
      scheduleNavigationRead.current = () => {};
      window.removeEventListener("workbench-private-write", invalidate);
      window.removeEventListener("workbench-private-write-start", invalidate);
      window.removeEventListener("workbench-result-updated", updated);
      window.removeEventListener("workbench-result-discarded", discarded);
      window.removeEventListener("workbench-result-removed", removed);
      window.removeEventListener("workbench-device-cache-cleared", clearMemory);
      window.removeEventListener("workbench-write-activity", onWriteActivity);
      window.removeEventListener(
        "workbench-read-idle-revalidate",
        scheduleRecentReads,
      );
      stopResume();
      stopPause();
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", onBlur);
      document.removeEventListener("pointerdown", onNavigationInteraction);
      document.removeEventListener("keydown", onNavigationInteraction);
      stopTimer();
      observer.disconnect();
      connection?.removeEventListener?.("change", guardChanged);
      window.removeEventListener("offline", guardChanged);
      document.removeEventListener("scroll", onScroll, true);
      // React StrictMode reattaches effects in the same turn. Abort retained
      // writes only when this identity provider was actually removed.
      queueMicrotask(() => {
        cache.disposeIfDetached(epoch);
      });
    };
  }, [cache, sessionToken]);
  useEffect(() => {
    if (navigationKey) scheduleNavigationRead.current(navigationKey);
  }, [navigationKey, cache]);
  useLayoutEffect(() => {
    const account = accountId || workbenchAccountId();
    if (!account) return;
    const top = restoreForegroundScroll(
      account,
      window.location.pathname + window.location.search,
    );
    if (top != null) window.scrollTo({ top, behavior: "instant" });
  }, [accountId, cache]);
  return <Context.Provider value={cache}>{children}</Context.Provider>;
}
export function ViewReadCacheProvider({
  scope,
  children,
  accountId,
  sessionToken,
  navigationKey,
}: {
  scope: string;
  children: ReactNode;
  accountId?: string;
  sessionToken?: string;
  navigationKey?: string;
}) {
  return (
    <BoundReadCache
      key={scope}
      accountId={accountId}
      sessionToken={sessionToken}
      navigationKey={navigationKey}
    >
      {children}
    </BoundReadCache>
  );
}

// Retain confirmed read models and view preferences only. Effects still re-read
// on every mount; failures leave confirmed content visible with an error.
export function useRetainedState<T>(
  key: string,
  initial: T | (() => T),
): [
  T,
  Dispatch<SetStateAction<T>>,
  () => (update: SetStateAction<T>) => boolean,
] {
  const cache = useContext(Context);
  const create = () => {
    if (cache?.entries.has(key)) return cache.entries.get(key) as T;
    const draft = retainedDraftStorage(key);
    if (cache?.accountId && draft) {
      const stored = readForegroundDraft<T>(
        cache.accountId,
        draft.page,
        draft.field,
      );
      if (stored != null) return stored;
    }
    if (
      cache?.accountId &&
      /^(ui:|queue:|courses:|materials:|tasks:|learning:reports:)/.test(key) &&
      readDeviceResult<T>(cache.accountId, key) !== null
    )
      return readDeviceResult<T>(cache.accountId, key) as T;
    return typeof initial === "function" ? (initial as () => T)() : initial;
  };
  const [state, setState] = useState(() => ({ key, value: create() }));
  const live = useRef(state);
  if (state.key !== key) setState({ key, value: create() });
  useLayoutEffect(() => {
    if (live.current.key !== state.key) live.current = state;
  }, [state]);
  const commit = useCallback(
    (
      update: SetStateAction<T>,
      revision: number | undefined,
      epoch: number | undefined,
    ) => {
      if (
        live.current.key !== key ||
        cache?.disposed ||
        (cache && cache.revision !== revision) ||
        (cache?.accountId && deviceReadEpoch(cache.accountId) !== epoch)
      )
        return false;
      const value =
        typeof update === "function"
          ? (update as (value: T) => T)(live.current.value)
          : update;
      // A response started before a write cannot repopulate invalidated reads.
      if (cache && (key.startsWith("ui:") || cache.revision === revision)) {
        cache.entries.delete(key);
        cache.entries.set(key, value);
        if (
          cache.accountId &&
          /^(ui:|queue:|courses:|materials:|tasks:|learning:reports:)/.test(key)
        )
          writeDeviceResult(cache.accountId, key, value);
        const draft = retainedDraftStorage(key);
        if (cache.accountId && draft) {
          if (value == null)
            clearForegroundDraft(cache.accountId, draft.page, draft.field);
          else
            writeForegroundDraft(
              cache.accountId,
              draft.page,
              draft.field,
              value,
            );
        }
        if (cache.entries.size > 100)
          cache.entries.delete(cache.entries.keys().next().value!);
      }
      // The boolean describes an actual synchronous commit. React receives
      // the already accepted state; no deferred updater can silently drop it
      // while a caller independently marks its request as complete.
      live.current = { key, value };
      setState(live.current);
      return true;
    },
    [cache, key],
  );
  const set = useCallback<Dispatch<SetStateAction<T>>>(
    (update) => {
      commit(
        update,
        cache?.revision,
        cache?.accountId ? deviceReadEpoch(cache.accountId) : undefined,
      );
    },
    [cache, commit],
  );
  // Call once when starting a read, then confirm its result with that setter.
  // Confirmed mutations and UI edits use the ordinary current-revision setter.
  const beginRead = useCallback(() => {
    const revision = cache?.revision;
    const epoch = cache?.accountId
      ? deviceReadEpoch(cache.accountId)
      : undefined;
    return (update: SetStateAction<T>) => commit(update, revision, epoch);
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
