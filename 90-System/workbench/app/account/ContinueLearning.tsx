"use client";
import { IndexCardDeck } from "@/components/ui/studio";
import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PublishResume } from "./TodayResume";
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

function fromSummary(
  latest: LearningHistory[number],
): ContinuationSnapshot | null {
  if (!latest.summary?.sourceAvailable || !latest.summary.continuation)
    return null;
  return {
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
}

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
  const [detail, setDetail] = useState("");
  const card = useRef<HTMLDivElement>(null);
  const anchor = useRef<number | null>(null);
  const [reservedHeight, reserveHeight] = useState(0);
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
    `learning:continuation:${detail || "latest"}`,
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
            (!entry.summary.continuation ||
              entry.summary.continuation.action === "resume") &&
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
        active.find((entry) => entry.sessionId === detail) ?? active[0];
      if (!latest)
        return { state: "empty" as const, choices: active, result: null };
      if (!latest.summary?.sourceAvailable)
        return { state: "unavailable" as const, choices: active, result: null };
      const cached = previousSession.get();
      let session: ContinuationSnapshot;
      if (latest.summary.continuation) {
        session = fromSummary(latest)!;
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
  // Modern histories already contain the complete bookmark. A page change
  // must not replace the deck with a loading placeholder or refetch history.
  const choices = read.value?.choices ?? [];
  const selected = choices.find((entry) => entry.sessionId === chosen);
  const result = useMemo(() => {
    if (
      !selected ||
      selected.sessionId === read.value?.result?.session.sessionId
    )
      return read.value?.result ?? null;
    const session = fromSummary(selected);
    return session
      ? { session, title: selected.summary?.materialTitle ?? "未命名资料" }
      : null;
  }, [selected, read.value]);
  const state = result
    ? "ready"
    : selected
      ? "unavailable"
      : (read.value?.state ??
        (read.error || !read.loading ? "failed" : "loading"));
  const continuation = result?.session.continuation;
  const publish = useContext(PublishResume);
  useLayoutEffect(() => {
    if (!publish) return;
    if (state === "loading") publish("loading");
    else if (
      result &&
      !read.error &&
      !result.session.readOnly &&
      result.session.remaining > 0 &&
      continuation?.action === "resume" &&
      continuation.position
    ) {
      const { sessionId, mode } = result.session;
      publish({
        title: result.title,
        progress: continuation.detail,
        action: continuation.actionLabel,
        open: () => onResume(sessionId, mode === "drill" ? "drill" : "recall"),
      });
    } else publish(null);
    return () => publish(null);
  }, [publish, result, state, read.error, continuation, onResume]);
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
    const next = choices[index],
      node = card.current;
    if (!next || index === position) return;
    if (node) {
      const rect = node.getBoundingClientRect();
      anchor.current = rect.top;
      reserveHeight(rect.height);
    }
    setChosen(next.sessionId);
    if (next.summary?.sourceAvailable && !next.summary.continuation)
      setDetail(next.sessionId);
  };
  // The mobile agenda above the deck also reflects this selection. Compensate
  // only for the layout change of this turn, never for subsequent user scroll.
  useLayoutEffect(() => {
    if (anchor.current === null) return;
    const frame = requestAnimationFrame(() => {
      const top = anchor.current;
      anchor.current = null;
      if (top === null || !card.current) return;
      const delta = card.current.getBoundingClientRect().top - top;
      if (Math.abs(delta) > 1)
        window.scrollBy({ top: delta, behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, [chosen]);
  useLayoutEffect(() => {
    const reset = () => reserveHeight(0);
    window.addEventListener("resize", reset);
    return () => window.removeEventListener("resize", reset);
  }, []);
  return (
    <div
      ref={card}
      style={reservedHeight ? { minHeight: reservedHeight } : undefined}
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
              {result.session.mode === "drill" ? "错题追问" : "回忆练习"}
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
      {choices.length > 1 && (
        <p className="muted">切换仅影响此处显示的练习，不会改动复习计划。</p>
      )}
    </div>
  );
}
