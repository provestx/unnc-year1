"use client";
import { DisclosureSummary } from "../../components/disclosure-summary";
import {
  CalendarPlus,
  ListTodo,
  RefreshCw,
  Save,
  ScanSearch,
} from "lucide-react";
import { ControlIcon } from "../../components/control-icon";

import { useEffect, useState } from "react";
import { z } from "zod";
import type { Answer } from "../../lib/learning/domain";
import type { Task } from "../../lib/workbench-types";
import {
  taskRouteId,
  locationDefaults,
  locationHref,
} from "../../lib/workbench-state.mjs";
import { useArrangeReview } from "./useArrangeReview";
import { ActionPendingLabel } from "../../components/action-control";
import { actionPendingProps } from "../../lib/action-feedback";
import { boundedLearningJson } from "../../lib/learning/response-capacity";
import "./review-surface.css";

const itemSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    answerId: z.string().uuid(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    reason: z.string(),
    scheduled: z.boolean(),
    legacyStatus: z.enum(["verified", "previous", "uncertain"]).optional(),
    legacyTaskId: z.string().optional(),
    scheduledDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    deferReason: z.enum(["overdue", "capacity"]).nullable().optional(),
    taskId: z.string().optional(),
  }),
  z.object({ state: z.literal("pending"), answerId: z.string().uuid() }),
  z.object({ state: z.literal("no_plan"), answerId: z.string().uuid() }),
  z.object({ state: z.literal("unavailable"), answerId: z.string().uuid() }),
]);
const resultsSchema = z.object({ results: z.array(itemSchema).max(100) });
type ReviewResult = z.infer<typeof itemSchema>;
const pending = new Map<string, Promise<ReviewResult[]>>();
// Only coalesce in-flight reads, scoped to the authenticated token and session.
// No settled result is retained, so a later feedback mutation cannot be hidden.
function readResults(sessionId: string, csrfToken: string) {
  const key = `${csrfToken}:${sessionId}`;
  const existing = pending.get(key);
  if (existing) return existing;
  const query = new URLSearchParams({ sessionId });
  const request = fetch(`/api/local/v2/learning/review-results?${query}`, {
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.timeout(30000),
  })
    .then(async (response) => {
      if (!response.ok) throw Error();
      return resultsSchema.parse(await boundedLearningJson(response)).results;
    })
    .finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    });
  pending.set(key, request);
  return request;
}

