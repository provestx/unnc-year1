"use client";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Button } from "../../components/ui/button";
import { selectionSchema } from "../../lib/learning/domain";
import { createLearningClient } from "../../lib/learning/client";
import { boundedLearningJson } from "../../lib/learning/response-capacity";
export function ReviewTaskStart({
  answerId,
  accountId,
  csrfToken,
  onOpen,
}: {
  answerId: string;
  accountId: string;
  csrfToken: string;
  onOpen: (sessionId: string) => void;
}) {
  const request = useRef<AbortController | null>(null);
  const operation = useRef(crypto.randomUUID());
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), []);
  async function start() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(30000),
    ]);
    try {
      const response = await fetch(
        "/api/local/v2/learning/review-task?answerId=" +
          encodeURIComponent(answerId),
        { credentials: "same-origin", cache: "no-store", signal },
      );
      if (!response.ok) throw Error();
      const { source } = z
        .object({ source: selectionSchema })
        .parse(await boundedLearningJson(response));
      const client = createLearningClient({ accountId, csrfToken, signal });
      const opened = await client.mutateWithSession("open", {
        operationId: operation.current,
        source,
        mode: "recall",
      });
      if (!signal.aborted) onOpen(opened.receipt.sessionId);
    } catch {
      if (!controller.signal.aborted)
        setError(
          "复测暂未开启，请重试。若资料已更新，请从课程监测重新选择检测范围。",
        );
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      request.current = null;
    }
  }
  return (
    <section className="review-schedule">
      <h2>开始独立复测</h2>
      <p>
        使用对应资料中的同一检测题目独立作答，不显示原答案或补练提示。完成后可回任务中心更新任务状态。
      </p>
      <Button disabled={busy} onClick={() => void start()}>
        {busy ? "正在开启复测…" : "开始复测"}
      </Button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
