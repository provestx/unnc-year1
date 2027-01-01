"use client";

import { ListPagination } from "../list-pagination";
import {
  UndatedTasksDock,
  type UndatedTasksDockProps,
} from "./UndatedTasksDock";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { reviewDateIssue } from "@/lib/learning/review-date";
import { ReviewTaskDialog } from "./ReviewTaskDialog";
import { taskDuePresentation } from "@/lib/task-due-time.mjs";
import { taskRouteId } from "@/lib/workbench-state.mjs";
import {
  calendarTaskSource,
  calendarSourceIndex,
  projectCalendarActivity,
  type CalendarProvenance,
  type CalendarActivityDay,
} from "@/lib/learning/calendar-provenance";
import type { Task } from "@/lib/workbench-types";
import { locationDefaults, locationHref } from "@/lib/workbench-state.mjs";
import { ContentLoading } from "../../components/content-loading";
import { ActionPendingLabel } from "@/components/action-control";
import { actionPendingProps, reviewActionKey } from "@/lib/action-feedback";
import "./today-calendar.css";
import { ReviewDeck } from "./ReviewDeck";
import { ProgressPreview, type TodayProgressState } from "./TodayProgress";
import { TodayAgenda, reviewKind } from "./TodayAgenda";

type DayActivity = CalendarActivityDay;
export type ReviewItem = {
  id: string;
  title: string;
  reason: string;
  date: string;
  originalDate: string;
  deferred: boolean;
  deferReason: "overdue" | "capacity" | null;
  scheduled?: boolean;
  attemptOpen?: boolean;
  scheduledDate?: string;
  taskId?: string;
  legacyStatus?: "verified" | "previous" | "uncertain";
  legacyTaskId?: string;
  materialVersionId: string;
  sessionId: string;
  answerId: string;
};
export type CalendarData = {
  range?: { from: string; to: string };
  provenance?: CalendarProvenance;
  activity: Record<string, DayActivity>;
  coverage: "complete" | "partial" | "unavailable" | "loading";
  reviews: ReviewItem[];
  reviewCoverage: "complete" | "partial" | "unavailable" | "loading";
  reviewVerified?: boolean;
  sourceUnavailable?: boolean;
};
export type CalendarView = {
  selected: string;
  module: "tasks" | "practice" | "review";
  followToday?: boolean;
};

