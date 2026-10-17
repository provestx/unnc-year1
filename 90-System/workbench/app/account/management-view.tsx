"use client";
import type { TrustedPrincipal } from "@/lib/stage2-contracts";
import { isLegacyOwnerPrincipal } from "@/lib/stage2-contracts";
import { AdminTargetView } from "../admin/target-view";
import { AdminBodyView } from "../admin/body-view";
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
    <details className="account-management">
      <summary>平台管理</summary>
      <p>管理权限与本人学习分开；读取他人正文仍按原规则留下审计记录。</p>
      <AdminTargetView principal={principal} csrfToken={csrfToken} />
      <AdminBodyView
        enabled={principal.capabilities.includes("business:body:read")}
        accessKey={`${principal.accountId}:${principal.grantRevision}`}
        readBody={(input) =>
          fetch("/api/local/v2/admin/body", {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              "X-Workbench-CSRF": csrfToken,
            },
            body: JSON.stringify(input),
          })
        }
      />
    </details>
  );
}
