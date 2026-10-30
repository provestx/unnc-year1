"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { taskDuePresentation } from "@/lib/task-due-time.mjs";
import { taskRouteId } from "@/lib/workbench-state.mjs";
import type { Task } from "@/lib/workbench-types";
import { UndatedTasksDock } from "./UndatedTasksDock";
import "./today-calendar.css";

type DayActivity = {
  answered: number;
  dontKnow: number;
  pending: number;
  guidedAnswered: number;
  guidedPending: number;
};
export type ReviewItem = {
  id: string;
  title: string;
  reason: string;
  date: string;
  originalDate: string;
  deferred: boolean;
  deferReason: "overdue" | "capacity" | null;
  scheduled?: boolean;
  scheduledDate?: string;
  taskId?: string;
  legacyStatus?: "verified" | "previous" | "uncertain";
  legacyTaskId?: string;
  materialVersionId: string;
  sessionId: string;
  answerId: string;
};
export type CalendarData = {
  activity: Record<string, DayActivity>;
  coverage: "complete" | "partial" | "unavailable" | "loading";
  reviews: ReviewItem[];
  reviewCoverage: "complete" | "partial" | "unavailable" | "loading";
};
export type CalendarView = {
  selected: string;
  module: "tasks" | "practice" | "review";
};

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

