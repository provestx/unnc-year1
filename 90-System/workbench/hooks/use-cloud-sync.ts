"use client";
import { useEffect, useState } from "react";
import type { CloudSync } from "@/lib/workbench-types";
import { convergeSync, syncState } from "@/lib/workbench-state.mjs";
export function useCloudSync(
  server: CloudSync | null | undefined,
  optimistic: CloudSync | null,
  refresh: () => Promise<boolean>,
  enabled = true,
) {
  const sync = convergeSync(server, optimistic) as CloudSync | null;
  const [now, setNow] = useState(() => Date.now()),
    [readFailures, setReadFailures] = useState(0),
    [generation, setGeneration] = useState(0);
  const state = syncState(sync, now);
  const firedAt = sync?.firedAt,
    finishedAt = sync?.finishedAt;
  useEffect(() => {
    if (!enabled || syncState({ firedAt, finishedAt }) !== "running") return;
    let disposed = false,
      attempts = 0,
      failures = 0;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      attempts++;
      const ok = await refresh();
      if (disposed) return;
      failures = ok ? 0 : failures + 1;
      setReadFailures(failures);
      // At most 80 sequential reads per run. Completion cleans up immediately.
      if (
        attempts < 80 &&
        failures < 3 &&
        syncState({ firedAt, finishedAt }) === "running"
      )
        timer = setTimeout(() => void poll(), 15000);
    }
    timer = setTimeout(() => void poll(), 15000);
    return () => {
      disposed = true;
      clearInterval(tick);
      clearTimeout(timer);
    };
  }, [firedAt, finishedAt, refresh, enabled, generation, state]);
  return {
    sync,
    state,
    running: state === "running",
    readFailures,
    now,
    retry: () => {
      setReadFailures(0);
      setGeneration((n) => n + 1);
      setNow(Date.now());
    },
  };
}
