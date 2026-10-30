"use client";

import { useState, useRef, useEffect } from "react";
import { taskRouteId } from "@/lib/workbench-state.mjs";
import type { Task } from "@/lib/workbench-types";

export type UndatedTasksDockProps = {
  tasks: Task[];
  today: string;
  selected: string;
  onTask: (task: Task) => void;
  onScheduleTask?: (
    task: Task,
    newDue: string | null,
  ) => Promise<boolean | void> | void;
  onTasks?: () => void;
};

function shift(day: string, offset: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

export function UndatedTasksDock({
  tasks,
  today,
  selected,
  onTask,
  onScheduleTask,
  onTasks,
}: UndatedTasksDockProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [scheduledToast, setScheduledToast] = useState<{
    task: Task;
    previousDue: string | null;
    targetDate: string;
  } | null>(null);
  const toastTimerRef = useRef<NodeJS.Timeout | null>(null);

  const tomorrow = shift(today, 1);
  const isCapReached = tasks.length >= 7;

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const handleSchedule = async (task: Task, targetDate: string) => {
    const previousDue = task.due ?? null;
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);

    setScheduledToast({
      task,
      previousDue,
      targetDate,
    });

    toastTimerRef.current = setTimeout(() => {
      setScheduledToast(null);
    }, 6000);

    if (onScheduleTask) {
      await onScheduleTask(task, targetDate);
    }
  };

  const handleUndo = async () => {
    if (!scheduledToast) return;
    const { task, previousDue } = scheduledToast;
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setScheduledToast(null);

    if (onScheduleTask) {
      await onScheduleTask(task, previousDue);
    }
  };

  if (tasks.length === 0) {
    return null;
  }

  return (
    <div className="undated-dock" aria-label="随身备忘箱">
      <button
        type="button"
        className="undated-dock-header"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className="undated-dock-title">
          <span>📦 随身备忘箱</span>
          <span className="dock-count-badge">{tasks.length}/7</span>
          {isCapReached && (
            <span className="dock-cap-pill">已达上限 (7项)</span>
          )}
        </span>
        <span className="undated-dock-toggle-icon" aria-hidden="true">
          {isOpen ? "收起 ▲" : "展开 ▼"}
        </span>
      </button>

      {isCapReached && isOpen && (
        <div className="dock-cap-banner" role="status">
          随身备忘箱已满（7项）。为保证学业专注度，请先处理、排期或归档现有备忘。
        </div>
      )}

      {isOpen && (
        <ul className="dock-items-list">
          {tasks.slice(0, 7).map((task, i) => {
            const isStagnant = (() => {
              if (!task.savedAt) return false;
              const saved = Date.parse(task.savedAt);
              if (isNaN(saved)) return false;
              return Date.now() - saved > 14 * 24 * 60 * 60 * 1000;
            })();

            return (
              <li key={task.pageId || task.id || i} className="dock-item">
                <div className="dock-item-main">
                  <button
                    type="button"
                    className="dock-item-btn"
                    data-task-open={taskRouteId(task)}
                    onClick={() => onTask(task)}
                  >
                    {task.title}
                  </button>
                </div>

                <div className="dock-item-meta">
                  {task.course && (
                    <span className="dock-course-pill">{task.course}</span>
                  )}
                  {task.optional && (
                    <span className="dock-tag-optional">按需</span>
                  )}
                  {isStagnant && (
                    <span
                      className="dock-stagnant-badge"
                      title="该事项已连续创建/静置超两周未安排"
                    >
                      ⚠️ 静置超两周
                    </span>
                  )}
                </div>

                <div className="dock-schedule-actions">
                  <span className="dock-schedule-label">快捷排期：</span>
                  <button
                    type="button"
                    className="dock-pill dock-pill-today"
                    title={`安排至今天 (${today})`}
                    onClick={() => handleSchedule(task, today)}
                  >
                    纳入今日
                  </button>
                  <button
                    type="button"
                    className="dock-pill dock-pill-tomorrow"
                    title={`安排至明天 (${tomorrow})`}
                    onClick={() => handleSchedule(task, tomorrow)}
                  >
                    纳入明天
                  </button>
                  {selected !== today && selected !== tomorrow && (
                    <button
                      type="button"
                      className="dock-pill dock-pill-selected"
                      title={`安排至当前选中日期 (${selected})`}
                      onClick={() => handleSchedule(task, selected)}
                    >
                      安排至所选日
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {scheduledToast && (
        <div className="dock-toast" role="status">
          <span>
            已安排《{scheduledToast.task.title}》至 {scheduledToast.targetDate}
          </span>
          <button
            type="button"
            className="dock-toast-undo"
            onClick={handleUndo}
          >
            撤销排期
          </button>
        </div>
      )}
    </div>
  );
}
