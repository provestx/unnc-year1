"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type CompositionEvent,
  type FocusEvent,
  type KeyboardEvent,
} from "react";

export function useDebouncedSearch(
  value: string,
  onCommit: (value: string) => void,
  delay = 250,
) {
  const [local, setLocal] = useState(value);
  const composing = useRef(false);
  const focused = useRef(false);
  const lastSent = useRef(value);
  const onCommitRef = useRef(onCommit);
  const delayRef = useRef(delay);
  const compositionFlush = useRef<number>(0);
  useLayoutEffect(() => {
    onCommitRef.current = onCommit;
    delayRef.current = delay;
  }, [onCommit, delay]);

  const flush = useCallback((next: string) => {
    if (next === lastSent.current) return;
    lastSent.current = next;
    onCommitRef.current(next);
  }, []);

  useEffect(() => {
    if (composing.current) return;
    if (value === lastSent.current) return;
    setLocal(value);
    lastSent.current = value;
  }, [value]);

  useEffect(() => {
    if (composing.current || local === lastSent.current) return;
    const timer = window.setTimeout(() => {
      if (!composing.current) flush(local);
    }, delayRef.current);
    return () => window.clearTimeout(timer);
  }, [flush, local]);

  useEffect(
    () => () => {
      window.clearTimeout(compositionFlush.current);
    },
    [],
  );

  return {
    value: local,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      setLocal(event.target.value);
    },
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (
        composing.current ||
        event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229
      )
        return;
      if (event.key === "Enter" || (event.key === "Escape" && local)) {
        event.preventDefault();
        window.clearTimeout(compositionFlush.current);
        const next = event.key === "Escape" ? "" : event.currentTarget.value;
        setLocal(next);
        flush(next);
      }
    },
    onCompositionStart: () => {
      composing.current = true;
      window.clearTimeout(compositionFlush.current);
    },
    onCompositionEnd: (event: CompositionEvent<HTMLInputElement>) => {
      composing.current = false;
      const next = event.currentTarget.value;
      setLocal(next);
      window.clearTimeout(compositionFlush.current);
      compositionFlush.current = window.setTimeout(() => {
        if (!composing.current) flush(next);
      }, 0);
    },
    onFocus: (event: FocusEvent<HTMLInputElement>) => {
      focused.current = true;
      event.currentTarget.dataset.searchFocused = "true";
    },
    onBlur: (event: FocusEvent<HTMLInputElement>) => {
      focused.current = false;
      delete event.currentTarget.dataset.searchFocused;
      if (!composing.current) flush(local);
    },
  };
}
