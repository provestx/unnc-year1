"use client";
import { useState } from "react";
import { DisclosureSummary } from "../../components/disclosure-summary";
import type { TrustedPrincipal } from "@/lib/stage2-contracts";
import { isLegacyOwnerPrincipal } from "@/lib/stage2-contracts";
import { AdminTargetView } from "../admin/target-view";
import { ConnectedAdminBodyView } from "../admin/connected-body-view";
import "./status-view.css";

export function AccountManagement({
  principal,
  csrfToken,
}: {
  principal: TrustedPrincipal;
  csrfToken: string;
}) {
  const [selected, setSelected] = useState<{
    scope: string;
    name: string;
  } | null>(null);
  if (
    (principal.kind !== "account" && !isLegacyOwnerPrincipal(principal)) ||
    !csrfToken ||
    (!principal.capabilities.includes("platform:admins:assign") &&
      !principal.capabilities.includes("business:body:read"))
  )
    return null;
  const scope = `${principal.accountId}:${principal.grantRevision}`;
  return (
    <details className="account-management" open>
      <DisclosureSummary>网站管理</DisclosureSummary>
      <p>内容仅本人可见，管理员查看会留记录。</p>
      <AdminTargetView
        onVerified={(name) => setSelected({ scope, name })}
        principal={principal}
        csrfToken={csrfToken}
      />
      <ConnectedAdminBodyView
        suggestedUsername={
          selected?.scope === scope ? selected.name : undefined
        }
        enabled={principal.capabilities.includes("business:body:read")}
        accessKey={`${principal.accountId}:${principal.grantRevision}`}
        csrfToken={csrfToken}
      />
    </details>
  );
}
