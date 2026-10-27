"use client";
import { reconcileRead } from "../../lib/read-reconciliation";
import { useEffect, useState } from "react";
import { useRetainedState } from "@/hooks/use-retained-state";
import { Button } from "@/components/ui/button";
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
  useEffect(() => {
    if (!enabled || !owner || !csrfToken) return;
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
      setError("状态读取超时，请重试。");
      setSettledRead(readKey);
    }, 15_000);
    void reconcileRead(
      beginResultRead,
      async () => {
        remaining = null;
        const history = await client.history();
        return { history, remaining, readAt: new Date().toISOString() };
      },
      () => !controller.signal.aborted,
    )
      .then(() => {
        if (!controller.signal.aborted) setError("");
      })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        if (failure instanceof LearningClientError && failure.status === 401)
          window.dispatchEvent(new Event("workbench-auth-expired"));
        setError("暂时无法读取我的状态，请重试。");
      })
      .finally(() => {
        clearTimeout(timeout);
        if (!controller.signal.aborted) setSettledRead(readKey);
      });
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [
    enabled,
    owner,
    csrfToken,
    retry,
    refreshRevision,
    readKey,
    beginResultRead,
  ]);
  const remaining = result?.remaining;
  const platform = !remaining
    ? "暂未取得额度，请稍后刷新"
    : access?.mode === "disabled"
      ? "AI 批改暂未启用，仍可保存作答"
      : remaining.questions <= 0
        ? "今日批改题额已用尽，已保存的作答保留，请次日再试"
        : remaining.practiceCostMicros <= 0 ||
            remaining.dailyCostMicros <= 0 ||
            (remaining.monthlyCostMicros ?? remaining.totalCostMicros) <= 0
          ? "练习额度已用尽，已保存的作答保留，请次日或下月再试"
          : "练习额度可用";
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
          onClick={() => setRetry((n) => n + 1)}
        >
          {reading ? "正在读取…" : "刷新我的状态"}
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
          {!result && !error && <p role="status">正在读取我的状态…</p>}
          <div className="account-status-metrics">
            <div>
              <span>今日剩余批改题额</span>
              <strong>
                {remaining ? `${remaining.questions} / 100` : "待确认"}
              </strong>
            </div>
            <div>
              <span>批改状态</span>
              <p role="status">{platform}</p>
              {access?.mode === "synthetic" && <p>当前为模拟评分环境。</p>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={onPractice}>进入回忆练习</Button>
            <Button variant="outline" onClick={onHistory}>
              查看我的练习记录
            </Button>
          </div>
          <details className="account-status-details">
            <summary>额度与更新详情</summary>
            <p>
              批改前会核对本轮题数和费用，已保存的作答保留。题额按北京时间自然日重置。
            </p>
            {remaining && (
              <p>
                今日剩余 ¥{(remaining.dailyCostMicros / 1_000_000).toFixed(2)} ·
                本月剩余 ¥
                {(
                  (remaining.monthlyCostMicros ?? remaining.totalCostMicros) /
                  1_000_000
                ).toFixed(2)}
              </p>
            )}
            {result && (
              <p className="account-status-read-time">
                额度读取于{" "}
                {new Date(result.readAt).toLocaleString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                  hour12: false,
                })}
                {error ? " · 当前显示上次成功读取的结果" : ""}
              </p>
            )}
          </details>
        </>
      )}
    </section>
  );
}
