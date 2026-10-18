"use client";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
// Keep the portal container stable while placing it in the active course tab.
// Moving its DOM host never replaces the authenticated editor or pending work.
export function CourseWorkspaceSurface({
  target,
  hidden,
  children,
}: {
  target: HTMLElement | null;
  hidden: boolean;
  children: ReactNode;
}) {
  const fallback = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    let active = true;
    const element = document.createElement("div");
    queueMicrotask(() => {
      if (active) setHost(element);
    });
    return () => {
      active = false;
      element.remove();
    };
  }, []);
  useLayoutEffect(() => {
    if (!host) return;
    (target ?? fallback.current)?.appendChild(host);
    host.toggleAttribute("hidden", hidden);
    return () => {
      host.remove();
    };
  }, [host, target, hidden]);
  return (
    <>
      <div ref={fallback} />
      {host && createPortal(children, host)}
    </>
  );
}
