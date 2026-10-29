"use client";

import { useMemo, useState } from "react";
import { taskDuePresentation } from "@/lib/task-due-time.mjs";
import type { Task } from "@/lib/workbench-types";
import "./today-calendar.css";

type DayActivity = { answered: number; dontKnow: number; pending: number };
type ReviewItem = {
  id: string;
  title: string;
  reason: string;
  date: string;
  materialVersionId: string;
};
export type CalendarData = {
  activity: Record<string, DayActivity>;
  reviews: ReviewItem[];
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
}: {
  today: string;
  tasks: Task[];
  calendar: CalendarData | null;
  onTask: (task: Task) => void;
  onReview: (materialVersionId: string) => void;
}) {
  const [selected, setSelected] = useState(today);
  const [mobileMonth, setMobileMonth] = useState(false);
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
  const week = useMemo(
    () => Array.from({ length: 7 }, (_, i) => shift(weekStart(selected), i)),
    [selected],
  );
  const selectMonth = (delta: number) => {
    const date = dateOf(month);
    date.setUTCMonth(date.getUTCMonth() + delta);
    setSelected(stamp(date));
  };
  const pending = tasks.filter((task) => !task.archived && !task.completed);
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
  const undated =
    selected === today
      ? pending.filter((task) => !taskDuePresentation(task.due))
      : [];
  const activity = calendar?.activity[selected];
  const reviews =
    calendar?.reviews.filter((item) => item.date === selected) ?? [];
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
  const taskList = (rows: Task[]) => (
    <ul className="calendar-items">
      {rows.map((task, i) => (
        <li key={task.pageId || task.id || i}>
          <button type="button" onClick={() => onTask(task)}>
            {task.title}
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
          className={`calendar-days calendar-month${mobileMonth ? " is-expanded" : ""}`}
        >
          {renderDays(monthDays)}
        </div>
        <div
          className={`calendar-days calendar-week${mobileMonth ? " is-hidden" : ""}`}
        >
          {renderDays(week)}
        </div>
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
        <h3>{selected === today ? "今天" : selected}的安排</h3>
        {selected < today && (
          <p>历史任务状态可能不完整，以下为当前仍未完成的截止任务。</p>
        )}
        <section>
          <h4>任务</h4>
          {dated.length ? taskList(dated) : <p>当天没有待办截止任务。</p>}
          {carried.length > 0 && (
            <>
              <h5>逾期未完成</h5>
              {taskList(carried)}
            </>
          )}
          {undated.length > 0 && (
            <>
              <h5>未安排日期</h5>
              {taskList(undated)}
            </>
          )}
        </section>
        <section>
          <h4>练习</h4>
          {!calendar ? (
            <p>练习记录暂不可用。</p>
          ) : selected > today ? (
            <p>尚未发生。</p>
          ) : activity ? (
            <p>
              已保存作答 {activity.answered} 题 · 标记不会 {activity.dontKnow}{" "}
              题 · 待反馈 {activity.pending} 题
            </p>
          ) : (
            <p>当天没有保存作答。</p>
          )}
        </section>
        <section>
          <h4>建议复习</h4>
          {!calendar ? (
            <p>复习建议暂不可用。</p>
          ) : reviews.length ? (
            <ul className="calendar-items">
              {reviews.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onReview(item.materialVersionId)}
                  >
                    <strong>{item.title}</strong>
                    <span>{item.reason} · 开始复习</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>当天暂无复习建议。</p>
          )}
          <details>
            <summary>复习规则</summary>
            <p>
              不会或答错，尽快再练；独立答对，间隔逐渐拉长。看过提示后需要独立确认；反馈未完成时等待结果。
            </p>
          </details>
        </section>
      </div>
    </section>
  );
}
