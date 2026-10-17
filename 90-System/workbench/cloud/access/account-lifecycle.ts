import { uuid } from "../../lib/stage2-contracts";
import { AccessError, assertAccessReadActive } from "./grants";
import type { Contributor } from "../../lib/stage2-contracts";

// Explicit server construction only. No env string or client flag enables this
// optional persistence adapter on the old production schema.
const bindings = new WeakMap<object, ReadonlySet<string>>();
export function bindAccountLifecycle(
  db: D1Database,
  syntheticAccountIds: readonly string[],
): void {
  if (
    syntheticAccountIds.some((id) => !uuid.safeParse(id).success) ||
    new Set(syntheticAccountIds).size !== syntheticAccountIds.length
  )
    throw new AccessError("INVALID_INPUT", 422);
  bindings.set(db, new Set(syntheticAccountIds));
}
export function accountLifecycleEnabled(db: D1Database): boolean {
  return bindings.has(db);
}
export async function accountLifecycleState(
  db: D1Database,
  id: string,
  signal?: AbortSignal,
) {
  assertAccessReadActive(signal);
  if (!bindings.has(db)) return { state: "active" as const, revision: null };
  const row = await db
    .prepare("SELECT state,revision FROM account_lifecycle WHERE user_id=?")
    .bind(id)
    .first<{ state: string; revision: string }>();
  assertAccessReadActive(signal);
  if (!row) return { state: "active" as const, revision: null };
  if (
    !["active", "deactivated"].includes(row.state) ||
    !uuid.safeParse(row.revision).success
  )
    throw new AccessError("UNAVAILABLE", 503, true);
  return {
    state: row.state as "active" | "deactivated",
    revision: row.revision,
  };
}
export async function accountLifecycleChecks(
  db: D1Database,
  id: string,
  signal?: AbortSignal,
) {
  assertAccessReadActive(signal);
  if (!bindings.has(db)) return [];
  const state = await accountLifecycleState(db, id, signal);
  assertAccessReadActive(signal);
  if (state.state !== "active") throw new AccessError("FORBIDDEN");
  return [
    {
      sql: `SELECT CASE WHEN COALESCE((SELECT revision FROM account_lifecycle WHERE user_id=?),'-')=?
      AND NOT EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id=? AND state!='active') THEN 1 ELSE 0 END`,
      bindings: [id, state.revision ?? "-", id],
    },
  ];
}
export async function projectContributor(
  db: D1Database,
  contributor: Contributor | null,
): Promise<Contributor | null> {
  if (!contributor || "deleted" in contributor) return contributor;
  if (
    (await accountLifecycleState(db, contributor.accountId)).state ===
    "deactivated"
  )
    return { deleted: true };
  return { ...contributor };
}

// No HTTP endpoint. Disposable fixtures may exercise persisted deactivation for
// only the explicit synthetic UUID allowlist; it never deletes the stable user
// or their data. The production account-deletion policy remains separate.
export async function deactivateSyntheticAccount(
  db: D1Database,
  accountId: string,
  expectedRevision: string | null,
): Promise<void> {
  if (!bindings.get(db)?.has(accountId)) throw new AccessError("FORBIDDEN");
  const old = await accountLifecycleState(db, accountId);
  if (old.revision !== expectedRevision || old.state !== "active")
    throw new AccessError("REVISION_CONFLICT", 409);
  const revision = crypto.randomUUID();
  const changed = await db.batch([
    db
      .prepare(
        `SELECT CASE WHEN EXISTS(SELECT 1 FROM auth_users WHERE id=? AND role='user')
      AND COALESCE((SELECT revision FROM account_lifecycle WHERE user_id=?),'-')=?
      THEN 1 ELSE json('account-lifecycle-conflict') END`,
      )
      .bind(accountId, accountId, expectedRevision ?? "-"),
    db
      .prepare(
        `INSERT INTO account_lifecycle(user_id,state,revision,updated_at) VALUES(?,'deactivated',?,?)
      ON CONFLICT(user_id) DO UPDATE SET state=excluded.state,revision=excluded.revision,updated_at=excluded.updated_at`,
      )
      .bind(accountId, revision, new Date().toISOString()),
    db.prepare("DELETE FROM auth_sessions WHERE user_id=?").bind(accountId),
    db
      .prepare("DELETE FROM auth_password_reset_tokens WHERE user_id=?")
      .bind(accountId),
    db
      .prepare(
        `SELECT CASE WHEN EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id=? AND state='deactivated' AND revision=?)
      AND NOT EXISTS(SELECT 1 FROM auth_sessions WHERE user_id=?)
      AND NOT EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE user_id=?)
      THEN 1 ELSE json('account-lifecycle-not-saved') END`,
      )
      .bind(accountId, revision, accountId, accountId),
  ]);
  if (changed.some((r) => !r.success))
    throw new AccessError("UNAVAILABLE", 503, true);
}
