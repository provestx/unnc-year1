"use client";

import {
  UndatedTasksDock,
  type UndatedTasksDockProps,
} from "./UndatedTasksDock";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { taskDuePresentation } from "@/lib/task-due-time.mjs";
import { taskRouteId } from "@/lib/workbench-state.mjs";
import {
  calendarTaskSource,
  projectCalendarActivity,
  type CalendarProvenance,
  type CalendarActivityDay,
} from "@/lib/learning/calendar-provenance";
import type { Task } from "@/lib/workbench-types";
import "./today-calendar.css";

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
  scheduledDate?: string;
  taskId?: string;
  legacyStatus?: "verified" | "previous" | "uncertain";
  legacyTaskId?: string;
  materialVersionId: string;
  sessionId: string;
  answerId: string;
};
export type CalendarData = {
  provenance?: CalendarProvenance;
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
  taskActions,
  onScheduleTask,
  isTaskAvailable,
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
  taskActions?: (task: Task) => ReactNode;
  onScheduleTask?: UndatedTasksDockProps["onScheduleTask"];
  isTaskAvailable?: (task: Task) => boolean;
}) {
  const [selected, setSelectedState] = useState(initialView?.selected ?? today);
  const [mobileMonth, setMobileMonth] = useState(false);
  const [desktopWeek, setDesktopWeek] = useState(false);
  const setSelected = (day: string) => {
    setSelectedState(day);
    onViewChange?.({ selected: day, module: "tasks" });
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
  const activityByDay = calendar?.provenance
    ? projectCalendarActivity(calendar.activity, calendar.provenance)
    : {};
  const eligibleReviews = calendar?.provenance
    ? calendar.reviews.filter(
        (item) =>
          calendar.provenance!.activeSessionIds.includes(item.sessionId) &&
          calendar.provenance!.materials.some(
            (material) => material.materialVersionId === item.materialVersionId,
          ),
      )
    : [];
  const pending = tasks
    .filter(
      (task) =>
        !task.archived &&
        !task.completed &&
        calendarTaskSource(task, calendar?.provenance).visible,
    )
    .sort((a, b) =>
      (taskDuePresentation(a.due)?.sortKey ?? "\uffff").localeCompare(
        taskDuePresentation(b.due)?.sortKey ?? "\uffff",
      ),
    );
  const dated = pending.filter(
    (task) =>
      !task.reviewLink && taskDuePresentation(task.due)?.date === selected,
  );
  const reviewTasks = pending.filter(
    (task) =>
      task.reviewLink && taskDuePresentation(task.due)?.date === selected,
  );
  const carried =
    selected === today
      ? pending.filter((task) => {
          const due = taskDuePresentation(task.due);
          return !task.reviewLink && !!due && due.date < today;
        })
      : [];
  const earlierReviews =
    selected === today
      ? pending.filter((task) => {
          const due = taskDuePresentation(task.due);
          return !!task.reviewLink && !!due && due.date < today;
        })
      : [];
  const undated =
    selected === today
      ? pending.filter((task) => !taskDuePresentation(task.due))
      : [];
  const activity = activityByDay[selected];
  const activityDetails = activity
    ? ([
        ["最新标记不会", activity.dontKnow],
        ["待反馈", activity.pending],
        ["提示补练", activity.guidedAnswered],
        ["补练待反馈", activity.guidedPending],
      ] as const)
    : [];
  const reviews = eligibleReviews.filter((item) => item.date === selected);
  const firstReview = reviews.find(
    (item) =>
      item.legacyStatus !== "previous" && item.legacyStatus !== "uncertain",
  );
  const renderDays = (days: string[]) =>
    days.map((day) => {
      const dayTasks = pending.filter(
        (task) => taskDuePresentation(task.due)?.date === day,
      );
      const dayReviews = eligibleReviews.filter((r) => r.date === day);
      const dayActivity = activityByDay[day];
      const deadlines = dayTasks.filter((task) => !task.reviewLink);
      const reviewCount =
        dayReviews.length +
        dayTasks.filter(
          (task) =>
            task.reviewLink &&
            !dayReviews.some((r) => r.taskId === taskRouteId(task)),
        ).length;
      const nextTime = deadlines
        .map((task) => taskDuePresentation(task.due)?.time)
        .find(Boolean);
      const pills = [
        ...(deadlines.length
          ? [
              {
                kind: "ddl",
                text: `DDL ${deadlines.length} 项${nextTime ? ` · ${nextTime}` : ""}`,
              },
            ]
          : []),
        ...(reviewCount
          ? [{ kind: "review", text: `复习 ${reviewCount} 项` }]
          : []),
        ...(dayActivity && dayActivity.answered + dayActivity.guidedAnswered > 0
          ? [
              {
                kind: "practice",
                text: `已练 ${dayActivity.answered + dayActivity.guidedAnswered} 题`,
              },
            ]
          : []),
      ];
      const count = dayTasks.length;
      return (
        <button
          key={day}
          type="button"
          className={`calendar-day${day === selected ? " is-selected" : ""}${day.slice(0, 7) !== month.slice(0, 7) ? " is-outside" : ""}`}
          aria-pressed={day === selected}
          aria-label={`${day}${day === today ? " 今天" : ""}${count ? `，${count} 项任务` : ""}${dayReviews.length ? `，${dayReviews.length} 项复习` : ""}${dayActivity ? `，已练 ${dayActivity.answered + dayActivity.guidedAnswered} 题` : ""}`}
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
                {pill.text}
              </span>
            ))}
            {pills.length > 2 && (
              <span className="calendar-more">+{pills.length - 2} 项</span>
            )}
          </span>
        </button>
      );
    });
  const taskList = (rows: Task[]) => (
    <ul className="calendar-items">
      {rows.map((task, i) => (
        <li className="calendar-task-row" key={task.pageId || task.id || i}>
          {taskActions?.(task)}
          <button
            type="button"
            data-task-open={taskRouteId(task)}
            onClick={() => onTask(task)}
          >
            {task.title}
            <span>{calendarTaskSource(task, calendar?.provenance).label}</span>
            <span>
              {taskDuePresentation(task.due)?.display ?? "未安排日期"}
              {task.due &&
                ` · ${deadlineBasis[taskRouteId(task)] === "source" ? "资料截止" : deadlineBasis[taskRouteId(task)] === "proposed" ? "建议日期" : "截止依据未知"}`}
            </span>
          </button>
        </li>
      ))}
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
        <section aria-label="任务详情">
          <h4>任务</h4>
          {selected < today && (
            <p className="calendar-note">
              历史状态可能不完整；仅显示当前未完成任务。
            </p>
          )}
          {dated.length ? (
            taskList(dated)
          ) : (
            <p>
              {calendar?.provenance
                ? "当天没有待办截止任务。"
                : "正在核对任务来源…"}
            </p>
          )}
          {carried.length > 0 && (
            <details className="calendar-carried">
              <summary>历史逾期需关注 · {carried.length} 项</summary>
              {taskList(carried)}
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
            availableTaskIds={tasks
              .filter(
                (task) =>
                  calendarTaskSource(task, calendar?.provenance).visible,
              )
              .map(taskRouteId)}
            sourceLabel={(task) =>
              calendarTaskSource(task, calendar?.provenance).label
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
        <section aria-label="复习详情">
          <h4>复习</h4>
          {reviewTasks.length > 0 && taskList(reviewTasks)}
          {earlierReviews.length > 0 && (
            <details>
              <summary>较早的复习任务 · {earlierReviews.length} 项</summary>
              {taskList(earlierReviews)}
            </details>
          )}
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
                        来源：
                        {calendar?.provenance?.materials.find(
                          (m) => m.materialVersionId === item.materialVersionId,
                        )?.title ?? "来源待确认"}
                      </span>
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
                      <p>已加入任务中心</p>
                    ) : (
                      onSchedule && (
                        <div className="calendar-scheduling">
                          <button
                            type="button"
                            className="calendar-schedule-primary"
                            disabled={scheduleBusy}
                            onClick={() => onSchedule(item, item.date)}
                          >
                            {scheduleBusy
                              ? "正在安排…"
                              : `按建议安排 · ${item.date}`}
                          </button>
                          <details>
                            <summary>调整日期</summary>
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
                        </div>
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
        <section aria-label="练习详情">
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
