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
import {
  reviewDayLabel,
  shortReviewItems,
} from "../../lib/learning/short-review";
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
    shortReviewId: z.string().uuid().optional(),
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
const nextSchema = z.object({
  nextReview: z
    .object({ sessionId: z.string().uuid(), answerId: z.string().uuid() })
    .optional(),
});
const reviewRow = itemSchema.and(nextSchema);
const resultsSchema = z.object({ results: z.array(reviewRow).max(100) });
type ReviewResult = z.infer<typeof reviewRow>;
const pending = new Map<
  string,
  { revision?: string; request: Promise<ReviewResult[]> }
>();
// Only share in-flight reads for the same token, session and report revision.
// No settled result is retained, so a later feedback mutation cannot be hidden.
function readResults(sessionId: string, csrfToken: string, revision?: string) {
  const key = `${csrfToken}:${sessionId}`;
  const existing = pending.get(key);
  if (existing && existing.revision === revision) return existing.request;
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
      if (pending.get(key)?.request === request) pending.delete(key);
    });
  pending.set(key, { revision, request });
  return request;
}

type NextBasis = NonNullable<ReviewResult["nextReview"]>;

// Check again on activation so edits on a second device win. A summary
// never grants access to the next answer: the normal start path revalidates it.
export function ContinueShortReview({
  sessionId,
  csrfToken,
  next,
  onOpen,
  onLater,
}: {
  sessionId: string;
  csrfToken: string;
  next: NextBasis;
  onOpen: (basis: NextBasis) => void;
  onLater?: () => void;
}) {
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  const active = useRef(false);
  const locked = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function open() {
    if (locked.current) return;
    locked.current = true;
    setChecking(true);
    try {
      const rows = await readResults(sessionId, csrfToken);
      if (!active.current) return;
      if (
        !rows.some(
          (r) =>
            r.round === "completed" &&
            r.nextReview?.sessionId === next.sessionId &&
            r.nextReview.answerId === next.answerId,
        )
      ) {
        setMessage("安排已更新，请在「今天」查看剩余复测。");
        return;
      }
      setMessage("");
      onOpen(next);
    } catch {
      if (active.current) setMessage("暂时无法核对下一题，请重试。");
    } finally {
      locked.current = false;
      if (active.current) setChecking(false);
    }
  }
  return (
    <div className="short-review-next">
      <strong>本题已记录，还剩 1 题</strong>
      <button
        type="button"
        className="short-review-start"
        disabled={checking}
        onClick={() => void open()}
      >
        {checking ? "正在核对…" : "继续下一题"}
      </button>
      {onLater && (
        <button type="button" disabled={checking} onClick={onLater}>
          稍后继续
        </button>
      )}
      {message && <span role="status">{message}</span>}
    </div>
  );
}

