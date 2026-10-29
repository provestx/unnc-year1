"use client";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Button } from "../../components/ui/button";
import { selectionSchema } from "../../lib/learning/domain";
import { uuid } from "../../lib/stage2-contracts";
import { boundedLearningJson } from "../../lib/learning/response-capacity";
import { useStartReview } from "./useStartReview";

// Older tasks have no stored structured link. The server recovers their
// exact original basis only when the saved creation receipt proves it.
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
  const [reading, setReading] = useState(false),
    [readError, setReadError] = useState("");
  const { startReview, busy, error } = useStartReview({
    accountId,
    csrfToken,
    onOpen,
  });
  useEffect(() => () => request.current?.abort(), []);
  async function start() {
    if (request.current || busy) return;
    const controller = new AbortController();
    request.current = controller;
    setReading(true);
    setReadError("");
    try {
      const response = await fetch(
        "/api/local/v2/learning/review-task?answerId=" +
          encodeURIComponent(answerId),
        {
          credentials: "same-origin",
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(30000),
          ]),
        },
      );
      if (!response.ok) throw Error();
      const value = z
        .object({ source: selectionSchema, sessionId: uuid })
        .parse(await boundedLearningJson(response));
      if (!controller.signal.aborted)
        await startReview(value.sessionId, answerId);
    } catch {
      if (!controller.signal.aborted)
        setReadError(
          "旧安排暂无法核实，请回任务中心查看或从课程资料重新选择。",
        );
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) setReading(false);
      }
    }
  }
  return (
    <section className="review-schedule">
      <h2>开始独立复测</h2>
      <p>使用对应资料中的同一题目独立作答。</p>
      <Button disabled={reading || busy} onClick={() => void start()}>
        {reading || busy ? "正在开启复测…" : "开始复测"}
      </Button>
      {(readError || error) && <p role="alert">{readError || error}</p>}
    </section>
  );
}
