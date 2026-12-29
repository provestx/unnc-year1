"use client";
import { CalendarDays, CalendarPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRetainedState } from "../../hooks/use-retained-state";
import { taskDuePresentation } from "../../lib/task-due-time.mjs";
import type { Task } from "../../lib/workbench-types";
import type { OwnedMaterial } from "../../lib/materials/display";
import type { Source } from "./drafts";

export type SprintActions = {
  today?: string;
  tasks?: Task[];
  onPlanTask?: (date: string, courseId: string, title: string) => void;
  onPractice?: (courseId: string, mid: string) => void;
};

function shift(day: string, n: number) {
  return new Date(Date.parse(day + "T00:00:00Z") + n * 86400000)
    .toISOString()
    .slice(0, 10);
}
type Draft = {
  exam: string;
  minutes: number;
  rest: string[];
  expanded: boolean;
};
export function SprintPreview({
  owner,
  course,
  title,
  today,
  files,
  tasks = [],
  selected,
  disabled,
  onPractice,
  onPlanTask,
}: SprintActions & {
  owner: string;
  course: string;
  title: string;
  today: string;
  files: OwnedMaterial[];
  selected: Source[];
  disabled: boolean;
}) {
  const [draft, edit] = useRetainedState<Draft>(
    "exam:sprint:" + owner + ":" + course,
    { exam: shift(today, 7), minutes: 25, rest: [], expanded: false },
  );
  const { exam, minutes, rest } = draft;
  const valid =
    /^\d{4}-\d{2}-\d{2}$/.test(exam) &&
    exam > today &&
    Number.isFinite(Date.parse(exam));
  const dates = valid
    ? Array.from({ length: 7 }, (_, i) => shift(exam, i - 7)).filter(
        (day) => day >= today,
      )
    : [];
  const days = dates.filter((day) => !rest.includes(day));
  const sources = new Set(files.map((m) => m.materialVersionId));
  const hasMock = selected.some(
    (s) => s.role === "mock" && sources.has(s.versionId),
  );
  const chosen = selected.flatMap((s) =>
    files.filter(
      (f) =>
        s.role === "course" &&
        s.versionId === f.materialVersionId &&
        f.sourceReady === "questions",
    ),
  );
  const practice =
    chosen[0] ?? files.find((m) => m.sourceReady === "questions");
  const linked = tasks.filter(
    (t) =>
      !t.archived &&
      !t.completed &&
      t.reviewLink &&
      sources.has(t.reviewLink.materialVersionId),
  );
  // Existing commitments remain on their real dates. Only unsaved suggestions
  // are recomputed. One editor launch is always one explicit user decision.
  const phases = [
    "复测上次没答出的题",
    "回看遗漏要点和原资料",
    "独立重做薄弱题",
    "核对仍未解决的问题",
    hasMock && minutes >= 15
      ? "按参考卷做一次模拟练习"
      : practice
        ? "用现有题做一次限时练习"
        : "合上讲义回忆本课要点",
    "对照原答复盘错因",
    "回看剩余易错题",
  ];
  const blocked = new Set(
    days.filter(
      (day) =>
        linked.filter((t) => taskDuePresentation(t.due)?.date === day).length *
          2.5 >=
        minutes,
    ),
  );
  // Ordinary task titles are editable. The visible exam and step label
  // only recognises this template for display; it never grants write access.
  const byDay = new Map<string, Task[]>();
  const savedSteps = new Set<number>();
  for (const task of tasks) {
    if (
      task.archived ||
      task.reviewLink ||
      !(task.courseIds?.includes(course) || task.course === course)
    )
      continue;
    const match = /^备考 (\d{4}-\d{2}-\d{2}) · ([1-7])\/7 · /.exec(task.title);
    const day = taskDuePresentation(task.due)?.date;
    if (!match || match[1] !== exam || !day) continue;
    savedSteps.add(Number(match[2]) - 1);
    byDay.set(day, [...(byDay.get(day) ?? []), task]);
  }
  const free = days.filter((day) => !blocked.has(day) && !byDay.has(day));
  const priorities = [0, 6, 5, 4, 2, 1, 3]
    .filter((i) => !savedSteps.has(i))
    .slice(0, free.length)
    .sort((a, b) => a - b);
  const remaining = phases.filter(
    (_, i) => !savedSteps.has(i) && !priorities.includes(i),
  );
  return (
    <details
      className="exam-sprint"
      open={draft.expanded}
      onToggle={(e) => {
        const expanded = e.currentTarget.open;
        if (expanded !== draft.expanded)
          edit((previous) => ({ ...previous, expanded }));
      }}
    >
      <summary>
        <CalendarDays size={18} aria-hidden="true" />
        考前 7 天计划<span>预览与调整</span>
      </summary>
      <div className="sprint-body">
        <div className="sprint-controls">
          <label>
            考试日期
            <input
              type="date"
              min={shift(today, 1)}
              value={exam}
              onChange={(e) =>
                edit({ ...draft, exam: e.target.value, rest: [] })
              }
            />
          </label>
          <label>
            每天可用时间
            <select
              value={minutes}
              onChange={(e) =>
                edit({ ...draft, minutes: Number(e.target.value) })
              }
            >
              {[5, 15, 25, 45, 60].map((n) => (
                <option key={n} value={n}>
                  {n} 分钟
                </option>
              ))}
            </select>
          </label>
        </div>
        <p>
          按北京时间预览考前一周。取消勾选可留出休息日，保存待办后才写入日历。保留标题开头的考试日期和步骤编号，预览就能识别已安排的任务。
        </p>
        {!valid ? (
          <p role="status">请选择今天之后的考试日期。</p>
        ) : (
          <>
            <ol>
              {dates.map((day) => {
                const pinned = byDay.get(day) ?? [];
                const added = pinned.length > 0;
                const count = linked.filter(
                  (t) => taskDuePresentation(t.due)?.date === day,
                ).length;
                const budget = Math.max(0, Math.floor(minutes - count * 2.5));
                const phase = priorities[free.indexOf(day)];
                const action =
                  phase === undefined
                    ? ""
                    : phase === 4 && budget < 15 && hasMock
                      ? "核对样题中的重点"
                      : phases[phase];
                const taskTitle = (
                  "备考 " +
                  exam +
                  " · " +
                  (phase + 1) +
                  "/7 · " +
                  action +
                  "（" +
                  budget +
                  " 分钟） · " +
                  title
                ).slice(0, 180);
                return (
                  <li key={day}>
                    <label>
                      <input
                        type="checkbox"
                        disabled={added}
                        checked={added || !rest.includes(day)}
                        aria-label={day + " 安排学习"}
                        onChange={(e) =>
                          edit({
                            ...draft,
                            rest: e.target.checked
                              ? rest.filter((d) => d !== day)
                              : [...rest, day],
                          })
                        }
                      />
                      <time dateTime={day}>
                        {day.slice(5).replace("-", "/")}
                      </time>
                    </label>
                    <div>
                      <strong>
                        {added
                          ? pinned
                              .map((t) =>
                                t.title.split(" · ").slice(2).join(" · "),
                              )
                              .join("、")
                          : rest.includes(day)
                            ? "休息日"
                            : blocked.has(day)
                              ? "先完成已排复测"
                              : action}
                      </strong>
                      <small>
                        {count > 0 ? "已有复测 " + count + " 题 · " : ""}
                        {added
                          ? "已保存，改期请到任务中心"
                          : action
                            ? "建议 " + budget + " 分钟"
                            : "不新增安排"}
                      </small>
                    </div>
                    {added ? (
                      <span>
                        {pinned.every((t) => t.completed) ? "已完成" : "已安排"}
                      </span>
                    ) : (
                      action &&
                      onPlanTask && (
                        <Button
                          disabled={disabled}
                          type="button"
                          variant="outline"
                          aria-label={"为 " + day + " 新增待办"}
                          onClick={() => onPlanTask(day, course, taskTitle)}
                        >
                          <CalendarPlus size={16} />
                          加待办
                        </Button>
                      )
                    )}
                  </li>
                );
              })}
            </ol>
            {remaining.length > 0 && (
              <details className="sprint-rest">
                <summary>未排入的建议 · {remaining.length} 项</summary>
                <p>{remaining.join("、")}</p>
              </details>
            )}
            {practice && onPractice && (
              <Button
                type="button"
                variant="outline"
                disabled={disabled}
                onClick={() => onPractice(course, practice.materialVersionId)}
              >
                练习已有题目 · {practice.displayName ?? practice.filename}
              </Button>
            )}
          </>
        )}
      </div>
    </details>
  );
}
