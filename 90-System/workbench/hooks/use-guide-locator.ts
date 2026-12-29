"use client";
import { useCallback, useEffect, useRef } from "react";

const controls =
  'input:not([type="hidden"]), textarea, select, button, a[href], [role="button"], [role="combobox"], [contenteditable="true"]';
export function guideControl(element: HTMLElement | null) {
  if (!element) return null;
  const usable = (candidate: HTMLElement) =>
    !candidate.matches(':disabled, [aria-disabled="true"]') &&
    Boolean(candidate.getClientRects().length) &&
    !candidate.closest('[hidden], [inert], [aria-hidden="true"]') &&
    getComputedStyle(candidate).visibility !== "hidden";
  if (element.matches(controls) && usable(element)) return element;
  return (
    Array.from(element.querySelectorAll<HTMLElement>(controls)).find(usable) ??
    null
  );
}

// The viewport still includes fixed bars and the on-screen keyboard area.
function guideViewport(target: HTMLElement) {
  const visual = window.visualViewport;
  let top = visual?.offsetTop ?? 0;
  let bottom = top + (visual?.height ?? innerHeight);
  const bar = document.querySelector<HTMLElement>(".studio-topbar");
  if (
    bar &&
    !target.closest("dialog[open]") &&
    !bar.contains(target) &&
    ["fixed", "sticky"].includes(getComputedStyle(bar).position)
  ) {
    const bounds = bar.getBoundingClientRect();
    if (bounds.height > 0) {
      if (bounds.top <= top && bounds.bottom > top) top = bounds.bottom;
      else if (bounds.bottom >= bottom && bounds.top < bottom)
        bottom = bounds.top;
    }
  }
  return { top, bottom };
}

function isExposed(target: HTMLElement, rect: DOMRect) {
  const area = guideViewport(target);
  const center = rect.left + rect.width / 2;
  const hit = document.elementFromPoint(center, rect.top + rect.height / 2);
  // File inputs can be transparent and activated by their associated label.
  return (
    rect.top >= area.top &&
    rect.bottom <= area.bottom &&
    Boolean(
      hit &&
      (target.contains(hit) ||
        (target instanceof HTMLInputElement &&
          hit.closest("label")?.control === target)),
    )
  );
}

