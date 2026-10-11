"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import quotes from "virtual:study-quotes";

export function WorkbenchLoadingScreen({
  children,
  failed = false,
}: {
  children?: ReactNode;
  failed?: boolean;
}) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const focusScreen = useCallback((element: HTMLElement | null) => {
    element?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    // Server and first client render share the same fixed loading screen.
    // Once hydrated, keep its public portal outside every private dialog root.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTarget(document.body);
  }, []);
  const screen = (
    <section
      id="workbench-session-validation"
      data-workbench-loading-screen=""
      className="fixed inset-0 z-[100] flex items-center justify-center bg-background p-6"
      role="status"
      aria-live="polite"
      aria-busy={!failed}
      tabIndex={-1}
      style={{ pointerEvents: "auto" }}
      onPointerDown={(event) => event.stopPropagation()}
      onFocus={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      ref={focusScreen}
    >
      {children || <LoadingQuote />}
    </section>
  );
  return target ? createPortal(screen, target) : screen;
}

function LoadingQuote() {
  const [quote, setQuote] = useState(""),
    [visible, setVisible] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const list =
        Array.isArray(quotes) && quotes.length > 0
          ? quotes
          : ["今天，从这里开始。"];
      setQuote(
        list[Math.floor(Math.random() * list.length)] || "今天，从这里开始。",
      );
      setVisible(true);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div className="loading-quote-container">
      <div className="loading-quote-wrap">
        <p
          className={"loading-quote-text" + (visible ? " visible" : "")}
          aria-hidden="true"
        >
          {quote}
        </p>
      </div>
      <div className="loading-status">
        <span>正在加载</span>
        <span className="loading-dots" aria-hidden="true">
          <span>.</span>
          <span>.</span>
          <span>.</span>
        </span>
      </div>
    </div>
  );
}
