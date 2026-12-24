"use client";
import { StudioPage } from "@/components/ui/studio";

import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { ViewReadCacheProvider } from "@/hooks/use-retained-state";
import { useUnderstandingDrafts } from "@/hooks/use-understanding-drafts";
import type {
  LocationPresentation,
  NavigationTransition,
  WorkbenchLocation,
} from "@/hooks/use-workbench-location";

function pageKey(location: WorkbenchLocation) {
  return `${location.view}:${location.view === "practice" ? location.mode : ""}:${location.troute}:${location.hroute}`;
}
function concealed() {
  return [
    "data-workbench-revalidating",
    "data-workbench-session-hidden",
    "data-workbench-maintenance",
  ].some((attribute) => document.documentElement.hasAttribute(attribute));
}

// Presentation runs only after the existing navigation guard accepts the move.
// URL/history decisions remain synchronous. Never key or duplicate live editors.
export function useWorkbenchPageTransition(): LocationPresentation {
  const active = useRef<ViewTransition | null>(null);
  const fallback = useRef<Animation | null>(null);
  const revision = useRef(0);
  const stop = useCallback(() => {
    active.current?.skipTransition();
    fallback.current?.cancel();
  }, []);
  const dispose = useCallback(() => {
    revision.current++;
    stop();
  }, [stop]);
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const observer = new MutationObserver(() => {
      if (concealed()) stop();
    });
    observer.observe(document.documentElement, { attributes: true });
    reduced.addEventListener("change", stop);
    window.addEventListener("blur", stop);
    return () => {
      dispose();
      observer.disconnect();
      reduced.removeEventListener("change", stop);
      window.removeEventListener("blur", stop);
    };
  }, [stop, dispose]);
  return useCallback(
    (update: () => void, transition: NavigationTransition) => {
      // A burst of accepted changes should never repeatedly dim or snapshot
      // a partially rendered destination. Commit its last location directly.
      const interrupted = Boolean(
        active.current || fallback.current?.playState === "running",
      );
      const request = ++revision.current;
      stop();
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
      if (
        interrupted ||
        pageKey(transition.from) === pageKey(transition.to) ||
        reduced.matches ||
        concealed() ||
        document.visibilityState === "hidden"
      ) {
        update();
        return;
      }
      if (document.startViewTransition) {
        try {
          const animation = document.startViewTransition(() => {
            // A quick later navigation/filter wins over an older callback.
            if (request === revision.current) update();
          });
          active.current = animation;
          // Skipped captures can reject ready; state still commits as normal.
          void animation.ready.catch(() => {});
          const clear = () => {
            if (active.current === animation) active.current = null;
          };
          void animation.finished.then(clear, clear);
          return;
        } catch {
          // An unavailable capture must never block an accepted navigation.
        }
      }
      update();
      fallback.current =
        document
          .querySelector(".workbench-page")
          ?.animate([{ opacity: 0.94 }, { opacity: 1 }], {
            duration: 120,
            easing: "ease-out",
          }) ?? null;
    },
    [stop],
  );
}

export function WorkbenchPageTransition({
  location,
  children,
  cacheScope = "unavailable",
  cacheAccountId,
  cacheSessionToken,
  onUnderstandingMemoryProtection,
}: {
  cacheScope?: string;
  cacheAccountId?: string;
  cacheSessionToken?: string;
  onUnderstandingMemoryProtection?: (
    scope: string,
    contents: Array<{ id: string; content: string }>,
  ) => void;
  location: WorkbenchLocation;
  children: ReactNode;
}) {
  return (
    <StudioPage
      variant={
        location.view === "practice"
          ? "reading"
          : location.view === "today" || location.view === "courses"
            ? "wide"
            : "default"
      }
      dockSafe={false}
      className={
        "workbench-page" +
        (location.view === "courses"
          ? " course-page learning-page"
          : location.view === "practice"
            ? " practice-page learning-page"
            : location.view === "processing"
              ? " processing-page learning-page"
              : "")
      }
      data-page={pageKey(location)}
    >
      <ViewReadCacheProvider
        scope={cacheScope}
        accountId={cacheAccountId}
        sessionToken={cacheSessionToken}
        navigationKey={pageKey(location)}
      >
        {cacheAccountId && onUnderstandingMemoryProtection && (
          <UnderstandingMemoryGuard
            accountId={cacheAccountId}
            scope={cacheScope}
            report={onUnderstandingMemoryProtection}
          />
        )}
        {children}
      </ViewReadCacheProvider>
    </StudioPage>
  );
}

function UnderstandingMemoryGuard({
  accountId,
  scope,
  report,
}: {
  accountId: string;
  scope: string;
  report: (
    scope: string,
    contents: Array<{ id: string; content: string }>,
  ) => void;
}) {
  const drafts = useUnderstandingDrafts(accountId);
  useEffect(() => {
    const changed = () => report(scope, drafts.dirtyEntries());
    drafts.listeners.add(changed);
    changed();
    return () => {
      drafts.listeners.delete(changed);
      report(scope, []);
    };
  }, [drafts, report, scope]);
  return null;
}
