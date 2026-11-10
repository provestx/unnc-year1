"use client";

import { useEffect, useRef } from "react";
import {
  subscribeForegroundPause,
  subscribeForegroundResume,
  type ForegroundPauseListener,
  type ForegroundResumeListener,
} from "../lib/foreground-resume";

export function useForegroundResume(listener: ForegroundResumeListener) {
  const latest = useRef(listener);
  useEffect(() => {
    latest.current = listener;
  });
  useEffect(
    () => subscribeForegroundResume((event) => latest.current(event)),
    [],
  );
}

export function useForegroundPause(listener: ForegroundPauseListener) {
  const latest = useRef(listener);
  useEffect(() => {
    latest.current = listener;
  });
  useEffect(() => subscribeForegroundPause(() => latest.current()), []);
}
