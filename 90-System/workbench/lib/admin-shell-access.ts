import type { TrustedPrincipal } from "./stage2-contracts";

/** Sidebar and /admin chrome only. Server capabilities remain the permission boundary. */
export function canOpenAdminShell(
  principal: TrustedPrincipal | null | undefined,
): boolean {
  if (!principal) return false;
  if (principal.role === "platform_owner") return true;
  return (
    principal.kind === "account" &&
    (principal.capabilities.includes("platform:admins:assign") ||
      principal.capabilities.includes("business:body:read"))
  );
}