export function SavedChoiceNext({
  sessionId,
  csrfToken,
  onOpen,
}: {
  sessionId: string;
  csrfToken: string;
  onOpen: (basis: NextBasis) => void;
}) {
  const [next, setNext] = useState<NextBasis>();
  useEffect(() => {
    let active = true;
    void readResults(sessionId, csrfToken).then(
      (rows) => {
        if (active)
          setNext(
            rows.find((r) => r.round === "completed" && r.nextReview)
              ?.nextReview,
          );
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [sessionId, csrfToken]);
  return next ? (
    <ContinueShortReview
      sessionId={sessionId}
      csrfToken={csrfToken}
      onOpen={onOpen}
      next={next}
    />
  ) : null;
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
  planRevision?: string;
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
    void readResults(sessionId, csrfToken, planRevision)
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

const shortGroupSchema = z
  .object({
    anchor: z.string().uuid(),
    ids: z.array(z.string().uuid()).min(1).max(2),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .strict()
  .refine(
    (group) =>
      group.anchor === group.ids[0] &&
      new Set(group.ids).size === group.ids.length,
  );

type BatchProgress = {
  total: number;
  saved: number;
  done: boolean;
  short?: z.infer<typeof shortGroupSchema>;
};

function restoreShortGroup(key: string): BatchProgress | undefined {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return;
    const parsed = shortGroupSchema.safeParse(JSON.parse(raw));
    if (parsed.success)
      return {
        total: parsed.data.ids.length,
        saved: 0,
        done: true,
        short: parsed.data,
      };
  } catch {
    // No browser storage: the durable per-answer receipt is still authoritative.
  }
}

export function ReviewOverview({
  accountId,
  materialVersionId,
  allAnswers,
  questionIds,
  onNext,
  onLater,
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
  questionIds?: string[];
  onNext?: (basis: NextBasis) => void;
  onLater?: () => void;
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
    void readResults(sessionId, csrfToken, revision).then(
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
  const groupKey =
    "short-review:v1:" +
    accountId +
    ":" +
    sessionId +
    ":" +
    revision.split(":")[0];
  const [progress, setProgress] = useState<BatchProgress | undefined>(() =>
    restoreShortGroup(groupKey),
  );
  const [groupError, setGroupError] = useState("");
  function remember(group?: BatchProgress["short"]) {
    try {
      if (group) sessionStorage.setItem(groupKey, JSON.stringify(group));
      else sessionStorage.removeItem(groupKey);
      setGroupError("");
      return true;
    } catch {
      setGroupError("无法保存复测进度，请检查浏览器存储后重试。");
      return false;
    }
  }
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
        setProgress((current) => (current?.short ? current : undefined));
        pending.delete(`${csrfToken}:${sessionId}`);
        setSnapshot(undefined);
        setRetry((v) => v + 1);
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
    const index =
      questionIds?.indexOf(answer.questionId) ??
      rows.find((r) => r.answer?.answerId === answer.answerId)?.index ??
      -1;
    return [{ answer, date: plan.date, index }];
  });
  const prior = progress?.done ? progress.short : undefined;
  const verified =
    prior && results
      ? prior.ids.filter((id) =>
          results.some(
            (row) =>
              row.answerId === id &&
              row.state === "ready" &&
              row.scheduled &&
              row.shortReviewId === prior.anchor &&
              row.scheduledDate === prior.date,
          ),
        )
      : [];
  const remaining = prior?.ids.filter((id) => !verified.includes(id)) ?? [];
  const changed = Boolean(
    prior &&
    results &&
    remaining.some(
      (id) =>
        !proposed.some(
          (item) => item.answer.answerId === id && item.date === prior.date,
        ),
    ),
  );
  const retryShort = prior && !changed && remaining.length ? prior : undefined;
  const selected = shortReviewItems(
    proposed.filter(
      (item) =>
        item.index >= 0 &&
        (!retryShort ||
          (remaining.includes(item.answer.answerId) &&
            retryShort.date === item.date)),
    ),
  );
  const next = results?.find(
    (row) => row.round === "completed" && row.nextReview,
  )?.nextReview;
  const savedCount = prior && results ? verified.length : progress?.saved;
  const shortDone = prior && savedCount === prior.ids.length;
  // The session hint only pins the originally selected IDs. After a reload,
  // only the server's matching task receipts count. Never resume a write on mount.
  useEffect(() => {
    if (shortDone && results) {
      try {
        sessionStorage.removeItem(groupKey);
      } catch {
        /* readback still wins */
      }
    }
  }, [shortDone, groupKey, results]);
  const arrangeAll = async (short = false) => {
    const requests = short ? selected : proposed;
    const group =
      short && selected.length
        ? (retryShort ?? {
            anchor: selected[0].answer.answerId,
            ids: selected.map((item) => item.answer.answerId),
            date: selected[0].date,
          })
        : undefined;
    const owner = scope.current;
    if (
      !owner ||
      owner.signal.aborted ||
      running.current ||
      batch.busy ||
      batch.pending ||
      !requests.length
    )
      return;
    if ((group || prior) && !remember(group)) return;
    running.current = true;
    const total = group?.ids.length ?? requests.length;
    let saved = short && retryShort ? verified.length : 0;
    setProgress({ total, saved, done: false, short: group });
    try {
      // The account has one durable pending operation. Never advance past
      // a missing receipt, or send another question after leaving the report.
      for (const { answer, date } of requests) {
        if (owner.signal.aborted) break;
        const outcome = await batch.arrange(
          {
            id: answer.questionId,
            materialVersionId,
            sessionId,
            answerId: answer.answerId,
          },
          date,
          group?.anchor,
        );
        if (owner.signal.aborted || outcome !== "saved") break;
        saved++;
        setProgress({ total, saved, done: false, short: group });
      }
    } finally {
      running.current = false;
      if (!owner.signal.aborted) {
        pending.delete(`${csrfToken}:${sessionId}`);
        setSnapshot(undefined);
        setProgress({ total, saved, done: true, short: group });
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
  const day = selected.length ? reviewDayLabel(selected[0].date, today) : "";
  const disabled =
    batch.busy || Boolean(batch.pending) || progress?.done === false;
  const showShort = selected.length > 0 && !shortDone && !changed && !next;
  if (!items.length && !proposed.length && !progress && !next && !batch.pending)
    return null;
  return (
    <section className="plan-receipt" aria-label="本次复习结果">
      {roundState && (
        <p className="review-round" role="status">
          <ControlIcon icon={ListTodo} />
          {roundMessage[roundState]}
        </p>
      )}
      {next && onNext && (
        <ContinueShortReview
          key={next.answerId}
          sessionId={sessionId}
          csrfToken={csrfToken}
          next={next}
          onOpen={onNext}
          onLater={onLater}
        />
      )}
      {!next &&
        !progress &&
        !batch.pending &&
        !showShort &&
        results?.some((row) => row.state === "pending") && (
          <div className="short-review-next">
            <button type="button" className="short-review-start" disabled>
              安排下次复测
            </button>
            <p role="status">
              批改中，出分后自动生成复测建议。可先点题号回看原题和出处。
            </p>
          </div>
        )}
      {showShort && (
        <div className="short-review-box">
          <div className="short-review-caption">
            <h3>
              {day}再练 {selected.length} 题
            </h3>
            <span>约 {selected.length === 1 ? 3 : 5} 分钟</span>
          </div>
          <div className="short-review-targets">
            {selected.map(({ answer, index, reason }) => (
              <button
                type="button"
                key={answer.answerId}
                onClick={() => onOpen(index, answer.answerId)}
              >
                第 {index + 1} 题 <span>{reason.label}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className="short-review-start"
            disabled={disabled}
            onClick={() => void arrangeAll(true)}
          >
            <ControlIcon icon={CalendarPlus} />
            {retryShort ? "继续安排" : "安排" + day + "复测"} ·{" "}
            {selected.length} 题
          </button>
          <p>加入「今天」的复习日程，可随时改期。</p>
        </div>
      )}
      {proposed.length > 0 && (
        <div className="review-whole">
          <button
            type="button"
            className="review-arrange-all"
            disabled={disabled}
            onClick={() => void arrangeAll()}
          >
            <ControlIcon icon={CalendarPlus} />
            安排本轮剩余 {proposed.length} 题
          </button>
          <details>
            <summary>核对本轮范围与日期</summary>
            <p>含其他页的可安排题目。跳过、已安排及自定日期的题除外。</p>
            {proposed.map(({ answer, index, date }) => (
              <p key={answer.answerId}>
                {index < 0 ? "复习题" : "第 " + (index + 1) + " 题"} · {date}
              </p>
            ))}
          </details>
        </div>
      )}
      {groupError && <p role="alert">{groupError}</p>}
      {changed ? (
        <p role="status">
          安排或日期已变化，没有添加其他题目。
          <button
            type="button"
            onClick={() => {
              if (remember()) setProgress(undefined);
            }}
          >
            查看新建议
          </button>
        </p>
      ) : (
        progress && (
          <p role="status">
            {progress.done
              ? savedCount === progress.total
                ? progress.short
                  ? "已安排短复测 · " + progress.short.date
                  : "已安排全部复习"
                : "安排已暂停"
              : "正在安排复习"}{" "}
            · 已确认 {savedCount}/{progress.total} 题
          </p>
        )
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
      {items.length > 0 && (
        <>
          <h3>本页题目</h3>
          <div className="plan-rows">{items}</div>
        </>
      )}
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
