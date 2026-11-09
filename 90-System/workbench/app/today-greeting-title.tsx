"use client";

import { useSyncExternalStore } from "react";
import {
  greetingForLocalTime,
  resolveGreetingName,
  type GreetingIdentity,
} from "@/lib/today-greeting";

let clockSnapshot: number | null = null;
let clockInterval = 0;
let clockTimeout = 0;
const clockListeners = new Set<() => void>();

function emitClock() {
  clockSnapshot = Date.now();
  for (const listener of clockListeners) listener();
}

function startClock() {
  if (clockTimeout || clockInterval) return;
  const delay = 60_000 - (Date.now() % 60_000);
  clockTimeout = window.setTimeout(() => {
    clockTimeout = 0;
    emitClock();
    clockInterval = window.setInterval(emitClock, 60_000);
  }, delay);
}

function stopClock() {
  window.clearTimeout(clockTimeout);
  window.clearInterval(clockInterval);
  clockTimeout = 0;
  clockInterval = 0;
  clockSnapshot = null;
}

function subscribeLocalClock(onStoreChange: () => void) {
  clockListeners.add(onStoreChange);
  startClock();
  return () => {
    clockListeners.delete(onStoreChange);
    if (clockListeners.size === 0) stopClock();
  };
}

function readLocalClock() {
  if (clockSnapshot == null) clockSnapshot = Date.now();
  return clockSnapshot;
}

function readServerClock(): number | null {
  return null;
}

export function TodayGreetingTitle({
  identity,
}: {
  identity: GreetingIdentity | null;
}) {
  const now = useSyncExternalStore(
    subscribeLocalClock,
    readLocalClock,
    readServerClock,
  );
  const name = resolveGreetingName(identity);
  const userKey = typeof identity?.id === "string" ? identity.id : "";
  const text =
    now == null ? "\u00a0" : greetingForLocalTime(new Date(now), name, userKey);
  return (
    <h1 data-today-greeting="" title={text.trim() || undefined}>
      {text}
    </h1>
  );
}
