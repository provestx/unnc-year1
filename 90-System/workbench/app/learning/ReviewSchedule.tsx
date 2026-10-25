"use client";
import { useEffect, useRef, useState } from "react";
import type { Answer } from "../../lib/learning/domain";
import type { Task } from "../../lib/workbench-types";
import { reviewTime } from "../../lib/learning/review";
import { confirmedSiteTask } from "../../lib/site-task-save";
import {
  taskRouteId,
  parseDue,
  locationDefaults,
  locationHref,
} from "../../lib/workbench-state.mjs";
import { boundedLearningJson } from "../../lib/learning/response-capacity";
export function ReviewSchedule({
  sessionId,
  answer,
  csrfToken,
  tasks = [],
  onScheduled,
  onTasks,
  onTask,
}: {
  sessionId: string;
  answer: Answer;
  csrfToken: string;
  tasks?: Task[];
  onScheduled?: () => void;
  onTasks?: () => void;
  onTask?: (task: Task) => void;
}) {
  const plan = answer.grade?.report?.review;
  const lock = useRef(false);
  const [attempt, setAttempt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Task | null>(null);
  const [error, setError] = useState("");
  const [hidden, setHidden] = useState(false);
  const existing =
    saved ?? tasks.find((t) => taskRouteId(t) === "site_" + answer.answerId);
  if (hidden) return <p role="status">暂不安排复测。之后可从报告回来选择。</p>;
  if (existing)
    return (
      <section className="review-schedule" aria-label="复测安排">
        <h3>复测已安排</h3>
        <p role="status">
          {existing.start || existing.due}（北京时间）
          {existing.completed ? " · 任务已完成" : " · 已加入任务中心"}
        </p>
        {taskRouteId(existing) && (
          <a
            href={locationHref({
              ...locationDefaults,
              view: "tasks",
              troute: taskRouteId(existing),
            })}
            data-task-open={taskRouteId(existing)}
            onClick={(event) => {
              if (
                onTask &&
                event.button === 0 &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey
              ) {
                event.preventDefault();
                onTask(existing);
              }
            }}
          >
            在任务中心查看或调整
          </a>
        )}
      </section>
    );
  if (!plan?.generatedAt)
    return (
      <p className="report-unavailable">
        这份报告没有可用的 AI 复测时间建议，批改反馈仍可正常查看。
      </p>
    );
  async function save(choice: number) {
    if (lock.current || !plan) return;
    lock.current = true;
    const chosen = attempt ?? choice;
    setAttempt(chosen);
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/local/v2/learning/schedule-review", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": csrfToken,
        },
        body: JSON.stringify({
          sessionId,
          answerId: answer.answerId,
          choice: chosen,
        }),
        signal: AbortSignal.timeout(30000),
      });
      const value = await boundedLearningJson(response);
      const task = confirmedSiteTask(response.status, value, {
        opId: answer.answerId,
        kind: "create",
        patch: {},
      });
      if (!task) throw Error();
      setSaved(task);
      onScheduled?.();
    } catch {
      setError(
        "尚未确认保存结果，请重试同一选项，或刷新任务中心核对。不会重复创建复测任务。",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const available = plan.options.some(
    (_, i) => Date.parse(reviewTime(plan, i) ?? "") > now,
  );
  return (
    <section className="review-schedule" aria-label="选择复测时间">
      <h3>选择复测时间</h3>
      <p>
        AI
        已随批改生成以下建议，依据本次作答；点选即可加入任务中心。可先安排，再补强薄弱点。
      </p>
      <div className="review-options">
        {plan.options.map((option, index) => {
          const due = reviewTime(plan, index)!;
          const expired = Date.parse(due) <= now;
          const conflict = tasks.some(
            (task) =>
              !task.completed &&
              parseDue(task.start || task.due) <
                Date.parse(due) + option.durationMinutes * 60000 &&
              parseDue(task.due) > Date.parse(due),
          );
          return (
            <button
              key={index}
              disabled={
                busy || expired || (attempt !== null && attempt !== index)
              }
              onClick={() => void save(index)}
            >
              <strong>
                {new Date(due).toLocaleString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                  month: "long",
                  day: "numeric",
                  weekday: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                  hour12: false,
                })}
                {index === 0 ? " · AI 推荐" : ""}
              </strong>
              <span>
                北京时间 · 预计 {option.durationMinutes} 分钟
                {expired ? " · 已过期" : conflict ? " · 与现有安排重叠" : ""}
              </span>
              <p>{option.reason}</p>
            </button>
          );
        })}
      </div>
      {!available && <p>这些建议时间已过期，可在任务中心安排新的复测时间。</p>}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">正在保存复测任务…</p>}
      {error && attempt !== null && (
        <button disabled={busy} onClick={() => void save(attempt!)}>
          重试保存所选时间
        </button>
      )}
      <button
        disabled={busy || attempt !== null}
        onClick={() => setHidden(true)}
      >
        暂不安排
      </button>
      {onTasks && <button onClick={onTasks}>查看任务中心</button>}
    </section>
  );
}
