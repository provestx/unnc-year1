"use client";

import { useEffect, useState } from "react";
import { z } from "zod";
import { boundedLearningJson } from "../../lib/learning/response-capacity";
import { useStartReview } from "./useStartReview";

const schema = z.object({
  reviewPlan: z.object({
    coverage: z.enum(["complete", "partial"]),
    reviews: z
      .array(
        z.object({
          id: z.string().min(1).max(600),
          title: z.string().min(1).max(4000),
          reason: z.string().min(1).max(300),
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          legacyStatus: z
            .enum(["verified", "previous", "uncertain"])
            .optional(),
          materialVersionId: z.string().uuid(),
          sessionId: z.string().uuid(),
          answerId: z.string().uuid(),
        }),
      )
      .max(10000),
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
  const { startReview, busy, error } = useStartReview({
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
  const reviews =
    result?.reviews.filter((item) =>
      allowedMaterials.includes(item.materialVersionId),
    ) ?? [];
  return (
    <section className="monitor-next" aria-label="建议复习">
      <div>
        <p className="monitor-eyebrow">建议复习</p>
        {failed ? (
          <p role="alert">
            复习安排读取失败。
            <button onClick={() => setRevision((v) => v + 1)}>重试</button>
          </p>
        ) : !result ? (
          <p>正在读取复习安排…</p>
        ) : reviews.length ? (
          <>
            <ul className="monitor-review-list">
              {reviews.slice(0, 3).map((item) => (
                <li key={item.id} className="monitor-review-item">
                  <div className="monitor-review-copy">
                    <h3>{item.title}</h3>
                    <p className="monitor-review-source">
                      来源：
                      {materialNames[item.materialVersionId] ??
                        "来源资料待核对"}
                    </p>
                    <div className="monitor-review-meta">
                      <time dateTime={item.date}>建议 {item.date}</time>
                      <span>{item.reason}</span>
                    </div>
                    {(item.legacyStatus === "previous" ||
                      item.legacyStatus === "uncertain") && (
                      <p className="monitor-review-note">
                        请先在任务中心核对旧安排
                      </p>
                    )}
                  </div>
                  <button
                    className="monitor-review-start"
                    type="button"
                    aria-label={`开始复习：${item.title}`}

                    disabled={
                      busy ||
                      item.legacyStatus === "previous" ||
                      item.legacyStatus === "uncertain"
                    }
                    onClick={() =>
                      void startReview(item.sessionId, item.answerId)
                    }
                  >
                    开始复习
                  </button>
                </li>
              ))}
            </ul>
            <p>
              显示今天至未来第 61 天的建议
              {reviews.length > 3
                ? `，共 ${reviews.length} 项，以上显示前 3 项`
                : ""}
              。
            </p>
            {result.coverage === "partial" && (
              <p>记录覆盖不完整，仅显示可核实的复习建议。</p>
            )}
          </>
        ) : (
          <p>
            {result.coverage === "partial"
              ? "记录覆盖不完整，暂未找到可核实的复习建议。"
              : "暂无复习建议。"}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  );
}
