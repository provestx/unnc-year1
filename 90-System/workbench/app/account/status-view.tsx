"use client";
import { DisclosureSummary } from "../../components/disclosure-summary";
import { reconcileRead } from "../../lib/read-reconciliation";
import { useEffect, useRef, useState } from "react";
import { useRetainedState } from "@/hooks/use-retained-state";
import { Button } from "@/components/ui/button";
import { BookOpen, History, RefreshCw } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { ActionPendingLabel } from "@/components/action-control";
import { beginPending } from "@/hooks/use-action-pending";
import { actionPendingProps } from "@/lib/action-feedback";
import type { Stage2Access } from "@/hooks/use-stage2-access";
import {
  canUsePrivateLearning,
  createLearningClient,
  LearningClientError,
  type LearningHistory,
  type PracticeRemaining,
} from "@/lib/learning/client";
import "./status-view.css";

export function AccountStatusView({
  access,
  csrfToken,
  onPractice,
  onHistory,
  refreshRevision = 0,
}: {
  access: Stage2Access | null;
  csrfToken: string | null;
  onPractice: () => void;
  onHistory: () => void;
  refreshRevision?: number;
}) {
  const [result, , beginResultRead] = useRetainedState<{
    history: LearningHistory;
    remaining: PracticeRemaining | null;
    readAt: string;
  } | null>("status:result", null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [settledRead, setSettledRead] = useState("");
  const owner = access?.owner;
  const enabled = !!access && canUsePrivateLearning(access.principal);
  const readKey = JSON.stringify([
    enabled,
    owner,
    csrfToken,
    retry,
    refreshRevision,
  ]);
  const reading = enabled && !!csrfToken && settledRead !== readKey;
  const beginResultReadRef = useRef(beginResultRead);
  beginResultReadRef.current = beginResultRead;
  const readGeneration = useRef(0);
  useEffect(() => {
    if (!enabled || !owner || !csrfToken) {
      if (!enabled || !csrfToken) setSettledRead(readKey);
      return;
    }
    const generation = ++readGeneration.current;
    const controller = new AbortController();
    let remaining: PracticeRemaining | null = null;
    const client = createLearningClient({
      accountId: owner,
      csrfToken,
      signal: controller.signal,
      onRemaining: (value) => {
        remaining = value;
      },
    });
    const timeout = setTimeout(() => {
      controller.abort();
      if (readGeneration.current !== generation) return;
      setError("状态读取超时，请重试。");
      setSettledRead(readKey);
    }, 15_000);
    void reconcileRead(
      () => beginResultReadRef.current(),
      async () => {
        remaining = null;
        const history = await client.history();
        return { history, remaining, readAt: new Date().toISOString() };
      },
      () => !controller.signal.aborted,
    )
      .then(() => {
        if (readGeneration.current === generation) setError("");
      })
      .catch((failure) => {
        if (readGeneration.current !== generation) return;
        if (failure instanceof LearningClientError && failure.status === 401)
          window.dispatchEvent(new Event("workbench-auth-expired"));
        setError("暂时无法读取我的状态，请重试。");
      })
      .finally(() => {
        clearTimeout(timeout);
        if (readGeneration.current === generation) setSettledRead(readKey);
      });
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [enabled, owner, csrfToken, retry, refreshRevision, readKey]);
  const remaining = result?.remaining;
  const platform = !remaining
    ? reading
      ? "正在获取额度…"
      : "额度暂不可用，可重试读取"
    : access?.mode === "disabled"
      ? "AI 批改暂未启用，仍可保存作答"
      : remaining.questions <= 0
        ? "今日批改题额已用尽，已保存的作答保留，请次日再试"
        : "练习题额可用";
  return (
    <section
      className="account-status-view"
      aria-label="我的状态"
      aria-busy={reading}
    >
      <header className="account-status-heading">
        <div>
          <h2>今日练习额度</h2>
        </div>
        <Button
          variant="ghost"
          disabled={reading}
          {...actionPendingProps(reading, { spinner: "icon" })}
          onClick={() => beginPending(() => setRetry((n) => n + 1))}
        >
          <RefreshCw
            size={15}
            className={reading ? "spin" : undefined}
            aria-hidden="true"
          />
          <ActionPendingLabel pending={reading} pendingLabel="正在刷新…">
            刷新我的状态
          </ActionPendingLabel>
        </Button>
      </header>
      {error && (
        <p role="alert">
          {error}
          {result ? " 当前显示上次成功读取的结果。" : ""}
        </p>
      )}
      {!enabled || !csrfToken ? (
        <p role="status">正在确认当前账号的学习权限。</p>
      ) : (
        <>
          <div className="account-status-metrics">
            <div>
              <span>今日剩余批改题额</span>
              <strong>
                {remaining
                  ? `${remaining.questions} / 100`
                  : reading
                    ? "—"
                    : "待确认"}
              </strong>
              {remaining && (
                <svg
                  className="question-balance"
                  viewBox="0 0 200 6"
                  width="200"
                  height="6"
                  aria-hidden="true"
                >
                  <path d="M0 3H200" stroke="#d4d3c9" strokeWidth="5" />
                  <path
                    className="balance-fill"
                    d={`M0 3H${Math.max(0, Math.min(100, remaining.questions)) * 2}`}
                    pathLength="1"
                    stroke="currentColor"
                    strokeWidth="5"
                  />
                  {Array.from({ length: 9 }, (_, i) => (
                    <path
                      key={i}
                      d={`M${20 * (i + 1)} 0v6`}
                      stroke="#faf8f1"
                      strokeWidth="2"
                    />
                  ))}
                </svg>
              )}
            </div>
            <div>
              <span>批改状态</span>
              <p role="status">{platform}</p>
              {access?.mode === "synthetic" && <p>当前为模拟评分环境。</p>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={onPractice}>
              <ControlIcon icon={BookOpen} />
              进入回忆练习
            </Button>
            <Button variant="outline" onClick={onHistory}>
              <ControlIcon icon={History} />
              查看我的练习记录
            </Button>
          </div>
          <details className="account-status-details">
            <DisclosureSummary>额度详情</DisclosureSummary>
            <p>批改前会核对本轮题数，已保存的作答保留。题额按自然日重置。</p>
          </details>
        </>
      )}
    </section>
  );
}
