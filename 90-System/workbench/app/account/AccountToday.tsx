"use client";
import { CourseFolioItem, StudioSplitLayout } from "@/components/ui/studio";
import { courseTone, CourseSprig } from "@/components/course-sprig";

import { TodayResumeProvider } from "./TodayResume";
import { TaskCompletion } from "./TaskCompletion";
import type { TrustedPrincipal } from "@/lib/stage2-contracts";
import { useId, useMemo } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { taskDuePresentation } from "@/lib/task-due-time.mjs";
import { taskRouteId } from "@/lib/workbench-state.mjs";
import { taskCourseLabel, taskPublicId } from "@/lib/task-course-label";
import type { Data, Task } from "@/lib/workbench-types";
import type { ReactNode } from "react";

export type AccountTodayProps = {
  hidden?: boolean;
  data: Data;
  principal?: TrustedPrincipal | null;
  csrfToken?: string;
  onChanged?: () => void;
  onTask: (task: Task) => void;
  onTasks: () => void;
  onCourse?: (courseId: string) => void;
  onCourses?: () => void;
  continuation?: ReactNode;
  calendar?: ReactNode;
};

function formatShelfSemester(semester?: string): string {
  const value = semester?.trim();
  if (!value) return "";
  if (/^\d+$/.test(value)) return `第 ${value} 学期`;
  return value;
}