function CalendarTaskList({
  rows,
  label,
  children,
}: {
  rows: Task[];
  label: string;
  children: (task: Task, index: number) => ReactNode;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [requested, setRequested] = useState(1);
  const size = 6;
  const page = Math.min(requested, Math.max(1, Math.ceil(rows.length / size)));
  return (
    <>
      <ul ref={list} className="calendar-items">
        {rows.slice((page - 1) * size, page * size).map(children)}
      </ul>
      {rows.length > size && (
        <ListPagination
          label={label + "翻页"}
          page={page}
          total={rows.length}
          pageSize={size}
          onPage={(value) => {
            setRequested(value);
            requestAnimationFrame(() => {
              const target =
                list.current?.querySelector<HTMLElement>("[data-task-open]");
              target?.focus({ preventScroll: true });
              target?.scrollIntoView({ block: "center" });
            });
          }}
        />
      )}
    </>
  );
}

function PendingReviewConfirmation({
  item,
  onConfirm,
}: {
  item: { taskId: string; title: string; due: string | null; cancel?: boolean };
  onConfirm: (id: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  return (
    <li>
      <span>
        {item.title} ·{" "}
        {item.cancel ? "取消安排" : "原排期 " + (item.due ?? "无截止日期")}
      </span>{" "}
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setMessage("");
          void onConfirm(item.taskId)
            .then(
              () => setMessage("已确认原排期，任务当前状态以最新记录为准。"),
              (error) =>
                setMessage(
                  error instanceof Error ? error.message : "暂未确认，请重试。",
                ),
            )
            .finally(() => setBusy(false));
        }}
      >
        确认之前的排期
      </button>
      {message && <p role="status">{message}</p>}
    </li>
  );
}

function dateOf(day: string) {
  return new Date(`${day}T00:00:00Z`);
}
function stamp(date: Date) {
  return date.toISOString().slice(0, 10);
}
function shift(day: string, count: number) {
  const date = dateOf(day);
  date.setUTCDate(date.getUTCDate() + count);
  return stamp(date);
}
function monthStart(day: string) {
  return `${day.slice(0, 7)}-01`;
}
function weekStart(day: string) {
  const date = dateOf(day);
  return shift(day, -((date.getUTCDay() + 6) % 7));
}
function daysOfMonth(month: string) {
  const first = weekStart(month);
  const last = dateOf(month);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const end = shift(weekStart(stamp(last)), 6);
  const days = [];
  for (let day = first; day <= end; day = shift(day, 1)) days.push(day);
  return days;
}

export function TodayCalendar({
  savedProgress,
  onProgress,
  today,
  tasks,
  calendar,
  onTask,
  onReview,
  onRangeChange,
  reviewBusy = false,
  reviewPendingKey = null,
  settings,
  onSchedule,
  scheduleBusy = false,
  schedulePendingId = null,
  arrangePending,
  deadlineBasis = {},
  initialView,
  onViewChange,
  onPractice,
  onTasks,
  onCreateTask,
  onSourceRetry,
  taskActions,
  onScheduleTask,
  isTaskAvailable,
  reviewTarget,
  pendingReviews = [],
  onConfirmPendingReview,
  pendingReviewNotice,
}: {
  today: string;
  savedProgress?: TodayProgressState["saved"];
  onProgress?: TodayProgressState["save"];
  tasks: Task[];
  calendar: CalendarData | null;
  onTask: (task: Task) => void;
  onReview: (review: ReviewItem) => void;
  onRangeChange?: (from: string, to: string) => void;
  reviewBusy?: boolean;
  reviewPendingKey?: string | null;
  settings?: ReactNode;
  onSchedule?: (
    review: ReviewItem,
    date: string,
  ) => Promise<boolean | "saved" | "not-sent" | "rejected" | "unknown">;
  arrangePending?: boolean;
  scheduleBusy?: boolean;
  schedulePendingId?: string | null;
  deadlineBasis?: Record<string, "source" | "proposed" | "unknown">;
  initialView?: CalendarView;
  onViewChange?: (view: CalendarView) => void;
  onPractice?: () => void;
  onTasks?: () => void;
  onCreateTask?: (date: string) => void;
  onSourceRetry?: () => void;
  taskActions?: (task: Task) => ReactNode;
  onScheduleTask?: UndatedTasksDockProps["onScheduleTask"];
  isTaskAvailable?: (task: Task) => boolean;
  reviewTarget?: { date: string; sessionId: string; answerId: string };
  pendingReviews?: Array<{
    taskId: string;
    title: string;
    due: string | null;
    cancel?: boolean;
  }>;
  onConfirmPendingReview?: (taskId: string) => Promise<void>;
  pendingReviewNotice?: string;
}) {
  const moduleId = useId();
  const [module, setModuleState] = useState<CalendarView["module"]>(
    initialView?.module ?? "tasks",
  );
  const [selected, setSelectedState] = useState(initialView?.selected ?? today);
  const [followToday, setFollowToday] = useState(
    initialView?.followToday ?? !initialView?.selected,
  );
  const [mobileMonth, setMobileMonth] = useState(false);
  const [desktopWeek, setDesktopWeek] = useState(true);
  const panel = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<{ day: string; month: string } | null>(
    null,
  );
  const focusDay = cursor?.day ?? selected;
  const reveal = useRef<"focus" | "selection" | null>(null);
  const setSelected = (day: string, follow = false) => {
    reveal.current = day !== selected ? "selection" : null;
    setCursor(null);
    setSelectedState(day);
    setFollowToday(follow);
    onViewChange?.({ selected: day, module, followToday: follow });
  };
  const [scheduleDates, setScheduleDates] = useState<
    Record<
      string,
      {
        date: string;
        originalDate: string;
        status: "editing" | "pending" | "unknown";
      }
    >
  >({});
  const scheduleInFlight = useRef(false);
  useEffect(() => {
    if (arrangePending !== false) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setScheduleDates((current) => {
        const entries = Object.entries(current).filter(
          ([, draft]) => draft.status !== "unknown",
        );
        return entries.length === Object.keys(current).length
          ? current
          : Object.fromEntries(entries);
      });
    });
    return () => {
      active = false;
    };
  }, [arrangePending]);
  const [editingReviewTaskId, setEditingReviewTaskId] = useState<string | null>(
    null,
  );
  const [taskDraftBlocking, setTaskDraftBlocking] = useState(false);
  useEffect(() => {
    if (
      selected === today ||
      !followToday ||
      taskDraftBlocking ||
      Object.keys(scheduleDates).length
    )
      return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setSelectedState(today);
      onViewChange?.({ selected: today, module, followToday: true });
    });
    return () => {
      active = false;
    };
  }, [
    today,
    selected,
    taskDraftBlocking,
    scheduleDates,
    module,
    onViewChange,
    followToday,
  ]);
  // Arrow keys move a temporary focus cursor. Only a confirmed selection
  // changes the summary, stored view or authenticated month reads.
  const selectedMonth = monthStart(selected);
  const month = cursor?.month ?? selectedMonth;
  const monthDays = useMemo(() => daysOfMonth(month), [month]);
  useEffect(() => {
    const range = daysOfMonth(selectedMonth);
    onRangeChange?.(range[0], range[range.length - 1]);
  }, [selectedMonth, onRangeChange]);
  const week = useMemo(
    () => Array.from({ length: 7 }, (_, i) => shift(weekStart(focusDay), i)),
    [focusDay],
  );
  useLayoutEffect(() => {
    if (!panel.current || !reveal.current) return;
    const target = Array.from(
      panel.current.querySelectorAll<HTMLButtonElement>(
        '.calendar-day[tabindex="0"]',
      ),
    ).find((button) => button.getClientRects().length);
    if (reveal.current === "focus") target?.focus({ preventScroll: true });
    reveal.current = null;
    // The agenda and month rows can move the date behind the fixed dock.
    // Keep a keyboard-operated heading button visible too.
    const nearest = { block: "nearest", behavior: "instant" } as const;
    target?.scrollIntoView(nearest);
    panel.current
      .querySelector(".calendar-heading :focus")
      ?.scrollIntoView(nearest);
  }, [cursor, selected, mobileMonth, desktopWeek]);
  const selectMonth = (delta: number) => {
    const date = dateOf(month);
    date.setUTCMonth(date.getUTCMonth() + delta);
    setSelected(stamp(date));
  };
  const provenance = calendar?.provenance;
  const sourceIndex = useMemo(
    () => calendarSourceIndex(provenance),
    [provenance],
  );
  const activityByDay = useMemo(
    () =>
      provenance && calendar
        ? projectCalendarActivity(calendar.activity, provenance)
        : {},
    [provenance, calendar],
  );
  const eligibleReviews = useMemo(
    () =>
      calendar?.reviewVerified
        ? calendar.reviews
        : provenance && calendar
          ? calendar.reviews.filter(
              (item) =>
                sourceIndex.sessions.has(item.sessionId) &&
                sourceIndex.titles.has(item.materialVersionId),
            )
          : [],
    [provenance, calendar, sourceIndex],
  );
  // Only discard an unsubmitted edit when a complete projection for its
  // month proves that the suggestion no longer exists. Unknown operations
  // retain their date so the original request can still be reconciled.
  useEffect(() => {
    if (calendar?.reviewCoverage !== "complete" || !calendar.range) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setScheduleDates((current) => {
        const next = { ...current };
        let changed = false;
        for (const [id, draft] of Object.entries(current)) {
          if (
            draft.status === "editing" &&
            draft.originalDate >= calendar.range!.from &&
            draft.originalDate <= calendar.range!.to &&
            !calendar.reviews.some((item) => item.id === id)
          ) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : current;
      });
    });
    return () => {
      active = false;
    };
  }, [calendar, selected]);
  const schedule = async (item: ReviewItem, date: string) => {
    if (!onSchedule || scheduleInFlight.current || arrangePending) return;
    if (reviewDateIssue(date, today)) return;
    scheduleInFlight.current = true;
    setScheduleDates((current) => ({
      ...current,
      [item.id]: { date, originalDate: item.date, status: "pending" },
    }));
    let saved: boolean | "saved" | "not-sent" | "rejected" | "unknown" = false;
    try {
      saved = await onSchedule(item, date);
    } catch {
      // An unconfirmed result retains the original date for reconciliation.
    } finally {
      scheduleInFlight.current = false;
    }
    setScheduleDates((current) => {
      if (
        current[item.id]?.date !== date ||
        current[item.id]?.status !== "pending"
      )
        return current;
      const next = { ...current };
      if (saved === true || saved === "saved") delete next[item.id];
      else if (saved === "not-sent" || saved === "rejected")
        next[item.id] = { ...current[item.id], status: "editing" };
      else next[item.id] = { ...current[item.id], status: "unknown" };
      return next;
    });
  };
  const visibleItems = useMemo(
    () =>
      tasks
        .filter(
          (task) =>
            !task.archived &&
            calendarTaskSource(task, provenance, sourceIndex).visible,
        )
        .map((task) => ({ task, due: taskDuePresentation(task.due) }))
        .sort((a, b) =>
          (a.due?.sortKey ?? "\uffff").localeCompare(
            b.due?.sortKey ?? "\uffff",
          ),
        ),
    [tasks, provenance, sourceIndex],
  );
  const dayActivity = activityByDay[today];
  const answered = dayActivity
    ? dayActivity.answered + dayActivity.guidedAnswered
    : 0;
  useEffect(() => {
    if (
      !onProgress ||
      !provenance ||
      (calendar?.coverage !== "complete" && calendar?.coverage !== "partial") ||
      !calendar.range ||
      today < calendar.range.from ||
      today > calendar.range.to
    )
      return;
    let planned = 0,
      done = 0;
    for (const { task, due } of visibleItems) {
      if (due?.date !== today) continue;
      planned++;
      if (task.completed) done++;
    }
    onProgress({
      day: today,
      planned,
      done,
      answered,
      partial: calendar.coverage === "partial",
    });
  }, [
    onProgress,
    provenance,
    calendar?.coverage,
    calendar?.range,
    today,
    visibleItems,
    answered,
  ]);
  const pendingItems = useMemo(
    () => visibleItems.filter(({ task }) => !task.completed),
    [visibleItems],
  );
  const {
    days: dayBuckets,
    carriedTasks,
    allUndated,
  } = useMemo(() => {
    type Bucket = {
      tasks: Task[];
      deadlines: Task[];
      reviewTasks: Task[];
      reviews: ReviewItem[];
      reviewCount: number;
      nextTime: string;
    };
    const days = new Map<string, Bucket>();
    const bucket = (day: string) => {
      let value = days.get(day);
      if (!value) {
        value = {
          tasks: [],
          deadlines: [],
          reviewTasks: [],
          reviews: [],
          reviewCount: 0,
          nextTime: "",
        };
        days.set(day, value);
      }
      return value;
    };
    const carriedTasks: Task[] = [],
      allUndated: Task[] = [];
    for (const { task, due } of pendingItems) {
      if (!due) {
        if (!reviewKind(task)) allUndated.push(task);
        continue;
      }
      const day = bucket(due.date);
      day.tasks.push(task);
      if (reviewKind(task)) day.reviewTasks.push(task);
      else {
        day.deadlines.push(task);
        if (!day.nextTime && due.time) day.nextTime = due.time;
      }
      if (due.date < today && !reviewKind(task)) carriedTasks.push(task);
    }
    const pendingTaskIds = new Set(
      pendingItems.map(({ task }) => taskRouteId(task)),
    );
    for (const review of eligibleReviews)
      if (!review.taskId || !pendingTaskIds.has(review.taskId))
        bucket(review.date).reviews.push(review);
    for (const day of days.values()) {
      const scheduled = new Set(day.reviews.map((review) => review.taskId));
      day.reviewCount =
        day.reviews.length +
        day.reviewTasks.filter((task) => !scheduled.has(taskRouteId(task)))
          .length;
    }
    return {
      days,
      pending: pendingItems.map((item) => item.task),
      carriedTasks,
      allUndated,
    };
  }, [pendingItems, eligibleReviews, today]);
  const dated = dayBuckets.get(selected)?.deadlines ?? [];
  const reviewTasks = dayBuckets.get(selected)?.reviewTasks ?? [];
  const editingReviewTask = editingReviewTaskId
    ? tasks.find(
        (task) =>
          taskRouteId(task) === editingReviewTaskId &&
          reviewKind(task) &&
          !task.completed &&
          !task.archived,
      )
    : undefined;
  const carried = selected === today ? carriedTasks : [];

  const undated = allUndated;
  const dueByTask = useMemo(
    () =>
      new Map(pendingItems.map((item) => [taskRouteId(item.task), item.due])),
    [pendingItems],
  );
  const availableTaskIds = useMemo(
    () =>
      tasks
        .filter(
          (task) => calendarTaskSource(task, provenance, sourceIndex).visible,
        )
        .map(taskRouteId),
    [tasks, provenance, sourceIndex],
  );
  const activity = activityByDay[selected];
  const activityDetails = activity
    ? ([
        ["最新标记不会", activity.dontKnow],
        ["待反馈", activity.pending],
        ["提示补练", activity.guidedAnswered],
        ["补练待反馈", activity.guidedPending],
      ] as const)
    : [];
  const reviews = dayBuckets.get(selected)?.reviews ?? [];
  const preferredReview =
    reviews.find(
      (item) =>
        item.sessionId === reviewTarget?.sessionId &&
        item.answerId === reviewTarget?.answerId,
    ) ??
    reviews.find(
      (item) =>
        item.legacyStatus !== "previous" && item.legacyStatus !== "uncertain",
    );
  const recallHref = locationHref({
    ...locationDefaults,
    view: "practice",
    mode: "recall",
  });
  const monitorHref = locationHref({
    ...locationDefaults,
    view: "monitor",
  });
  const reviewEmptyNext = (
    <div className="calendar-review-next">
      <a href={monitorHref}>去检测</a>
      <a href={recallHref}>去做回忆练习</a>
    </div>
  );
  const renderDays = (days: string[]) =>
    days.map((day) => {
      const bucket = dayBuckets.get(day);
      const dayTasks = bucket?.tasks ?? [],
        dayReviews = bucket?.reviews ?? [];
      const dayActivity = activityByDay[day];
      const deadlines = bucket?.deadlines ?? [],
        suggestionCount = dayReviews.filter((r) => !r.scheduled).length,
        reviewCount = (bucket?.reviewCount ?? 0) - suggestionCount,
        nextTime = bucket?.nextTime;
      const pills = [
        ...(deadlines.length
          ? [
              {
                kind: "ddl",
                text: `截止 ${deadlines.length} 项${nextTime ? ` · ${nextTime}` : ""}`,
                short: `待办${deadlines.length}`,
              },
            ]
          : []),
        ...(reviewCount
          ? [
              {
                kind: "review",
                text: `复习 ${reviewCount} 项`,
                short: `复${reviewCount}`,
              },
            ]
          : []),
        ...(suggestionCount
          ? [
              {
                kind: "review",
                text: `建议 ${suggestionCount} 项`,
                short: `建议${suggestionCount}`,
              },
            ]
          : []),
        ...(dayActivity && dayActivity.answered + dayActivity.guidedAnswered > 0
          ? [
              {
                kind: "practice",
                text: `已练 ${dayActivity.answered + dayActivity.guidedAnswered} 题`,
                short: `练${dayActivity.answered + dayActivity.guidedAnswered}`,
              },
            ]
          : []),
      ];
      const count = dayTasks.length;
      return (
        <button
          key={day}
          type="button"
          className={`calendar-day${day === selected ? " is-selected" : ""}${day === today ? " is-today" : ""}${day.slice(0, 7) !== month.slice(0, 7) ? " is-outside" : ""}`}
          tabIndex={day === focusDay ? 0 : -1}
          aria-current={day === today ? "date" : undefined}
          aria-pressed={day === selected}
          aria-label={`${day}${day === today ? " 今天" : ""}${count ? `，${count} 项任务` : ""}${reviewCount ? `，已安排复习 ${reviewCount} 项` : ""}${suggestionCount ? `，复习建议 ${suggestionCount} 项` : ""}${dayActivity ? `，已练 ${dayActivity.answered + dayActivity.guidedAnswered} 题` : ""}`}
          onKeyDown={(event) => {
            if (
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey
            )
              return;
            const offsets: Record<string, number> = {
              ArrowLeft: -1,
              ArrowRight: 1,
              ArrowUp: -7,
              ArrowDown: 7,
            };
            if (event.nativeEvent.isComposing) return;
            const offset = offsets[event.key];
            if (!offset && event.key !== "Home" && event.key !== "End") return;
            event.preventDefault();
            const next =
              event.key === "Home"
                ? weekStart(day)
                : event.key === "End"
                  ? shift(weekStart(day), 6)
                  : shift(day, offset);
            reveal.current = "focus";
            setCursor({
              day: next,
              month: days.includes(next) ? month : monthStart(next),
            });
          }}
          onClick={() => setSelected(day)}
        >
          <span>{Number(day.slice(8))}</span>
          <span className="calendar-pills" aria-hidden="true">
            {pills.slice(0, 2).map((pill, index) => (
              <span
                key={index}
                className={`calendar-pill calendar-pill-${pill.kind}`}
                title={pill.text}
              >
                <span className="calendar-pill-full">{pill.text}</span>
                <span className="calendar-pill-short">{pill.short}</span>
              </span>
            ))}
            {pills.length > 2 && (
              <span className="calendar-more">+{pills.length - 2} 项</span>
            )}
          </span>
        </button>
      );
    });
  // Use only verified plan text. A stored task title may refer to material
  // that is no longer available, even when a manually linked source remains.
  const scheduledByTask = useMemo(
    () =>
      new Map(
        eligibleReviews.flatMap((item) =>
          item.scheduled && item.taskId ? [[item.taskId, item] as const] : [],
        ),
      ),
    [eligibleReviews],
  );
  const reviewPrompt = (task: Task) => {
    const item = scheduledByTask.get(taskRouteId(task));
    const link = task.reviewLink;
    return item &&
      link &&
      item.sessionId === link.sessionId &&
      item.answerId === link.answerId &&
      item.materialVersionId === link.materialVersionId
      ? item.title.trim()
      : "";
  };
  const taskList = (rows: Task[], label = "复习") => (
    <CalendarTaskList rows={rows} label={label} key={selected + label}>
      {(task, i) => {
        const due = dueByTask.get(taskRouteId(task));
        const source = calendarTaskSource(task, provenance, sourceIndex);
        const reviewTitle = `复测 · ${source.label.replace(/^来源：/, "")}`;
        return (
          <li
            className={`calendar-task-row${task.reviewLink ? " calendar-review-task" : ""}`}
            key={task.pageId || task.id || i}
          >
            {taskActions?.(task)}
            <button
              type="button"
              data-task-open={taskRouteId(task)}
              onClick={() => onTask(task)}
            >
              {task.reviewLink ? (
                <>
                  <strong className="calendar-review-title" title={reviewTitle}>
                    {reviewTitle}
                  </strong>
                  {reviewPrompt(task) && <span>{reviewPrompt(task)}</span>}
                </>
              ) : (
                task.title
              )}
              {!task.reviewLink && <span>{source.label}</span>}
              <span>
                {task.reviewLink
                  ? `复习日期：${due?.display ?? "未安排"}`
                  : (due?.display ?? "未安排日期")}
                {!task.reviewLink &&
                  task.due &&
                  (deadlineBasis[taskRouteId(task)] === "source"
                    ? " · 来自课件"
                    : deadlineBasis[taskRouteId(task)] === "proposed"
                      ? " · 自设截止"
                      : "")}
              </span>
            </button>
            {reviewKind(task) && onScheduleTask && (
              <button
                type="button"
                onClick={() => setEditingReviewTaskId(taskRouteId(task))}
              >
                调整日期
              </button>
            )}
          </li>
        );
      }}
    </CalendarTaskList>
  );
  return (
    <section className="today-calendar today-surface" aria-label="学习日历">
      {editingReviewTask && onScheduleTask && (
        <ReviewTaskDialog
          key={editingReviewTaskId}
          task={editingReviewTask}
          onSchedule={onScheduleTask}
          available={isTaskAvailable?.(editingReviewTask) ?? true}
          onBlockChange={setTaskDraftBlocking}
          onClose={() => setEditingReviewTaskId(null)}
        />
      )}
      {selected === today &&
        !calendar?.provenance &&
        (!calendar || calendar.coverage === "loading") &&
        (savedProgress?.day === today ? (
          <ProgressPreview saved={savedProgress} />
        ) : (
          <div className="day-agenda agenda-loading" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        ))}
      {selected === today && calendar?.provenance && (
        <TodayAgenda
          answered={
            calendar.coverage === "complete" || calendar.coverage === "partial"
              ? answered
              : undefined
          }
          rows={visibleItems}
          attempts={
            new Set(
              eligibleReviews
                .filter((item) => item.attemptOpen)
                .map((item) => item.answerId),
            )
          }
          taskActions={taskActions}
          onEdit={
            onScheduleTask
              ? (task) => {
                  setEditingReviewTaskId(taskRouteId(task));
                }
              : undefined
          }
          today={today}
          onTask={onTask}
          onCreate={onCreateTask}
          titleFor={(task) => {
            if (!task.reviewLink) return task.title;
            const source = calendarTaskSource(
              task,
              provenance,
              sourceIndex,
            ).label.replace(/^来源：/, "");
            const prompt = reviewPrompt(task);
            return prompt ? `复测 · ${prompt} · ${source}` : `复测 · ${source}`;
          }}
          suggestions={
            reviews.filter(
              (item) =>
                !item.scheduled &&
                item.legacyStatus !== "previous" &&
                item.legacyStatus !== "uncertain",
            ).length
          }
          onSuggestions={() => {
            setModuleState("review");
            onViewChange?.({ selected, module: "review", followToday });
            requestAnimationFrame(() =>
              document.getElementById(moduleId + "-review")?.focus(),
            );
          }}
        />
      )}
      <div
        ref={panel}
        className="calendar-grid-panel"
        onBlur={(event) => {
          if (reveal.current === "focus") return;
          if (!event.relatedTarget?.closest?.(".calendar-day")) setCursor(null);
        }}
      >
        <header className="calendar-heading">
          <div className="calendar-heading-title">
            <h2>学习日历</h2>
            <div className="calendar-month-heading">
              <button
                type="button"
                aria-label="上个月"
                onClick={() => selectMonth(-1)}
              >
                ‹
              </button>
              <strong>
                {month.slice(0, 4)} 年 {Number(month.slice(5, 7))} 月
              </strong>
              <button
                type="button"
                aria-label="下个月"
                onClick={() => selectMonth(1)}
              >
                ›
              </button>
            </div>
          </div>
          <div className="calendar-heading-actions">
            {" "}
            <button
              className="calendar-expand"
              type="button"
              aria-expanded={mobileMonth}
              onClick={() => {
                reveal.current = "selection";
                setMobileMonth(!mobileMonth);
              }}
            >
              {mobileMonth ? "收起月历" : "展开月历"}
            </button>
            <button
              className="calendar-desktop-toggle"
              type="button"
              aria-pressed={desktopWeek}
              onClick={() => {
                reveal.current = "selection";
                setDesktopWeek(!desktopWeek);
              }}
            >
              {desktopWeek ? "显示整月" : "显示本周"}
            </button>
            <button
              className="calendar-today-btn"
              type="button"
              onClick={() => setSelected(today, true)}
            >
              回到今天
            </button>
          </div>
        </header>
        <div className="calendar-weekdays" aria-hidden="true">
          {["一", "二", "三", "四", "五", "六", "日"].map((d) => (
            <span key={d}>{d}</span>
          ))}
        </div>
        <div
          className={`calendar-days calendar-month${mobileMonth ? " is-expanded" : ""}${desktopWeek ? " is-week-mode" : ""}`}
        >
          {renderDays(monthDays)}
        </div>
        <div
          className={`calendar-days calendar-week${mobileMonth ? " is-hidden" : ""}${desktopWeek ? " is-week-mode" : ""}`}
        >
          {renderDays(week)}
        </div>
      </div>
      <div className="calendar-summary">
        <div className="calendar-summary-heading">
          {onCreateTask && (
            <button
              type="button"
              className="folio-add-task"
              onClick={() => onCreateTask(selected)}
            >
              ＋ 新增待办
            </button>
          )}

          <h3>{selected === today ? "今日明细" : selected}</h3>
          <p className="calendar-summary-overview" role="status">
            北京时间 · 截止 {dated.length} 项 · 复习{" "}
            {reviewTasks.length +
              reviews.filter((item) => item.scheduled).length}{" "}
            项
            {reviews.some((item) => !item.scheduled) &&
              ` · 建议 ${reviews.filter((item) => !item.scheduled).length} 项`}
            {selected !== today &&
              visibleItems.some(
                ({ task, due }) => task.completed && due?.date === selected,
              ) &&
              ` · 已完成 ${visibleItems.filter(({ task, due }) => task.completed && due?.date === selected).length} 项`}
            {carried.length > 0 && ` · 逾期 ${carried.length} 项`}
          </p>
        </div>
        <div
          className="calendar-module-switch"
          role="group"
          aria-label="日历模块"
        >
          {(
            [
              ["tasks", "任务"],
              ["review", "复习"],
              ["practice", "练习记录"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={module === key}
              aria-controls={`${moduleId}-${key}`}
              onClick={() => {
                setModuleState(key);
                onViewChange?.({ selected, module: key, followToday });
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <section
          id={`${moduleId}-tasks`}
          aria-label="任务详情"
          hidden={module !== "tasks"}
        >
          {selected < today && (
            <p className="calendar-note">仅显示仍未完成的任务。</p>
          )}
          {dated.length ? (
            taskList(dated, "当日待办")
          ) : calendar?.provenance ? (
            <p>
              {reviewTasks.length
                ? `${reviewTasks.length} 项复习安排，见${selected === today ? "上方卡片" : "「复习」"}。`
                : "当天没有到期的待办。"}
            </p>
          ) : calendar?.sourceUnavailable ? (
            <p>任务来源暂时无法核对，请稍后重试。</p>
          ) : (
            <ContentLoading
              label="正在核对任务来源…"
              rows={2}
              onRetry={onSourceRetry}
            />
          )}
          {carried.length > 0 && (
            <details className="calendar-carried">
              <summary>之前未完成 · {carried.length} 项</summary>
              {taskList(carried, "历史逾期")}
            </details>
          )}
          <UndatedTasksDock
            tasks={undated}
            today={today}
            selected={selected}
            onTask={onTask}
            onScheduleTask={onScheduleTask}
            onTasks={onTasks}
            taskSnapshot={tasks}
            isTaskAvailable={isTaskAvailable}
            availableTaskIds={availableTaskIds}
            sourceLabel={(task) =>
              calendarTaskSource(task, provenance, sourceIndex).label
            }
          />
          {!dated.length && !carried.length && !undated.length && onTasks && (
            <button
              className="calendar-secondary"
              type="button"
              onClick={onTasks}
            >
              查看任务中心
            </button>
          )}
        </section>
        <section
          tabIndex={-1}
          id={`${moduleId}-review`}
          aria-label="复习详情"
          hidden={module !== "review"}
        >
          {pendingReviewNotice && <p role="status">{pendingReviewNotice}</p>}
          {pendingReviews.length > 0 && onConfirmPendingReview && (
            <section aria-label="待确认的复习排期">
              <h5>待确认的复习排期</h5>
              <p>核对后会显示最新安排。</p>
              <ul>
                {pendingReviews.map((item) => (
                  <PendingReviewConfirmation
                    key={item.taskId}
                    item={item}
                    onConfirm={onConfirmPendingReview}
                  />
                ))}
              </ul>
            </section>
          )}
          {calendar &&
            reviewTarget &&
            selected === reviewTarget.date &&
            calendar?.reviewCoverage !== "loading" &&
            calendar?.reviewCoverage !== "unavailable" &&
            !reviews.some(
              (item) =>
                item.sessionId === reviewTarget.sessionId &&
                item.answerId === reviewTarget.answerId,
            ) && (
              <p role="status">
                这条复习建议已变化或暂不可用，请核对最新安排。
              </p>
            )}
          {selected !== today && (
            <ReviewDeck
              key={selected}
              label="已安排"
              items={reviewTasks}
              idFor={taskRouteId}
            >
              {(task) => taskList([task])}
            </ReviewDeck>
          )}
          {selected < today && <p>仅保留当时的安排，建议会随复习进度更新。</p>}
          {!calendar || calendar.reviewCoverage === "loading" ? (
            <p className="calendar-status" role="status">
              正在读取复习建议…
            </p>
          ) : calendar.reviewCoverage === "unavailable" ? (
            <p className="calendar-status">复习建议暂不可用。</p>
          ) : reviews.length ? (
            <>
              <ReviewDeck
                key={selected}
                label="复习建议与安排"
                items={reviews}
                idFor={(item) => item.id}
                preferred={preferredReview?.id}
              >
                {(item) => {
                  const scheduledTask =
                    item.scheduled && item.taskId
                      ? tasks.find(
                          (task) =>
                            taskRouteId(task) === item.taskId &&
                            task.reviewLink?.sessionId === item.sessionId &&
                            task.reviewLink.answerId === item.answerId &&
                            !task.completed &&
                            !task.archived,
                        )
                      : undefined;
                  const chosenDate = scheduleDates[item.id]?.date ?? item.date;
                  const dateIssue = reviewDateIssue(chosenDate, today);
                  const pending =
                    reviewPendingKey ===
                    reviewActionKey(item.sessionId, item.answerId);
                  const action = item.scheduled
                    ? "继续复测"
                    : item.attemptOpen
                      ? "继续"
                      : "开始复习";
                  return (
                    <ul className="calendar-items calendar-review-cards">
                      <li
                        key={item.id}
                        data-review-target={
                          reviewTarget?.sessionId === item.sessionId &&
                          reviewTarget?.answerId === item.answerId
                            ? "true"
                            : undefined
                        }
                      >
                        <button
                          type="button"
                          className="calendar-start"
                          aria-label={pending ? "正在开启复习…" : action}
                          aria-describedby={moduleId + "-suggestion"}
                          disabled={
                            reviewBusy ||
                            item.legacyStatus === "previous" ||
                            item.legacyStatus === "uncertain"
                          }
                          {...actionPendingProps(pending)}
                          onClick={() => onReview(item)}
                        >
                          {reviewTarget?.sessionId === item.sessionId &&
                            reviewTarget?.answerId === item.answerId && (
                              <span>目标复习</span>
                            )}
                          <span id={moduleId + "-suggestion"}>
                            <strong>{item.title}</strong>
                            <span>
                              来源：
                              {calendar?.provenance?.materials.find(
                                (m) =>
                                  m.materialVersionId ===
                                  item.materialVersionId,
                              )?.title ?? "来源待确认"}
                            </span>
                            <span>
                              {item.scheduled
                                ? "已安排 · "
                                : "建议，未添加待办 · "}
                              {item.reason}
                              {item.scheduled &&
                              item.scheduledDate &&
                              item.deferred
                                ? ` · 原安排 ${item.scheduledDate}，已结转`
                                : !item.scheduled &&
                                    item.deferReason === "capacity"
                                  ? " · 因每日安排较多，建议顺延"
                                  : !item.scheduled &&
                                      item.date > item.originalDate
                                    ? " · 建议日期已更新"
                                    : ""}
                            </span>
                          </span>
                          <span className="calendar-review-label">
                            <ActionPendingLabel
                              pending={pending}
                              pendingLabel="正在开启复习…"
                            >
                              {action}
                            </ActionPendingLabel>
                          </span>
                        </button>
                        {item.legacyStatus === "previous" ||
                        item.legacyStatus === "uncertain" ? (
                          <div>
                            <p>
                              {item.legacyStatus === "previous"
                                ? "已有一项早期安排，请先查看旧任务。"
                                : "请到任务中心核对之前的复习安排。"}
                            </p>
                            {tasks.find(
                              (task) => taskRouteId(task) === item.legacyTaskId,
                            ) && (
                              <button
                                type="button"
                                data-task-open={item.legacyTaskId}
                                onClick={() =>
                                  onTask(
                                    tasks.find(
                                      (task) =>
                                        taskRouteId(task) === item.legacyTaskId,
                                    )!,
                                  )
                                }
                              >
                                查看旧任务
                              </button>
                            )}
                            {onTasks && (
                              <button type="button" onClick={onTasks}>
                                查看任务中心
                              </button>
                            )}
                          </div>
                        ) : item.scheduled ? (
                          scheduledTask && onScheduleTask ? (
                            <button
                              type="button"
                              onClick={() =>
                                setEditingReviewTaskId(
                                  taskRouteId(scheduledTask),
                                )
                              }
                            >
                              改期或取消安排
                            </button>
                          ) : (
                            <p>已安排复习，任务状态待确认。</p>
                          )
                        ) : (
                          onSchedule && (
                            <div className="calendar-scheduling">
                              <button
                                type="button"
                                className="calendar-schedule-primary"
                                disabled={
                                  scheduleBusy ||
                                  arrangePending ||
                                  scheduleDates[item.id]?.status === "unknown"
                                }
                                {...actionPendingProps(
                                  schedulePendingId === item.id &&
                                    (scheduleDates[item.id]?.date ??
                                      item.date) === item.date,
                                )}
                                onClick={() => void schedule(item, item.date)}
                              >
                                <ActionPendingLabel
                                  pending={
                                    schedulePendingId === item.id &&
                                    (scheduleDates[item.id]?.date ??
                                      item.date) === item.date
                                  }
                                  pendingLabel="正在安排…"
                                >
                                  {`按建议安排 · ${item.date}`}
                                </ActionPendingLabel>
                              </button>
                              <details
                                onToggle={(event) => {
                                  if (event.currentTarget.open) return;
                                  setScheduleDates((current) => {
                                    if (current[item.id]?.status !== "editing")
                                      return current;
                                    const next = { ...current };
                                    delete next[item.id];
                                    return next;
                                  });
                                }}
                              >
                                <summary>调整日期</summary>
                                <label>
                                  安排日期{" "}
                                  <input
                                    type="date"
                                    required
                                    min={today}
                                    aria-invalid={!!dateIssue}
                                    aria-describedby={
                                      dateIssue
                                        ? moduleId + "-date-issue"
                                        : undefined
                                    }
                                    value={chosenDate}
                                    disabled={
                                      scheduleBusy ||
                                      arrangePending ||
                                      scheduleDates[item.id]?.status ===
                                        "unknown"
                                    }
                                    onChange={(event) =>
                                      setScheduleDates((current) => ({
                                        ...current,
                                        [item.id]: {
                                          date: event.target.value,
                                          originalDate: item.date,
                                          status: "editing",
                                        },
                                      }))
                                    }
                                  />
                                </label>{" "}
                                {dateIssue && (
                                  <p id={moduleId + "-date-issue"} role="alert">
                                    {dateIssue}
                                  </p>
                                )}
                                <button
                                  type="button"
                                  disabled={
                                    !!dateIssue ||
                                    scheduleBusy ||
                                    arrangePending
                                  }
                                  {...actionPendingProps(
                                    schedulePendingId === item.id &&
                                      scheduleDates[item.id]?.status ===
                                        "pending" &&
                                      scheduleDates[item.id]?.date !==
                                        item.date,
                                  )}
                                  onClick={() =>
                                    void schedule(item, chosenDate)
                                  }
                                >
                                  <ActionPendingLabel
                                    pending={
                                      schedulePendingId === item.id &&
                                      scheduleDates[item.id]?.status ===
                                        "pending" &&
                                      scheduleDates[item.id]?.date !== item.date
                                    }
                                    pendingLabel="正在保存…"
                                  >
                                    保存安排
                                  </ActionPendingLabel>
                                </button>
                              </details>
                            </div>
                          )
                        )}
                      </li>
                    </ul>
                  );
                }}
              </ReviewDeck>
              {calendar.reviewCoverage === "partial" && (
                <p>记录覆盖不完整，仅显示可核实的复习建议。</p>
              )}
            </>
          ) : reviewTasks.length > 0 ? (
            <div className="calendar-status calendar-review-empty">
              <p>
                {selected === today ? "今天" : "当天"}已安排{" "}
                {reviewTasks.length} 项复习。
              </p>
              <p>
                {calendar.reviewCoverage === "partial"
                  ? "当前可核实的记录中暂无额外建议。"
                  : "暂无额外复习建议。"}
              </p>
            </div>
          ) : calendar.reviewCoverage === "partial" ? (
            <div className="calendar-status calendar-review-empty">
              <p>部分记录暂时不可用，暂未找到复习建议。</p>
              {reviewEmptyNext}
            </div>
          ) : (
            <div className="calendar-status calendar-review-empty">
              <p>当天暂无复习建议。</p>
              {reviewEmptyNext}
            </div>
          )}
          <div className="calendar-controls">
            {settings}
            <details>
              <summary>复习规则</summary>
              <p>
                答错或暂时不会的题会优先安排。独立答对后，复习间隔逐渐拉长。
              </p>
            </details>
          </div>
        </section>
        <section
          id={`${moduleId}-practice`}
          aria-label="练习详情"
          hidden={module !== "practice"}
        >
          <h4>练习</h4>
          {!calendar || calendar.coverage === "loading" ? (
            <p role="status">正在读取练习记录…</p>
          ) : calendar.coverage === "unavailable" ? (
            <p>练习记录暂不可用。</p>
          ) : selected > today ? (
            <p>尚未发生。</p>
          ) : activity ? (
            <>
              <dl className="calendar-activity">
                <div className="calendar-activity-main">
                  <dt>回忆作答</dt>
                  <dd>
                    {activity.answered}
                    <small>题</small>
                  </dd>
                </div>
                {activityDetails
                  .filter(([, count]) => count > 0)
                  .map(([label, count]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>
                        {count}
                        <small>题</small>
                      </dd>
                    </div>
                  ))}
              </dl>
              {calendar.coverage === "partial" && (
                <p className="calendar-note">
                  记录不完整，仅显示可核实的记录。
                </p>
              )}
              {activity.sources?.length ? (
                <ul className="calendar-activity-sources">
                  {activity.sources.map((source) => (
                    <li key={`${source.materialVersionId}:${source.sessionId}`}>
                      <strong>
                        {calendar?.provenance?.materials.find(
                          (m) =>
                            m.materialVersionId === source.materialVersionId,
                        )?.title ?? "来源待确认"}
                      </strong>
                      <span>
                        回忆 {source.answered} 题 · 不会 {source.dontKnow} 题 ·
                        补练 {source.guidedAnswered} 题
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="calendar-note">来源信息尚未提供。</p>
              )}
              <details className="calendar-activity-details">
                <summary>查看统计说明</summary>
                <dl>
                  {activityDetails.map(([label, count]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{count} 题</dd>
                    </div>
                  ))}
                </dl>
                <p>理解问答未计入练习数。</p>
              </details>
            </>
          ) : calendar.coverage === "partial" ? (
            <p>当天记录暂不完整。</p>
          ) : (
            <p>当天没有保存作答。</p>
          )}
          {onPractice && (
            <button
              className="calendar-secondary"
              type="button"
              onClick={onPractice}
            >
              进入回忆练习
            </button>
          )}
        </section>
      </div>
    </section>
  );
}
