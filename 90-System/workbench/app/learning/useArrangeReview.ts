"use client";
import { useEffect, useRef, useState } from "react";
import { boundedLearningJson } from "../../lib/learning/response-capacity";
import { confirmedSiteTask } from "../../lib/site-task-save";
import type { ReviewItem } from "../account/TodayCalendar";

async function operationId(
  accountId: string,
  item: Pick<ReviewItem, "sessionId" | "answerId">,
  date: string,
) {
  const bytes = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(
        `unnc-arrange-review-v1:${accountId}:${item.sessionId}:${item.answerId}:${date}`,
      ),
    ),
  );
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes.slice(0, 16)]
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export function useArrangeReview({
  accountId,
  csrfToken,
  onSaved,
}: {
  accountId: string;
  csrfToken: string;
  onSaved: () => void;
}) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), [accountId]);
  async function arrange(
    item: Pick<ReviewItem, "sessionId" | "answerId">,
    date: string,
  ) {
    if (request.current) return false;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error();
      const opId = await operationId(accountId, item, date);
      const response = await fetch("/api/local/v2/learning/arrange-review", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": csrfToken,
        },
        body: JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          operationId: opId,
          sessionId: item.sessionId,
          answerId: item.answerId,
          date,
        }),
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(30000),
        ]),
      });
      const value = await boundedLearningJson(response);
      const task = confirmedSiteTask(response.status, value, {
        opId,
        kind: "create",
        patch: {},
      });
      if (
        !task ||
        task.reviewLink?.sessionId !== item.sessionId ||
        task.reviewLink?.answerId !== item.answerId
      )
        throw Error();
      if (!controller.signal.aborted) onSaved();
      return !controller.signal.aborted;
    } catch {
      if (!controller.signal.aborted)
        setError("尚未确认安排，请重试同一日期，或在任务中心核对。");
      return false;
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }
  return { arrange, busy, error };
}
