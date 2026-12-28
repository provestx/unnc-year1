"use client";

import { RefreshCw } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { useEffect, useState } from "react";
import { z } from "zod";
import { uuid } from "../../lib/stage2-contracts";
import { boundedLearningJson } from "../../lib/learning/response-capacity";
import "./review-surface.css";

export function ReviewTaskRecords({
  sessionId,
  answerId,
  reopen,
}: {
  sessionId: string;
  answerId: string;
  reopen?: React.ReactNode;
}) {
  const [record, setRecord] = useState<{
    key: string;
    attempt: string | null;
    failed: boolean;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const key = `${sessionId}:${answerId}`;
  const current = record?.key === key ? record : null;
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ sessionId, answerId });
    void fetch(`/api/local/v2/learning/review-attempt?${query}`, {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const result = z
          .object({ sessionId: uuid.nullable() })
          .parse(await boundedLearningJson(response));
        if (!controller.signal.aborted)
          setRecord({ key, attempt: result.sessionId, failed: false });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setRecord({ key, attempt: null, failed: true });
      });
    return () => controller.abort();
  }, [sessionId, answerId, key, retry]);
  return (
    <section className="review-schedule" aria-label="复习记录">
      <h2>复习记录</h2>
      <a href={`/practice/reports/${encodeURIComponent(sessionId)}`}>
        查看安排依据的原答与报告
      </a>
      {current?.attempt && (
        <p>
          <a href={`/practice/reports/${encodeURIComponent(current.attempt)}`}>
            查看本次复习的原答与报告
          </a>
        </p>
      )}
      {current?.failed && (
        <p role="status">
          本次复习记录暂时无法读取。{" "}
          <button
            type="button"
            onClick={() => {
              setRecord(null);
              setRetry((value) => value + 1);
            }}
          >
            <ControlIcon icon={RefreshCw} />
            重试读取本次记录
          </button>
        </p>
      )}
      {!current && <p role="status">正在读取本次复习记录…</p>}
      {current && !current.failed && !current.attempt && (
        <p role="status">
          本次还没有复习作答记录。{reopen && "重新打开待办后即可开始复习。"}
        </p>
      )}
      {reopen}
      <p>手动完成任务不会生成作答或评分。</p>
    </section>
  );
}
