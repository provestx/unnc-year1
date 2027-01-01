"use client";

import { useSyncExternalStore } from "react";
import {
  greetingForLocalTime,
  nextGreetingChangeAt,
  resolveGreetingName,
  type GreetingIdentity,
} from "@/lib/today-greeting";
import {
  subscribeForegroundPause,
  subscribeForegroundResume,
} from "@/lib/foreground-resume";

let clockSnapshot: number | null = null;
let clockTimeout = 0;
let stopClockResume: (() => void) | undefined;
let stopClockPause: (() => void) | undefined;
const clockListeners = new Set<() => void>();

function emitClock() {
  clockSnapshot = Date.now();
  for (const listener of clockListeners) listener();
}

function scheduleClock() {
  window.clearTimeout(clockTimeout);
  clockTimeout = 0;
  if (clockListeners.size === 0) return;
  if (document.visibilityState === "hidden") return;
  const now = new Date();
  // The poem enters deep night partway through the evening greeting.
  const night = new Date(now);
  night.setHours(21, 0, 0, 0);
  const next = nextGreetingChangeAt(now);
  const delay =
    (night > now && night < next ? night : next).getTime() - now.getTime();
  clockTimeout = window.setTimeout(() => {
    clockTimeout = 0;
    emitClock();
    scheduleClock();
  }, delay);
}

function startClock() {
  if (clockTimeout) return;
  scheduleClock();
}

function stopClock() {
  window.clearTimeout(clockTimeout);
  clockTimeout = 0;
  clockSnapshot = null;
}

function onClockVisible() {
  if (document.visibilityState === "hidden") {
    window.clearTimeout(clockTimeout);
    clockTimeout = 0;
    return;
  }
  emitClock();
  scheduleClock();
}

function subscribeLocalClock(onStoreChange: () => void) {
  const first = clockListeners.size === 0;
  clockListeners.add(onStoreChange);
  if (first) {
    stopClockResume = subscribeForegroundResume(onClockVisible);
    stopClockPause = subscribeForegroundPause(onClockVisible);
    startClock();
  }
  return () => {
    clockListeners.delete(onStoreChange);
    if (clockListeners.size === 0) {
      stopClockResume?.();
      stopClockPause?.();
      stopClockResume = undefined;
      stopClockPause = undefined;
      stopClock();
    }
  };
}

function readLocalClock() {
  if (clockSnapshot == null) clockSnapshot = Date.now();
  return clockSnapshot;
}

function readServerClock(): number | null {
  return null;
}

const WEEKDAYS = [
  "星期日",
  "星期一",
  "星期二",
  "星期三",
  "星期四",
  "星期五",
  "星期六",
];

function formatHumanDate(timestamp: number | null): string {
  if (timestamp == null) return "";
  const date = new Date(timestamp);
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 · ${WEEKDAYS[date.getDay()]}`;
}

export function useTodayClock() {
  return useSyncExternalStore(
    subscribeLocalClock,
    readLocalClock,
    readServerClock,
  );
}

export function TodayGreetingTitle({
  identity,
}: {
  identity: GreetingIdentity | null;
}) {
  const now = useTodayClock();
  const name = resolveGreetingName(identity);
  const userKey = typeof identity?.id === "string" ? identity.id : "";
  const text =
    now == null ? "\u00a0" : greetingForLocalTime(new Date(now), name, userKey);
  const dateStamp = formatHumanDate(now);
  return (
    <div className="today-masthead">
      <span className="today-date-stamp">
        {text.trim() && <>{text} · </>}
        {dateStamp}
      </span>
      <h1 data-today-greeting="">今天</h1>
    </div>
  );
}
