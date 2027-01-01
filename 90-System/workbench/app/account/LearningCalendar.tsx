"use client";

import {
  useCallback,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { z } from "zod";
import type { TodayProgressState } from "./TodayProgress";
import { createScopedMemoryReadCache } from "@/lib/scoped-memory-read-cache";
import { useRetainedOperation } from "@/hooks/use-retained-state";
import { useTaskDeadlineMutation } from "@/hooks/use-task-deadline-mutation";
import { useStartReview } from "@/app/learning/useStartReview";
import { useArrangeReview } from "@/app/learning/useArrangeReview";
import { beginPending } from "@/hooks/use-action-pending";
import { reviewActionKey } from "@/lib/action-feedback";
import {
  CALENDAR_RESPONSE_MAX_BYTES,
  activityCountersSchema,
  activitySourceSchema,
  calendarProvenanceSchema,
  calendarTaskSource,
  type CalendarProvenance,
  projectCalendarActivity,
} from "@/lib/learning/calendar-provenance";
import { ReviewLoadSettings } from "./ReviewLoadSettings";
import type { Task } from "@/lib/workbench-types";
import { taskDuePresentation } from "../../lib/task-due-time.mjs";
import { taskRouteId } from "@/lib/workbench-state.mjs";
import { boundedLearningJson } from "@/lib/learning/response-capacity";
import { privateWriteCoordinator } from "@/lib/private-write-coordinator";
import {
  TodayCalendar,
  type CalendarData,
  type ReviewItem,
  type CalendarView,
} from "./TodayCalendar";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const responseSchema = z.object({
  contractVersion: z.literal("unnc-stage2-v1"),
  calendar: z.object({
    from: day,
    to: day,
    coverage: z.enum(["complete", "partial"]),
    activity: z.record(
      day,
      activityCountersSchema.extend({
        sources: z.array(activitySourceSchema).max(10000).optional(),
      }),
    ),
    provenance: calendarProvenanceSchema.optional(),
  }),
});

const reviewResponseSchema = z.object({
  contractVersion: z.literal("unnc-stage2-v1"),
  reviewPlan: z.object({
    from: day,
    to: day,
    coverage: z.enum(["complete", "partial"]),
    reviews: z
      .array(
        z.object({
          id: z.string().min(1).max(600),
          title: z.string().min(1).max(4000),
          reason: z.string().min(1).max(300),
          date: day,
          originalDate: day,
          deferred: z.boolean(),
          deferReason: z.enum(["overdue", "capacity"]).nullable(),
          scheduled: z.boolean().optional(),
          attemptOpen: z.boolean().optional(),
          scheduledDate: day.optional(),
          taskId: z.string().optional(),
          legacyStatus: z
            .enum(["verified", "previous", "uncertain"])
            .optional(),
          legacyTaskId: z.string().optional(),
          materialVersionId: z.string().uuid(),
          sessionId: z.string().uuid(),
          answerId: z.string().uuid(),
        }),
      )
      .max(10000),
  }),
});

const provenanceResponseSchema = z.object({
  contractVersion: z.literal("unnc-stage2-v1"),
  provenance: calendarProvenanceSchema,
});

const taskDeadlinesSchema = z.object({
  taskDeadlines: z.object({
    coverage: z.enum(["complete", "partial"]),
    basis: z.record(z.string(), z.enum(["source", "proposed", "unknown"])),
    due: z.record(z.string(), z.string().nullable()),
  }),
});

type Range = { from: string; to: string };
type ConditionalValue<T> = { value: T; etag: string | null };
const calendarWriteBlocked = (scope: string) =>
  ["tasks:", "materials:", "learning:", "courses:"].some((prefix) =>
    privateWriteCoordinator.blocks(scope, prefix),
  );
export function LearningCalendar(
  props: Parameters<typeof OwnedLearningCalendar>[0],
) {
  return (
    <OwnedLearningCalendar
      key={JSON.stringify([props.accountId, props.csrfToken])}
      {...props}
    />
  );
}
function OwnedLearningCalendar({
  active = true,
  progress,
  tasksConfirmed,
  today,
  tasks,
  accountId,
  csrfToken,
  onTask,
  onOpen,
  onReviewStart,
  onTasksChanged,
  initialView,
  onViewChange,
  onPractice,
  onTasks,
  onCreateTask,
  taskActions,
  reviewTarget,
  onCheckingChange,
}: {
  active?: boolean;
  progress?: TodayProgressState;
  tasksConfirmed?: boolean;
  today: string;
  tasks: Task[];
  accountId: string;
  onTask: (task: Task) => void;
  csrfToken: string;
  onOpen: (sessionId: string) => void;
  onReviewStart?: (sessionId: string, answerId: string) => void;
  onTasksChanged: () => void;
  initialView?: CalendarView;
  onViewChange?: (view: CalendarView) => void;
  onPractice?: () => void;
  onTasks?: () => void;
  onCreateTask?: (date: string) => void;
  taskActions?: (task: Task) => ReactNode;
  reviewTarget?: { date: string; sessionId: string; answerId: string };
  onCheckingChange?: (checking: boolean) => void;
}) {
  const preservingReviewRefresh = useRef(false);
  const [quietReviewRefresh, setQuietReviewRefresh] = useState(false);
  const {
    startReview,
    busy,
    pendingKey: reviewPendingKey,
    error: startError,
  } = useStartReview({ accountId, csrfToken, onOpen });
  const [launchKey, setLaunchKey] = useState<string | null>(null);
  if (!active && launchKey !== null) setLaunchKey(null);
  const {
    arrange,
    retry: retryArrangement,
    retryOriginal,
    verification,
    activity,
    pending: pendingArrangement,
    busy: scheduleBusy,
    pendingItemId: schedulePendingId,
    error: scheduleError,
  } = useArrangeReview({
    accountId,
    csrfToken,
    onSaved: () => {
      preservingReviewRefresh.current = true;
      setQuietReviewRefresh(true);
      try {
        onTasksChanged();
      } finally {
        preservingReviewRefresh.current = false;
      }
      setRevision((value) => value + 1);
    },
  });
  const retainedMonthReads = useRetainedOperation(
    "today:calendar-cache",
    () => createScopedMemoryReadCache(),
    (cache) => cache.clear(),
  );
  const monthReads = useRef(retainedMonthReads);
  const actionProvenance = useRef<CalendarProvenance | null>(null);
  const saveTaskDeadline = useTaskDeadlineMutation(
    accountId,
    csrfToken,
    onTasksChanged,
  );
  const [, refreshPendingReviews] = useState(0);
  const [pendingReviewNotice, setPendingReviewNotice] = useState("");
  const isTaskAvailable = (task: Task) =>
    calendarTaskSource(task, actionProvenance.current ?? undefined).visible;
  const handleTaskSchedule = async (
    task: Task,
    due: string | null,
    cancel = false,
  ) => {
    if (!isTaskAvailable(task))
      throw Error("任务来源正在核对或已不可用，请刷新后再安排。");
    try {
      return await saveTaskDeadline(
        task,
        due,
        Boolean(task.reviewLink),
        cancel,
      );
    } finally {
      refreshPendingReviews((revision) => revision + 1);
    }
  };
  const confirmPendingReview = async (taskId: string) => {
    try {
      await saveTaskDeadline.retryReview(taskId);
      setPendingReviewNotice("已确认原排期，任务当前状态以最新记录为准。");
    } catch (error) {
      setPendingReviewNotice(
        error instanceof Error ? error.message : "暂未确认，请重试。",
      );
      throw error;
    } finally {
      refreshPendingReviews((revision) => revision + 1);
    }
  };
  const [range, setRange] = useState<Range | null>(null);
  const rangeRef = useRef<Range | null>(null);
  const [revision, setRevision] = useState(0);
  const writeScope = JSON.stringify([accountId, csrfToken]);
  const [writeBlocked, setWriteBlocked] = useState(() =>
    calendarWriteBlocked(writeScope),
  );
  const writeBlockedRef = useRef(writeBlocked);
  const readController = useRef<AbortController | null>(null);
  const [result, setResult] = useState<{
    range: Range;
    value: CalendarData;
  } | null>(null);
  const calendarVisible = useRef(active);
  useLayoutEffect(() => {
    calendarVisible.current = active;
  }, [active]);
  const lastToday = useRef(today);
  useEffect(() => {
    if (lastToday.current === today) return;
    monthReads.current.clear();
    actionProvenance.current = null;
    readController.current?.abort();
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      lastToday.current = today;
      setResult(null);
      setRevision((value) => value + 1);
    });
    return () => {
      active = false;
    };
  }, [today]);
  const [error, setError] = useState(false);
  const [sourceError, setSourceError] = useState(false);
  const [verified, setVerified] = useState({ calendar: false, reviews: false });
  useEffect(() => {
    if ((!verified.calendar || !verified.reviews) && !error) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (active) setQuietReviewRefresh(false);
    });
    return () => {
      active = false;
    };
  }, [verified.calendar, verified.reviews, error]);
  const [deadlineSnapshot, setDeadlineSnapshot] = useState<
    z.infer<typeof taskDeadlinesSchema>["taskDeadlines"] | null
  >(null);
  const deadlineBasis = useMemo(
    () =>
      Object.fromEntries(
        tasks.flatMap((task) => {
          const id = taskRouteId(task);
          return id && deadlineSnapshot?.due[id] === task.due
            ? [[id, deadlineSnapshot.basis[id] ?? "unknown"]]
            : [];
        }),
      ) as Record<string, "source" | "proposed" | "unknown">,
    [tasks, deadlineSnapshot],
  );
  const onRangeChange = useCallback(
    (from: string, to: string) => {
      if (rangeRef.current?.from === from && rangeRef.current.to === to) return;
      setQuietReviewRefresh(false);
      rangeRef.current = { from, to };
      actionProvenance.current = null;
      setVerified({ calendar: false, reviews: false });
      const cached = monthReads.current.peek<
        ConditionalValue<z.infer<typeof responseSchema>>
      >(`calendar:${from}:${to}`)?.value.calendar;
      const reviews = monthReads.current.peek<
        ConditionalValue<z.infer<typeof reviewResponseSchema>>
      >(`review-plan:${from}:${to}`)?.value.reviewPlan;
      const source =
        monthReads.current.peek<
          ConditionalValue<z.infer<typeof provenanceResponseSchema>>
        >("calendar-provenance")?.value.provenance ?? cached?.provenance;
      if (cached || reviews || source) {
        setResult({
          range: { from, to },
          value: {
            activity: cached?.activity ?? {},
            provenance: source,
            coverage: cached?.coverage ?? "loading",
            reviews: reviews?.reviews ?? [],
            reviewCoverage: reviews?.coverage ?? "loading",
          },
        });
      }
      setRange({ from, to });
    },
    [setRange],
  );
  useEffect(() => {
    // Today stays mounted across routes. Keep its cache but do not start
    // background reads after a write on a different screen.
    if (!active || !range || writeBlocked || calendarWriteBlocked(writeScope))
      return;
    const controller = new AbortController();
    const reads = monthReads.current;
    let sourceReceived = false;
    let calendarSource: CalendarProvenance | undefined;
    let fallbackSource: CalendarProvenance | undefined;
    let reconciling = false;
    readController.current = controller;
    void Promise.resolve().then(() => {
      if (controller.signal.aborted) return;
      setError(false);
      setSourceError(false);
      setVerified({ calendar: false, reviews: false });
      actionProvenance.current = null;
      setResult((previous) =>
        previous?.range.from === range.from && previous.range.to === range.to
          ? { ...previous, range }
          : {
              range,
              value: {
                activity: {},
                coverage: "loading",
                reviews: [],
                reviewCoverage: "loading",
              },
            },
      );
    });
    const params = new URLSearchParams({ from: range.from, to: range.to });
    const rejectAccess = (response: Response, signal: AbortSignal) => {
      if (
        !response.ok &&
        [401, 403].includes(response.status) &&
        !signal.aborted
      ) {
        monthReads.current.clear();
        actionProvenance.current = null;
        setResult(null);
        setDeadlineSnapshot(null);
        setError(true);
        controller.abort();
        window.dispatchEvent(
          new Event(
            response.status === 401
              ? "workbench-auth-expired"
              : "workbench-private-read-mismatch",
          ),
        );
      }
    };
    const conditionalRead = async <T,>(
      key: string,
      path: string,
      parse: (value: unknown) => T,
      signal: AbortSignal,
    ): Promise<ConditionalValue<T>> => {
      const cached = monthReads.current.peek<ConditionalValue<T>>(key);
      const response = await fetch(path, {
        credentials: "same-origin",
        cache: "no-store",
        headers: cached?.etag ? { "If-None-Match": cached.etag } : undefined,
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      });
      rejectAccess(response, signal);
      if (response.status === 304 && cached?.etag) return cached;
      if (!response.ok) throw Error();
      const value = parse(
        await boundedLearningJson(
          response,
          path.includes("/calendar?") ? CALENDAR_RESPONSE_MAX_BYTES : undefined,
        ),
      );
      return { value, etag: response.headers.get("ETag") };
    };
    const read = <T,>(path: string, parse: (value: unknown) => T) => {
      const key = `${path}:${range.from}:${range.to}`;
      return monthReads.current
        .load(
          key,
          (signal) =>
            conditionalRead(
              key,
              `/api/local/v2/learning/${path}?${params}`,
              parse,
              signal,
            ),
          // Calendar provenance can authorize task actions. A retained value
          // may provide its ETag, but must be revalidated before reuse.
          path === "calendar" ? 0 : 15_000,
        )
        .then((result) => result.value);
    };
    // WebKit can reject a cancelled calendar fetch before pagehide. Do not
    // turn that rejection into a new provenance fetch during navigation.
    let departure: BeforeUnloadEvent | undefined;
    const leaving = (event: BeforeUnloadEvent) => {
      departure = event;
    };
    const resumed = () => {
      if (!departure) return;
      departure = undefined;
      setRevision((current) => current + 1);
    };
    window.addEventListener("beforeunload", leaving);
    window.addEventListener("pageshow", resumed);
    let sourceReadStarted = false;
    function reconcileSources() {
      if (
        reconciling ||
        !calendarSource ||
        !fallbackSource ||
        JSON.stringify(calendarSource) === JSON.stringify(fallbackSource)
      )
        return;
      // Neither endpoint supplies an ordered revision. A read begun after both
      // responses is the only safe tie-breaker for overlapping snapshots.
      reconciling = true;
      actionProvenance.current = null;
      setResult((current) =>
        current?.range === range
          ? { ...current, value: { ...current.value, provenance: undefined } }
          : current,
      );
      startProvenance(true);
    }
    function startProvenance(reconcile = false) {
      if (
        (departure && !departure.defaultPrevented) ||
        (sourceReadStarted && !reconcile) ||
        controller.signal.aborted ||
        calendarWriteBlocked(writeScope)
      )
        return;
      sourceReadStarted = true;
      void monthReads.current
        .load(
          "calendar-provenance",
          (signal) =>
            conditionalRead(
              "calendar-provenance",
              "/api/local/v2/learning/calendar-provenance",
              (data) => {
                const value = provenanceResponseSchema.parse(data);
                if (value.provenance.ownerId !== accountId) {
                  monthReads.current.clear();
                  actionProvenance.current = null;
                  setResult(null);
                  setDeadlineSnapshot(null);
                  controller.abort();
                  setError(true);
                  window.dispatchEvent(
                    new Event("workbench-private-read-mismatch"),
                  );
                  throw Error();
                }
                return value;
              },
              signal,
            ),
          0,
        )
        .then(({ value }) => {
          if (controller.signal.aborted || calendarWriteBlocked(writeScope))
            return;
          sourceReceived = true;
          setSourceError(false);
          if (!reconcile) fallbackSource = value.provenance;
          actionProvenance.current = value.provenance;
          setResult((current) =>
            current?.range === range
              ? {
                  ...current,
                  value: { ...current.value, provenance: value.provenance },
                }
              : current,
          );
          if (!reconcile) reconcileSources();
        })
        .catch(() => {
          // A failed fallback cannot invent source visibility. The calendar
          // response can still supply its own authorized provenance.
          if (!controller.signal.aborted) setSourceError(true);
        });
    }
    // Calendar already contains an independently authorized source projection.
    // Keep a bounded independent fallback so a slow activity read cannot hold
    // up task visibility, and a failed calendar cannot suppress the source read.
    const sourceTimer = setTimeout(startProvenance, 150);
    void read("calendar", (data) => {
      const value = responseSchema.parse(data);
      if (
        value.calendar.provenance &&
        value.calendar.provenance.ownerId !== accountId
      ) {
        monthReads.current.clear();
        actionProvenance.current = null;
        setResult(null);
        setDeadlineSnapshot(null);
        controller.abort();
        setError(true);
        window.dispatchEvent(new Event("workbench-private-read-mismatch"));
        throw Error();
      }
      if (value.calendar.from !== range.from || value.calendar.to !== range.to)
        throw Error();
      return value;
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        const value = data.calendar;
        if (!controller.signal.aborted && !calendarWriteBlocked(writeScope)) {
          if (value.provenance) {
            clearTimeout(sourceTimer);
            setSourceError(false);
            calendarSource = value.provenance;
          } else startProvenance();
          if (!sourceReceived && value.provenance)
            actionProvenance.current = value.provenance;
          setVerified((current) => ({ ...current, calendar: true }));
          setResult((current) =>
            current?.range === range
              ? {
                  ...current,
                  value: {
                    ...current.value,
                    activity: value.activity,
                    provenance: sourceReceived
                      ? current.value.provenance
                      : (value.provenance ?? current.value.provenance),
                    coverage: value.coverage,
                  },
                }
              : current,
          );
          reconcileSources();
        }
      })
      .catch(() => {
        if (!controller.signal.aborted && !calendarWriteBlocked(writeScope)) {
          clearTimeout(sourceTimer);
          startProvenance();
          setError(true);
          setResult((current) =>
            current?.range === range
              ? {
                  ...current,
                  value: { ...current.value, coverage: "unavailable" },
                }
              : current,
          );
        }
      });
    void read("review-plan", (data) => {
      const value = reviewResponseSchema.parse(data);
      if (
        value.reviewPlan.from !== range.from ||
        value.reviewPlan.to !== range.to
      )
        throw Error();
      return value;
    })
      .then((data) => {
        const value = data.reviewPlan;
        if (!controller.signal.aborted && !calendarWriteBlocked(writeScope)) {
          setVerified((current) => ({ ...current, reviews: true }));
          setResult((current) =>
            current?.range === range
              ? {
                  ...current,
                  value: {
                    ...current.value,
                    reviews: value.reviews,
                    reviewCoverage: value.coverage,
                  },
                }
              : current,
          );
        }
      })
      .catch(() => {
        if (!controller.signal.aborted && !calendarWriteBlocked(writeScope)) {
          setError(true);
          setResult((current) =>
            current?.range === range
              ? {
                  ...current,
                  value: { ...current.value, reviewCoverage: "unavailable" },
                }
              : current,
          );
        }
      });
    void monthReads.current
      .load(
        "task-deadlines",
        (signal) =>
          conditionalRead(
            "task-deadlines",
            "/api/local/v2/learning/task-deadlines",
            (data) => taskDeadlinesSchema.parse(data).taskDeadlines,
            signal,
          ),
        15_000,
      )
      .then((result) => result.value)
      .then((snapshot) => {
        if (!controller.signal.aborted && !calendarWriteBlocked(writeScope))
          setDeadlineSnapshot(snapshot);
      })
      .catch(() => {
        if (!controller.signal.aborted && !calendarWriteBlocked(writeScope))
          setDeadlineSnapshot(null);
      });
    return () => {
      window.removeEventListener("beforeunload", leaving);
      window.removeEventListener("pageshow", resumed);
      clearTimeout(sourceTimer);
      controller.abort();
      // Do not let a later range or data generation join an earlier read.
      // Confirmed values remain available only as conditional-read candidates.
      reads.abort();
      if (readController.current === controller) readController.current = null;
    };
  }, [active, range, revision, writeBlocked, writeScope, accountId]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(timer);
      if (calendarWriteBlocked(writeScope)) {
        writeBlockedRef.current = true;
        setWriteBlocked(true);
        return;
      }
      if (writeBlockedRef.current) {
        writeBlockedRef.current = false;
        setWriteBlocked(false);
        // Also advance when a very fast write was batched into one render.
        setRevision((value) => value + 1);
        return;
      }
      timer = setTimeout(() => setRevision((value) => value + 1), 500);
    };
    const onWriteStart = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          accountId?: string;
          prefixes?: string[];
          writePath?: string;
        }>
      ).detail;
      if (detail?.accountId !== accountId) return;
      if (
        detail.prefixes?.length &&
        !detail.prefixes.some((prefix) =>
          ["tasks:", "learning:", "materials:", "courses:"].some((scope) =>
            prefix.startsWith(scope),
          ),
        )
      )
        return;
      const reviewArrangement =
        detail.writePath === "/api/local/v2/learning/arrange-review";
      setQuietReviewRefresh(reviewArrangement);
      clearTimeout(timer);
      actionProvenance.current = null;
      setVerified({ calendar: false, reviews: false });
      monthReads.current.clear();
      readController.current?.abort();
      if (detail.writePath !== "/api/local/v2/tasks/save" && !reviewArrangement)
        setResult(null);
      setDeadlineSnapshot(null);
      if (calendarWriteBlocked(writeScope)) {
        writeBlockedRef.current = true;
        setWriteBlocked(true);
      }
    };
    const onWrite = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          accountId?: string;
          prefixes?: string[];
          writePath?: string;
        }>
      ).detail;
      if (detail?.accountId && detail.accountId !== accountId) return;
      if (
        detail?.prefixes?.length &&
        !detail.prefixes.some((prefix) =>
          ["tasks:", "learning:", "courses:", "materials:"].some((scope) =>
            prefix.startsWith(scope),
          ),
        )
      )
        return;
      const reviewArrangement =
        detail?.writePath === "/api/local/v2/learning/arrange-review" ||
        preservingReviewRefresh.current;
      if (!reviewArrangement) setQuietReviewRefresh(false);
      actionProvenance.current = null;
      setVerified({ calendar: false, reviews: false });
      monthReads.current.clear();
      readController.current?.abort();
      if (
        detail?.writePath !== "/api/local/v2/tasks/save" &&
        !reviewArrangement
      )
        setResult(null);
      setDeadlineSnapshot(null);
      update();
    };
    const removed = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.accountId !== accountId) return;
      if (actionProvenance.current)
        actionProvenance.current = {
          ...actionProvenance.current,
          materials: actionProvenance.current.materials.filter(
            (m) => m.materialVersionId !== detail.resourceId,
          ),
          activeSessionIds: actionProvenance.current.activeSessionIds.filter(
            (id) => id !== detail.resourceId,
          ),
        };
      monthReads.current.clear();
      readController.current?.abort();
      setResult(null);
      setDeadlineSnapshot(null);
      update();
    };
    const cleared = () => {
      monthReads.current.clear();
      actionProvenance.current = null;
      readController.current?.abort();
      setResult(null);
      setDeadlineSnapshot(null);
      update();
    };
    window.addEventListener("workbench-device-cache-cleared", cleared);
    window.addEventListener("workbench-result-removed", removed);
    window.addEventListener("workbench-private-write", onWrite);
    window.addEventListener("workbench-private-write-start", onWriteStart);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("workbench-device-cache-cleared", cleared);
      window.removeEventListener("workbench-result-removed", removed);
      window.removeEventListener("workbench-private-write", onWrite);
      window.removeEventListener("workbench-private-write-start", onWriteStart);
    };
  }, [accountId, writeScope]);
  useEffect(() => {
    if (
      !result ||
      !Object.values(result.value.activity).some((day) => day.pending)
    )
      return;
    const timer = setInterval(() => {
      if (calendarVisible.current && document.visibilityState === "visible")
        setRevision((value) => value + 1);
    }, 30000);
    return () => clearInterval(timer);
  }, [result]);
  const loaded =
    range && result?.range.from === range.from && result.range.to === range.to
      ? result.value
      : null;
  const provenance = loaded?.provenance;
  const current = useMemo(
    () =>
      loaded
        ? {
            ...loaded,
            range: range!,
            reviewVerified: verified.reviews,
            sourceUnavailable:
              sourceError && !provenance && loaded.coverage !== "loading",
            coverage:
              sourceError && !provenance && loaded.coverage !== "loading"
                ? ("unavailable" as const)
                : loaded.coverage,
            activity: provenance
              ? projectCalendarActivity(loaded.activity, provenance)
              : {},
            // A freshly verified review-plan response independently checks
            // active sessions and source availability on the server. Cached
            // plans still need the calendar provenance before being shown.
            reviews: verified.reviews
              ? loaded.reviews
              : provenance
                ? loaded.reviews.filter(
                    (r) =>
                      provenance.activeSessionIds.includes(r.sessionId) &&
                      provenance.materials.some(
                        (m) => m.materialVersionId === r.materialVersionId,
                      ),
                  )
                : [],
            reviewCoverage: verified.reviews
              ? loaded.reviewCoverage
              : provenance
                ? loaded.reviewCoverage
                : loaded.coverage === "unavailable"
                  ? ("unavailable" as const)
                  : ("loading" as const),
          }
        : null,
    [loaded, provenance, range, verified.reviews, sourceError],
  );
  const checking = Boolean(
    loaded &&
    (!verified.calendar || !verified.reviews) &&
    !error &&
    !quietReviewRefresh,
  );
  useEffect(() => {
    onCheckingChange?.(checking);
    return () => onCheckingChange?.(false);
  }, [checking, onCheckingChange]);
  const openReview = (review: Pick<ReviewItem, "sessionId" | "answerId">) => {
    if (onReviewStart) {
      beginPending(() =>
        setLaunchKey(reviewActionKey(review.sessionId, review.answerId)),
      );
      onReviewStart(review.sessionId, review.answerId);
      return;
    }
    void startReview(review.sessionId, review.answerId);
  };
  return (
    <div className="learning-calendar-container">
      <TodayCalendar
        savedProgress={
          active && !error && !writeBlocked ? progress?.saved : undefined
        }
        onProgress={
          active &&
          tasksConfirmed &&
          verified.calendar &&
          !writeBlocked &&
          !error &&
          !sourceError
            ? progress?.save
            : undefined
        }
        taskActions={(task) => {
          const link = task.reviewLink;
          if (!link) return taskActions?.(task);
          if (task.completed || task.archived) return null;
          const shownDate = taskDuePresentation(task.due)?.date;
          const shortItem =
            link.shortReviewId &&
            current?.reviews.find(
              (r) =>
                r.taskId === taskRouteId(task) &&
                r.sessionId === link.sessionId &&
                r.answerId === link.answerId &&
                r.scheduled &&
                r.scheduledDate === shownDate,
            );
          if (
            link.shortReviewId &&
            verified.reviews &&
            !shortItem &&
            shownDate &&
            shownDate <= today
          ) {
            return (
              <button
                type="button"
                disabled={busy || writeBlocked}
                onClick={() => {
                  onTasksChanged();
                  setRevision((v) => v + 1);
                }}
              >
                刷新复测安排
              </button>
            );
          }
          const pending =
            (launchKey ?? reviewPendingKey) ===
            reviewActionKey(link.sessionId, link.answerId);
          return (
            <button
              type="button"
              disabled={
                busy ||
                writeBlocked ||
                !verified.reviews ||
                !!launchKey ||
                !isTaskAvailable(task)
              }
              className={link.shortReviewId ? "short-review-open" : undefined}
              onClick={() => openReview(link)}
              aria-busy={pending}
            >
              {pending
                ? "正在开启…"
                : link.shortReviewId
                  ? shortItem && shortItem.attemptOpen
                    ? "继续复测"
                    : "开始复测"
                  : "开始复习"}
            </button>
          );
        }}
        today={today}
        initialView={initialView}
        onViewChange={onViewChange}
        onPractice={onPractice}
        onTasks={onTasks}
        onCreateTask={onCreateTask}
        onSourceRetry={() => setRevision((value) => value + 1)}
        tasks={tasks}
        calendar={current}
        onTask={onTask}
        onReview={openReview}
        reviewTarget={reviewTarget}
        reviewBusy={
          busy || writeBlocked || !verified.reviews || Boolean(launchKey)
        }
        reviewPendingKey={launchKey ?? reviewPendingKey}
        deadlineBasis={deadlineBasis}
        onSchedule={(review, date) => arrange(review, date)}
        scheduleBusy={scheduleBusy || writeBlocked || !verified.reviews}
        schedulePendingId={schedulePendingId}
        arrangePending={Boolean(pendingArrangement)}
        onScheduleTask={handleTaskSchedule}
        pendingReviews={saveTaskDeadline.pendingReviews()}
        onConfirmPendingReview={confirmPendingReview}
        pendingReviewNotice={
          saveTaskDeadline.storageWarning() || pendingReviewNotice
        }
        isTaskAvailable={isTaskAvailable}
        settings={
          <ReviewLoadSettings
            accountId={accountId}
            csrfToken={csrfToken}
            onSaved={() => setRevision((value) => value + 1)}
          />
        }
        onRangeChange={onRangeChange}
      />
      {startError && <p role="alert">{startError}</p>}
      {pendingArrangement && (
        <section aria-label="待确认的复习安排">
          <p role="status">
            {activity
              ? activity === "saving"
                ? "正在保存复习安排"
                : "正在核对原复习安排"
              : "复习安排结果尚未确认"}
            （{pendingArrangement.payload.date}）。任务当前状态以最新记录为准。
          </p>
          {!activity && (
            <>
              <button
                type="button"
                disabled={scheduleBusy}
                onClick={() => void retryArrangement()}
              >
                核对原复习安排
              </button>
              {verification === "absent" && (
                <button
                  type="button"
                  disabled={scheduleBusy}
                  onClick={() => void retryOriginal()}
                >
                  按原日期重试
                </button>
              )}
            </>
          )}
          {onTasks && (
            <button type="button" onClick={onTasks}>
              查看任务中心
            </button>
          )}
        </section>
      )}
      {scheduleError && <p role="alert">{scheduleError}</p>}
      {error && (
        <p role="alert">
          学习日历记录读取失败。{" "}
          <button
            type="button"
            onClick={() => {
              monthReads.current.clear();
              setRevision((value) => value + 1);
            }}
          >
            重试
          </button>
        </p>
      )}
    </div>
  );
}
