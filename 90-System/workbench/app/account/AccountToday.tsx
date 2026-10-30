"use client";

import { useId, useState, useRef, useEffect } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { taskDuePresentation } from "@/lib/task-due-time.mjs";
import { taskRouteId } from "@/lib/workbench-state.mjs";
import { taskCourseLabel, taskPublicId } from "@/lib/task-course-label";
import type { Data, Task } from "@/lib/workbench-types";
import type { ReactNode } from "react";

export type AccountTodayProps = {
  data: Data;
  onTask: (task: Task) => void;
  onTasks: () => void;
  onToggleComplete?: (task: Task) => Promise<boolean | void> | void;
  continuation?: ReactNode;
  calendar?: ReactNode;
};

export function AccountToday({
  data,
  onTask,
  onTasks,
  onToggleComplete,
  continuation,
  calendar,
}: AccountTodayProps) {
  const id = useId();
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; task: Task } | null>(
    null,
  );
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  const handleToggleComplete = async (task: Task) => {
    if (!onToggleComplete || busyTaskId) return;
    const routeId = taskRouteId(task);
    setBusyTaskId(routeId);
    try {
      await onToggleComplete(task);
      if (toastTimer.current) clearTimeout(toastTimer.current);
      setToast({ message: `已完成 “${task.title}”`, task });
      toastTimer.current = setTimeout(() => {
        setToast(null);
      }, 6000);
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleUndo = async () => {
    if (!toast || !onToggleComplete || busyTaskId) return;
    const task = toast.task;
    setToast(null);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setBusyTaskId(taskRouteId(task));
    try {
      await onToggleComplete(task);
    } finally {
      setBusyTaskId(null);
    }
  };

  const readAt = taskDuePresentation(data.readAt);
  const pending = data.tasks
    .filter((task) => !task.completed && !task.archived)
    .map((task) => ({ task, due: taskDuePresentation(task.due) }))
    .sort((a, b) => {
      const order = (due: typeof a.due) =>
        due
          ? due.allDay
            ? `${due.date}T23:59:59.999`
            : due.sortKey
          : "\uffff";
      return order(a.due).localeCompare(order(b.due));
    });
  const overdue = (item: (typeof pending)[number]) =>
    !!item.due &&
    (item.due.date < data.today ||
      (!item.due.allDay &&
        item.due.date === data.today &&
        readAt?.date === data.today &&
        item.due.sortKey < readAt.sortKey));
  const groups = [
    { label: "逾期", items: pending.filter(overdue) },
    {
      label: "今日",
      items: pending.filter(
        (item) => !overdue(item) && item.due?.date === data.today,
      ),
    },
    {
      label: "之后",
      items: pending.filter(
        (item) => !overdue(item) && item.due?.date !== data.today,
      ),
    },
  ];

  return (
    <section className="today-workspace" aria-label="今日学习">
      {calendar}
      <section
        className="today-surface today-current-learning"
        aria-label="本次学习"
      >
        <h2>本次学习</h2>
        {continuation || (
          <div className="today-continuation">
            <p role="status">正在确认练习权限，暂时无法读取进度。</p>
          </div>
        )}
      </section>
      <section
        className="today-tasks today-surface"
        aria-labelledby={`${id}-tasks`}
      >
        <header className="today-section-heading">
          <div>
            <h2 id={`${id}-tasks`}>学习任务</h2>
            <p>
              {pending.length ? "按截止时间排列，展开可查看其余任务。" : ""}
            </p>
          </div>
          <Button variant="ghost" className="today-all-tasks" onClick={onTasks}>
            全部任务
            <ArrowRight aria-hidden="true" />
          </Button>
        </header>
        {pending.length ? (
          <>
            {groups
              .filter((group) => group.items.length > 0)
              .map((group) => {
                const renderItems = (items: typeof pending) => (
                  <ul className="today-task-list">
                    {items.map((item, index) => {
                      const { task, due } = item;
                      const course = taskCourseLabel(task, data.courses);
                      const taskId = taskPublicId(task);
                      const routeId = taskRouteId(task);
                      const isBusy = busyTaskId === routeId;
                      return (
                        <li
                          key={task.pageId || task.id || index}
                          className="today-task-row"
                        >
                          {onToggleComplete ? (
                            <button
                              type="button"
                              className={`today-task-check-circle${isBusy ? " is-busy" : ""}`}
                              title="点击标记完成"
                              aria-label={`标记完成：${task.title}`}
                              disabled={isBusy}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleComplete(task);
                              }}
                            >
                              <span
                                className="today-task-check-mark"
                                aria-hidden="true"
                              >
                                {isBusy ? "…" : "✓"}
                              </span>
                            </button>
                          ) : (
                            <span
                              className="today-task-number"
                              aria-hidden="true"
                            >
                              {String(index + 1).padStart(2, "0")}
                            </span>
                          )}
                          <button
                            type="button"
                            className="today-task-open"
                            data-task-open={routeId}
                            onClick={() => onTask(task)}
                            aria-label={`查看任务：${task.title}`}
                          >
                            <span className="today-task-copy">
                              <strong>{task.title}</strong>
                              <span className="today-task-meta">
                                <span
                                  className={
                                    overdue(item)
                                      ? "today-overdue"
                                      : due?.date === data.today
                                        ? "today-due"
                                        : undefined
                                  }
                                >
                                  {overdue(item)
                                    ? "已逾期 · "
                                    : due?.date === data.today
                                      ? "今天 · "
                                      : ""}
                                  {due
                                    ? `${due.date.slice(5).replace("-", "/")}${due.time ? ` ${due.time}` : " 全天"}`
                                    : "未设截止"}
                                </span>
                                {course && <span>{course}</span>}
                                {task.optional && <span>按需</span>}
                                {taskId && <span>{taskId}</span>}
                              </span>
                            </span>
                            <ArrowRight
                              className="today-row-arrow"
                              size={17}
                              aria-hidden="true"
                            />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                );
                const limit = group.label === "今日" ? 5 : 3;
                return (
                  <section
                    key={group.label}
                    className="today-task-group"
                    aria-label={`${group.label}任务`}
                  >
                    <h3>
                      {group.label} · {group.items.length} 项
                    </h3>
                    {group.items.length ? (
                      <>
                        {renderItems(group.items.slice(0, limit))}
                        {group.items.length > limit && (
                          <details className="today-task-disclosure">
                            <summary>
                              展开其余 {group.items.length - limit} 项
                              {group.label}
                              任务
                            </summary>
                            {renderItems(group.items.slice(limit))}
                          </details>
                        )}
                      </>
                    ) : (
                      <p>暂无{group.label}任务。</p>
                    )}
                  </section>
                );
              })}
          </>
        ) : (
          <p className="today-empty-line">
            暂无待办任务。可在任务中心安排下一步。
          </p>
        )}
      </section>
      {toast && (
        <aside className="today-task-toast" role="status" aria-live="polite">
          <span>{toast.message}</span>
          <button
            type="button"
            className="today-task-toast-undo"
            onClick={handleUndo}
          >
            撤销
          </button>
        </aside>
      )}
    </section>
  );
}
