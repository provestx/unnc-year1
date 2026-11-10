"use client";

import { useCallback, useEffect, useRef } from "react";
import { subscribeForegroundResume } from "../lib/foreground-resume";

const attentionAttribute = "data-guide-attention";
const attentionDuration = 2200;

function isVisible(element: HTMLElement) {
  return (
    element.isConnected &&
    element.getClientRects().length > 0 &&
    !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
    getComputedStyle(element).visibility !== "hidden"
  );
}

function isEditing() {
  const element = document.activeElement;
  return (
    element instanceof HTMLElement &&
    (element.isContentEditable ||
      element.matches(
        'input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="hidden"]), textarea, select, [role="textbox"], [role="combobox"]',
      ))
  );
}

function hasDialog() {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]',
    ),
  ).some(isVisible);
}

/** Presentation only: the caller supplies its existing confirmed step ordinal.
 * Initial state, backwards navigation and repeated evidence never announce.
 * A blocked transition is coalesced to the latest step until editing ends.
 */
export function useGuideAttention({
  scopeKey,
  step,
  stepKey = String(step),
  active,
  ready,
  deferred = false,
}: {
  scopeKey: string;
  step: number;
  /** Stable semantic key; supports adding a substep at the same ordinal. */
  stepKey?: string;
  active: boolean;
  ready: boolean;
  deferred?: boolean;
}) {
  const regionRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const observed = useRef<{
    scope: string;
    highest: number;
    seen: Set<string>;
  } | null>(null);
  const pending = useRef<string | null>(null);
  const cancelPendingAttention = useCallback(() => {
    pending.current = null;
    regionRef.current?.removeAttribute(attentionAttribute);
  }, []);

  useEffect(() => {
    if (!active || observed.current?.scope !== scopeKey) {
      observed.current = null;
      pending.current = null;
    }
    if (!active || !ready) return;

    if (!observed.current) {
      observed.current = {
        scope: scopeKey,
        highest: step,
        seen: new Set([stepKey]),
      };
    } else if (
      step >= observed.current.highest &&
      !observed.current.seen.has(stepKey)
    ) {
      observed.current.highest = step;
      observed.current.seen.add(stepKey);
      pending.current = stepKey;
    }
    // A pending destination that is no longer current must not pull the user back.
    if (pending.current !== stepKey) pending.current = null;
    if (pending.current === null || deferred) return;

    const region = regionRef.current;
    const heading = headingRef.current;
    if (!region || !heading) return;
    let frame = 0;
    let timer = 0;
    const attempt = () => {
      if (
        pending.current !== stepKey ||
        document.visibilityState !== "visible" ||
        isEditing() ||
        hasDialog() ||
        !isVisible(region) ||
        !isVisible(heading)
      )
        return;
      pending.current = null;
      heading.focus({ preventScroll: true });
      region.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "instant"
          : "smooth",
      });
      region.setAttribute(attentionAttribute, "true");
      timer = window.setTimeout(
        () => region.removeAttribute(attentionAttribute),
        attentionDuration,
      );
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      // Focusout fires before the next focusin; check the settled active element.
      frame = requestAnimationFrame(attempt);
    };
    const cancelPending = () => {
      pending.current = null;
      region.removeAttribute(attentionAttribute);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "open",
        "hidden",
        "inert",
        "aria-hidden",
        "data-state",
        "class",
        "style",
      ],
    });
    document.addEventListener("focusout", schedule);
    const stopResume = subscribeForegroundResume(() => schedule());
    window.addEventListener("popstate", cancelPending);
    window.addEventListener("pagehide", cancelPending);
    schedule();
    return () => {
      observer.disconnect();
      document.removeEventListener("focusout", schedule);
      stopResume();
      window.removeEventListener("popstate", cancelPending);
      window.removeEventListener("pagehide", cancelPending);
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      region.removeAttribute(attentionAttribute);
    };
  }, [scopeKey, step, stepKey, active, ready, deferred]);

  return { regionRef, headingRef, cancelPendingAttention };
}
