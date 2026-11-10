"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

export type ActionResult = {
  tone: "status" | "alert";
  message: string;
};

export function beginPending(update: () => void) {
  // flushSync is only for the discrete click/key that still owns window.event.
  // Mount, effects, and post-await continuations use a normal setState.
  if (typeof window !== "undefined" && window.event) {
    flushSync(update);
    return;
  }
  update();
}

export function useActionPending() {
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [result, setResult] = useState<ActionResult | null>(null);
  const generation = useRef(0);
  const lock = useRef(false);
  useEffect(
    () => () => {
      generation.current += 1;
      lock.current = false;
    },
    [],
  );
  const run = useCallback(
    async (action: () => Promise<string | void>, key = "default") => {
      if (lock.current) return;
      lock.current = true;
      const id = ++generation.current;
      beginPending(() => {
        setPendingKey(key);
        setResult(null);
      });
      try {
        const message = await action();
        if (id !== generation.current) return;
        if (typeof message === "string" && message)
          setResult({ tone: "status", message });
      } catch (failure) {
        if (id !== generation.current) return;
        setResult({
          tone: "alert",
          message:
            failure instanceof Error && failure.message.trim()
              ? failure.message
              : "操作未完成，请重试。",
        });
      } finally {
        if (id === generation.current) {
          lock.current = false;
          setPendingKey(null);
        }
      }
    },
    [],
  );
  return { pending: pendingKey !== null, pendingKey, result, run };
}
