import {
  adminTargetSchema,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { accountLifecycleEnabled } from "./account-lifecycle";
import { AccessError, readAccountAuthority } from "./grants";
import type { AccessIdentityPort } from "./identity";

// Owner-only exact lookup of existing native accounts. No prefix listing,
// inferred UUID, legacy identity, private body, email or reset metadata.
export function createAdminTargetLookup(
  db: D1Database,
  identity: AccessIdentityPort,
) {
  const owner = async (principal: TrustedPrincipal) => {
    const fresh = await identity.revalidateBusiness(
      principal,
      "platform:admins:assign",
    );
    if (fresh.role !== "platform_owner")
      throw new AccessError("FORBIDDEN", 403);
    return fresh;
  };
  return async (principal: TrustedPrincipal, username: string) => {
    const actor = await owner(principal);
    if (!/^[A-Za-z0-9_]{1,32}$/.test(username))
      throw new AccessError("INVALID_INPUT", 422);
    try {
      const result = await db
        .prepare(
          "SELECT id FROM auth_users WHERE username=? COLLATE NOCASE AND role='user' LIMIT 2",
        )
        .bind(username)
        .all<{ id: string }>();
      if (!result.success || result.results.length > 1)
        throw new AccessError("UNAVAILABLE", 503, true);
      const id = result.results[0]?.id;
      const authority = id ? await readAccountAuthority(db, id) : null;
      if (
        !authority &&
        id &&
        actor.kind === "account" &&
        id !== actor.accountId &&
        accountLifecycleEnabled(db)
      ) {
        const pending = await db
          .prepare(
            `SELECT e.operation_id, u.username FROM account_erasure e JOIN auth_users u ON u.id=e.user_id JOIN account_lifecycle l ON l.user_id=e.user_id
        WHERE e.user_id=? AND e.completed_at IS NULL AND l.state='deactivated' AND l.revision=e.revision`,
          )
          .bind(id)
          .first<{ operation_id: string; username: string }>();
        if (pending) {
          await owner(principal);
          return adminTargetSchema.parse({
            kind: "account",
            accountId: id,
            username: pending.username,
            role: "user",
            grantRevision: "erasing:" + pending.operation_id,
          });
        }
      }
      await owner(principal);
      if (
        !authority ||
        authority.principal.accountId === actor.accountId ||
        authority.principal.role === "platform_owner"
      )
        return null;
      const {
        accountId,
        username: display,
        role,
        grantRevision,
      } = authority.principal;
      return adminTargetSchema.parse({
        kind: "account",
        accountId,
        username: display,
        role,
        grantRevision,
      });
    } catch (error) {
      if (error instanceof AccessError) throw error;
      throw new AccessError("UNAVAILABLE", 503, true);
    }
  };
}
