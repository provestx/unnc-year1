"use client";
import { useEffect, useRef, useState } from "react";
import { History, Play, RefreshCw } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { z } from "zod";
import { Button } from "../../components/ui/button";
import { ActionPendingLabel } from "../../components/action-control";
import { selectionSchema } from "../../lib/learning/domain";
import { uuid } from "../../lib/stage2-contracts";
import { boundedLearningJson } from "../../lib/learning/response-capacity";
import { useStartReview } from "./useStartReview";
import { actionPendingProps } from "../../lib/action-feedback";
import "./review-surface.css";

// Older tasks have no stored structured link. The server recovers their
// exact original basis only when the saved creation receipt proves it.
export function ReviewTaskStart({
  answerId,
  accountId,
  csrfToken,
  onOpen,
  onHistory,
}: {
  answerId: string;
  accountId: string;
  csrfToken: string;
  onOpen: (sessionId: string) => void;
  onHistory?: () => void;
}) {
  const request = useRef<AbortController | null>(null);
  const [reading, setReading] = useState(true),
    [readError, setReadError] = useState(""),
    [target, setTarget] = useState<{ sessionId: string } | null>(null),
    [unavailable, setUnavailable] = useState(false),
    [sourceUnavailable, setSourceUnavailable] = useState(false),
    [retry, setRetry] = useState(0);
  const { startReview, busy, error } = useStartReview({
    accountId,
    csrfToken,
    onOpen,
  });
  useEffect(() => {
    if (!uuid.safeParse(answerId).success) return;
    const controller = new AbortController();
    request.current = controller;
    void (async () => {
      await Promise.resolve();
      if (controller.signal.aborted) return;
      setReading(true);
      setReadError("");
      setTarget(null);
      setUnavailable(false);
      setSourceUnavailable(false);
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
        if (response.status === 404) {
          if (!controller.signal.aborted) setUnavailable(true);
          return;
        }
        if (response.status === 409) {
          if (!controller.signal.aborted)
            setReadError("旧安排已变化或暂无法确认，请重试读取。");
          return;
        }
        if (response.status === 403) {
          const parsed = z
            .object({ error: z.object({ code: z.string() }) })
            .safeParse(await boundedLearningJson(response));
          if (
            parsed.success &&
            parsed.data.error.code === "SOURCE_UNAVAILABLE"
          ) {
            if (!controller.signal.aborted) setSourceUnavailable(true);
            return;
          }
        }
        if (!response.ok) throw Error();
        const value = z
          .object({ source: selectionSchema, sessionId: uuid })
          .parse(await boundedLearningJson(response));
        if (!controller.signal.aborted)
          setTarget({ sessionId: value.sessionId });
      } catch {
        if (!controller.signal.aborted)
          setReadError("旧安排暂不可读取，请重试。");
      } finally {
        if (request.current === controller) {
          request.current = null;
          if (!controller.signal.aborted) setReading(false);
        }
      }
    })();
    return () => controller.abort();
  }, [answerId, accountId, csrfToken, retry]);
  if (unavailable || !uuid.safeParse(answerId).success)
    return (
      <section className="review-schedule" role="status">
        <p>无法确认这项旧复测的原题，未开启其他练习。</p>
        {onHistory && (
          <Button onClick={onHistory}>
            <ControlIcon icon={History} />
            查看练习记录
          </Button>
        )}
      </section>
    );
  return (
    <section className="review-schedule">
      <p className="atelier-kicker">独立复测</p>
      <h2>开始独立复测</h2>
      <p>使用对应资料中的同一题目独立作答。不会再抽出正在复习的同一道题。</p>
      {reading && <p role="status">正在读取复测安排…</p>}
      {sourceUnavailable && (
        <p role="status">对应练习或资料当前不可用于复测，请查看练习记录。</p>
      )}
      {sourceUnavailable && onHistory && (
        <Button onClick={onHistory}>
          <ControlIcon icon={History} />
          查看练习记录
        </Button>
      )}
      {target && (
        <Button
          disabled={busy}
          {...actionPendingProps(busy)}
          onClick={() => void startReview(target.sessionId, answerId)}
        >
          <ControlIcon icon={Play} />
          <ActionPendingLabel pending={busy} pendingLabel="正在开启复测…">
            开始复测
          </ActionPendingLabel>
        </Button>
      )}
      {readError && (
        <Button onClick={() => setRetry((value) => value + 1)}>
          <ControlIcon icon={RefreshCw} />
          重试读取
        </Button>
      )}
      {(readError || error) && <p role="alert">{readError || error}</p>}
    </section>
  );
}
