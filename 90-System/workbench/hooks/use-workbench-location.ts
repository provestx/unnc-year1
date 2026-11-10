"use client";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  clearWorkbenchNavigating,
  markWorkbenchNavigating,
} from "@/lib/action-feedback";
import {
  rememberForegroundScroll,
  restoreForegroundScroll,
  subscribeForegroundPause,
  workbenchAccountId,
} from "@/lib/foreground-resume";
import {
  locationDefaults,
  locationSearch,
  locationHref,
  readLocation,
  restoreLocation,
  moduleRootLocation,
} from "@/lib/workbench-state.mjs";
export type WorkbenchLocation = typeof locationDefaults;
export type NavigationTransition = {
  from: WorkbenchLocation;
  to: WorkbenchLocation;
  intent?: "module-root" | "review-start";
};
type HistorySource = {
  location: WorkbenchLocation;
  scrollY: number;
  index: number;
};
type TaskSource = HistorySource & { focusId: string };
export type LocationPresentation = (
  update: () => void,
  transition: NavigationTransition,
) => void;
export function useWorkbenchLocation(
  protectedInput: (transition?: NavigationTransition) => boolean,
  confirmNavigation?: (transition: NavigationTransition) => boolean,
  presentLocation?: LocationPresentation,
) {
  const [location, setLocation] = useState<WorkbenchLocation>(locationDefaults);
  const positions = useRef(new Map<string, number>());
  const entryPositions = useRef(new Map<number, number>());
  const presentedLocation = useRef(locationDefaults);
  const scrollRestorePending = useRef(false);
  const skipNavigatingClear = useRef(true);
  useLayoutEffect(() => {
    presentedLocation.current = location;
  }, [location]);
  useLayoutEffect(() => {
    if (skipNavigatingClear.current) {
      skipNavigatingClear.current = false;
      return;
    }
    let cancelled = false;
    const outer = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (!cancelled) clearWorkbenchNavigating();
      });
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(outer);
    };
  }, [location]);
  const current = useRef(locationDefaults),
    index = useRef(0),
    restoring = useRef<number | null>(null),
    restoreFrame = useRef(0),
    guard = useRef(protectedInput),
    confirmation = useRef(confirmNavigation),
    presentation = useRef(presentLocation);
  useEffect(() => {
    guard.current = protectedInput;
    confirmation.current = confirmNavigation;
    presentation.current = presentLocation;
  }, [protectedInput, confirmNavigation, presentLocation]);
  function commitLocation(next: WorkbenchLocation, immediate = false) {
    const transition = { from: current.current, to: next };
    current.current = next;
    const update = () => setLocation(next);
    if (immediate) flushSync(update);
    else if (presentation.current) presentation.current(update, transition);
    else update();
  }
  function mayNavigate(transition: NavigationTransition) {
    if (!guard.current(transition)) return true;
    return confirmation.current
      ? confirmation.current(transition)
      : window.confirm("当前有未保存的内容或正在处理的操作。继续离开吗？");
  }
  useEffect(() => {
    const initial = restoreLocation(
      window.location.search,
      window.location.pathname,
      window.history.state?.workbenchLocation,
    );
    current.current = initial;
    // Hydrate the browser URL after SSR; this is an external browser state source.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLocation(initial);
    const previousScrollRestoration = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    index.current = Number(window.history.state?.workbenchIndex) || 0;
    window.history.replaceState(
      {
        ...window.history.state,
        workbenchIndex: index.current,
        workbenchLocation: initial,
        workbenchScrollY:
          typeof window.history.state?.workbenchScrollY === "number" &&
          Number.isFinite(window.history.state.workbenchScrollY)
            ? window.history.state.workbenchScrollY
            : window.scrollY,
        workbenchScrollRestoreCancelled: false,
      },
      "",
      locationHref(initial),
    );
    function restoreCurrent(state = window.history.state) {
      window.history.replaceState(
        {
          ...state,
          workbenchIndex: index.current,
          workbenchLocation: current.current,
        },
        "",
        locationHref(current.current),
      );
    }
    // Coalesce repeated Back/Forward requests before choosing the correction
    // from the browser's actual cursor. Only the expected index ends recovery;
    // another traversal cannot consume a one-shot "undoing" flag.
    function scheduleRestore() {
      if (restoreFrame.current) return;
      restoreFrame.current = window.requestAnimationFrame(() => {
        restoreFrame.current = 0;
        const expected = restoring.current;
        if (expected === null) return;
        const landedIndex = Number(window.history.state?.workbenchIndex) || 0;
        const delta = expected - landedIndex;
        if (delta) window.history.go(delta);
        else {
          restoring.current = null;
          restoreCurrent();
        }
      });
    }
    function pop(event: PopStateEvent) {
      const nextIndex = Number(event.state?.workbenchIndex) || 0;
      if (restoring.current !== null) {
        if (nextIndex === restoring.current) {
          window.cancelAnimationFrame(restoreFrame.current);
          restoreFrame.current = 0;
          restoring.current = null;
          restoreCurrent(event.state);
        } else scheduleRestore();
        return;
      }
      const next = restoreLocation(
        window.location.search,
        window.location.pathname,
        event.state?.workbenchLocation,
      );
      if (
        locationHref(next) !== locationHref(current.current) &&
        !mayNavigate({ from: current.current, to: next })
      ) {
        if (index.current !== nextIndex) {
          restoring.current = index.current;
          scheduleRestore();
        } else restoreCurrent(event.state);
        return;
      }
      positions.current.set(locationHref(current.current), window.scrollY);
      entryPositions.current.set(index.current, window.scrollY);
      const savedScroll = entryPositions.current.get(nextIndex);
      window.history.replaceState(
        {
          ...event.state,
          ...(savedScroll !== undefined
            ? { workbenchScrollY: savedScroll }
            : {}),
          workbenchScrollRestoreCancelled: false,
        },
        "",
      );
      index.current = nextIndex;
      commitLocation(next);
    }
    function rememberScroll() {
      // Save the current entry too: a reload has no accepted internal
      // navigation/pop from which to capture its latest reading position.
      if (
        scrollRestorePending.current ||
        locationHref(presentedLocation.current) !==
          locationHref(current.current) ||
        locationHref(current.current) !==
          window.location.pathname + window.location.search
      )
        return;
      const scrollY = window.scrollY;
      positions.current.set(locationHref(current.current), scrollY);
      entryPositions.current.set(index.current, scrollY);
      window.history.replaceState(
        { ...window.history.state, workbenchScrollY: scrollY },
        "",
      );
    }
    function hide() {
      rememberScroll();
      const account = workbenchAccountId();
      if (account)
        rememberForegroundScroll(
          account,
          window.location.pathname + window.location.search,
        );
    }
    function unload(event: BeforeUnloadEvent) {
      hide();
      if (guard.current()) {
        event.preventDefault();
        event.returnValue = "";
      }
    }
    window.addEventListener("popstate", pop);
    window.addEventListener("beforeunload", unload);
    window.addEventListener("pagehide", hide);
    const stopPause = subscribeForegroundPause(hide);
    return () => {
      window.history.scrollRestoration = previousScrollRestoration;
      window.removeEventListener("popstate", pop);
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("pagehide", hide);
      stopPause();
      window.cancelAnimationFrame(restoreFrame.current);
      restoreFrame.current = 0;
      restoring.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    const remembered = window.history.state?.workbenchScrollY;
    const top =
      typeof remembered === "number" && Number.isFinite(remembered)
        ? remembered
        : restoreForegroundScroll(
            workbenchAccountId(),
            window.location.pathname + window.location.search,
          );
    if (typeof top !== "number" || !Number.isFinite(top)) return;
    scrollRestorePending.current = true;
    // Cached content usually restores in one frame; allow a delayed read to
    // restore its height too, until the user starts interacting.
    let frame = 0;
    const focusId = window.history.state?.workbenchTaskFocusId;
    const entryIndex = window.history.state?.workbenchIndex;
    const entryHref = locationHref(location);
    const waitForReport =
      location.view === "report" &&
      typeof focusId === "string" &&
      Boolean(focusId);
    let reportObserver: MutationObserver | undefined;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      scrollRestorePending.current = false;
      cancelAnimationFrame(frame);
      clearTimeout(settleTimer);
      observer.disconnect();
      reportObserver?.disconnect();
      clearTimeout(timeout);
    };
    const reportReady = () =>
      !waitForReport ||
      (Array.from(
        document.querySelectorAll<HTMLElement>("[data-task-open]"),
      ).some(
        (entry) =>
          entry.dataset.taskOpen === focusId &&
          entry.getClientRects().length > 0,
      ) &&
        !document.querySelector(
          '.grading-report-page [aria-label="复习安排"][aria-busy="true"]',
        ));
    const restore = () => {
      clearTimeout(settleTimer);
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        window.scrollTo({ top, behavior: "instant" });
        if (Math.abs(window.scrollY - top) < 2 && reportReady()) {
          if (!waitForReport) stop();
          else
            settleTimer = setTimeout(() => {
              if (Math.abs(window.scrollY - top) < 2 && reportReady()) stop();
              else restore();
            }, 150);
        }
      });
    };
    const observer = new ResizeObserver(restore);
    const timeout = setTimeout(stop, 5000);
    observer.observe(document.body);
    if (waitForReport) {
      reportObserver = new MutationObserver(restore);
      reportObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-busy"],
      });
    }
    const cancelForInteraction = () => {
      if (
        window.history.state?.workbenchIndex === entryIndex &&
        window.location.pathname + window.location.search === entryHref
      )
        window.history.replaceState(
          { ...window.history.state, workbenchScrollRestoreCancelled: true },
          "",
        );
      stop();
    };
    for (const name of ["wheel", "touchstart", "pointerdown", "keydown"])
      window.addEventListener(name, cancelForInteraction, {
        capture: true,
        once: true,
        passive: true,
      });
    restore();
    return () => {
      stop();
      for (const name of ["wheel", "touchstart", "pointerdown", "keydown"])
        window.removeEventListener(name, cancelForInteraction, true);
    };
  }, [location]);
  const navigate = useCallback(
    (
      patch: Partial<WorkbenchLocation>,
      replace = false,
      check = true,
      intent?: "module-root" | "review-start",
    ) => {
      if (restoring.current !== null) return false;
      const next = readLocation(
        locationSearch({
          ...current.current,
          ...(patch.view === "practice" &&
          current.current.view !== "practice" &&
          patch.mid === undefined
            ? { mid: current.current.pmid }
            : {}),
          ...patch,
          ...(patch.mode !== undefined &&
          patch.mode !== current.current.mode &&
          patch.psid === undefined
            ? { psid: "" }
            : {}),
        }),
      );
      if (
        locationSearch(next) === locationSearch(current.current) &&
        intent !== "module-root"
      )
        return true;
      if (
        check &&
        (locationHref(next) !== locationHref(current.current) ||
          intent === "module-root") &&
        !mayNavigate({
          from: current.current,
          to: next,
          ...(intent ? { intent } : {}),
        })
      )
        return false;
      const previous = current.current,
        scrollY = window.scrollY;
      positions.current.set(locationHref(previous), scrollY);
      entryPositions.current.set(index.current, scrollY);
      if (positions.current.size > 100)
        positions.current.delete(positions.current.keys().next().value!);
      const historySource: HistorySource | undefined =
        next.view === "history" && next.hroute
          ? previous.view === "history" && !previous.hroute
            ? { location: previous, scrollY, index: index.current }
            : previous.view === "history" && previous.hroute
              ? window.history.state?.workbenchHistorySource
              : undefined
          : undefined;
      const taskSource: TaskSource | undefined =
        next.view === "tasks" && next.troute
          ? previous.view === "tasks" && previous.troute
            ? window.history.state?.workbenchTaskSource
            : ["today", "tasks", "courses", "report"].includes(previous.view)
              ? {
                  location: previous,
                  scrollY,
                  index: index.current,
                  focusId: next.troute,
                }
              : undefined
          : undefined;
      const reportSource: HistorySource | undefined =
        next.view === "report"
          ? previous.view === "report"
            ? window.history.state?.workbenchReportSource
            : replace
              ? undefined
              : { location: previous, scrollY, index: index.current }
          : undefined;
      const followupSource: HistorySource | undefined =
        next.view === "practice" && next.mode === "drill"
          ? previous.view === "practice" && previous.mode === "drill"
            ? window.history.state?.workbenchFollowupSource
            : { location: previous, scrollY, index: index.current }
          : undefined;
      const priorReview = window.history.state?.workbenchReviewSource as
        (HistorySource & { sessionId: string }) | undefined;
      const reviewSource =
        intent === "review-start" &&
        next.view === "practice" &&
        next.psid &&
        ["today", "tasks", "monitor"].includes(previous.view)
          ? {
              location: previous,
              scrollY,
              index: index.current,
              sessionId: next.psid,
            }
          : priorReview &&
              ((next.view === "practice" &&
                next.psid === priorReview.sessionId) ||
                (next.view === "report" &&
                  next.rroute === priorReview.sessionId))
            ? priorReview
            : undefined;
      window.history.replaceState(
        {
          ...window.history.state,
          workbenchScrollY: scrollY,
          ...(taskSource && !(previous.view === "tasks" && previous.troute)
            ? { workbenchTaskFocusId: taskSource.focusId }
            : {}),
        },
        "",
        locationHref(previous),
      );
      replace ||= locationHref(next) === locationHref(previous);
      if (!replace) index.current++;
      const routeChanged =
        next.view !== previous.view ||
        next.hroute !== previous.hroute ||
        next.rroute !== previous.rroute ||
        next.troute !== previous.troute ||
        (next.view === "courses" &&
          (next.course !== previous.course || next.ctab !== previous.ctab)) ||
        (next.view === "practice" &&
          (next.mode !== previous.mode ||
            next.mid !== previous.mid ||
            next.psid !== previous.psid)) ||
        (next.view === "monitor" &&
          (next.course !== previous.course || next.mid !== previous.mid)) ||
        (next.view === "history" && next.hmode !== previous.hmode);
      const nextScroll =
        intent === "module-root"
          ? 0
          : routeChanged
            ? (positions.current.get(locationHref(next)) ?? 0)
            : scrollY;
      // An accepted new branch replaces Forward entries at these indexes.
      if (!replace) {
        for (const key of entryPositions.current.keys())
          if (key >= index.current) entryPositions.current.delete(key);
      }
      entryPositions.current.set(index.current, nextScroll);
      if (entryPositions.current.size > 100)
        entryPositions.current.delete(
          entryPositions.current.keys().next().value!,
        );
      if (routeChanged) markWorkbenchNavigating();
      window.history[replace ? "replaceState" : "pushState"](
        {
          ...window.history.state,
          workbenchIndex: index.current,
          workbenchLocation: next,
          workbenchHistorySource: historySource,
          workbenchTaskSource: taskSource,
          workbenchReportSource: reportSource,
          workbenchFollowupSource: followupSource,
          workbenchReviewSource: reviewSource,
          workbenchFollowupParentSession:
            next.view === "practice" && next.mode === "drill"
              ? next.pbsid ||
                (previous.view === "practice" && previous.mode === "drill"
                  ? previous.pbsid ||
                    window.history.state?.workbenchFollowupParentSession
                  : "")
              : "",
          workbenchFollowupParentAnswer:
            next.view === "practice" && next.mode === "drill"
              ? next.pbaid ||
                (previous.view === "practice" && previous.mode === "drill"
                  ? previous.pbaid ||
                    window.history.state?.workbenchFollowupParentAnswer
                  : "")
              : "",
          workbenchTaskFocusId: undefined,
          workbenchScrollY: nextScroll,
          workbenchScrollRestoreCancelled: false,
        },
        "",
        locationHref(next),
      );
      commitLocation(next, intent === "module-root");
      return true;
    },
    [],
  );
  const navigateRoot = useCallback(
    (view: string, mode = "recall") =>
      navigate(moduleRootLocation(view, mode), false, true, "module-root"),
    [navigate],
  );
  const backToHistory = useCallback(() => {
    if (restoring.current !== null) return false;
    const source = window.history.state?.workbenchHistorySource as
      HistorySource | undefined;
    window.history.replaceState(
      { ...window.history.state, workbenchScrollY: window.scrollY },
      "",
    );
    if (
      source?.location?.view === "history" &&
      !source.location.hroute &&
      Number.isSafeInteger(source.index) &&
      source.index >= 0 &&
      source.index < index.current
    ) {
      window.history.go(source.index - index.current);
      return true;
    }
    return navigate({ ...locationDefaults, view: "history" });
  }, [navigate]);
  const backToTaskSource = useCallback(() => {
    if (restoring.current !== null) return false;
    const source = window.history.state?.workbenchTaskSource as
      TaskSource | undefined;
    window.history.replaceState(
      { ...window.history.state, workbenchScrollY: window.scrollY },
      "",
    );
    if (
      source?.location &&
      !(source.location.view === "tasks" && source.location.troute) &&
      ["today", "tasks", "courses", "report"].includes(source.location.view) &&
      Number.isSafeInteger(source.index) &&
      source.index >= 0 &&
      source.index < index.current
    ) {
      window.history.go(source.index - index.current);
      return true;
    }
    return navigate({ ...locationDefaults, view: "tasks" });
  }, [navigate]);
  const backFromReport = useCallback(() => {
    if (restoring.current !== null) return false;
    const source = window.history.state?.workbenchReportSource as
      HistorySource | undefined;
    if (
      source?.location?.view &&
      source.location.view !== "report" &&
      Number.isSafeInteger(source.index) &&
      source.index >= 0 &&
      source.index < index.current
    ) {
      window.history.go(source.index - index.current);
      return true;
    }
    return navigate({ ...locationDefaults, view: "history" });
  }, [navigate]);
  const backFromFollowup = useCallback(() => {
    if (restoring.current !== null) return false;
    const source = window.history.state?.workbenchFollowupSource as
      HistorySource | undefined;
    if (
      source?.location?.view &&
      Number.isSafeInteger(source.index) &&
      source.index >= 0 &&
      source.index < index.current
    ) {
      window.history.go(source.index - index.current);
      return true;
    }
    const basis =
      current.current.pbsid ||
      window.history.state?.workbenchFollowupParentSession;
    return basis
      ? navigate(
          {
            ...locationDefaults,
            view: "report",
            rroute: basis,
            raid:
              current.current.pbaid ||
              window.history.state?.workbenchFollowupParentAnswer ||
              "",
          },
          true,
        )
      : navigate(
          { ...locationDefaults, view: "practice", mode: "recall" },
          true,
        );
  }, [navigate]);
  const backToReviewSource = useCallback(() => {
    const source = window.history.state?.workbenchReviewSource as
      (HistorySource & { sessionId: string }) | undefined;
    if (
      restoring.current !== null ||
      !source ||
      current.current.view !== "report" ||
      current.current.rroute !== source.sessionId ||
      !["today", "tasks", "monitor"].includes(source.location?.view) ||
      !Number.isSafeInteger(source.index) ||
      source.index < 0 ||
      source.index >= index.current
    )
      return false;
    window.history.go(source.index - index.current);
    return true;
  }, []);
  return {
    location,
    navigate,
    navigateRoot,
    backToHistory,
    backToTaskSource,
    backFromReport,
    backFromFollowup,
    backToReviewSource,
  };
}
