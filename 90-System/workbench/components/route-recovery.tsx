"use client";

import { useCallback, type ReactNode } from "react";
import { appCommit } from "virtual:workbench-version";
import {
  BackgroundIntakeUploadProvider,
  useBackgroundIntakeUploads,
} from "../hooks/use-background-intake-uploads";
import { RouteRecoveryContext } from "./lazy-view";

// Only a build mismatch can trigger a document navigation. An offline request,
// an invalid response, or a runtime exception is not proof of a new release.
function RouteRecovery({
  safe,
  children,
}: {
  safe: () => boolean;
  children: ReactNode;
}) {
  const { entries, confirmations } = useBackgroundIntakeUploads();
  const recover = useCallback(
    (latest: string) => {
      if (!appCommit || latest === appCommit || !/^[a-f0-9]{40}$/.test(latest))
        return;
      if (
        !safe() ||
        document.hidden ||
        document.querySelector(
          "dialog[open]:not(.practice-upload-card-inline),.course-recovery-status button:disabled",
        ) ||
        Array.from(
          document.querySelectorAll<HTMLInputElement>("input[type=file]"),
        ).some((input) => input.files?.length) ||
        entries.some(
          (item) =>
            item.hasFile ||
            item.continuationPending ||
            item.phase === "uploading" ||
            item.phase === "preparing",
        ) ||
        confirmations.some(
          (item) =>
            item.checking ||
            item.phase === "saving" ||
            item.phase === "unknown",
        )
      )
        return;
      // A tab can see two different edge versions during rollout. Bound refresh
      // by time, not just by commit, to avoid ping-pong between them.
      try {
        const key = "salistudy:last-route-recovery";
        const last = Number(sessionStorage.getItem(key));
        if (!Number.isFinite(last) || Date.now() - last < 120000) return;
        sessionStorage.setItem(key, String(Date.now()));
      } catch {
        return;
      }
      window.location.reload();
    },
    [safe, entries, confirmations],
  );
  return (
    <RouteRecoveryContext.Provider value={recover}>
      {children}
    </RouteRecoveryContext.Provider>
  );
}

export function WorkbenchUploads({
  accountId,
  csrfToken,
  safe,
  children,
}: {
  accountId: string;
  csrfToken: string;
  safe: () => boolean;
  children: ReactNode;
}) {
  return (
    <BackgroundIntakeUploadProvider accountId={accountId} csrfToken={csrfToken}>
      <RouteRecovery safe={safe}>{children}</RouteRecovery>
    </BackgroundIntakeUploadProvider>
  );
}
