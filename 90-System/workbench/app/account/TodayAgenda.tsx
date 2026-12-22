import { ReviewDeck } from "./ReviewDeck";
import { useState, type ReactNode } from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import type { Task } from "@/lib/workbench-types";
import { taskRouteId } from "@/lib/workbench-state.mjs";
import { taskDuePresentation } from "@/lib/task-due-time.mjs";

// Legacy and manually named tasks are grouped for display only. A title
// never grants access to a review session or changes task behavior.
export function reviewKind(task: Task) {
  if (task.reviewLink) return "复测";
  if (task.type === "复习" || task.type === "复测") return task.type;
  return task.title.match(/^(复习|复测)(?:[\s·:：—-]|$)/)?.[1];
}

type Entry = { task: Task; due: ReturnType<typeof taskDuePresentation> };
const periods = ["待补", "今天", "以后", "未定日", "已完成"] as const;

export function TodayAgenda({
  rows,
  today,
  onTask,
  onCreate,
  suggestions,
  onSuggestions,
  titleFor,
  taskActions,
  onEdit,
}: {
  rows: Entry[];
  today: string;
  onTask: (task: Task) => void;
  onCreate?: (day: string) => void;
  suggestions: number;
  onSuggestions: () => void;
  titleFor: (task: Task) => string;
  taskActions?: (task: Task) => ReactNode;
  onEdit?: (task: Task) => void;
}) {
  const [period, setPeriod] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const groups: Entry[][] = periods.map(() => []);
  let next: Entry | undefined;
  let planned = 0,
    done = 0;
  for (const row of rows) {
    const { task, due } = row;
    if (due?.date === today) {
      planned++;
      if (task.completed) done++;
    }
    if (
      !task.completed &&
      !reviewKind(task) &&
      due &&
      due.date <= today &&
      (!next ||
        (next.due?.date !== today && due.date === today) ||
        (next.due?.date === today &&
          due.date === today &&
          !next.due.time &&
          due.time))
    )
      next = row;
    if (!reviewKind(task)) continue;
    const index = task.completed
      ? 4
      : !due
        ? 3
        : due.date < today
          ? 0
          : due.date === today
            ? 1
            : 2;
    groups[index].push(row);
  }
  const pendingCount = groups.slice(0, 4).reduce((n, g) => n + g.length, 0);
  const selected =
    period ??
    (groups[1].length
      ? 1
      : groups[0].length
        ? 0
        : groups[2].length
          ? 2
          : groups[3].length
            ? 3
            : groups[4].length
              ? 4
              : 1);
  const list = groups[selected];
  const reviewFirst = Boolean(
    (groups[1].length && next?.due?.date !== today) ||
    (groups[0].length && !next),
  );
  const focus = reviewFirst ? undefined : next?.task;
  const showSuggestions = !focus && !reviewFirst && suggestions > 0;
  const action = focus
    ? () => onTask(focus)
    : showSuggestions
      ? onSuggestions
      : onCreate && (() => onCreate(today));
  const focusText = focus
    ? titleFor(focus)
    : showSuggestions
      ? "看看今天的复习建议"
      : planned
        ? "今天的安排已完成"
        : "今天还没有安排";
  const summary =
    groups[1].length || groups[0].length
      ? [
          groups[1].length && `今天 ${groups[1].length}`,
          groups[0].length && `待补 ${groups[0].length}`,
        ]
          .filter(Boolean)
          .join(" · ")
      : pendingCount
        ? `待办 ${pendingCount}`
        : "暂无待办";
  return (
    <div className="day-agenda">
      <div className="day-byline">
        <strong>
          {reviewFirst
            ? groups[1].length
              ? "今日重点 · 复习"
              : "待补复习"
            : focus
              ? next?.due?.date === today
                ? "今日重点"
                : "待补事项"
              : "今日进度"}
        </strong>
        {planned > 0 && (
          <span>
            今日完成 {done} / {planned}
          </span>
        )}
        {focus && next?.due && (
          <time dateTime={next.due.date}>
            {next.due.date === today
              ? next.due.time || "全天"
              : next.due.date.slice(5)}
          </time>
        )}
      </div>
      {!reviewFirst && (
        <button
          className="day-lead"
          data-create={(!focus && !showSuggestions && !!onCreate) || undefined}
          type="button"
          disabled={!action}
          onClick={action}
        >
          <strong>{focusText}</strong>
          {action && (
            <span>
              {focus ? "查看" : showSuggestions ? "去复习" : "新增待办"}
              <ArrowRight size={17} />
            </span>
          )}
        </button>
      )}
      {planned > 0 && (
        <progress
          aria-label="今日到期任务完成进度"
          value={done}
          max={planned}
        />
      )}
      <section className="revision-ledger" aria-label="复习与复测">
        <button
          className="ledger-toggle"
          type="button"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded(!expanded);
            if (expanded) setPeriod(null);
          }}
        >
          <strong>复习与复测</strong>
          <span>{summary}</span>
          <ChevronDown size={16} />
        </button>
        {expanded && (
          <div
            role="group"
            aria-label="按安排日期查看"
            className="revision-periods"
          >
            {periods.map((label, index) => (
              <button
                type="button"
                key={label}
                aria-pressed={selected === index}
                onClick={() => setPeriod(index)}
              >
                {label}
                <b>{groups[index].length}</b>
              </button>
            ))}
          </div>
        )}
        {(expanded || selected < 2) && (
          <ReviewDeck
            key={selected}
            items={list}
            idFor={({ task }) => taskRouteId(task)}
            label={periods[selected] + " · 复习卡"}
          >
            {({ task, due }) => (
              <article className="review-note">
                <button
                  type="button"
                  className="review-open"
                  data-task-open={taskRouteId(task)}
                  onClick={() => onTask(task)}
                >
                  <strong>
                    {titleFor(task).replace(/^(复测|复习)[\s·:：—-]+/, "") ||
                      task.title}
                  </strong>
                  <ArrowRight size={18} />
                </button>
                <div className="review-meta">
                  <span>{reviewKind(task)}</span>
                  <time>
                    {!due
                      ? "日期待定"
                      : due.date === today
                        ? due.time || "今天"
                        : due.display}
                  </time>
                  {!task.completed && onEdit && (
                    <button type="button" onClick={() => onEdit(task)}>
                      调整日期
                    </button>
                  )}
                  {!task.completed && taskActions?.(task)}
                </div>
              </article>
            )}
          </ReviewDeck>
        )}
        {expanded && !list.length && (
          <p>
            {
              [
                "没有待补的安排",
                "今天没有待复习的任务",
                "暂无后续安排",
                "没有待定日期的任务",
                "暂无已完成的复习任务",
              ][selected]
            }
          </p>
        )}
        {expanded && (
          <footer>
            仅统计已安排的任务
            <button type="button" onClick={onSuggestions}>
              复习建议{suggestions ? `（${suggestions}）` : ""} →
            </button>
          </footer>
        )}
      </section>
    </div>
  );
}
