"use client";

import { useEffect, useState } from "react";
import { z } from "zod";
import { Play, RefreshCw } from "lucide-react";
import { Button } from "../../components/ui/button";
import { boundedLearningJson } from "../../lib/learning/response-capacity";
import { locationDefaults, locationHref } from "../../lib/workbench-state.mjs";
import { useStartReview } from "./useStartReview";
import { ActionPendingLabel } from "../../components/action-control";
import { actionPendingProps, reviewActionKey } from "../../lib/action-feedback";

const itemSchema = z.object({
  id: z.string().min(1).max(600),
  title: z.string().min(1).max(4000),
  reason: z.string().min(1).max(300),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  scheduled: z.boolean().optional(),
  attemptOpen: z.boolean().optional(),
  legacyStatus: z.enum(["verified", "previous", "uncertain"]).optional(),
  materialVersionId: z.string().uuid(),
  sessionId: z.string().uuid(),
  answerId: z.string().uuid(),
});
const schema = z.object({
  reviewPlan: z.object({
    coverage: z.enum(["complete", "partial"]),
    reviews: z.array(itemSchema).max(10000),
  }),
});
function today() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
function ReviewRow({
  item,
  materialNames,
  busy,
  pending,
  startReview,
}: {
  item: z.infer<typeof itemSchema>;
  materialNames: Readonly<Record<string, string>>;
  busy: boolean;
  pending: boolean;
  startReview: (sessionId: string, answerId: string) => Promise<unknown>;
}) {
  const blocked =
    item.legacyStatus === "previous" || item.legacyStatus === "uncertain";
  const retest = item.scheduled === true;
  const resume = item.attemptOpen === true;
  const action = retest ? "继续复测" : resume ? "继续" : "开始复习";
  return (
    <li className="monitor-review-item">
      <div className="monitor-review-copy">
        <p className="atelier-kicker">{retest ? "已安排复测" : "到期复习"}</p>
        <h3>{item.title}</h3>
        <p className="monitor-review-source">
          来源：
          {materialNames[item.materialVersionId] ?? "来源资料待核对"}
        </p>
        <div className="monitor-review-meta">
          <time dateTime={item.date}>建议 {item.date}</time>
          <span>{item.reason}</span>
        </div>
        {blocked && (
          <p className="monitor-review-note">请先在任务中心核对旧安排</p>
        )}
      </div>
      <Button
        className="monitor-review-start"
        type="button"
        aria-label={`${action}：${item.title}`}
        disabled={busy || blocked}
        {...actionPendingProps(pending)}
        onClick={() => void startReview(item.sessionId, item.answerId)}
      >
        <Play size={14} className="mr-1.5" aria-hidden="true" />
        <ActionPendingLabel pending={pending} pendingLabel="正在开启复习…">
          {action}
        </ActionPendingLabel>
      </Button>
    </li>
  );
}
export function DueReviewSummary({
  accountId,
  csrfToken,
  allowedMaterials,
  materialNames = {},
  onOpen,
}: {
  accountId: string;
  csrfToken: string;
  allowedMaterials: readonly string[];
  materialNames?: Readonly<Record<string, string>>;
  onOpen: (sessionId: string) => void;
}) {
  const [result, setResult] = useState<
    z.infer<typeof schema>["reviewPlan"] | null
  >(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const { startReview, busy, pendingKey, error } = useStartReview({
    accountId,
    csrfToken,
    onOpen,
  });
  useEffect(() => {
    const controller = new AbortController();
    const from = today();
    const end = new Date(`${from}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 61);
    const query = new URLSearchParams({
      from,
      to: end.toISOString().slice(0, 10),
    });
    void fetch(`/api/local/v2/learning/review-plan?${query}`, {
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
    })
      .then(async (response) => {
        if (!response.ok) throw Error();
        return schema.parse(await boundedLearningJson(response)).reviewPlan;
      })
      .then((value) => {
        if (!controller.signal.aborted) {
          setResult(value);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setFailed(true);
          setResult(null);
        }
      });
    return () => controller.abort();
  }, [accountId, revision]);
  useEffect(() => {
    const refresh = (event: Event) => {
      const detail = (event as CustomEvent<{ accountId?: string }>).detail;
      if (!detail?.accountId || detail.accountId === accountId)
        setRevision((v) => v + 1);
    };
    window.addEventListener("workbench-private-write", refresh);
    return () => window.removeEventListener("workbench-private-write", refresh);
  }, [accountId]);
  const dueDay = today();
  const reviews =
    result?.reviews.filter((item) =>
      allowedMaterials.includes(item.materialVersionId),
    ) ?? [];
  const todayItems = reviews.filter((item) => item.date <= dueDay);
  const upcomingItems = reviews.filter((item) => item.date > dueDay);
  const shownToday = todayItems.slice(0, 3);
  const shownUpcoming = upcomingItems.slice(
    0,
    Math.max(0, 3 - shownToday.length),
  );
  const remaining = Math.max(
    0,
    todayItems.length -
      shownToday.length +
      upcomingItems.length -
      shownUpcoming.length,
  );
  const recallHref = locationHref({
    ...locationDefaults,
    view: "practice",
    mode: "recall",
  });
  const monitorHref = locationHref({
    ...locationDefaults,
    view: "monitor",
  });
  return (
    <section className="monitor-next review-due" aria-label="建议复习">
      <div>
        <p className="monitor-eyebrow">建议复习</p>
        {failed ? (
          <p role="alert">
            复习安排读取失败。
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRevision((v) => v + 1)}
            >
              <RefreshCw size={14} className="mr-1" aria-hidden="true" />
              重试
            </Button>
          </p>
        ) : !result ? (
          <p>正在读取复习安排…</p>
        ) : reviews.length ? (
          <>
            <h2>
              {todayItems.length
                ? `今天要做 ${todayItems.length} 项`
                : "今天没有到期项"}
            </h2>
            <p className="review-due-progress">
              剩余 {reviews.length} 项
              {todayItems.length
                ? ` · 其中到期或逾期 ${todayItems.length} 项`
                : ` · 接下来 ${upcomingItems.length} 项`}
              {shownToday.length + shownUpcoming.length < reviews.length
                ? `，以下显示 ${shownToday.length + shownUpcoming.length} 项`
                : ""}
              {remaining ? `，另有 ${remaining} 项未列出` : ""}。
            </p>
            {shownToday.length > 0 && (
              <ul className="monitor-review-list">
                {shownToday.map((item) => (
                  <ReviewRow
                    key={item.id}
                    item={item}
                    materialNames={materialNames}
                    busy={busy}
                    pending={
                      pendingKey ===
                      reviewActionKey(item.sessionId, item.answerId)
                    }
                    startReview={startReview}
                  />
                ))}
              </ul>
            )}
            {shownUpcoming.length > 0 && (
              <>
                <p className="atelier-kicker">接下来</p>
                <ul className="monitor-review-list">
                  {shownUpcoming.map((item) => (
                    <ReviewRow
                      key={item.id}
                      item={item}
                      materialNames={materialNames}
                      busy={busy}
                      pending={
                        pendingKey ===
                        reviewActionKey(item.sessionId, item.answerId)
                      }
                      startReview={startReview}
                    />
                  ))}
                </ul>
              </>
            )}
            {result.coverage === "partial" && (
              <p>记录覆盖不完整，仅显示可核实的复习建议。</p>
            )}
          </>
        ) : (
          <div className="review-due-empty">
            <h2>今天没有可复习的内容</h2>
            <p>
              {result.coverage === "partial"
                ? "记录覆盖不完整，暂未找到可核实的复习建议。可以先去做检测或补题。"
                : "暂无到期复习。可以先去做检测，或在课程资料里补题后再回来。"}
            </p>
            <div className="review-due-next">
              <a href={monitorHref}>去检测</a>
              <a href={recallHref}>去做回忆练习</a>
            </div>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  );
}
