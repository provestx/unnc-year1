"use client";

import { useEffect, useId, useState } from "react";
import quotes from "virtual:study-quotes";
import {
  ArrowRight,
  BookOpen,
  Brain,
  CalendarDays,
  History,
  Target,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { taskDuePresentation } from "@/lib/task-due-time.mjs";
import { taskRouteId } from "@/lib/workbench-state.mjs";
import { taskCourseLabel, taskPublicId } from "@/lib/task-course-label";
import type { Data, RecallMode, Task } from "@/lib/workbench-types";
import type { ReactNode } from "react";

export type AccountTodayProps = {
  data: Data;
  onCourses: () => void;
  onTask: (task: Task) => void;
  onTasks: () => void;
  onPractice: (mode?: RecallMode) => void;
  onHistory: () => void;
  practiceAvailable?: boolean;
  drillAvailable?: boolean;
  continuation?: ReactNode;
};

export function AccountToday({
  data,
  onCourses,
  onTask,
  onTasks,
  onPractice,
  onHistory,
  practiceAvailable = false,
  drillAvailable = false,
  continuation,
}: AccountTodayProps) {
  const id = useId();
  const [quote, setQuote] = useState("");
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (quotes.length)
        setQuote(quotes[Math.floor(Math.random() * quotes.length)]);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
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
  const visible = pending.slice(0, 4);
  const overdue = (item: (typeof pending)[number]) =>
    !!item.due &&
    (item.due.date < data.today ||
      (!item.due.allDay &&
        item.due.date === data.today &&
        readAt?.date === data.today &&
        item.due.sortKey < readAt.sortKey));
  const overdueCount = pending.filter(overdue).length;

  return (
    <section className="today-workspace" aria-label="今日学习">
      {quote && (
        <blockquote className="today-quote" aria-label="今日金句">
          {quote}
        </blockquote>
      )}
      <section
        className="today-tasks today-surface"
        aria-labelledby={`${id}-tasks`}
      >
        <header className="today-section-heading">
          <div>
            <span className="today-eyebrow">
              <CalendarDays size={15} aria-hidden="true" /> 下一步
            </span>
            <h2 id={`${id}-tasks`}>接下来要做</h2>
            <p>
              {pending.length
                ? "按截止时间排序，先处理眼前的事。"
                : "留一点时间，安排下一步。"}
            </p>
          </div>
          <Button variant="ghost" className="today-all-tasks" onClick={onTasks}>
            全部任务
            <ArrowRight aria-hidden="true" />
          </Button>
        </header>
        {visible.length ? (
          <>
            <ul className="today-task-list">
              {visible.map((item, index) => {
                const { task, due } = item;
                const course = taskCourseLabel(task, data.courses);
                const taskId = taskPublicId(task);
                return (
                  <li key={task.pageId || task.id || index}>
                    <button
                      type="button"
                      className="today-task-open"
                      data-task-open={taskRouteId(task)}
                      onClick={() => onTask(task)}
                      aria-label={`查看任务：${task.title}`}
                    >
                      <span className="today-task-number" aria-hidden="true">
                        {String(index + 1).padStart(2, "0")}
                      </span>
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
            <p className="today-task-note">
              {overdueCount > 0 && `${overdueCount} 项已逾期。`}
              {pending.length > visible.length
                ? `还有 ${pending.length - visible.length} 项待办，可在全部任务中查看。`
                : "打开任务查看详情，或更新完成状态。"}
            </p>
          </>
        ) : (
          <div className="today-empty">
            <span className="today-empty-icon">
              <CalendarDays size={23} aria-hidden="true" />
            </span>
            <div>
              <h3>暂时没有待办任务</h3>
              <p>可以去任务中心安排学习，也可以从下面进入练习。</p>
            </div>
          </div>
        )}
      </section>

      <div className="today-learning-grid">
        <section
          className="today-practice today-surface"
          aria-labelledby={`${id}-practice`}
        >
          <header className="today-section-heading">
            <div>
              <span className="today-eyebrow">
                <Brain size={15} aria-hidden="true" /> 保持学习节奏
              </span>
              <h2 id={`${id}-practice`}>继续学习</h2>
            </div>
          </header>
          {continuation}
          <div className="today-practice-options">
            <div>
              <h3>
                <Target size={18} aria-hidden="true" />
                回忆练习
              </h3>
              <p>独立回忆，结束后查看整轮反馈。</p>
              <Button
                onClick={() => onPractice("recall")}
                disabled={!practiceAvailable}
              >
                进入练习
                <ArrowRight aria-hidden="true" />
              </Button>
            </div>
            <div>
              <h3>
                <Brain size={18} aria-hidden="true" />
                精细追问
              </h3>
              <p>
                {drillAvailable
                  ? "围绕薄弱处，逐步理解并补答。"
                  : "入口确认可用后，即可从这里进入。"}
              </p>
              <Button
                variant="outline"
                onClick={() => onPractice("drill")}
                disabled={!practiceAvailable || !drillAvailable}
              >
                进入追问
                <ArrowRight aria-hidden="true" />
              </Button>
            </div>
          </div>
          {!practiceAvailable && (
            <p className="today-task-note" role="status">
              正在确认练习权限，请稍后重试。
            </p>
          )}
        </section>

        <section
          className="today-library today-surface"
          aria-labelledby={`${id}-library`}
        >
          <span className="today-library-icon">
            <BookOpen size={23} aria-hidden="true" />
          </span>
          <h2 id={`${id}-library`}>课程与资料</h2>
          <p>
            {data.courses.length
              ? "查看课程内容，或上传新的学习资料。"
              : "从课程开始，整理接下来要学的内容。"}
          </p>
          <Button variant="outline" onClick={onCourses}>
            进入课程
            <ArrowRight aria-hidden="true" />
          </Button>
          <Button variant="ghost" className="today-history" onClick={onHistory}>
            <History size={16} aria-hidden="true" />
            练习记录
            <ArrowRight aria-hidden="true" />
          </Button>
        </section>
      </div>
    </section>
  );
}