export function TodayCalendar({
  today,
  tasks,
  calendar,
  onTask,
  onReview,
  onRangeChange,
  reviewBusy = false,
  settings,
  onSchedule,
  scheduleBusy = false,
  deadlineBasis = {},
  initialView,
  onViewChange,
  onPractice,
  onTasks,
  onScheduleTask,
  onToggleComplete,
}: {
  today: string;
  tasks: Task[];
  calendar: CalendarData | null;
  onTask: (task: Task) => void;
  onReview: (review: ReviewItem) => void;
  onRangeChange?: (from: string, to: string) => void;
  reviewBusy?: boolean;
  settings?: ReactNode;
  onSchedule?: (review: ReviewItem, date: string) => void;
  scheduleBusy?: boolean;
  deadlineBasis?: Record<string, "source" | "proposed" | "unknown">;
  initialView?: CalendarView;
  onViewChange?: (view: CalendarView) => void;
  onPractice?: () => void;
  onTasks?: () => void;
  onScheduleTask?: (
    task: Task,
    newDue: string | null,
  ) => Promise<boolean | void> | void;
  onToggleComplete?: (task: Task) => Promise<boolean | void> | void;
}) {
  const [selected, setSelectedState] = useState(initialView?.selected ?? today);
  const [mobileMonth, setMobileMonth] = useState(false);
  const [desktopWeek, setDesktopWeek] = useState(false);
  const [busyCompleteId, setBusyCompleteId] = useState<string | null>(null);
  const [module, setModuleState] = useState<CalendarView["module"]>(
    initialView?.module ?? "tasks",
  );
  const setSelected = (day: string) => {
    setSelectedState(day);
    onViewChange?.({ selected: day, module });
  };
  const setModule = (next: CalendarView["module"]) => {
    setModuleState(next);
    onViewChange?.({ selected, module: next });
  };
  const [scheduleDates, setScheduleDates] = useState<Record<string, string>>(
    {},
  );
  const month = monthStart(selected);
  const monthDays = useMemo(() => {
    const first = weekStart(month);
    const last = new Date(dateOf(month));
    last.setUTCMonth(last.getUTCMonth() + 1);
    last.setUTCDate(0);
    const end = shift(weekStart(stamp(last)), 6);
    const days = [];
    for (let day = first; day <= end; day = shift(day, 1)) days.push(day);
    return days;
  }, [month]);
  useEffect(() => {
    onRangeChange?.(monthDays[0], monthDays[monthDays.length - 1]);
  }, [monthDays, onRangeChange]);
  const week = useMemo(
    () => Array.from({ length: 7 }, (_, i) => shift(weekStart(selected), i)),
    [selected],
  );
  const selectMonth = (delta: number) => {
    const date = dateOf(month);
    date.setUTCMonth(date.getUTCMonth() + delta);
    setSelected(stamp(date));
  };
  const pending = tasks
    .filter((task) => !task.archived && !task.completed)
    .sort((a, b) =>
      (taskDuePresentation(a.due)?.sortKey ?? "\uffff").localeCompare(
        taskDuePresentation(b.due)?.sortKey ?? "\uffff",
      ),
    );
  const dated = pending.filter(
    (task) => taskDuePresentation(task.due)?.date === selected,
  );
  const carried =
    selected === today
      ? pending.filter((task) => {
          const due = taskDuePresentation(task.due);
          return !!due && due.date < today;
        })
      : [];
  const allUndated = pending.filter(
    (task) => !taskDuePresentation(task.due) && !task.reviewLink,
  );
  const activity = calendar?.activity[selected];
  const activityDetails = activity
    ? ([
        ["最新标记不会", activity.dontKnow],
        ["待反馈", activity.pending],
        ["提示补练", activity.guidedAnswered],
        ["补练待反馈", activity.guidedPending],
      ] as const)
    : [];
  const reviews =
    calendar?.reviews.filter((item) => item.date === selected) ?? [];
  const firstReview = reviews.find(
    (item) =>
      item.legacyStatus !== "previous" && item.legacyStatus !== "uncertain",
  );
  const renderDays = (days: string[]) =>
    days.map((day) => {
      const count = pending.filter(
        (task) => taskDuePresentation(task.due)?.date === day,
      ).length;
      return (
        <button
          key={day}
          type="button"
          className={`calendar-day${day === selected ? " is-selected" : ""}${day.slice(0, 7) !== month.slice(0, 7) ? " is-outside" : ""}`}
          aria-pressed={day === selected}
          aria-label={`${day}${day === today ? " 今天" : ""}${count ? `，${count} 项任务` : ""}`}
          onClick={() => setSelected(day)}
        >
          <span>{Number(day.slice(8))}</span>
          {(count > 0 ||
            calendar?.activity[day] ||
            calendar?.reviews.some((r) => r.date === day)) && (
            <span className="calendar-dot" aria-hidden="true" />
          )}
        </button>
      );
    });
  const handleComplete = async (task: Task) => {
    if (!onToggleComplete || busyCompleteId) return;
    const id = taskRouteId(task);
    setBusyCompleteId(id);
    try {
      await onToggleComplete(task);
    } finally {
      setBusyCompleteId(null);
    }
  };

  const taskList = (rows: Task[]) => (
    <ul className="calendar-items">
      {rows.map((task, i) => {
        const id = taskRouteId(task);
        const isBusy = busyCompleteId === id;
        return (
          <li key={task.pageId || task.id || i} className="calendar-task-item">
            {onToggleComplete && (
              <button
                type="button"
                className={`calendar-task-check-circle${isBusy ? " is-busy" : ""}`}
                title="点击标记完成"
                aria-label={`标记完成：${task.title}`}
                disabled={isBusy}
                onClick={(e) => {
                  e.stopPropagation();
                  handleComplete(task);
                }}
              >
                {isBusy ? "…" : "✓"}
              </button>
            )}
            <button
              type="button"
              data-task-open={id}
              onClick={() => onTask(task)}
            >
              {task.title}
              <span>
                {taskDuePresentation(task.due)?.display ?? "未安排日期"}
                {task.due &&
                  ` · ${deadlineBasis[id] === "source" ? "资料截止" : deadlineBasis[id] === "proposed" ? "建议日期" : "截止依据未知"}`}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
  return (
    <section className="today-calendar today-surface" aria-label="学习日历">
      <div className="calendar-grid-panel">
        <header className="calendar-heading">
          <h2>学习日历</h2>
          <button type="button" onClick={() => setSelected(today)}>
            回到今天
          </button>
        </header>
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
        <button
          className="calendar-desktop-toggle"
          type="button"
          aria-pressed={desktopWeek}
          onClick={() => setDesktopWeek(!desktopWeek)}
        >
          {desktopWeek ? "显示整月" : "显示本周"}
        </button>
        <button
          className="calendar-expand"
          type="button"
          aria-expanded={mobileMonth}
          onClick={() => setMobileMonth(!mobileMonth)}
        >
          {mobileMonth ? "收起月历" : "展开月历"}
        </button>
      </div>
      <div className="calendar-summary">
        <div className="calendar-summary-heading">
          <p>日期安排</p>
          <h3>{selected === today ? "今天" : selected}</h3>
          {(dated.length > 0 || carried.length > 0) && (
            <p className="calendar-summary-overview">
              {carried.length > 0 ? `${carried.length} 项逾期 · ` : ""}
              {dated.length} 项当前未完成
            </p>
          )}
        </div>
        <div className="calendar-module-switch" aria-label="安排模块">
          {(
            [
              ["tasks", "任务"],
              ["practice", "练习"],
              ["review", "建议复习"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={module === key}
              onClick={() => setModule(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <section hidden={module !== "tasks"} aria-label="任务详情">
          <h4>任务</h4>
          {selected < today && (
            <p className="calendar-note">
              历史状态可能不完整；仅显示当前未完成任务。
            </p>
          )}
          {carried.length > 0 && (
            <>
              <h5>逾期未完成</h5>
              {taskList(carried)}
            </>
          )}
          {dated.length ? (
            taskList(dated)
          ) : (
            <p className="calendar-empty-day">当天没有待办截止任务。</p>
          )}
          <UndatedTasksDock
            tasks={allUndated}
            today={today}
            selected={selected}
            onTask={onTask}
            onScheduleTask={onScheduleTask}
            onTasks={onTasks}
          />
          {!dated.length &&
            !carried.length &&
            allUndated.length === 0 &&
            onTasks && (
              <button
                className="calendar-secondary"
                type="button"
                onClick={onTasks}
              >
                查看任务中心
              </button>
            )}
        </section>
        <section hidden={module !== "practice"} aria-label="练习详情">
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
        <section hidden={module !== "review"} aria-label="复习详情">
          <h4>建议复习</h4>
          {!calendar || calendar.reviewCoverage === "loading" ? (
            <p className="calendar-status" role="status">
              正在读取复习建议…
            </p>
          ) : calendar.reviewCoverage === "unavailable" ? (
            <p className="calendar-status">复习建议暂不可用。</p>
          ) : reviews.length ? (
            <>
              <button
                className="calendar-start"
                type="button"
                disabled={reviewBusy || !firstReview}
                onClick={() => firstReview && onReview(firstReview)}
              >
                开始复习
              </button>
              <ul className="calendar-items">
                {reviews.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      disabled={
                        reviewBusy ||
                        item.legacyStatus === "previous" ||
                        item.legacyStatus === "uncertain"
                      }
                      onClick={() => onReview(item)}
                    >
                      <strong>{item.title}</strong>
                      <span>
                        {item.reason}
                        {item.deferred
                          ? ` · ${item.scheduledDate ? "原安排" : "原建议"} ${item.scheduledDate ?? item.originalDate}，${item.deferReason === "capacity" ? "因每日安排较多顺延" : "已结转"}`
                          : ""}
                      </span>
                    </button>
                    {item.legacyStatus === "previous" ||
                    item.legacyStatus === "uncertain" ? (
                      <div>
                        <p>
                          {item.legacyStatus === "previous"
                            ? "有一项早期复习安排，请先核对。"
                            : "可能存在旧复习安排，请先核对。"}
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
                      </div>
                    ) : item.scheduled ? (
                      tasks.find(
                        (task) => taskRouteId(task) === item.taskId,
                      ) ? (
                        <button
                          type="button"
                          data-task-open={item.taskId}
                          onClick={() =>
                            onTask(
                              tasks.find(
                                (task) => taskRouteId(task) === item.taskId,
                              )!,
                            )
                          }
                        >
                          在任务中心查看
                        </button>
                      ) : (
                        <p>已加入任务中心</p>
                      )
                    ) : (
                      onSchedule && (
                        <details>
                          <summary>加入任务中心</summary>
                          <label>
                            安排日期{" "}
                            <input
                              type="date"
                              value={scheduleDates[item.id] ?? item.date}
                              disabled={scheduleBusy}
                              onChange={(event) =>
                                setScheduleDates((current) => ({
                                  ...current,
                                  [item.id]: event.target.value,
                                }))
                              }
                            />
                          </label>{" "}
                          <button
                            type="button"
                            disabled={scheduleBusy}
                            onClick={() =>
                              onSchedule(
                                item,
                                scheduleDates[item.id] ?? item.date,
                              )
                            }
                          >
                            保存安排
                          </button>
                        </details>
                      )
                    )}
                  </li>
                ))}
              </ul>
              {calendar.reviewCoverage === "partial" && (
                <p>记录覆盖不完整，仅显示可核实的复习建议。</p>
              )}
            </>
          ) : calendar.reviewCoverage === "partial" ? (
            <p className="calendar-status">
              记录覆盖不完整，暂未找到可核实的复习建议。
            </p>
          ) : (
            <p className="calendar-status">当天暂无复习建议。</p>
          )}
          <div className="calendar-controls">
            {settings}
            <details>
              <summary>复习规则</summary>
              <p>
                不会或答错，尽快再练；独立答对，间隔逐渐拉长。看过提示后需要独立确认；反馈未完成时等待结果。
              </p>
            </details>
          </div>
        </section>
      </div>
    </section>
  );
}
