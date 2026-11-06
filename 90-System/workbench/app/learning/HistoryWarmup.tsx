"use client";

import { useCallback } from "react";
import {
  useIdleMemoryWarm,
  useRetainedState,
  useRetainedCompareClear,
} from "../../hooks/use-retained-state";
import {
  canUsePrivateLearning,
  type LearningHistory,
} from "../../lib/learning/client";
import { readSharedLearningHistory } from "../../lib/learning/shared-history";
import type { TrustedPrincipal } from "../../lib/stage2-contracts";
import { PrivateReadScopeError } from "../../lib/private-read-scope";

const discardIdentityFailure = (error: unknown) =>
  error instanceof PrivateReadScopeError ||
  (error instanceof Error &&
    "status" in error &&
    (error.status === 401 || error.status === 403));

// A real, account-scoped history read. The history view continues to reconcile
// its own fresh read, including archive and pending-write handling.
export function HistoryWarmup({
  principal,
  csrfToken,
  enabled,
}: {
  principal: TrustedPrincipal;
  csrfToken: string;
  enabled: boolean;
}) {
  const accountId = principal.kind === "account" ? principal.accountId : "";
  const grantRevision =
    principal.kind === "account" ? principal.grantRevision : "";
  const [, , beginHistoryRead] = useRetainedState<LearningHistory>(
    "learning:history",
    [],
  );
  const clearHistory = useRetainedCompareClear("learning:history");
  const load = useCallback(
    async (signal: AbortSignal) => {
      const accept = beginHistoryRead();
      const history = await readSharedLearningHistory({
        accountId,
        grantRevision,
        csrfToken,
        signal,
      });
      if (signal.aborted || !accept(history))
        throw new Error("Read superseded");
      return history;
    },
    [accountId, grantRevision, csrfToken, beginHistoryRead],
  );
  useIdleMemoryWarm(
    `learning:history:warm:${accountId}`,
    accountId,
    load,
    enabled && Boolean(csrfToken) && canUsePrivateLearning(principal),
    30_000,
    discardIdentityFailure,
    clearHistory,
  );
  return null;
}
