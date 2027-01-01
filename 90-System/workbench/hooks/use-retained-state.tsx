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
    entry.lastUsed = Date.now();
    entry.freshMs = options.freshMs ?? MEMORY_FRESH_MS;
    const selectedEntry = entry;
    const loadForKey = loader.current;
    const discardForKey = discard.current;
    entry.background = () => {
      const version = selectedEntry.version;
      void startMemoryRead(
        cache,
        selectedEntry,
        loadForKey,
        options.timeoutMs,
      ).catch((error) => {
        if (
          selectedEntry.version !== version ||
          cache?.disposed ||
          (cache && cache.memoryReads.get(key) !== selectedEntry) ||
          !discardForKey?.(error)
        )
          return;
        selectedEntry.value = undefined;
        selectedEntry.savedAt = 0;
        for (const notify of selectedEntry.listeners) notify(undefined, error);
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
  ]);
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
  const scheduleNavigationRead = useRef<() => void>(() => {});
  useEffect(() => {
    const epoch = cache.attach();
    let cancelIdle: (() => void) | undefined;
    let cancelWarm: (() => void) | undefined;
    let warmEntry: MemoryRead | undefined;
    let warmGeneration = 0;
    let writeActive = Boolean(
      cache.accountId &&
      sessionToken &&
      privateWriteCoordinator.hasActive(
        JSON.stringify([cache.accountId, sessionToken]),
      ),
    );
    const pendingPrefixes = new Set<string>();
    const schedule = (attempt = 0) => {
      if (!pendingPrefixes.size) return;
      cancelIdle?.();
      const run = () => {
        cancelIdle = undefined;
        const focused = document.activeElement;
        if (
          cache.disposed ||
          writeActive ||
          document.visibilityState !== "visible" ||
          (focused instanceof HTMLElement &&
            (focused.isContentEditable ||
              /^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName)))
        )
          return;
        const prefixes = [...pendingPrefixes];
        pendingPrefixes.clear();
        const recent = [...cache.memoryReads.entries()]
          .filter(
            ([key, entry]) =>
              prefixes.some((prefix) => key.startsWith(prefix)) &&
              entry.dirty &&
              entry.value !== undefined &&
              Date.now() - entry.savedAt < MEMORY_RETAIN_MS &&
              !entry.pending &&
              entry.readers === 0 &&
              entry.listeners.size === 0 &&
              entry.background,
          )
          .sort((a, b) => b[1].lastUsed - a[1].lastUsed)
          .slice(0, 2);
        for (const [, entry] of recent) entry.background?.();
      };
      if (typeof window.requestIdleCallback === "function") {
        const id = window.requestIdleCallback((deadline) => {
          cancelIdle = undefined;
          if (deadline.timeRemaining() < 1) {
            if (attempt === 0) schedule(1);
            return;
          }
          run();
        });
        cancelIdle = () => window.cancelIdleCallback(id);
      } else {
        // Older browsers have no idle callback; defer once and apply the same
        // visibility, user-input and active-write checks, without polling.
        const id = globalThis.setTimeout(run, 750);
        cancelIdle = () => globalThis.clearTimeout(id);
      }
    };
    const scheduleRecentReads = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        { accountId?: string; prefixes?: string[] } | undefined;
      if (
        !cache.accountId ||
        detail?.accountId !== cache.accountId ||
        !detail.prefixes?.length
      )
        return;
      for (const prefix of detail.prefixes) pendingPrefixes.add(prefix);
      schedule();
    };
    const cancelBackground = () => {
      cancelIdle?.();
      cancelIdle = undefined;
      cancelWarm?.();
      cancelWarm = undefined;
      for (const [key, entry] of cache.memoryReads)
        if (
          entry.pending &&
          entry.readers === 0 &&
          entry.listeners.size === 0
        ) {
          pendingPrefixes.add(key);
          entry.version++;
          entry.dirty = true;
          entry.controller?.abort();
          entry.pending = undefined;
        }
    };
    const cancelNavigationRead = () => {
      warmGeneration++;
      cancelWarm?.();
      cancelWarm = undefined;
      const entry = warmEntry;
      warmEntry = undefined;
      if (entry?.pending && entry.readers === 0 && entry.listeners.size === 0) {
        entry.version++;
        entry.dirty = true;
        entry.controller?.abort();
        entry.pending = undefined;
      }
    };
    // Give the selected page one event turn to adopt a shared in-flight read.
    // Unclaimed background work is then cancelled so it cannot compete with it.
    const onNavigationInteraction = () => {
      const entry = warmEntry;
      warmEntry = undefined;
      cancelNavigationRead();
      if (!entry?.pending) return;
      const pending = entry.pending;
      window.setTimeout(() => {
        if (
          entry.pending === pending &&
          entry.readers === 0 &&
          entry.listeners.size === 0
        ) {
          entry.version++;
          entry.dirty = true;
          entry.controller?.abort();
          entry.pending = undefined;
        }
      }, 100);
    };
    scheduleNavigationRead.current = () => {
      cancelNavigationRead();
      // Give the newly selected page time to start its own reads first. A
      // navigation starts at most one previously visited, bounded read.
      const timer = window.setTimeout(() => {
        const run = () => {
          cancelWarm = undefined;
          const focused = document.activeElement;
          const connection = (
            navigator as Navigator & {
              connection?: { saveData?: boolean; effectiveType?: string };
            }
          ).connection;
          if (
            cache.disposed ||
            !cache.accountId ||
            !sessionToken ||
            writeActive ||
            document.visibilityState !== "visible" ||
            connection?.saveData ||
            [
              "data-workbench-revalidating",
              "data-workbench-session-hidden",
              "data-workbench-maintenance",
            ].some((attribute) =>
              document.documentElement.hasAttribute(attribute),
            ) ||
            ["slow-2g", "2g"].includes(connection?.effectiveType ?? "") ||
            (focused instanceof HTMLElement &&
              (focused.isContentEditable ||
                /^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName)))
          )
            return;
          const pending = [...cache.memoryReads.values()].flatMap((entry) =>
            entry.pending ? [entry.pending] : [],
          );
          if (pending.length) {
            const generation = warmGeneration;
            void Promise.allSettled(pending).then(() => {
              if (!cache.disposed && generation === warmGeneration)
                scheduleNavigationRead.current();
            });
            return;
          }
          const recent = [...cache.memoryReads.entries()]
            .filter(
              ([key, entry]) =>
                /^(tasks:|learning:|materials:|courses:)/.test(key) &&
                !cache.blocked(key) &&
                entry.background &&
                !entry.pending &&
                (entry.freshMs ?? MEMORY_FRESH_MS) > 0 &&
                entry.readers === 0 &&
                entry.listeners.size === 0 &&
                (entry.coldWarm ||
                  (entry.value !== undefined &&
                    Date.now() - entry.savedAt < MEMORY_RETAIN_MS)),
            )
            .sort((a, b) => b[1].lastUsed - a[1].lastUsed);
          const candidate = recent.find(
            ([, entry]) =>
              entry.coldWarm ||
              Date.now() - entry.savedAt >= (entry.freshMs ?? MEMORY_FRESH_MS),
          );
          if (candidate) {
            warmEntry = candidate[1];
            candidate[1].background?.();
            const started = candidate[1].pending;
            const generation = warmGeneration;
            void started
              ?.finally(() => {
                if (warmEntry === candidate[1]) warmEntry = undefined;
                if (
                  !cache.disposed &&
                  generation === warmGeneration &&
                  [...cache.memoryReads.values()].some(
                    (entry) => entry.coldWarm,
                  )
                )
                  scheduleNavigationRead.current();
              })
              .catch(() => {});
          } else if (recent.length) {
            // Wait once for the newest eligible read to become stale. No
            // recurring timer or network request runs while it remains fresh.
            const delay = Math.max(
              1,
              (recent[0][1].freshMs ?? MEMORY_FRESH_MS) -
                (Date.now() - recent[0][1].savedAt),
            );
            const id = window.setTimeout(idle, delay);
            cancelWarm = () => window.clearTimeout(id);
          }
        };
        const idle = () => {
          if (typeof window.requestIdleCallback === "function") {
            const id = window.requestIdleCallback((deadline) => {
              if (deadline.timeRemaining() >= 1) run();
              else cancelWarm = undefined;
            });
            cancelWarm = () => window.cancelIdleCallback(id);
          } else run();
        };
        idle();
      }, 1000);
      cancelWarm = () => window.clearTimeout(timer);
    };
    cache.setColdWarmScheduler(() => scheduleNavigationRead.current());
    const refreshVisibleQuietly = () => {
      // Resume listeners run in registration order. Session validate() sets
      // data-workbench-auth-recheck in the same turn; wait so a quiet catalog
      // read cannot treat another cookie as an identity change.
      queueMicrotask(() => {
        if (
          document.documentElement.hasAttribute(
            "data-workbench-session-hidden",
          ) ||
          document.documentElement.hasAttribute(
            "data-workbench-auth-recheck",
          ) ||
          document.documentElement.hasAttribute(
            "data-workbench-revalidating",
          ) ||
          (cache.accountId && workbenchAccountId() !== cache.accountId)
        )
          return;
        for (const [key, entry] of cache.memoryReads) {
          if (!entry.background || entry.pending || cache.blocked(key))
            continue;
          if (
            entry.value !== undefined &&
            Date.now() - entry.savedAt < (entry.freshMs ?? MEMORY_FRESH_MS)
          )
            continue;
          entry.background();
        }
        schedule();
      });
    };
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
      cancelBackground();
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
        cancelBackground();
    };
    const onBlur = () => {
      if (pendingPrefixes.size) schedule();
    };
    const onWriteActivity = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (!cache.accountId || detail?.accountId !== cache.accountId) return;
      writeActive = detail.active === true;
      if (writeActive) cancelBackground();
      else schedule();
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
      cancelIdle?.();
      cancelIdle = undefined;
      pendingPrefixes.clear();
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
      cancelIdle?.();
      cancelWarm?.();
      // React StrictMode reattaches effects in the same turn. Abort retained
      // writes only when this identity provider was actually removed.
      queueMicrotask(() => {
        cache.disposeIfDetached(epoch);
      });
    };
  }, [cache, sessionToken]);
  useEffect(() => {
    if (navigationKey) scheduleNavigationRead.current();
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
