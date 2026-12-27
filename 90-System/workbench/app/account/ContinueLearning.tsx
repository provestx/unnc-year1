"use client";
import { IndexCardDeck } from "@/components/ui/studio";
import { useState } from "react";
import {
  useMemoryRead,
  useRetainedOperation,
  useRetainedState,
} from "@/hooks/use-retained-state";
import { ArrowRight, BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  canUsePrivateLearning,
  createLearningClient,
  LearningClientError,
  type LearningHistory,
} from "@/lib/learning/client";
import { learningContinuation } from "@/lib/learning/continuation";
import { readSharedLearningHistory } from "@/lib/learning/shared-history";
import { learningAnswerCounts } from "@/lib/learning/history-status";
import type { OwnedMaterial } from "@/lib/materials/display";
import type { CourseIdentity, TrustedPrincipal } from "@/lib/stage2-contracts";
import type { RecallMode } from "@/lib/workbench-types";

type ContinuationSnapshot = {
  sessionId: string;
  revision: string;
  materialVersionId: string;
  readOnly: boolean;
  mode: string;
  updatedAt: string;
  job: { operationId?: string } | null;
  continuation: NonNullable<
    NonNullable<LearningHistory[number]["summary"]>["continuation"]
  >;
  remaining: number;
};

export function ContinueLearning({
  principal,
  csrfToken,
  onResume,
  onReport,
  onHistory,
  onCourses,
}: {
  principal: TrustedPrincipal;
  csrfToken: string;
  onResume: (sessionId: string, mode: RecallMode) => void;
  onReport: (sessionId: string, operationId?: string) => void;
  onHistory: () => void;
  onCourses: () => void;
}) {
  // Only use an exact version-to-course association in this account's catalog.
  // A history summary by itself has no course identity.
  const [catalog] = useRetainedState<readonly CourseIdentity[]>(
    "courses:catalog",
    [],
  );
  const [materials] = useRetainedState<OwnedMaterial[]>(
    "materials:library",
    [],
  );
  const [chosen, setChosen] = useState("");
  const [, , beginHistoryRead] = useRetainedState<LearningHistory>(
    "learning:history",
    [],
  );
  const previousSession = useRetainedOperation(
    "today:continuation-session",
    () => {
      let session: ContinuationSnapshot | null = null;
      return {
        get: () => session,
        set: (next: ContinuationSnapshot | null) => {
          session = next;
        },
      };
    },
    (entry) => entry.set(null),
  );
  const read = useMemoryRead(
    `learning:continuation:${chosen || "latest"}`,
    async (signal) => {
      if (!canUsePrivateLearning(principal) || principal.kind !== "account")
        throw new Error("Learning unavailable");
      const client = createLearningClient({
        accountId: principal.accountId,
        csrfToken,
        signal,
      });
      const acceptHistory = beginHistoryRead();
      const history = await readSharedLearningHistory({
        accountId: principal.accountId,
        grantRevision: principal.grantRevision,
        csrfToken,
        signal,
      });
      if (signal.aborted || !acceptHistory(history))
        throw new Error("Read superseded");
      const active = history
        .filter((entry) => entry.state === "active")
        .sort((a, b) => {
          const incomplete = (entry: LearningHistory[number]) =>
            entry.summary &&
            !entry.summary.readOnly &&
            entry.summary.followupState !== "ended" &&
            entry.summary.sourceAvailable &&
            (entry.summary.followupState === "paused" ||
              entry.summary.answeredQuestions +
                (entry.summary.dontKnowQuestions ?? 0) <
                entry.summary.totalQuestions ||
              (entry.mode === "drill" &&
                entry.summary.status === "needs_correction"))
              ? 1
              : 0;
          return (
            incomplete(b) - incomplete(a) ||
            b.updatedAt.localeCompare(a.updatedAt)
          );
        });
      const latest =
        active.find((entry) => entry.sessionId === chosen) ?? active[0];
      if (!latest)
        return { state: "empty" as const, choices: active, result: null };
      if (!latest.summary?.sourceAvailable)
        return { state: "unavailable" as const, choices: active, result: null };
      const cached = previousSession.get();
      let session: ContinuationSnapshot;
      if (latest.summary.continuation) {
        session = {
          sessionId: latest.sessionId,
          revision: latest.revision,
          materialVersionId: latest.summary.materialVersionId,
          readOnly: latest.summary.readOnly,
          mode: latest.mode ?? "recall",
          updatedAt: latest.updatedAt,
          job: latest.summary.jobOperationId
            ? { operationId: latest.summary.jobOperationId }
            : null,
          continuation: latest.summary.continuation,
          remaining:
            latest.summary.totalQuestions -
            latest.summary.answeredQuestions -
            (latest.summary.dontKnowQuestions ?? 0),
        };
      } else if (
        cached &&
        cached.sessionId === latest.sessionId &&
        cached.revision === latest.revision &&
        cached.materialVersionId === latest.summary.materialVersionId &&
        cached.readOnly === latest.summary.readOnly
      ) {
        session = cached;
      } else {
        const full = await client.session(latest.sessionId);
        if (
          full.source.selection.materialVersionId !==
          latest.summary.materialVersionId
        )
          throw new LearningClientError("SOURCE_UNAVAILABLE");
        const counts = learningAnswerCounts(full);
        session = {
          sessionId: full.sessionId,
          revision: full.revision,
          materialVersionId: full.source.selection.materialVersionId,
          readOnly: Boolean(full.readOnly),
          mode: full.mode ?? "recall",
          updatedAt: full.updatedAt,
          job: full.job ? { operationId: full.job.operationId } : null,
          continuation: learningContinuation(full),
          remaining:
            counts.totalQuestions -
            counts.answeredQuestions -
            counts.dontKnowQuestions,
        };
      }
      if (signal.aborted) throw new Error("Read superseded");
      previousSession.set(session);
      return {
        state: "ready" as const,
        choices: active,
        result: {
          session,
          title: latest.summary.materialTitle ?? "未命名资料",
        },
      };
    },
    {
      enabled: principal.kind === "account" && canUsePrivateLearning(principal),
      timeoutMs: 30_000,
      discardOnError: (error) =>
        error instanceof LearningClientError &&
        [
          "AUTH_REQUIRED",
          "FORBIDDEN",
          "NOT_FOUND",
          "SOURCE_UNAVAILABLE",
        ].includes(error.code),
    },
  );
  const result = read.value?.result ?? null;
  const choices = read.value?.choices ?? [];
  const state =
    read.value?.state ?? (read.error || !read.loading ? "failed" : "loading");
  const continuation = result?.session.continuation;
  const source =
    result && Array.isArray(materials)
      ? materials.find(
          (item) =>
            item?.materialVersionId === result.session.materialVersionId,
        )
      : undefined;
  const course =
    source?.courseId && Array.isArray(catalog)
      ? catalog.find((item) => item?.courseId === source.courseId)
      : undefined;
  const effectiveChosen = choices.some((entry) => entry.sessionId === chosen)
    ? chosen
    : "";
  const position = Math.max(
    0,
    choices.findIndex((entry) => entry.sessionId === effectiveChosen),
  );
  const selectBookmark = (index: number) => {
    if (choices[index]) setChosen(choices[index].sessionId);
  };
  return (
    <div
      className="today-continuation"
      data-learning-state={state}
      aria-label="最近保存的学习"
      aria-busy={read.loading}
    >
      {choices.length > 1 && (
        <IndexCardDeck
          label="切换书签"
          counter={`${position + 1} / ${choices.length}`}
          hasPrev={position > 0}
          hasNext={position < choices.length - 1}
          onPrev={() => selectBookmark(position - 1)}
          onNext={() => selectBookmark(position + 1)}
          onFirst={() => selectBookmark(0)}
          onLast={() => selectBookmark(choices.length - 1)}
        />
      )}
      {state === "ready" && result && continuation ? (
        <>
          {course?.name && <p className="bookmark-course">{course.name}</p>}
          <div className="today-continuation-meta">
            <span className="today-learning-mode">
              <BookOpen size={16} aria-hidden="true" />
              {result.session.mode === "drill" ? "练错题" : "回忆练习"}
            </span>
            <span className="today-learning-status">{continuation.label}</span>
          </div>
          <h3 className="today-material-title">
            {continuation.position
              ? (continuation.action === "resume"
                  ? "继续到"
                  : "首个未作答 · ") + continuation.position
              : continuation.detail}
          </h3>
          {continuation.position && (
            <p className="today-saved-progress">{continuation.detail}</p>
          )}
          <p className="bookmark-source">
            {result.title}
            {source?.filename && source.filename !== result.title && (
              <span> · {source.filename}</span>
            )}
          </p>
          <p className="today-saved-date">
            最近保存 ·{" "}
            {new Date(result.session.updatedAt).toLocaleString("zh-CN", {
              timeZone: "Asia/Shanghai",
              hour12: false,
            })}
          </p>
          <div className="today-continuation-actions">
            <Button
              className="today-resume-action"
              onClick={() =>
                continuation.action === "history"
                  ? onHistory()
                  : continuation.action === "report"
                    ? onReport(
                        result.session.sessionId,
                        result.session.job?.operationId,
                      )
                    : onResume(
                        result.session.sessionId,
                        result.session.mode === "drill" ? "drill" : "recall",
                      )
              }
            >
              {continuation.action === "history"
                ? "查看只读练习记录"
                : continuation.actionLabel}
              <ArrowRight size={18} aria-hidden="true" />
            </Button>
            <Button variant="ghost" onClick={onCourses}>
              课程与资料
            </Button>
            <Button variant="ghost" onClick={onHistory}>
              练习记录
            </Button>
          </div>
        </>
      ) : (
        <>
          {state === "empty" && (
            <h3 className="today-material-title">从课程资料开始</h3>
          )}
          <p role="status">
            {state === "loading"
              ? "正在读取最近保存的练习…"
              : state === "empty"
                ? "选择课程资料开始练习，进度会保存在这里。"
                : state === "unavailable"
                  ? "最近练习的资料或定位信息暂不可用，请从练习记录核对。"
                  : "最近学习读取失败，暂时无法确认进度。"}
          </p>
          <div className="today-continuation-actions">
            {state === "empty" ? (
              <Button className="today-start-action" onClick={onCourses}>
                选择课程资料
              </Button>
            ) : state !== "loading" ? (
              <>
                <Button variant="outline" onClick={read.refresh}>
                  重新读取最近学习
                </Button>
                <Button variant="ghost" onClick={onHistory}>
                  查看练习记录
                </Button>
              </>
            ) : null}
          </div>
        </>
      )}
      {read.value && read.loading && (
        <p role="status">显示上次读取的进度，正在更新…</p>
      )}
      {read.value && Boolean(read.error) && (
        <p role="status">
          更新失败，显示上次读取的结果。{" "}
          <button type="button" onClick={read.refresh}>
            重试
          </button>
        </p>
      )}
      {choices.length > 0 && (
        <details className="today-learning-alternatives">
          <summary>改选本次学习</summary>
          <label className="today-learning-choice">
            <span className="sr-only">改选本次学习</span>
            <select
              aria-label="改选本次学习"
              value={effectiveChosen || choices[0]?.sessionId || ""}
              onChange={(event) => setChosen(event.target.value)}
            >
              {choices.map((entry) => (
                <option key={entry.sessionId} value={entry.sessionId}>
                  {entry.summary?.materialTitle || "资料暂不可用"} ·{" "}
                  {entry.updatedAt.slice(0, 10)} ·{" "}
                  {state === "ready" &&
                  entry.summary &&
                  entry.summary.dontKnowQuestions !== undefined
                    ? entry.mode === "drill" &&
                      entry.summary.status === "needs_correction"
                      ? "待补答"
                      : `上次保存剩余 ${Math.max(0, entry.summary.totalQuestions - entry.summary.answeredQuestions - entry.summary.dontKnowQuestions)} 题`
                    : "进度待核对"}
                </option>
              ))}
            </select>
          </label>
          {state === "ready" && result && (
            <p>
              {result.session.mode === "drill" &&
              result.session.continuation.status === "needs_correction"
                ? "当前追问仍需补答。"
                : `剩余 ${result.session.remaining} 题待作答。`}
              {effectiveChosen
                ? "按你的改选显示本次学习。"
                : "优先继续未完成且资料可用的练习，同类按最近保存日期排序。"}
              改选只切换练习，不修改复习期限。
            </p>
          )}
        </details>
      )}
    </div>
  );
}
