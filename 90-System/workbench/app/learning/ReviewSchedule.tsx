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

import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { Answer } from "../../lib/learning/domain";
import type { Task } from "../../lib/workbench-types";
import {
  taskRouteId,
  locationDefaults,
  locationHref,
} from "../../lib/workbench-state.mjs";
import { useRetainedState } from "../../hooks/use-retained-state";
import { beijingDay } from "../../lib/learning/dashboard";
import { reviewDateIssue } from "../../lib/learning/review-date";
import { useArrangeReview } from "./useArrangeReview";
import { ActionPendingLabel } from "../../components/action-control";
import { actionPendingProps } from "../../lib/action-feedback";
import { boundedLearningJson } from "../../lib/learning/response-capacity";
import "./review-surface.css";
import "../plan.css";

const round = z
  .enum(["unscheduled", "completed", "archived", "open"])
  .optional();
const roundMessage = {
  unscheduled: "本轮为自主复习，没有关联待办。",
  completed: "本轮复习待办已完成。可在任务中心的已完成列表中重新打开。",
  archived: "本轮安排已取消，复习记录保留。可在回收站中恢复。",
  open: "本轮待办仍未完成，可在任务中心改期或取消。",
};
const itemSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    round,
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
  z.object({ state: z.literal("pending"), round, answerId: z.string().uuid() }),
  z.object({
    state: z.literal("no_plan"),
    round,
    taskStatus: z.enum(["open", "completed", "archived"]).optional(),
    scheduledDate: z.string().optional(),
    taskId: z.string().optional(),
    answerId: z.string().uuid(),
  }),
  z.object({
    state: z.literal("unavailable"),
    round,
    answerId: z.string().uuid(),
  }),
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
  onManualPlan,
  planRevision,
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
  onManualPlan?: (manual: boolean) => void;
  planRevision?: number;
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
  const [skipped, setSkipped] = useRetainedState(
    `ui:review-skip:${sessionId}:${answer.answerId}`,
    false,
  );
  const [selectedDate, setSelectedDate] = useRetainedState<string | null>(
    `ui:review-date:${sessionId}:${answer.answerId}`,
    null,
  );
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
    planRevision,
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
  const existingTaskId =
    result?.state === "ready"
      ? (result.taskId ?? result.legacyTaskId)
      : result?.state === "no_plan"
        ? result.taskId
        : undefined;
  const task = existingTaskId
    ? tasks.find((t) => taskRouteId(t) === existingTaskId)
    : undefined;
  const arrangingThis =
    pendingItemId === answer.questionId ||
    (Boolean(busy) &&
      pendingArrangement?.payload.sessionId === sessionId &&
      pendingArrangement?.payload.answerId === answer.answerId);
  const suggestedDate = result?.state === "ready" ? result.date : null;
  const today = beijingDay(new Date().toISOString());
  const chosenDate = selectedDate ?? suggestedDate ?? "";
  const dateIssue = reviewDateIssue(chosenDate, today);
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
      id={"plan-" + answer.answerId}
      tabIndex={-1}
      aria-label="复习安排"
      aria-busy={state === "loading" || arrangingThis || undefined}
    >
      <h3>
        {result?.state === "ready" && !result.scheduled
          ? "下次复习"
          : "复习安排"}
      </h3>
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
                    按原日期重试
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
                    按原日期重试另一道题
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
        <p>
          {result.legacyStatus === "previous"
            ? "这道题还有早期安排，未新增待办。可以改期、完成或取消原安排。"
            : "早期安排的关联还不确定，未新增待办。请先查看原任务。"}
        </p>
      ) : result?.state === "ready" ? (
        <>
          <p
            className="review-next-when"
            data-scheduled={result.scheduled}
            role="status"
          >
            <ControlIcon icon={result.scheduled ? ListTodo : CalendarPlus} />{" "}
            {result.scheduled
              ? result.scheduledDate
                ? `已安排复习：${result.scheduledDate}`
                : "已有复习待办，未定日期"
              : `下次建议复习：${result.date}`}
            {result.scheduled &&
            result.scheduledDate &&
            result.deferReason === "overdue"
              ? ` · 已逾期，${result.date} 提醒，原日期不变`
              : !result.scheduled && result.deferReason === "capacity"
                ? " · 因每日复习容量顺延，建议日期可能随情况变化"
                : ""}{" "}
            <small>{result.reason}</small>
          </p>
          {result.scheduled && (
            <p>
              可在任务中心编辑日期或取消安排。取消会将待办移入回收站，保留作答。
            </p>
          )}
          {!result.scheduled && (
            <>
              {skipped ? (
                <p role="status">
                  未添加待办。建议仍可在今天页查看。{" "}
                  <button
                    type="button"
                    onClick={() => {
                      setSkipped(false);
                      onManualPlan?.(
                        selectedDate !== null && selectedDate !== result.date,
                      );
                    }}
                  >
                    重新选择
                  </button>
                </p>
              ) : (
                <>
                  <p>安排后会新增复习待办，跳过不会占用日程。</p>
                  <div className="review-decide">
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
                    <button
                      type="button"
                      className="review-skip"
                      disabled={busy || Boolean(pendingArrangement)}
                      onClick={() => {
                        setSkipped(true);
                        onManualPlan?.(true);
                      }}
                    >
                      暂不安排
                    </button>
                  </div>
                  <details>
                    <DisclosureSummary>选择其他日期</DisclosureSummary>
                    <label>
                      复习日期
                      <input
                        type="date"
                        required
                        min={today}
                        aria-invalid={!!dateIssue}
                        value={chosenDate}
                        onChange={(event) => {
                          setSelectedDate(event.target.value);
                          onManualPlan?.(event.target.value !== result.date);
                        }}
                        disabled={busy || Boolean(pendingArrangement)}
                      />
                    </label>
                    {dateIssue && <p role="alert">{dateIssue}</p>}
                    <button
                      type="button"
                      disabled={
                        !!dateIssue || busy || Boolean(pendingArrangement)
                      }
                      {...actionPendingProps(arrangingCustom)}
                      onClick={() =>
                        void arrange(
                          {
                            id: answer.questionId,
                            materialVersionId,
                            sessionId,
                            answerId: answer.answerId,
                          },
                          chosenDate,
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
                </>
              )}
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
                前往「今天」查看
              </a>
            </>
          )}
        </>
      ) : result?.state === "no_plan" && result.taskStatus ? (
        <p role="status">
          {result.taskStatus === "open"
            ? `同题已有复习待办（${result.scheduledDate ?? "未定日期"}），本次未重复安排。`
            : result.taskStatus === "archived"
              ? "这次安排已取消。可在任务中心的回收站恢复。"
              : "这次安排已完成。可在任务中心查看记录或重新打开。"}
        </p>
      ) : result?.state === "pending" ? (
        <p>作答已保存，反馈完成后更新复习建议。</p>
      ) : result?.state === "unavailable" ? (
        <p>资料当前不可用，暂无法安排复习。</p>
      ) : answer.grade?.verdict === "correct" &&
        (!answer.condition || answer.condition === "unknown") ? (
        <p>本次答对了。未记录是否使用提示，暂不延长复习间隔。没有新增待办。</p>
      ) : (
        <p>本次没有新的复习建议。已有安排可在任务中心查看。</p>
      )}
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
          {task?.archived
            ? "查看或恢复安排"
            : task?.completed
              ? "查看已完成的安排"
              : "在任务中心查看或调整"}
        </a>
      )}
      {onTasks &&
        !taskHref &&
        (result?.state !== "ready" ||
          result.scheduled ||
          result.legacyStatus) && (
          <button type="button" onClick={onTasks}>
            <ControlIcon icon={ListTodo} />
            查看任务中心
          </button>
        )}
    </section>
  );
}

