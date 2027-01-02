"use client";
import { useCallback } from "react";
import { useIdleMemoryWarm } from "../../hooks/use-retained-state";
import { PrivateReadScopeError } from "../../lib/private-read-scope";
import { canUsePrivateLearning } from "../../lib/learning/client";
import type { TrustedPrincipal } from "../../lib/stage2-contracts";

export function dashboardKey(accountId: string, courseId = "") {
  return `learning:dashboard:${accountId}:${courseId}`;
}
export const discardIdentityFailure = (error: unknown) =>
  error instanceof PrivateReadScopeError ||
  (error instanceof Error &&
    "status" in error &&
    (error.status === 401 ||
      (error.status === 403 && "code" in error && error.code === "FORBIDDEN")));

export function WarmCourseMonitor({
  principal,
  csrfToken,
}: {
  principal: TrustedPrincipal;
  csrfToken: string;
}) {
  const accountId = principal.kind === "account" ? principal.accountId : "";
  const grantRevision =
    principal.kind === "account" ? principal.grantRevision : "";
  const loadScopedDashboard = useCallback(
    async (signal: AbortSignal) => {
      const { loadDashboard } = await import("./CourseMonitor");
      signal.throwIfAborted();
      return loadDashboard(accountId, grantRevision, signal);
    },
    [accountId, grantRevision],
  );
  const loadCourses = useCallback(
    async (signal: AbortSignal) => {
      const { loadMonitorCourses } = await import("./CourseMonitor");
      signal.throwIfAborted();
      return loadMonitorCourses(accountId, grantRevision, csrfToken, signal);
    },
    [accountId, grantRevision, csrfToken],
  );
  const eligible = canUsePrivateLearning(principal) && Boolean(csrfToken);
  useIdleMemoryWarm(
    dashboardKey(accountId),
    accountId,
    loadScopedDashboard,
    eligible,
    30_000,
    discardIdentityFailure,
  );
  useIdleMemoryWarm(
    `courses:monitor:${accountId}`,
    accountId,
    loadCourses,
    eligible,
    30_000,
    discardIdentityFailure,
  );
  return null;
}
