// One document-owned resume bus. Callers must not attach visibility/focus
// listeners that reload, remount, or blank confirmed content.

export type ForegroundResumeReason =
  "visible" | "focus" | "pageshow" | "online";

export type ForegroundResumeEvent = {
  reason: ForegroundResumeReason;
  persisted: boolean;
  visible: boolean;
};

export type ForegroundResumeListener = (event: ForegroundResumeEvent) => void;
export type ForegroundPauseListener = () => void;

const PREFIX = "unnc.fg.v1:";
const resumeListeners = new Set<ForegroundResumeListener>();
const pauseListeners = new Set<ForegroundPauseListener>();
let attached = false;
let resumeQueued: ForegroundResumeEvent | null = null;
let pauseQueued = false;

function storage(): Storage | null {
  try {
    return globalThis.sessionStorage;
  } catch {
    return null;
  }
}

function emitPause() {
  pauseQueued = false;
  for (const listener of pauseListeners) listener();
}

function emitResume(event: ForegroundResumeEvent) {
  resumeQueued = null;
  for (const listener of resumeListeners) listener(event);
}

function queueResume(event: ForegroundResumeEvent) {
  // A tab can become visible and regain focus in the same turn. Keep the
  // visibility transition so consumers can distinguish it from a focus-only
  // event while the page has stayed on screen.
  if (resumeQueued?.reason === "visible" && event.reason === "focus") return;
  const next =
    resumeQueued && resumeQueued.persisted
      ? { ...event, persisted: true }
      : event;
  if (resumeQueued) {
    resumeQueued = next;
    return;
  }
  resumeQueued = next;
  queueMicrotask(() => {
    if (resumeQueued) emitResume(resumeQueued);
  });
}

function queuePause() {
  resumeQueued = null;
  if (pauseQueued) return;
  pauseQueued = true;
  queueMicrotask(() => {
    if (pauseQueued) emitPause();
  });
}

function onVisibilityChange() {
  if (document.visibilityState === "hidden") queuePause();
  else
    queueResume({
      reason: "visible",
      persisted: false,
      visible: true,
    });
}

function onFocus() {
  if (document.visibilityState !== "visible") return;
  queueResume({
    reason: "focus",
    persisted: false,
    visible: true,
  });
}

function onPageShow(event: PageTransitionEvent) {
  queueResume({
    reason: "pageshow",
    persisted: event.persisted === true,
    visible: document.visibilityState !== "hidden",
  });
}

function onOnline() {
  queueResume({
    reason: "online",
    persisted: false,
    visible: document.visibilityState !== "hidden",
  });
}

function attach() {
  if (
    attached ||
    typeof window === "undefined" ||
    typeof document === "undefined"
  )
    return;
  attached = true;
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("focus", onFocus);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("online", onOnline);
}

function detachIfIdle() {
  if (
    !attached ||
    resumeListeners.size > 0 ||
    pauseListeners.size > 0 ||
    typeof window === "undefined"
  )
    return;
  attached = false;
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("focus", onFocus);
  window.removeEventListener("pageshow", onPageShow);
  window.removeEventListener("online", onOnline);
}

export function subscribeForegroundResume(
  listener: ForegroundResumeListener,
): () => void {
  attach();
  resumeListeners.add(listener);
  return () => {
    resumeListeners.delete(listener);
    detachIfIdle();
  };
}

export function subscribeForegroundPause(
  listener: ForegroundPauseListener,
): () => void {
  attach();
  pauseListeners.add(listener);
  return () => {
    pauseListeners.delete(listener);
    detachIfIdle();
  };
}

export function foregroundDraftKey(
  accountId: string,
  page: string,
  field: string,
) {
  return `${PREFIX}draft:${accountId}:${page}:${field}`;
}

export function foregroundScrollKey(accountId: string, href: string) {
  return `${PREFIX}scroll:${accountId}:${href}`;
}

export function readForegroundDraft<T>(
  accountId: string,
  page: string,
  field: string,
): T | null {
  if (!accountId || !page || !field) return null;
  const raw = storage()?.getItem(foregroundDraftKey(accountId, page, field));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeForegroundDraft(
  accountId: string,
  page: string,
  field: string,
  value: unknown,
): void {
  if (!accountId || !page || !field) return;
  const store = storage();
  if (!store) return;
  try {
    store.setItem(
      foregroundDraftKey(accountId, page, field),
      JSON.stringify(value),
    );
  } catch {
    /* Optional per-tab memory cannot block editing. */
  }
}

export function clearForegroundDraft(
  accountId: string,
  page: string,
  field: string,
): void {
  if (!accountId || !page || !field) return;
  try {
    storage()?.removeItem(foregroundDraftKey(accountId, page, field));
  } catch {
    /* Optional per-tab memory. */
  }
}

function storageKeys(store: Storage) {
  if (typeof store.key === "function" && typeof store.length === "number")
    return Array.from({ length: store.length }, (_, index) =>
      store.key(index),
    ).filter((key): key is string => Boolean(key));
  return Object.keys(store);
}

export function clearForegroundSessionMemory(accountId?: string): void {
  try {
    const store = storage();
    if (!store) return;
    const prefixes = accountId
      ? [`${PREFIX}draft:${accountId}:`, `${PREFIX}scroll:${accountId}:`]
      : [PREFIX];
    for (const key of storageKeys(store))
      if (prefixes.some((prefix) => key.startsWith(prefix)))
        store.removeItem(key);
  } catch {
    /* Optional per-tab memory cannot block sign-out. */
  }
}

export function rememberForegroundScroll(
  accountId: string,
  href: string,
  scrollY = typeof window === "undefined" ? 0 : window.scrollY,
): void {
  if (!accountId || !href) return;
  const store = storage();
  if (!store) return;
  try {
    store.setItem(
      foregroundScrollKey(accountId, href),
      JSON.stringify({ scrollY }),
    );
  } catch {
    /* Optional per-tab memory. */
  }
}

export function restoreForegroundScroll(
  accountId: string,
  href: string,
): number | null {
  if (!accountId || !href) return null;
  const raw = storage()?.getItem(foregroundScrollKey(accountId, href));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { scrollY?: unknown };
    return typeof parsed.scrollY === "number" && Number.isFinite(parsed.scrollY)
      ? parsed.scrollY
      : null;
  } catch {
    return null;
  }
}

export function workbenchAccountId() {
  if (typeof document === "undefined") return "";
  return document.documentElement.dataset.workbenchAccount ?? "";
}

export function retainedDraftStorage(
  key: string,
): { page: string; field: string } | null {
  if (key.startsWith("recall-draft:")) return { page: "practice", field: key };
  if (key.startsWith("understanding:draft:"))
    return { page: "understanding", field: key };
  return null;
}
