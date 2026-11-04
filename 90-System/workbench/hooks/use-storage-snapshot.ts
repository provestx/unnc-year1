"use client";
import { useCallback, useSyncExternalStore } from "react";

export const STORAGE_UNAVAILABLE = Symbol("storage-unavailable");

// Primitive snapshots remain stable across renders. The server snapshot means
// "not loaded", so a pending write cannot be mistaken for an empty journal.
export function useStorageSnapshot(kind: "local" | "session", key: string) {
  const subscribe = useCallback(
    (notify: () => void) => {
      const changed = (event: StorageEvent) => {
        if (event.key === key || event.key === null) notify();
      };
      window.addEventListener("storage", changed);
      return () => window.removeEventListener("storage", changed);
    },
    [key],
  );
  const read = useCallback((): string | null | typeof STORAGE_UNAVAILABLE => {
    try {
      return (
        kind === "local" ? window.localStorage : window.sessionStorage
      ).getItem(key);
    } catch {
      return STORAGE_UNAVAILABLE;
    }
  }, [kind, key]);
  return useSyncExternalStore(subscribe, read, () => undefined);
}
