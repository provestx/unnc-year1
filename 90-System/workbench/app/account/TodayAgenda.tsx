import { useState } from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import type { Task } from "@/lib/workbench-types";
import { taskRouteId } from "@/lib/workbench-state.mjs";
import { taskDuePresentation } from "@/lib/task-due-time.mjs";

// Legacy and manually named tasks are grouped for display only. A title
// never grants access to a review session or changes task behavior.
function reviewKind(task: Task) {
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
}: {
  rows: Entry[];
  today: string;
  onTask: (task: Task) => void;
  onCreate?: (day: string) => void;
  suggestions: number;
  onSuggestions: () => void;
  titleFor: (task: Task) => string;
}) {
  const [period, setPeriod] = useState<number | null>(null);
  const [limit, setLimit] = useState(5);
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
      due &&
      due.date <= today &&
      (!next || (next.due?.date !== today && due.date === today))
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
  const pendingCount = groups
    .slice(0, 4)
    .reduce((count, group) => count + group.length, 0);
  const selected =
    period ??
    (groups[1].length || !groups.some((group) => group.length)
      ? 1
      : Math.max(
          0,
          groups.findIndex((group) => group.length),
        ));
  const list = groups[selected];
  const focus = next?.task;
  const showSuggestions = !focus && suggestions > 0;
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
          {focus
            ? next?.due?.date === today
              ? "今天先做"
              : "待补事项"
            : "今日进度"}
        </strong>
        {planned > 0 && (
          <span>
            今日到期 · 已完成 {done} / {planned}
          </span>
        )}
        {next?.due && (
          <time dateTime={next.due.date}>
            {next.due.date === today
              ? next.due.time || "全天"
              : next.due.date.slice(5)}
          </time>
        )}
      </div>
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
      {planned > 0 && (
        <progress
          aria-label="今日到期任务完成进度"
          value={done}
          max={planned}
        />
      )}
      <details
        className="revision-ledger"
        onToggle={(e) => {
          if (!e.currentTarget.open) {
            setPeriod(null);
            setLimit(5);
          }
        }}
      >
        <summary>
          <strong>复习与复测</strong>
          <span>{summary}</span>
          <ChevronDown size={16} />
        </summary>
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
              onClick={() => {
                setPeriod(index);
                setLimit(5);
              }}
            >
              {label}
              <b>{groups[index].length}</b>
            </button>
          ))}
        </div>
        <ul>
          {list.slice(0, limit).map(({ task, due }) => (
            <li key={taskRouteId(task)}>
              <button
                type="button"
                data-task-open={taskRouteId(task)}
                onClick={() => onTask(task)}
              >
                <small>{reviewKind(task)}</small>
                <span>
                  {titleFor(task).replace(/^(复测|复习)[\s·:：—-]+/, "") ||
                    task.title}
                </span>
                <time>
                  {due
                    ? due.date === today
                      ? due.time || "今天"
                      : due.date.slice(0, 4) === today.slice(0, 4)
                        ? due.date.slice(5)
                        : due.date
                    : "未定"}
                </time>
              </button>
            </li>
          ))}
        </ul>
        {!list.length && (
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
        {limit < list.length && (
          <button
            className="revision-more"
            type="button"
            onClick={() => setLimit(limit + 5)}
          >
            再看 {Math.min(5, list.length - limit)} 项
          </button>
        )}
        <footer>
          按计划日期统计 · 不含未安排的建议
          <button type="button" onClick={onSuggestions}>
            复习建议{suggestions ? `（${suggestions}）` : ""} →
          </button>
        </footer>
      </details>
    </div>
  );
}
