"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Stage2Access } from "@/hooks/use-stage2-access";
import {
  canUsePrivateLearning,
  createLearningClient,
  LearningClientError,
  type LearningHistory,
  type PracticeRemaining,
} from "@/lib/learning/client";

export function AccountStatusView({
  access,
  csrfToken,
  onPractice,
  onHistory,
}: {
  access: Stage2Access | null;
  csrfToken: string | null;
  onPractice: () => void;
  onHistory: () => void;
}) {
  const [result, setResult] = useState<{
    history: LearningHistory;
    remaining: PracticeRemaining | null;
  } | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const owner = access?.owner;
  const enabled = !!access && canUsePrivateLearning(access.principal);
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
    }, 15_000);
    void client
      .history()
      .then((history) => {
        if (!controller.signal.aborted) {
          setResult({ history, remaining });
          setError("");
        }
      })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        if (failure instanceof LearningClientError && failure.status === 401)
          window.dispatchEvent(new Event("workbench-auth-expired"));
        setError("暂时无法读取我的状态，请重试。");
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [enabled, owner, csrfToken, retry]);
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
          : "练习额度可用，实际批改按本轮题数和费用核验";
  return (
    <section className="account-today" aria-label="我的状态">
      <p>这里只显示当前账号的网站学习状态。</p>
      {error && <p role="alert">{error}</p>}
      {!enabled || !csrfToken ? (
        <p role="status">正在确认当前账号的学习权限。</p>
      ) : (
        <>
          {!result && !error && <p role="status">正在读取我的状态…</p>}
          <div className="account-stats">
            <div>
              <span>今日剩余批改题额</span>
              <strong>
                {remaining ? `${remaining.questions} / 100` : "待确认"}
              </strong>
              <p>按北京时间自然日重置</p>
            </div>
            <div>
              <span>平台 AI 额度</span>
              <p role="status">{platform}</p>
              {remaining && (
                <p>
                  今日剩余 ¥{(remaining.dailyCostMicros / 1_000_000).toFixed(2)}{" "}
                  · 本月剩余 ¥
                  {(
                    (remaining.monthlyCostMicros ?? remaining.totalCostMicros) /
                    1_000_000
                  ).toFixed(2)}
                </p>
              )}
              {access?.mode === "synthetic" && <p>当前为模拟评分环境。</p>}
            </div>
          </div>
          <Button variant="outline" onClick={() => setRetry((n) => n + 1)}>
            刷新我的状态
          </Button>
          <h2>最近练习记录</h2>
          {result?.history.length ? (
            <ul>
              {result.history.slice(0, 5).map((entry) => (
                <li key={entry.sessionId}>
                  {new Date(entry.updatedAt).toLocaleString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                    hour12: false,
                  })}{" "}
                  · {entry.state === "archived" ? "已归档" : "已保存"}
                </li>
              ))}
            </ul>
          ) : result ? (
            <p>
              还没有保存的练习。先到课程与资料上传并确认一份资料，再开始练习。
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button onClick={onPractice}>进入回忆练习</Button>
            <Button variant="outline" onClick={onHistory}>
              查看我的练习记录
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
