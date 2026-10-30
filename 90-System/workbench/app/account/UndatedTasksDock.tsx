"use client";
import { useState, useRef, useEffect, useId } from "react";
import { taskRouteId } from "@/lib/workbench-state.mjs";
import type { Task } from "@/lib/workbench-types";
export type UndatedTasksDockProps = {
  tasks: Task[];
  today: string;
  selected: string;
  onTask: (task: Task) => void;
  onScheduleTask?: (task: Task, due: string | null) => Promise<Task>;
  onTasks?: () => void;
  taskSnapshot?: Task[];
  sourceLabel?: (task: Task) => string;
  isTaskAvailable?: (task: Task) => boolean;
  availableTaskIds?: readonly string[];
};
export function undatedAgeDays(
  savedAt: string | undefined,
  today: string,
): number | null {
  const saved = Date.parse(savedAt ?? "");
  if (!Number.isFinite(saved) || !/^\d{4}-\d{2}-\d{2}$/.test(today))
    return null;
  const day = new Date(saved + 8 * 3600000).toISOString().slice(0, 10);
  return Math.floor(
    (Date.parse(today + "T00:00:00Z") - Date.parse(day + "T00:00:00Z")) /
      86400000,
  );
}
function PendingScheduleRetry({
  task,
  due,
  onRetry,
}: {
  task: Task;
  due: string | null;
  onRetry: (task: Task, due: string | null) => Promise<void>;
}) {
  return (
    <button
      type="button"
      onClick={() => {
        void onRetry(task, due);
      }}
    >
      重试原排期
    </button>
  );
}
export function UndatedTasksDock({
  tasks,
  today,
  selected,
  onTask,
  onScheduleTask,
  onTasks,
  taskSnapshot = [],
  sourceLabel,
  isTaskAvailable,
  availableTaskIds,
}: UndatedTasksDockProps) {
  const pickerId = useId();
  const [datePicker, setDatePicker] = useState<{
    taskId: string;
    date: string;
  } | null>(null);
  const [isOpen, setIsOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [pending, setPending] = useState<
    Record<string, { task: Task; due: string | null }>
  >({});
  const pendingEntries = Object.values(pending);
  const clearPending = (id: string) =>
    setPending((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  const [toast, setToast] = useState<{
    task: Task;
    originalVersion: string | undefined;
    targetDate: string;
  } | null>(null);
  const undoWindow = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null),
    live = useRef(true),
    sending = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      undoWindow.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
  const eligible = tasks.filter(
    (t) => !t.reviewLink && !t.archived && !t.completed && !t.due,
  );
  const tomorrow = new Date(Date.parse(today + "T00:00:00Z") + 86400000)
    .toISOString()
    .slice(0, 10);
  const handleSchedule = async (task: Task, due: string | null) => {
    if (!onScheduleTask || sending.current) return;
    if (isTaskAvailable && !isTaskAvailable(task)) {
      setError("任务来源正在核对或已不可用。");
      return;
    }
    const id = taskRouteId(task),
      prior = pending[id];
    if (prior && prior.due !== due) {
      setError("请先确认这项任务的原排期。");
      return;
    }
    sending.current = true;
    setBusy(true);
    setError("");
    setPending((current) => ({
      ...current,
      [id]: current[id] ?? { task, due },
    }));
    try {
      const saved = await onScheduleTask(task, due);
      if (!live.current) return;
      if (!saved || !saved.version || saved.due !== due)
        throw Error("排期结果尚未确认，请重试原操作。");
      clearPending(id);
      setDatePicker((current) => (current?.taskId === id ? null : current));
      if (timer.current) clearTimeout(timer.current);
      if (due === null) {
        undoWindow.current = false;
        setToast(null);
        setError("已撤销排期。");
      } else {
        setToast({
          task: saved,
          originalVersion: task.version,
          targetDate: due,
        });
        undoWindow.current = true;
        timer.current = setTimeout(() => {
          undoWindow.current = false;
          setToast(null);
        }, 6000);
      }
    } catch (failure) {
      if (
        live.current &&
        failure &&
        typeof failure === "object" &&
        "definite" in failure
      )
        clearPending(id);
      if (live.current)
        setError(
          failure instanceof Error
            ? failure.message
            : "排期结果尚未确认，请重试原操作。",
        );
    } finally {
      sending.current = false;
      if (live.current) setBusy(false);
    }
  };
  const current = toast
    ? taskSnapshot.find((t) => taskRouteId(t) === taskRouteId(toast.task))
    : undefined;
  const changed = !!(
    toast &&
    current &&
    current.version !== toast.task.version &&
    current.version !== toast.originalVersion
  );
  if (!eligible.length && !toast && !pendingEntries.length && !error)
    return null;
  return (
    <div className="undated-dock" aria-label="随身备忘箱">
      <button
        type="button"
        className="undated-dock-header"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className="undated-dock-title">
          <span>随身备忘箱</span>
          <span className="dock-count-badge">{eligible.length}/7</span>
          {eligible.length >= 7 && (
            <span className="dock-cap-pill">建议容量提醒</span>
          )}
        </span>
        <span>{isOpen ? "收起" : "展开"}</span>
      </button>
      {isOpen && (
        <>
          <p className="calendar-note">七项是整理提示，不限制添加或安排。</p>
          <ul className="dock-items-list">
            {eligible.map((task) => (
              <li key={taskRouteId(task)} className="dock-item">
                <div className="dock-item-main">
                  <button
                    type="button"
                    className="dock-item-btn"
                    data-task-open={taskRouteId(task)}
                    onClick={() => onTask(task)}
                  >
                    {task.title}
                  </button>
                  <span className="dock-item-status">未安排</span>
                </div>
                <div className="dock-item-meta">
                  <p className="dock-item-source">
                    {sourceLabel?.(task) ?? "来源待确认"}
                  </p>
                  {(undatedAgeDays(task.savedAt, today) ?? -1) >= 14 && (
                    <p className="dock-stagnant-badge">
                      距上次保存已满两周，尚未安排
                    </p>
                  )}
                </div>
                <div className="dock-schedule-actions">
                  <button
                    type="button"
                    className="dock-pill"
                    disabled={
                      busy || !onScheduleTask || !!pending[taskRouteId(task)]
                    }
                    onClick={() => void handleSchedule(task, today)}
                  >
                    纳入今日
                  </button>
                  <button
                    type="button"
                    className="dock-pill"
                    disabled={
                      busy || !onScheduleTask || !!pending[taskRouteId(task)]
                    }
                    onClick={() => void handleSchedule(task, tomorrow)}
                  >
                    纳入明天
                  </button>
                  <button
                    type="button"
                    className="dock-pill"
                    aria-expanded={datePicker?.taskId === taskRouteId(task)}
                    disabled={
                      busy || !onScheduleTask || !!pending[taskRouteId(task)]
                    }
                    onClick={() =>
                      setDatePicker({ taskId: taskRouteId(task), date: "" })
                    }
                  >
                    其他日期
                  </button>
                  {selected !== today && selected !== tomorrow && (
                    <button
                      type="button"
                      disabled={
                        busy || !onScheduleTask || !!pending[taskRouteId(task)]
                      }
                      onClick={() => void handleSchedule(task, selected)}
                    >
                      安排至所选日
                    </button>
                  )}
                </div>
                {datePicker && datePicker.taskId === taskRouteId(task) && (
                  <form
                    className="dock-date-picker"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (datePicker.date)
                        void handleSchedule(task, datePicker.date);
                    }}
                  >
                    <label htmlFor={pickerId}>安排日期</label>
                    <input
                      id={pickerId}
                      type="date"
                      required
                      value={datePicker.date}
                      disabled={busy || !!pending[taskRouteId(task)]}
                      onChange={(event) =>
                        setDatePicker({
                          taskId: taskRouteId(task),
                          date: event.target.value,
                        })
                      }
                    />
                    <div>
                      <button
                        type="submit"
                        className="dock-pill"
                        disabled={
                          busy ||
                          !datePicker.date ||
                          !!pending[taskRouteId(task)]
                        }
                      >
                        确认安排
                      </button>
                      <button
                        type="button"
                        className="dock-pill"
                        onClick={() => setDatePicker(null)}
                      >
                        取消
                      </button>
                    </div>
                  </form>
                )}
              </li>
            ))}
          </ul>
          {onTasks && (
            <button type="button" onClick={onTasks}>
              查看任务中心
            </button>
          )}
        </>
      )}
      {busy && <p role="status">正在确认排期…</p>}
      {error && <p role="status">{error}</p>}
      {!busy &&
        pendingEntries
          .filter((entry) => !isTaskAvailable || isTaskAvailable(entry.task))
          .map((entry) => (
            <div key={taskRouteId(entry.task)}>
              <span>{entry.task.title}</span>
              <PendingScheduleRetry
                task={entry.task}
                due={entry.due}
                onRetry={handleSchedule}
              />
            </div>
          ))}
      {toast &&
        (!availableTaskIds ||
          availableTaskIds.includes(taskRouteId(toast.task))) && (
          <div className="dock-toast" role="status">
            <span>
              已安排《{toast.task.title}》至 {toast.targetDate}
            </span>
            <button
              type="button"
              className="dock-toast-undo"
              disabled={busy || changed}
              onClick={() => {
                if (!undoWindow.current) {
                  setToast(null);
                  return;
                }
                void handleSchedule(toast.task, null);
              }}
            >
              撤销排期
            </button>
            {changed && <span>任务已更新，请在任务中心调整。</span>}
          </div>
        )}
    </div>
  );
}
