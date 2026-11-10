export const WORKBENCH_NAVIGATING_ATTR = "data-workbench-navigating";
export const ACTION_PENDING_ATTR = "data-action-pending";

export function actionPendingProps(
  pending?: boolean,
  options?: { spinner?: "overlay" | "icon" },
) {
  if (!pending) return {};
  return options?.spinner === "icon"
    ? { "aria-busy": true as const }
    : { "aria-busy": true as const, "data-action-pending": true as const };
}

export function reviewActionKey(sessionId: string, answerId: string) {
  return `${sessionId}:${answerId}`;
}

const PRESSABLE =
  'button, input[type="button"], input[type="submit"], input[type="reset"], a[href], [role="button"], [data-slot="button"]';

const NAVIGATING_CLEAR_MS = 8000;
let navigatingWatchdog = 0;

export function markWorkbenchNavigating() {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute(WORKBENCH_NAVIGATING_ATTR, "true");
  if (typeof window === "undefined") return;
  window.clearTimeout(navigatingWatchdog);
  navigatingWatchdog = window.setTimeout(() => {
    clearWorkbenchNavigating();
  }, NAVIGATING_CLEAR_MS);
}

export function clearWorkbenchNavigating() {
  if (typeof window !== "undefined") {
    window.clearTimeout(navigatingWatchdog);
    navigatingWatchdog = 0;
  }
  if (typeof document === "undefined") return;
  document.documentElement.removeAttribute(WORKBENCH_NAVIGATING_ATTR);
}

function pressable(event: Event) {
  const target = event.target;
  if (!(target instanceof Element)) return null;
  const control = target.closest(PRESSABLE);
  if (!(control instanceof HTMLElement)) return null;
  if (control instanceof HTMLButtonElement && control.disabled) return null;
  if (control instanceof HTMLInputElement && control.disabled) return null;
  if (control.getAttribute("aria-disabled") === "true") return null;
  if (control.hasAttribute("data-disabled")) return null;
  return control;
}

export function bindActionPress(root: Document | HTMLElement = document) {
  const down = (event: Event) => {
    const pointer = event as PointerEvent;
    if (typeof pointer.button === "number" && pointer.button !== 0) return;
    const control = pressable(event);
    if (!control) return;
    control.setAttribute("data-action-pressed", "true");
  };
  const up = () => {
    root
      .querySelectorAll("[data-action-pressed]")
      .forEach((node) => node.removeAttribute("data-action-pressed"));
  };
  root.addEventListener("pointerdown", down, true);
  root.addEventListener("pointerup", up, true);
  root.addEventListener("pointercancel", up, true);
  window.addEventListener("blur", up);
  return () => {
    root.removeEventListener("pointerdown", down, true);
    root.removeEventListener("pointerup", up, true);
    root.removeEventListener("pointercancel", up, true);
    window.removeEventListener("blur", up);
    up();
  };
}
