"use client";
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
  if (
    (principal.kind !== "account" && !isLegacyOwnerPrincipal(principal)) ||
    !csrfToken ||
    (!principal.capabilities.includes("platform:admins:assign") &&
      !principal.capabilities.includes("business:body:read"))
  )
    return null;
  return (
    <details className="account-management" open>
      <DisclosureSummary>平台管理</DisclosureSummary>
      <p>内容仅本人可见，管理员查看会留记录。</p>
      <AdminTargetView principal={principal} csrfToken={csrfToken} />
      <ConnectedAdminBodyView
        enabled={principal.capabilities.includes("business:body:read")}
        accessKey={`${principal.accountId}:${principal.grantRevision}`}
        csrfToken={csrfToken}
      />
    </details>
  );
}
