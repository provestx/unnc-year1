"use client";
import { useEffect, useState } from "react";
import { ArrowRight, BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  canUsePrivateLearning,
  createLearningClient,
  type LearningHistory,
} from "@/lib/learning/client";
import { learningContinuation } from "@/lib/learning/continuation";
import type { LearningSession } from "@/lib/learning/domain";
import type { TrustedPrincipal } from "@/lib/stage2-contracts";
import type { RecallMode } from "@/lib/workbench-types";
import { FirstUseGuide } from "./FirstUseGuide";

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
  const [result, setResult] = useState<{
    session: LearningSession;
    title: string;
  } | null>(null);
  const [choices, setChoices] = useState<LearningHistory>([]);
  const [chosen, setChosen] = useState("");
  const [state, setState] = useState("loading");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    const timeout = setTimeout(() => {
      if (!current) return;
      controller.abort();
      setState("failed");
    }, 30000);
    void (async () => {
      setState("loading");
      setResult(null);
      if (!canUsePrivateLearning(principal) || principal.kind !== "account") {
        clearTimeout(timeout);
        setState("failed");
        return;
      }
      const client = createLearningClient({
        accountId: principal.accountId,
        csrfToken,
        signal: controller.signal,
      });
      try {
        const history = await client.history();
        const active = history
          .filter((entry) => entry.state === "active")
          .sort((a, b) => {
            const incomplete = (entry: LearningHistory[number]) =>
              entry.summary &&
              !entry.summary.readOnly &&
              entry.summary.sourceAvailable &&
              entry.summary.answeredQuestions < entry.summary.totalQuestions
                ? 1
                : 0;
            return (
              incomplete(b) - incomplete(a) ||
              b.updatedAt.localeCompare(a.updatedAt)
            );
          });
        const latest =
          active.find((entry) => entry.sessionId === chosen) ?? active[0];
        if (controller.signal.aborted) return;
        setChoices(active);
        if (!latest) {
          setState("empty");
          return;
        }
        if (!latest.summary?.sourceAvailable) {
          setState("unavailable");
          return;
        }
        const session = await client.session(latest.sessionId);
        if (controller.signal.aborted) return;
        if (
          session.source.selection.materialVersionId !==
          latest.summary.materialVersionId
        )
          throw new Error("Material reference changed");
        setResult({
          session,
          title: latest.summary.materialTitle ?? "未命名资料",
        });
        setState("ready");
      } catch {
        if (current && !controller.signal.aborted) setState("failed");
      } finally {
        clearTimeout(timeout);
      }
    })();
    return () => {
      current = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [principal, csrfToken, retry, chosen]);
  const continuation = result && learningContinuation(result.session);
  const effectiveChosen = choices.some((entry) => entry.sessionId === chosen)
    ? chosen
    : "";
  return (
    <div
      className="today-continuation"
      aria-label="最近保存的学习"
      aria-busy={state === "loading"}
    >
      {state === "ready" && result && continuation ? (
        <>
          <div className="today-continuation-meta">
            <span className="today-learning-mode">
              <BookOpen size={16} aria-hidden="true" />
              {result.session.mode === "drill" ? "精细追问" : "回忆练习"}
            </span>
            <span className="today-learning-status">{continuation.label}</span>
          </div>
          <h3 className="today-material-title">{result.title}</h3>
          <p className="today-saved-progress">
            <strong>{continuation.detail}</strong>
            {continuation.position && (
              <span>
                {continuation.action === "resume"
                  ? "继续位置："
                  : "首个未作答："}
                {continuation.position}
              </span>
            )}
          </p>
          <p className="today-saved-date">
            最近保存 ·{" "}
            {new Date(result.session.updatedAt).toLocaleString("zh-CN", {
              timeZone: "Asia/Shanghai",
              hour12: false,
            })}
            （北京时间）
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
            <h3 className="today-material-title">从一份课程资料开始</h3>
          )}
          <p role="status">
            {state === "loading"
              ? "正在读取最近保存的练习…"
              : state === "empty"
                ? "上传或选择一份课程资料开始。保存过的练习会显示在这里，方便下次接着学。"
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
                <Button
                  variant="outline"
                  onClick={() => setRetry((value) => value + 1)}
                >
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
                  {state === "ready" && entry.summary
                    ? `上次保存剩余 ${entry.summary.totalQuestions - entry.summary.answeredQuestions} 题`
                    : "进度待核对"}
                </option>
              ))}
            </select>
          </label>
          {state === "ready" && result && (
            <p>
              剩余{" "}
              {result.session.source.questions.length -
                result.session.source.questions.filter((q) =>
                  result.session.answers
                    .findLast((a) => a.questionId === q.questionId)
                    ?.text.trim(),
                ).length}{" "}
              题待作答。
              {effectiveChosen
                ? "按你的改选显示本次学习。"
                : "优先继续未完成且资料可用的练习，同类按最近保存日期排序。"}
              改选只切换练习，不修改复习期限。
            </p>
          )}
        </details>
      )}
      {principal.kind === "account" && (
        <FirstUseGuide
          key={principal.accountId}
          accountId={principal.accountId}
          autoOpen={false}
          onCourses={onCourses}
          onHistory={onHistory}
        />
      )}
    </div>
  );
}
