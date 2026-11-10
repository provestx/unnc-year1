"use client";

import { useEffect, useRef, useState } from "react";
import { beginPending } from "../../hooks/use-action-pending";
import { reviewActionKey } from "../../lib/action-feedback";
import { z } from "zod";
import { selectionSchema } from "../../lib/learning/domain";
import { reviewOperationId } from "../../lib/learning/review-identity";
import { uuid } from "../../lib/stage2-contracts";
import { createLearningClient } from "../../lib/learning/client";
import { boundedLearningJson } from "../../lib/learning/response-capacity";

const savedOpenSchema = z
  .object({
    version: z.literal(1),
    accountId: uuid,
    sessionId: uuid,
    answerId: uuid,
    operationId: uuid,
    source: selectionSchema,
  })
  .strict();

// A durable account-scoped key records the exact operation before dispatch.
// Keeping it after confirmation also prevents another tab from opening the
// same review cycle again. A later answer has a different basis and key.
export function useStartReview({
  accountId,
  csrfToken,
  onOpen,
}: {
  accountId: string;
  csrfToken: string;
  onOpen: (sessionId: string) => void;
}) {
  const request = useRef<AbortController | null>(null);
  const pending = useRef(new Map<string, string>());
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [accountId],
  );
  async function startReview(sessionId: string, answerId: string) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    beginPending(() => {
      setPendingKey(reviewActionKey(sessionId, answerId));
      setError("");
    });
    try {
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(30000),
      ]);
      const key = `learning:review-open:v1:${accountId}:${sessionId}:${answerId}`;
      const run = async () => {
        // A deterministic operation ID preserves server-side deduplication
        // even if browser storage or cross-tab locks are unavailable.
        let stored = pending.current.get(key) ?? null;
        try {
          stored = window.localStorage.getItem(key) ?? stored;
        } catch {
          /* private browsing */
        }
        const client = createLearningClient({ accountId, csrfToken, signal });
        let source;
        if (!stored) {
          const query = new URLSearchParams({ sessionId, answerId });
          // Recover an already accepted open before consulting the current
          // recommendation, which may have changed since the original click.
          const attempt = await fetch(
            `/api/local/v2/learning/review-attempt?${query}`,
            { credentials: "same-origin", cache: "no-store", signal },
          );
          if (!attempt.ok) throw Error();
          const existing = z
            .object({ sessionId: uuid.nullable() })
            .parse(await boundedLearningJson(attempt));
          if (existing.sessionId) {
            const current = await client.session(existing.sessionId);
            if (
              current.reviewBasis?.sessionId !== sessionId ||
              current.reviewBasis.answerId !== answerId
            )
              throw Error();
            if (current.state === "archived") throw Error("ARCHIVED_REVIEW");
            if (current.readOnly) throw Error("SOURCE_UNAVAILABLE");
            if (!signal.aborted) onOpen(existing.sessionId);
            return;
          }
          const response = await fetch(
            `/api/local/v2/learning/review-target?${query}`,
            {
              credentials: "same-origin",
              cache: "no-store",
              signal,
            },
          );
          if (response.status === 409) throw Error("STALE_REVIEW");
          if (!response.ok) throw Error();
          source = z
            .object({ source: selectionSchema })
            .parse(await boundedLearningJson(response)).source;
        }
        const stableOperationId = await reviewOperationId(
          accountId,
          sessionId,
          answerId,
        );
        const operation = stored
          ? savedOpenSchema.parse(JSON.parse(stored))
          : savedOpenSchema.parse({
              version: 1,
              accountId,
              sessionId,
              answerId,
              operationId: stableOperationId,
              source,
            });
        if (
          operation.accountId !== accountId ||
          operation.sessionId !== sessionId ||
          operation.answerId !== answerId ||
          operation.operationId !== stableOperationId
        )
          throw Error();
        if (!stored) {
          const serialized = JSON.stringify(operation);
          pending.current.set(key, serialized);
          try {
            window.localStorage.setItem(key, serialized);
          } catch {
            /* deterministic retry remains safe */
          }
        }
        const opened = await client.mutateWithSession("open", {
          operationId: operation.operationId,
          source: operation.source,
          mode: "recall",
          reviewBasis: { sessionId, answerId },
        });
        const current =
          opened.session ?? (await client.session(opened.receipt.sessionId));
        if (current.state === "archived") throw Error("ARCHIVED_REVIEW");
        if (current.readOnly) throw Error("SOURCE_UNAVAILABLE");
        if (!signal.aborted) onOpen(opened.receipt.sessionId);
      };
      if (navigator.locks)
        await navigator.locks.request(key, { mode: "exclusive", signal }, run);
      else await run();
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error && cause.message === "ARCHIVED_REVIEW"
            ? "这次复习已归档，请在练习记录中恢复后继续。"
            : cause instanceof Error &&
                (cause.message === "STALE_REVIEW" ||
                  ("code" in cause && cause.code === "REVISION_CONFLICT"))
              ? "复习安排已变化，请刷新后重新选择。"
              : "复习暂未开启，请重试。资料更新或不可用时，请重新选择课程资料。",
        );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPendingKey(null);
      }
    }
  }
  return { startReview, busy: pendingKey !== null, pendingKey, error };
}
