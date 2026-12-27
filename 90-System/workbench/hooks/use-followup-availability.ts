import { useEffect, useState } from "react";
import { createLearningClient } from "../lib/learning/client";
import type { FollowupCursor } from "../lib/learning/domain";

// Count qualified, current questions. A partial page (even an empty one)
// cannot prove there are no more candidates.
export function useFollowupAvailability(
  accountId: string | null,
  csrfToken: string,
  active: boolean,
  materialVersionId?: string,
) {
  const [retry, setRetry] = useState(0);
  const key = JSON.stringify([accountId, materialVersionId, active, retry]);
  const [result, setResult] = useState<{
    key: string;
    counts: Map<string, number> | null;
  }>();
  if (result && result.key !== key) setResult(undefined);
  useEffect(() => {
    if (!active || !accountId || !csrfToken) return;
    const controller = new AbortController();
    const client = createLearningClient({
      accountId,
      csrfToken,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
    });
    void (async () => {
      const counts = new Map<string, number>();
      const seen = new Set<string>(),
        cursors = new Set<string>();
      let cursor: FollowupCursor | undefined;
      do {
        const page = await client.followupsPage(materialVersionId, cursor);
        if (controller.signal.aborted) return;
        for (const { source, basis } of page.candidates) {
          const id = basis.sessionId + ":" + basis.answerId;
          if (seen.has(id)) continue;
          seen.add(id);
          counts.set(
            source.materialVersionId,
            (counts.get(source.materialVersionId) ?? 0) + 1,
          );
        }
        cursor = page.nextCursor ?? undefined;
        if (cursor && cursors.has(JSON.stringify(cursor)))
          throw Error("Repeated cursor");
        if (cursor) cursors.add(JSON.stringify(cursor));
      } while (cursor);
      setResult({ key, counts });
    })().catch(() => {
      if (!controller.signal.aborted) setResult({ key, counts: null });
    });
    return () => controller.abort();
  }, [accountId, active, csrfToken, key, materialVersionId]);
  const current = result?.key === key ? result : undefined;
  return {
    count: (id: string) =>
      current?.counts ? (current.counts.get(id) ?? 0) : undefined,
    failed: current?.counts === null,
    retry: () => setRetry((n) => n + 1),
  };
}
