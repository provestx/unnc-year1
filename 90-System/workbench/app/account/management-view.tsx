"use client";
import type { TrustedPrincipal } from "@/lib/stage2-contracts";
import { isLegacyOwnerPrincipal } from "@/lib/stage2-contracts";
import { AdminTargetView } from "../admin/target-view";
import { ConnectedAdminBodyView } from "../admin/connected-body-view";
import { StatisticsView } from "../admin/statistics-view";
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
    (!principal.capabilities.includes("business:manage") &&
      !principal.capabilities.includes("platform:admins:assign") &&
      !principal.capabilities.includes("business:body:read"))
  )
    return null;
  return (
    <details className="account-management">
      <summary>平台管理</summary>
      <p>管理权限与本人学习分开；读取他人正文仍按原规则留下审计记录。</p>
      {principal.capabilities.includes("business:manage") && <StatisticsView />}
      <AdminTargetView principal={principal} csrfToken={csrfToken} />
      <ConnectedAdminBodyView
        enabled={principal.capabilities.includes("business:body:read")}
        accessKey={`${principal.accountId}:${principal.grantRevision}`}
        csrfToken={csrfToken}
      />
    </details>
  );
}
