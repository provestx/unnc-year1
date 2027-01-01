import {
  eraseLearning,
  finishErasure,
  type ErasureStorage,
} from "./erase-learning";
import {
  CONTRACT_VERSION,
  deactivateAccountSchema,
  deactivationReceiptSchema,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { accountLifecycleEnabled } from "./account-lifecycle";
import {
  AccessError,
  accessRequestHash,
  readAccountAuthority,
  unprivilegedAccountSql,
} from "./grants";
import type { AccessIdentityPort } from "./identity";
import { commitSiteWrites } from "./site-writes";

const route = "/api/local/v2/admins/deactivate";

export async function deactivateAccount(
  db: D1Database,
  identity: AccessIdentityPort,
  principal: TrustedPrincipal,
  raw: unknown,
  storage: ErasureStorage,
) {
  if (principal.kind !== "account" || !accountLifecycleEnabled(db))
    throw new AccessError("FORBIDDEN");
  const actor = await identity.revalidate(principal, "platform:admins:assign");
  const parsed = deactivateAccountSchema.safeParse(raw);
  if (!parsed.success) throw new AccessError("INVALID_INPUT", 422);
  const {
    targetAccountId: id,
    operationId,
    expectedRevision,
    confirmUsername,
  } = parsed.data;
  if (actor.role !== "platform_owner" || actor.accountId === id)
    throw new AccessError("FORBIDDEN");
  if (
    !storage.MATERIAL_ORIGINALS?.list ||
    !storage.MATERIAL_ORIGINALS.delete ||
    !storage.MATERIAL_CLEAN?.list ||
    !storage.MATERIAL_CLEAN.delete
  )
    throw new AccessError("UNAVAILABLE", 503);
  if (expectedRevision.startsWith("erasing:")) {
    const pending = await db
      .prepare(
        `SELECT e.revision FROM account_erasure e JOIN auth_users u ON u.id=e.user_id JOIN account_lifecycle l ON l.user_id=e.user_id
      WHERE e.user_id=? AND e.operation_id=? AND u.username=? COLLATE NOCASE AND l.state='deactivated' AND l.revision=e.revision`,
      )
      .bind(id, operationId, confirmUsername)
      .first<{ revision: string }>();
    if (!pending || expectedRevision !== "erasing:" + operationId)
      throw new AccessError("REVISION_CONFLICT", 409);
    await finishErasure(db, storage, id, pending.revision);
    return {
      contractVersion: CONTRACT_VERSION,
      operationId,
      targetAccountId: id,
      state: "deactivated",
      revision: pending.revision,
    };
  }
  const hash = await accessRequestHash(parsed.data);
  const key = [actor.accountId, route, operationId];
  // The access operation is the durable audit record. It contains only IDs,
  // a request digest, the lifecycle revision and the time of the transition.
  const replay = async () => {
    const row = await db
      .prepare(
        "SELECT request_hash,receipt FROM account_access_operations WHERE actor_id=? AND route=? AND operation_id=?",
      )
      .bind(...key)
      .first<{ request_hash: string; receipt: string }>();
    if (!row) return null;
    if (row.request_hash !== hash)
      throw new AccessError("REVISION_CONFLICT", 409);
    const receipt = deactivationReceiptSchema.parse(JSON.parse(row.receipt));
    if (receipt.targetAccountId !== id || receipt.operationId !== operationId)
      throw new AccessError("UNAVAILABLE", 503);
    await finishErasure(db, storage, id, receipt.revision);
    return receipt;
  };
  const saved = await replay();
  if (saved) return saved;
  const target = await readAccountAuthority(db, id);
  if (!target || target.principal.role !== "user")
    throw new AccessError("FORBIDDEN");
  if (
    target.principal.grantRevision !== expectedRevision ||
    target.principal.username !== confirmUsername
  )
    throw new AccessError("REVISION_CONFLICT", 409);
  const checks = await identity.transactionChecks(principal);
  const revision = crypto.randomUUID();
  const receipt = deactivationReceiptSchema.parse({
    contractVersion: CONTRACT_VERSION,
    operationId,
    targetAccountId: id,
    state: "deactivated",
    revision,
  });
  const now = new Date().toISOString();
  const guard = (sql: string, ...values: (string | number | null)[]) =>
    db
      .prepare(
        `SELECT CASE WHEN (${sql}) THEN 1 ELSE json('deactivation-conflict') END`,
      )
      .bind(...values);
  // SQLite rolls the whole batch back on a failed assertion. Never run
  // cleanup on replay: the same address may already belong to a new account.
  const email =
    "SELECT COALESCE((SELECT email FROM verified_account_emails WHERE user_id=u.id),u.student_email) FROM auth_users u WHERE u.id=?";
  try {
    const results = await commitSiteWrites(db, [
      ...checks.map((check) => guard(check.sql, ...check.bindings)),
      guard(
        `EXISTS(SELECT 1 FROM auth_users u WHERE u.id=? AND u.role='user'
        AND u.username=? COLLATE NOCASE AND ${unprivilegedAccountSql("u")}
        AND NOT EXISTS(SELECT 1 FROM trusted_shared_email_accounts WHERE user_id=u.id)
        AND NOT EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id=u.id AND state!='active')
        AND COALESCE((SELECT revision FROM account_grant_state WHERE user_id=u.id),'ungranted')=?)`,
        id,
        confirmUsername,
        target.stateRevision,
      ),
      db
        .prepare(
          "INSERT INTO account_access_operations(actor_id,route,operation_id,request_hash,receipt,created_at) VALUES(?,?,?,?,?,?)",
        )
        .bind(...key, hash, JSON.stringify(receipt), now),
      db
        .prepare(
          `INSERT INTO account_lifecycle(user_id,state,revision,updated_at) VALUES(?,'deactivated',?,?)
        ON CONFLICT(user_id) DO UPDATE SET state=excluded.state,revision=excluded.revision,updated_at=excluded.updated_at`,
        )
        .bind(id, revision, now),
      db.prepare("DELETE FROM auth_sessions WHERE user_id=?").bind(id),
      db
        .prepare("DELETE FROM auth_password_reset_tokens WHERE user_id=?")
        .bind(id),
      db
        .prepare("DELETE FROM email_verification_challenges WHERE user_id=?")
        .bind(id),
      db
        .prepare(
          `DELETE FROM registration_email_challenges WHERE email=(${email}) COLLATE NOCASE`,
        )
        .bind(id),
      db
        .prepare(
          `UPDATE registration_email_invites SET verification_proof_digest=NULL,verification_proof_expires_at=NULL,verification_code_digest=NULL,verification_challenge_id=NULL WHERE email=(${email}) COLLATE NOCASE AND claimed_by IS NULL`,
        )
        .bind(id),
      db
        .prepare("DELETE FROM verified_account_emails WHERE user_id=?")
        .bind(id),
      db
        .prepare(
          "UPDATE auth_users SET student_email=NULL,password_hash='disabled' WHERE id=?",
        )
        .bind(id),
      ...eraseLearning(db, id, actor.accountId, operationId, revision, now),
      guard(
        `EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id=? AND state='deactivated' AND revision=?)
        AND NOT EXISTS(SELECT 1 FROM auth_sessions WHERE user_id=?)
        AND NOT EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=?)
        AND NOT EXISTS(SELECT 1 FROM auth_users WHERE id=? AND student_email IS NOT NULL)
        AND EXISTS(SELECT 1 FROM account_access_operations WHERE actor_id=? AND route=? AND operation_id=? AND receipt=?)`,
        id,
        revision,
        id,
        id,
        id,
        ...key,
        JSON.stringify(receipt),
      ),
    ]);
    if (results.some((r) => !r.success)) throw new Error();
  } catch {
    await identity.revalidate(principal, "platform:admins:assign");
    const existing = await replay();
    if (existing) return existing;
    throw new AccessError("UNAVAILABLE", 503, true);
  }
  await finishErasure(db, storage, id, revision);
  return receipt;
}