export function ReviewOverview({
  accountId,
  materialVersionId,
  allAnswers,
  onScheduled,
  sessionId,
  csrfToken,
  rows,
  tasks,
  revision,
  onOpen,
  onTasks,
}: {
  sessionId: string;
  csrfToken: string;
  accountId: string;
  materialVersionId: string;
  allAnswers: Answer[];
  onScheduled: () => void;
  rows: { answer: Answer | undefined; failed: boolean; index: number }[];
  tasks?: Task[];
  revision: string;
  onOpen: (index: number, answerId: string) => void;
  onTasks?: () => void;
}) {
  const [retry, setRetry] = useState(0);
  const [snapshot, setSnapshot] = useState<{
    revision: string;
    results: ReviewResult[] | null;
  }>();
  useEffect(() => {
    let active = true;
    void readResults(sessionId, csrfToken).then(
      (results) => {
        if (active) setSnapshot({ revision, results });
      },
      () => {
        if (active) setSnapshot({ revision, results: null });
      },
    );
    return () => {
      active = false;
    };
  }, [sessionId, csrfToken, revision, retry]);
  const results =
    snapshot?.revision === revision ? snapshot.results : undefined;
  const running = useRef(false);
  const [progress, setProgress] = useState<{
    total: number;
    saved: number;
    done: boolean;
  }>();
  const scope = useRef<AbortController | null>(null);
  useEffect(() => {
    const current = new AbortController();
    scope.current = current;
    return () => current.abort();
  }, [accountId, csrfToken, sessionId, materialVersionId]);
  const batch = useArrangeReview({
    accountId,
    csrfToken,
    onSaved: () => {
      // An uncertain operation can be confirmed later by receipt lookup.
      if (!running.current) {
        setProgress(undefined);
        onScheduled();
      }
    },
  });
  const today = beijingDay(new Date().toISOString());
  const proposed = allAnswers.flatMap((answer) => {
    const plan = results?.find((row) => row.answerId === answer.answerId);
    if (
      !materialVersionId ||
      plan?.state !== "ready" ||
      plan.scheduled ||
      plan.legacyStatus === "previous" ||
      plan.legacyStatus === "uncertain" ||
      reviewDateIssue(plan.date, today) ||
      tasks?.some(
        (t) =>
          t.reviewLink?.sessionId === sessionId &&
          t.reviewLink.answerId === answer.answerId &&
          t.reviewLink.questionId === answer.questionId,
      )
    )
      return [];
    return [{ answer, date: plan.date }];
  });
  const arrangeAll = async () => {
    const owner = scope.current;
    if (
      !owner ||
      owner.signal.aborted ||
      running.current ||
      batch.busy ||
      batch.pending ||
      !proposed.length
    )
      return;
    running.current = true;
    const total = proposed.length;
    let saved = 0;
    setProgress({ total, saved, done: false });
    try {
      // The account has one durable pending operation. Never advance past
      // a missing receipt, or send another question after leaving the report.
      for (const { answer, date } of proposed) {
        if (owner.signal.aborted) break;
        const outcome = await batch.arrange(
          {
            id: answer.questionId,
            materialVersionId,
            sessionId,
            answerId: answer.answerId,
          },
          date,
        );
        if (owner.signal.aborted || outcome !== "saved") break;
        saved++;
        setProgress({ total, saved, done: false });
      }
    } finally {
      running.current = false;
      if (!owner.signal.aborted) {
        pending.delete(`${csrfToken}:${sessionId}`);
        setSnapshot(undefined);
        setProgress({ total, saved, done: true });
        onScheduled();
      }
    }
  };
  const items = rows.flatMap(({ answer, failed, index }) => {
    if (!answer) return [];
    const result = results?.find((row) => row.answerId === answer.answerId);
    const linked = tasks?.find(
      (t) =>
        t.reviewLink?.sessionId === sessionId &&
        t.reviewLink.answerId === answer.answerId &&
        t.reviewLink.questionId === answer.questionId,
    );
    const performance = failed
      ? "反馈待核对"
      : answer.kind === "dont_know"
        ? "不会"
        : answer.grade?.verdict === "correct"
          ? "答对"
          : answer.grade?.verdict === "partial"
            ? "有遗漏"
            : answer.grade?.verdict === "incorrect"
              ? "未答对"
              : "待反馈";
    const plan = failed
      ? "暂不根据本次反馈安排"
      : results === undefined
        ? "读取中…"
        : !results
          ? "暂时无法核对"
          : result?.state === "ready"
            ? result.legacyStatus === "uncertain" ||
              result.legacyStatus === "previous"
              ? "请核对早期安排"
              : result.scheduled
                ? result.scheduledDate
                  ? "已排期 · " + result.scheduledDate
                  : "已关联待办 · 日期待核对"
                : "建议 · " + result.date
            : result?.state === "no_plan" && result.taskStatus === "open"
              ? "已有待办 · " + (result.scheduledDate ?? "未定日期")
              : result?.state === "no_plan" && result.taskStatus === "archived"
                ? "已取消安排"
                : result?.state === "no_plan" &&
                    result.taskStatus === "completed"
                  ? "已完成"
                  : linked?.archived
                    ? "已移入回收站"
                    : linked?.completed
                      ? "已完成"
                      : result?.state === "pending"
                        ? "等待反馈"
                        : result?.state === "unavailable"
                          ? "资料不可用"
                          : "暂无可核实的排期";
    return [
      <button
        type="button"
        data-advice={result?.state === "ready" && !result.scheduled}
        key={answer.answerId}
        onClick={() => onOpen(index, answer.answerId)}
      >
        <strong>
          第 {index + 1} 题 · {performance}
        </strong>
        <span>{plan}</span>
        {!failed && result?.state === "ready" && (
          <small>
            {result.reason}
            {!result.scheduled && result.deferReason === "capacity"
              ? " · 当天已满，建议顺延"
              : result.scheduled &&
                  result.scheduledDate &&
                  result.deferReason === "overdue"
                ? " · 已逾期，原日期不变"
                : ""}
          </small>
        )}
      </button>,
    ];
  });
  const roundState = results?.find((item) => item.round)?.round;
  if (!items.length) return null;
  return (
    <section className="plan-receipt" aria-label="本次复习结果">
      {roundState && (
        <p className="review-round" role="status">
          <ControlIcon icon={ListTodo} />
          {roundMessage[roundState]}
        </p>
      )}
      <h3>{items.length > 1 ? "本页复习计划" : "接下来何时复习？"}</h3>
      {proposed.length > 0 && (
        <>
          <p>
            本轮共 {proposed.length}{" "}
            题将按建议日期加入待办，已安排、跳过或自行选日期的题目除外。
          </p>
          <button
            type="button"
            className="review-arrange-all"
            disabled={
              batch.busy || Boolean(batch.pending) || progress?.done === false
            }
            onClick={() => void arrangeAll()}
          >
            <ControlIcon icon={CalendarPlus} />
            按建议安排全部复习
          </button>
        </>
      )}
      {progress && (
        <p role="status">
          {progress.done
            ? progress.saved === progress.total
              ? "已安排全部复习"
              : "安排已暂停"
            : "正在安排复习"}{" "}
          · 已确认 {progress.saved}/{progress.total} 题
        </p>
      )}
      {batch.error && <p role="alert">{batch.error}</p>}
      {batch.pending && !batch.activity && (
        <div className="review-decide">
          <button
            type="button"
            disabled={batch.busy}
            onClick={() => void batch.retry()}
          >
            核对原复习安排
          </button>
          {batch.verification === "absent" && (
            <button
              type="button"
              disabled={batch.busy}
              onClick={() => void batch.retryOriginal()}
            >
              按原日期重试
            </button>
          )}
        </div>
      )}
      {results === null && (
        <button
          type="button"
          onClick={() => {
            setSnapshot(undefined);
            setRetry((v) => v + 1);
          }}
        >
          重新核对安排
        </button>
      )}
      <div className="plan-rows">{items}</div>
      <details>
        <summary>日期怎么算？</summary>
        <p>
          不会、答错、有遗漏或用提示后答对，下一次建议间隔为 1
          天。不同练习日连续独立答对，依次间隔 3、7、14、30 天，之后保持 30
          天。同一天重复答对不升级。
        </p>
        <p>
          系统会根据当天复习容量顺延建议。已排期的任务以保存日期为准，逾期提醒不会改动原日期。待确认的反馈不更新间隔。
        </p>
      </details>
      {onTasks && (
        <button type="button" onClick={onTasks}>
          查看复习待办与完成记录
        </button>
      )}
    </section>
  );
}
