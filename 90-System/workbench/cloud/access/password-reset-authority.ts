import type { Identity } from "../accounts";
import type { ResetAuditContext } from "../password-reset.mjs";
import { tokenHash } from "../account-crypto.mjs";
import { accountLifecycleChecks } from "./account-lifecycle";
import { maintenanceOpenChecks } from "./release-maintenance";

// A password-only policy. It grants no owner, administrator assignment or
// business capability and never treats the old provestx account as provest.
export async function passwordResetAuthority(
  db: D1Database,
  identity: Identity,
): Promise<ResetAuditContext | null> {
  if (
    identity.legacy ||
    identity.role !== "user" ||
    (identity.usernameNormalized ?? identity.username) !== "provest" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(identity.id) ||
    !/^v2\.[a-f0-9]{64}$/.test(identity.token)
  )
    return null;
  const owner = await db
    .prepare(
      `SELECT o.revision FROM platform_owner o JOIN auth_users u ON u.id=o.user_id
      WHERE o.singleton=1 AND o.user_id=? AND u.username='provest' COLLATE BINARY
      AND u.role='user' AND (SELECT COUNT(*) FROM platform_owner)=1`,
    )
    .bind(identity.id)
    .first<{ revision: string }>();
  if (!owner || !/^[A-Za-z0-9_-]{1,50}$/.test(owner.revision)) return null;
  const now =
    "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
  const authorization = {
    sql: `EXISTS(SELECT 1 FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id
      JOIN platform_owner o ON o.user_id=u.id AND o.singleton=1 AND o.revision=?
      WHERE s.token_hash=? AND s.user_id=? AND s.role='user' AND u.role='user'
      AND u.username='provest' COLLATE BINARY
      AND (SELECT COUNT(*) FROM auth_users WHERE username='provest' COLLATE NOCASE)=1
      AND (SELECT COUNT(*) FROM platform_owner)=1
      AND s.expires_at>${now} AND s.last_seen_at>${now}-86400000
      AND s.created_at<=${now} AND s.expires_at<=s.created_at+604800000)`,
    bindings: [
      owner.revision,
      await tokenHash(identity.token),
      identity.id,
    ] as (string | number | null)[],
  };
  // The exact native account and current session are read from trusted storage;
  // neither a display name nor an owner/admin role is proof of this permission.
  if (
    !(await db
      .prepare(`SELECT 1 AS allowed WHERE ${authorization.sql}`)
      .bind(...authorization.bindings)
      .first())
  )
    return null;
  for (const check of [
    ...(await maintenanceOpenChecks(db)),
    ...(await accountLifecycleChecks(db, identity.id)),
  ]) {
    authorization.sql += ` AND ((${check.sql})=1)`;
    authorization.bindings.push(...check.bindings);
  }
  return {
    requestId: crypto.randomUUID(),
    actorId: identity.id,
    grantRevision: `password-reset:provest:v1.o:${owner.revision}`,
    authorization,
  };
}