export function AccountToday({
  hidden = false,
  data,
  principal,
  csrfToken,
  onChanged,
  onTask,
  onTasks,
  onCourse,
  onCourses,
  continuation,
  calendar,
}: AccountTodayProps) {
  const id = useId();
  const hasCalendar = Boolean(calendar);
  const { pending, groups } = useMemo(() => {
    if (hasCalendar) return { pending: [], groups: [] };
    const readAt = taskDuePresentation(data.readAt);
    const pending = data.tasks
      .filter((task) => !task.completed && !task.archived)
      .map((task) => {
        const due = taskDuePresentation(task.due);
        const overdue =
          !!due &&
          (due.date < data.today ||
            (!due.allDay &&
              due.date === data.today &&
              readAt?.date === data.today &&
              due.sortKey < readAt.sortKey));
        return { task, due, overdue };
      })
      .sort((a, b) => {
        const order = (due: typeof a.due) =>
          due
            ? due.allDay
              ? `${due.date}T23:59:59.999`
              : due.sortKey
            : "\uffff";
        return order(a.due).localeCompare(order(b.due));
      });
    return {
      pending,
      groups: [
        { label: "逾期", items: pending.filter((item) => item.overdue) },
        {
          label: "今日",
          items: pending.filter(
            (item) => !item.overdue && item.due?.date === data.today,
          ),
        },
        {
          label: "之后",
          items: pending.filter(
            (item) => !item.overdue && item.due?.date !== data.today,
          ),
        },
      ],
    };
  }, [data.tasks, data.today, data.readAt, hasCalendar]);

  const overdueCount = groups[0]?.items.length ?? 0;
  const todayDueCount = groups[1]?.items.length ?? 0;
  const courseCount = data.courses.length;

  const resumeSection = (
    <section
      id={id + "-resume"}
      tabIndex={-1}
      className="today-surface today-current-learning studio-flow-anchor studio-flow-bookmark"
      aria-label="本次学习"
    >
      <div className="today-card-header">
        <h2>自习书签</h2>
      </div>
      {continuation || (
        <div className="today-continuation">
          <p role="status">正在连接学习服务…</p>
          <p className="today-continuation-hint">
            你可以先从左侧查看待办安排，或从下方书架直接翻开课程讲义。
          </p>
        </div>
      )}
    </section>
  );

  const bookshelfSection = (
    <section
      id={id + "-shelf"}
      tabIndex={-1}
      className="today-surface today-bookshelf studio-flow-anchor studio-flow-shelf"
    >
      <header className="today-section-heading">
        <div>
          <h2>课程书架</h2>
          <p>
            {data.courses.length
              ? `共 ${data.courses.length} 门在修课程`
              : "尚未添加课程"}
          </p>
        </div>
        {onCourses && (
          <Button
            variant="ghost"
            className="today-all-tasks"
            onClick={onCourses}
          >
            全部课程
            <ArrowRight aria-hidden="true" />
          </Button>
        )}
      </header>
      {data.courses.length ? (
        <ul className="today-shelf-list">
          {data.courses.slice(0, 6).map((course) => {
            const tone = courseTone(course.id);
            const sem = formatShelfSemester(course.semester);
            return (
              <li key={course.id}>
                <CourseFolioItem
                  compact
                  title={<strong>{course.name}</strong>}
                  code={course.code}
                  semester={sem}
                  sprig={<CourseSprig tone={tone} />}
                  toneIndex={([0, 1, 2, 3, 4, 5] as const)[tone % 6]}
                  className="today-shelf-book"
                  data-spine-tone={tone}
                  onClick={() =>
                    onCourse ? onCourse(course.id) : onCourses?.()
                  }
                />
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="today-empty-line">前往「课程与资料」新建你的第一门课。</p>
      )}
    </section>
  );

  if (calendar) {
    return (
      <section
        className="today-workspace has-big-calendar today-desk-spread"
        aria-label="今日学习"
        hidden={hidden}
      >
        <TodayResumeProvider>
          <StudioSplitLayout
            className="today-desk-grid"
            ratio="desk"
            asideDivider={false}
            stickyAside
            primary={
              <div
                className="today-calendar-stage studio-flow-anchor"
                tabIndex={-1}
                id={id + "-agenda"}
              >
                {calendar}
              </div>
            }
            aside={
              <aside
                className="today-desk-rail"
                aria-label="自习书签与课程书架"
              >
                {resumeSection}
                {courseCount > 0 && (
                  <details className="today-shelf-disclosure">
                    <summary>课程书架 · {courseCount} 门</summary>
                    {bookshelfSection}
                  </details>
                )}
              </aside>
            }
          />
        </TodayResumeProvider>
      </section>
    );
  }

  return (
    <section className="today-workspace" aria-label="今日学习" hidden={hidden}>
      <div className="today-desk-summary" aria-label="书桌概览">
        <span className="today-desk-stat">
          <strong>{courseCount}</strong> 门在修课程
        </span>
        <span className="today-desk-divider" aria-hidden="true">
          ·
        </span>
        <span className="today-desk-stat">
          <strong>{pending.length}</strong> 项待办任务
        </span>
        {overdueCount > 0 && (
          <>
            <span className="today-desk-divider" aria-hidden="true">
              ·
            </span>
            <span className="today-desk-stat is-urgent">
              <strong>{overdueCount}</strong> 项需优先处理
            </span>
          </>
        )}
        {overdueCount === 0 && todayDueCount > 0 && (
          <>
            <span className="today-desk-divider" aria-hidden="true">
              ·
            </span>
            <span className="today-desk-stat is-today">
              <strong>{todayDueCount}</strong> 项今日截止
            </span>
          </>
        )}
      </div>
      <div className="today-primary-col">
        <section
          className="today-tasks today-surface"
          aria-labelledby={`${id}-tasks`}
        >
          <header className="today-section-heading">
            <div>
              <h2 id={`${id}-tasks`}>学习任务</h2>
              <p>{pending.length ? "按截止时间排列。" : ""}</p>
            </div>
            <Button
              variant="ghost"
              className="today-all-tasks"
              onClick={onTasks}
            >
              全部任务
              <ArrowRight aria-hidden="true" />
            </Button>
          </header>
          {pending.length ? (
            <>
              {groups
                .filter((group) => group.items.length > 0)
                .map((group) => {
                  const renderItems = (items: typeof pending, start = 0) => (
                    <ul className="today-task-list">
                      {items.map((item, index) => {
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
                              <span
                                className="today-task-number"
                                aria-hidden="true"
                              >
                                {String(start + index + 1).padStart(2, "0")}
                              </span>
                              <span className="today-task-copy">
                                <strong>{task.title}</strong>
                                <span className="today-task-meta">
                                  <span
                                    className={
                                      item.overdue
                                        ? "today-overdue"
                                        : due?.date === data.today
                                          ? "today-due"
                                          : undefined
                                    }
                                  >
                                    {item.overdue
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
                            <TaskCompletion
                              checkbox
                              task={task}
                              principal={principal}
                              csrfToken={csrfToken}
                              onSaved={() => onChanged?.()}
                            />
                          </li>
                        );
                      })}
                    </ul>
                  );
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
                          {renderItems(
                            group.label === "之后"
                              ? group.items.slice(0, 2)
                              : group.items,
                          )}
                          {group.label === "之后" && group.items.length > 2 && (
                            <details>
                              <summary>
                                展开其余 {group.items.length - 2} 项
                                {group.label}
                                任务
                              </summary>
                              {renderItems(group.items.slice(2), 2)}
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
        {resumeSection}
      </div>
      <aside className="today-shelf-col" aria-label="我的课程书架">
        {bookshelfSection}
      </aside>
    </section>
  );
}