// Every answer in a report shares one read of the server's review projection.
export function ReviewSchedule({
  sessionId,
  materialVersionId,
  answer,
  unconfirmed = Boolean(answer.grade?.formatIssues?.length),
  csrfToken,
  tasks = [],
  onTasks,
  onTask,
  onScheduled,
  accountId,
  onToday,
}: {
  sessionId: string;
  materialVersionId: string;
  answer: Answer;
  unconfirmed?: boolean;
  csrfToken: string;
  accountId: string;
  tasks?: Task[];
  onScheduled?: () => void;
  onTasks?: () => void;
  onTask?: (task: Task) => void;
  onToday?: (target: {
    date: string;
    sessionId: string;
    answerId: string;
  }) => void;
}) {
  const [result, setResult] = useState<ReviewResult | null>(null);
  const [state, setState] = useState<"loading" | "failed" | "ready">("loading");
  const [revision, setRevision] = useState(0);
  const [selectedDate, setSelectedDate] = useState("");
  const {
    arrange,
    retry: retryArrangement,
    retryOriginal,
    verification,
    activity,
    pending: pendingArrangement,
    pendingItemId,
    pendingDate,
    busy,
    error: arrangeError,
  } = useArrangeReview({
    accountId,
    csrfToken,
    onSaved: () => {
      pending.delete(`${csrfToken}:${sessionId}`);
      setState("loading");
      setRevision((v) => v + 1);
      onScheduled?.();
    },
  });
  useEffect(() => {
    let active = true;
    void readResults(sessionId, csrfToken)
      .then((rows) => {
        if (active) {
          setResult(
            rows.find((row) => row.answerId === answer.answerId) ?? null,
          );
          setState("ready");
        }
      })
      .catch(() => {
        if (active) {
          setResult(null);
          setState("failed");
        }
      });
    return () => {
      active = false;
    };
  }, [
    sessionId,
    csrfToken,
    answer.answerId,
    answer.grade,
    answer.kind,
    revision,
  ]);
  useEffect(() => {
    const refresh = () => {
      pending.delete(`${csrfToken}:${sessionId}`);
      setRevision((v) => v + 1);
    };
    window.addEventListener("workbench-private-write", refresh);
    return () => window.removeEventListener("workbench-private-write", refresh);
  }, [sessionId, csrfToken]);
  const task =
    result?.state === "ready" && result.taskId
      ? tasks.find((t) => taskRouteId(t) === result.taskId)
      : undefined;
  const arrangingThis =
    pendingItemId === answer.questionId ||
    (Boolean(busy) &&
      pendingArrangement?.payload.sessionId === sessionId &&
      pendingArrangement?.payload.answerId === answer.answerId);
  const suggestedDate = result?.state === "ready" ? result.date : null;
  const arrangingDate = pendingDate ?? pendingArrangement?.payload.date;
  const arrangingSuggested =
    arrangingThis && (arrangingDate == null || arrangingDate === suggestedDate);
  const arrangingCustom =
    arrangingThis &&
    arrangingDate != null &&
    suggestedDate != null &&
    arrangingDate !== suggestedDate;
  const taskHref = task
    ? locationHref({
        ...locationDefaults,
        view: "tasks",
        troute: taskRouteId(task),
      })
    : null;
  return (
    <section
      className="review-schedule"
      aria-label="复习安排"
      aria-busy={state === "loading" || arrangingThis || undefined}
    >
      <p className="atelier-kicker">复习安排</p>
      <h3>复习建议</h3>
      {pendingArrangement &&
        pendingArrangement.payload.sessionId === sessionId &&
        pendingArrangement.payload.answerId === answer.answerId && (
          <p role="status">
            {activity
              ? activity === "saving"
                ? "正在保存复习安排"
                : "正在核对原复习安排"
              : "复习安排结果尚未确认"}
            （{pendingArrangement.payload.date}）。{" "}
            {!activity && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void retryArrangement()}
                >
                  <ControlIcon icon={ScanSearch} />
                  核对原复习安排
                </button>
                {verification === "absent" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void retryOriginal()}
                  >
                    <ControlIcon icon={RefreshCw} />
                    使用原操作重试
                  </button>
                )}
              </>
            )}
          </p>
        )}
      {pendingArrangement &&
        (pendingArrangement.payload.sessionId !== sessionId ||
          pendingArrangement.payload.answerId !== answer.answerId) && (
          <p role="status">
            {activity
              ? activity === "saving"
                ? "正在保存另一道题的复习安排"
                : "正在核对另一道题的复习安排"
              : "另一道题的复习安排尚未确认"}
            （{pendingArrangement.payload.date}）。{" "}
            {!activity && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void retryArrangement()}
                >
                  <ControlIcon icon={ScanSearch} />
                  核对另一道题的原安排
                </button>
                {verification === "absent" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void retryOriginal()}
                  >
                    <ControlIcon icon={RefreshCw} />
                    使用另一道题的原操作重试
                  </button>
                )}
              </>
            )}
          </p>
        )}
      {arrangeError && <p role="alert">{arrangeError}</p>}
      {unconfirmed ? (
        <p>
          结果待确认，暂不根据本次反馈建议复习日期。已有安排可在任务中心核对。
        </p>
      ) : state === "loading" ? (
        <p role="status">正在读取复习建议…</p>
      ) : state === "failed" ? (
        <p role="alert">
          复习建议暂不可用。{" "}
          <button type="button" onClick={() => setRevision((v) => v + 1)}>
            <ControlIcon icon={RefreshCw} />
            重试
          </button>
        </p>
      ) : result?.state === "ready" &&
        (result.legacyStatus === "previous" ||
          result.legacyStatus === "uncertain") ? (
        <p>请先在任务中心核对早期复习安排；当前记录尚未确认关联。</p>
      ) : result?.state === "ready" ? (
        <>
          <p className="review-next-when">
            {result.scheduled
              ? result.scheduledDate
                ? `已安排复习：${result.scheduledDate}`
                : "已安排复习，日期暂不可用"
              : `下次建议复习：${result.date}`}
            {result.scheduled && result.deferReason === "overdue"
              ? ` · 已结转至 ${result.date}`
              : !result.scheduled && result.deferReason === "capacity"
                ? " · 因每日复习容量顺延，建议日期可能随情况变化"
                : ""}{" "}
            · {result.reason}
          </p>
          {taskHref && (
            <a
              href={taskHref}
              data-task-open={taskRouteId(task!)}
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
                  onTask(task!);
                }
              }}
            >
              在任务中心查看或调整
            </a>
          )}
          {!result.scheduled && (
            <>
              <button
                type="button"
                disabled={
                  busy || Boolean(pendingArrangement) || state !== "ready"
                }
                {...actionPendingProps(arrangingSuggested)}
                onClick={() =>
                  void arrange(
                    {
                      id: answer.questionId,
                      materialVersionId,
                      sessionId,
                      answerId: answer.answerId,
                    },
                    result.date,
                  )
                }
              >
                <ControlIcon icon={CalendarPlus} />
                <ActionPendingLabel
                  pending={arrangingSuggested}
                  pendingLabel="正在安排…"
                >
                  按建议安排复习
                </ActionPendingLabel>
              </button>
              <details open>
                <DisclosureSummary>选择其他日期</DisclosureSummary>
                <label>
                  复习日期
                  <input
                    type="date"
                    value={selectedDate || result.date}
                    onChange={(event) => setSelectedDate(event.target.value)}
                    disabled={busy || Boolean(pendingArrangement)}
                  />
                </label>
                <button
                  type="button"
                  disabled={busy || Boolean(pendingArrangement)}
                  {...actionPendingProps(arrangingCustom)}
                  onClick={() =>
                    void arrange(
                      {
                        id: answer.questionId,
                        materialVersionId,
                        sessionId,
                        answerId: answer.answerId,
                      },
                      selectedDate || result.date,
                    )
                  }
                >
                  <ControlIcon icon={Save} />
                  <ActionPendingLabel
                    pending={arrangingCustom}
                    pendingLabel="正在保存…"
                  >
                    保存安排
                  </ActionPendingLabel>
                </button>
              </details>
              <a
                href={locationHref({
                  ...locationDefaults,
                  view: "today",
                  crdate: result.date,
                  crsid: sessionId,
                  craid: answer.answerId,
                })}
                onClick={(event) => {
                  if (
                    onToday &&
                    event.button === 0 &&
                    !event.metaKey &&
                    !event.ctrlKey &&
                    !event.shiftKey &&
                    !event.altKey
                  ) {
                    event.preventDefault();
                    onToday({
                      date: result.date,
                      sessionId,
                      answerId: answer.answerId,
                    });
                  }
                }}
              >
                在今天页查看复习
              </a>
            </>
          )}
        </>
      ) : result?.state === "pending" ? (
        <p>作答已保存，反馈完成后更新复习建议。</p>
      ) : result?.state === "unavailable" ? (
        <p>资料当前不可用，暂无法安排复习。</p>
      ) : answer.grade?.verdict === "correct" ? (
        <p>本题已答对，暂无需额外安排复习。</p>
      ) : (
        <p>当前没有可确认的复习日期，记录可能尚不完整。</p>
      )}
      {onTasks && (
        <button type="button" onClick={onTasks}>
          <ControlIcon icon={ListTodo} />
          查看任务中心
        </button>
      )}
    </section>
  );
}
