export type SessionFocus = {
  element: HTMLElement;
  start?: number | null;
  end?: number | null;
  direction?: "forward" | "backward" | "none" | null;
};

// A confirmed identity can precede the portal's visibility/inert cleanup.
// Retain the target until it can be focused, or a newer epoch/user focus wins.
export function restoreSessionFocus(
  saved: SessionFocus,
  current: () => boolean,
  settled: () => void,
) {
  let stopped = false,
    frame: number | null = null;
  const observer = new MutationObserver(() => schedule());
  const stop = () => {
    stopped = true;
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    observer.disconnect();
    document.removeEventListener("focusin", schedule);
    document.removeEventListener("transitionend", schedule, true);
    document.removeEventListener("animationend", schedule, true);
  };
  const finish = () => {
    stop();
    settled();
  };
  const visible = (element: HTMLElement) =>
    !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility !== "hidden";
  function attempt() {
    frame = null;
    if (stopped) return;
    if (
      !current() ||
      document.documentElement.hasAttribute("data-workbench-revalidating") ||
      document.documentElement.hasAttribute("data-workbench-session-hidden")
    ) {
      stop();
      return;
    }
    const target = saved.element,
      active = document.activeElement;
    if (
      !target.isConnected ||
      target.closest("[hidden]") ||
      active === target ||
      (active instanceof HTMLElement &&
        active !== document.body &&
        !active.closest("#workbench-session-validation") &&
        visible(active))
    ) {
      finish();
      return;
    }
    // Identity confirmation can precede the owner-scoped write capability
    // refresh. Wait for the same mounted editor to become enabled.
    if (target.matches(":disabled") || !visible(target)) return;
    target.focus({ preventScroll: true });
    if (document.activeElement !== target) return;
    if (
      (target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement) &&
      saved.start != null &&
      saved.end != null
    )
      target.setSelectionRange(
        saved.start,
        saved.end,
        saved.direction || undefined,
      );
    finish();
  }
  function schedule() {
    if (!stopped && frame === null) frame = requestAnimationFrame(attempt);
  }
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [
      "data-workbench-revalidating",
      "data-workbench-session-hidden",
    ],
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      "inert",
      "aria-hidden",
      "hidden",
      "class",
      "style",
      "data-state",
      "disabled",
    ],
  });
  document.addEventListener("focusin", schedule);
  document.addEventListener("transitionend", schedule, true);
  document.addEventListener("animationend", schedule, true);
  schedule();
  return stop;
}