/** Explicit location only: never clicks a control or fabricates a focus target. */
export function useGuideLocator(scope: string) {
  const cleanup = useRef<(() => void) | null>(null);
  const cancel = useCallback(() => {
    cleanup.current?.();
    cleanup.current = null;
  }, []);
  useEffect(() => cancel, [scope, cancel]);
  const locate = useCallback(
    (target: HTMLElement) => {
      cancel();
      let frame = 0;
      let timer = 0;
      let cue: HTMLElement | null = null;
      let cancelled = false;
      let scrolling = false;
      const scrollParents: HTMLElement[] = [];
      for (
        let parent = target.parentElement;
        parent;
        parent = parent.parentElement
      )
        if (
          parent.scrollHeight > parent.clientHeight &&
          /auto|scroll/.test(getComputedStyle(parent).overflowY)
        )
          scrollParents.push(parent);
      const dispose = () => {
        cancelled = true;
        if (scrolling) {
          window.scrollTo({ top: scrollY, left: scrollX, behavior: "instant" });
          for (const parent of scrollParents)
            parent.scrollTo({
              top: parent.scrollTop,
              left: parent.scrollLeft,
              behavior: "instant",
            });
        }
        cancelAnimationFrame(frame);
        clearTimeout(timer);
        cue?.remove();
        target.removeAttribute("data-guide-located");
        for (const event of ["pointerdown", "keydown", "wheel", "touchstart"])
          document.removeEventListener(event, cancel, true);
        window.removeEventListener("popstate", cancel);
        window.removeEventListener("pagehide", cancel);
        window.removeEventListener("resize", cancel);
        window.visualViewport?.removeEventListener("resize", cancel);
        window.visualViewport?.removeEventListener("scroll", cancel);
        window.removeEventListener("scroll", cancel, true);
      };
      cleanup.current = dispose;
      for (const event of ["pointerdown", "keydown", "wheel", "touchstart"])
        document.addEventListener(event, cancel, {
          capture: true,
          passive: true,
        });
      window.addEventListener("popstate", cancel);
      window.addEventListener("pagehide", cancel);
      const valid = () =>
        !cancelled &&
        target.isConnected &&
        guideControl(target) === target &&
        document.visibilityState === "visible";
      const arrive = () => {
        if (!valid()) return cancel();
        if (!isExposed(target, target.getBoundingClientRect())) return cancel();
        // A different editor or explicit action after locate always wins.
        scrolling = false;
        if (document.activeElement !== target)
          target.focus({ preventScroll: true });
        target.setAttribute("data-guide-located", "true");
        cue = document.createElement("div");
        cue.className = "guide-locate-cue";
        cue.setAttribute("role", "status");
        cue.textContent = target.matches('input[type="file"]')
          ? "在此选文件"
          : target.matches("input, textarea, [contenteditable]")
            ? "在此填写"
            : target.matches("select, [role=combobox]")
              ? "在此选择"
              : "在此操作";
        (
          target.closest<HTMLElement>("dialog[open]") ?? document.body
        ).appendChild(cue);
        const rect = target.getBoundingClientRect();
        cue.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - cue.offsetWidth - 8))}px`;
        const below = rect.bottom + 6;
        const cueTop =
          below + cue.offsetHeight <= guideViewport(target).bottom - 8
            ? below
            : rect.top - cue.offsetHeight - 6;
        cue.style.top = `${Math.max(8, cueTop)}px`;
        // A short-lived cue must never stay at an old position after layout
        // or viewport movement. The user can locate the control again.
        window.addEventListener("resize", cancel, { once: true });
        window.visualViewport?.addEventListener("resize", cancel, {
          once: true,
        });
        window.visualViewport?.addEventListener("scroll", cancel, {
          once: true,
        });
        window.addEventListener("scroll", cancel, {
          capture: true,
          once: true,
        });
        timer = window.setTimeout(cancel, 2200);
      };
      const rect = target.getBoundingClientRect();
      const topInset = Math.max(
        20,
        parseFloat(getComputedStyle(target).scrollMarginTop) || 0,
      );
      const viewport = guideViewport(target);
      let top = viewport.top + topInset,
        bottom = viewport.bottom - 20,
        left = 0,
        right = innerWidth;
      for (
        let parent = target.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        const style = getComputedStyle(parent);
        const bounds = parent.getBoundingClientRect();
        if (/auto|scroll|hidden|clip/.test(style.overflowY)) {
          top = Math.max(top, bounds.top + parent.clientTop);
          bottom = Math.min(
            bottom,
            bounds.top + parent.clientTop + parent.clientHeight,
          );
        }
        if (/auto|scroll|hidden|clip/.test(style.overflowX)) {
          left = Math.max(left, bounds.left + parent.clientLeft);
          right = Math.min(
            right,
            bounds.left + parent.clientLeft + parent.clientWidth,
          );
        }
      }
      const inView =
        rect.top >= top &&
        rect.bottom <= bottom &&
        rect.left >= left &&
        rect.right <= right;
      if (inView && isExposed(target, rect)) {
        arrive();
        return;
      }
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      scrolling = true;
      target.scrollIntoView({
        block: "center",
        inline: "nearest",
        behavior: reduced ? "instant" : "smooth",
      });
      let previous = target.getBoundingClientRect();
      const start = performance.now();
      let stableSince = start;
      const settle = (now: number) => {
        if (!valid()) return cancel();
        const current = target.getBoundingClientRect();
        if (
          Math.abs(current.top - previous.top) > 0.5 ||
          Math.abs(current.left - previous.left) > 0.5
        )
          stableSince = now;
        previous = current;
        if (
          (reduced || now - stableSince >= 100) &&
          (reduced || now - start >= 120)
        ) {
          // A second locate can interrupt a smooth scroll before it starts.
          // Correct once, then verify the actual hit target before showing a cue.
          if (!isExposed(target, current)) {
            target.scrollIntoView({
              block: "center",
              inline: "nearest",
              behavior: "instant",
            });
            frame = requestAnimationFrame(arrive);
          } else arrive();
        } else if (now - start < 1600) {
          frame = requestAnimationFrame(settle);
        } else cancel();
      };
      frame = requestAnimationFrame(settle);
    },
    [cancel],
  );
  return { locate, cancel };
}
