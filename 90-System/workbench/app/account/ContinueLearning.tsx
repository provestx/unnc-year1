"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  canUsePrivateLearning,
  createLearningClient,
} from "@/lib/learning/client";
import { learningContinuation } from "@/lib/learning/continuation";
import type { LearningSession } from "@/lib/learning/domain";
import type { TrustedPrincipal } from "@/lib/stage2-contracts";
import type { RecallMode } from "@/lib/workbench-types";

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
  const [state, setState] = useState("loading");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setState("loading");
      setResult(null);
      if (!canUsePrivateLearning(principal) || principal.kind !== "account") {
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
        const latest = history
          .filter((entry) => entry.state === "active")
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        if (controller.signal.aborted) return;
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
        if (!controller.signal.aborted) setState("failed");
      }
    })();
    return () => controller.abort();
  }, [principal, csrfToken, retry]);
  const continuation = result && learningContinuation(result.session);
  return (
    <div
      className="today-continuation"
      aria-label="最近保存的学习"
      aria-busy={state === "loading"}
    >
      {state === "ready" && result && continuation ? (
        <>
          <h3>
            {continuation.action === "resume" ? "继续" : "最近学习"}：
            {result.title}
            {continuation.position ? ` · ${continuation.position}` : ""}
          </h3>
          <p>
            {result.session.mode === "drill" ? "精细追问" : "回忆练习"} ·{" "}
            {continuation.label} · {continuation.detail}
          </p>
          <Button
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
          </Button>
        </>
      ) : (
        <>
          <p role="status">
            {state === "loading"
              ? "正在读取最近保存的练习…"
              : state === "empty"
                ? "还没有可继续的已保存练习。从课程资料开始，练习保存后会显示在这里。"
                : state === "unavailable"
                  ? "最近练习的资料或定位信息暂不可用，请从练习记录核对。"
                  : "最近学习读取失败，暂时无法确认进度。"}
          </p>
          {state === "empty" ? (
            <Button variant="outline" onClick={onCourses}>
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
        </>
      )}
    </div>
  );
}
