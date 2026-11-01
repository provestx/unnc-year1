"use client";
import { useMemo } from "react";
import type { ComponentProps } from "react";
import { TasksView } from "../tasks-view";
import { uuid, type TrustedPrincipal } from "../../lib/stage2-contracts";

type Props = Omit<ComponentProps<typeof TasksView>, "stage2Access"> & {
  principal: TrustedPrincipal | null;
  csrfToken: string | null;
};
// The integrator mounts this only with /v2/me and the actor's own task data.
// Account/authorization changes replace the editor memory and retry context.
export function AccountTasksView({ principal, csrfToken, ...props }: Props) {
  const account = principal?.kind === "account" ? principal : null;
  const scope = account
    ? JSON.stringify([account.accountId, account.grantRevision])
    : "unavailable";
  const access = useMemo(() => {
    if (
      !account ||
      !uuid.safeParse(account.accountId).success ||
      account.dataOwner !== account.accountId ||
      !csrfToken ||
      !/^[a-f0-9]{64}$/.test(csrfToken)
    )
      return undefined;
    return {
      accountId: account.accountId,
      csrfToken,
      capabilities: account.capabilities,
      saveTask: (
        input: Parameters<
          NonNullable<
            ComponentProps<typeof TasksView>["stage2Access"]
          >["saveTask"]
        >[0],
        signal: AbortSignal,
      ) =>
        fetch("/api/local/v2/tasks/save", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Workbench-CSRF": csrfToken,
          },
          body: JSON.stringify(input),
          signal,
        }),
    };
  }, [account, csrfToken]);
  return <TasksView key={scope} {...props} stage2Access={access} />;
}
