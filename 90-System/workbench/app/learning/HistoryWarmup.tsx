"use client";

import { useCallback } from "react";
import {
  useIdleMemoryWarm,
  useRetainedState,
} from "../../hooks/use-retained-state";
import {
  canUsePrivateLearning,
  createLearningClient,
  type LearningHistory,
} from "../../lib/learning/client";
import type { TrustedPrincipal } from "../../lib/stage2-contracts";
import {
  READ_SCOPE_REQUEST,
  scopedPrivateReadResponse,
} from "../../lib/private-read-scope";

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
  const load = useCallback(
    async (signal: AbortSignal) => {
      const accept = beginHistoryRead();
      const scope = { ownerId: accountId, grantRevision };
      const history = await createLearningClient({
        accountId,
        csrfToken,
        signal,
        fetch: async (input, init) => {
          const headers = new Headers(init?.headers);
          headers.set(READ_SCOPE_REQUEST, "1");
          const response = await fetch(input, { ...init, headers });
          return scopedPrivateReadResponse(response, scope, () =>
            signal.aborted ? null : scope,
          );
        },
      }).history();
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
  );
  return null;
}
