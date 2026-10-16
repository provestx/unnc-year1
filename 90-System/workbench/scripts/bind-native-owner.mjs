// Native provest keeps its UUID, name, credentials and private learning data.
// Production SELECT shape/schema verified in Actions run 38894367042.
// Rollback: restore the pre-operation D1 Time Travel bookmark/export from the
// owner workflow. Never run the retired legacy-owner activation or rename plan.
import { pathToFileURL } from "node:url";

const USERNAME = "provest";
const REVISION = "native-provest-v1";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const revision = /^[A-Za-z0-9_-]{1,50}$/;
export const OWNER_BINDING_COUNTS_SQL = `SELECT
 (SELECT COUNT(*) FROM auth_users WHERE username='provest' COLLATE NOCASE AND role='user') AS native_provest,
 (SELECT COUNT(*) FROM platform_owner) AS native_owners,
 (SELECT COUNT(*) FROM platform_legacy_owner) AS legacy_owners,
 (SELECT COUNT(*) FROM account_legacy_owner_map) AS legacy_maps,
 (SELECT COUNT(*) FROM platform_owner o JOIN auth_users u ON u.id=o.user_id WHERE o.singleton=1 AND u.username='provest' COLLATE NOCASE AND u.role='user') AS matching_owner,
 (SELECT COUNT(*) FROM account_lifecycle l JOIN auth_users u ON u.id=l.user_id WHERE u.username='provest' COLLATE NOCASE AND l.state<>'active') AS inactive_target,
 (SELECT COUNT(*) FROM auth_password_reset_tokens t JOIN auth_users u ON u.id=t.user_id WHERE u.username='provest' COLLATE NOCASE AND u.role='user') AS reset_tickets_all,
 (SELECT COUNT(*) FROM auth_password_reset_tokens t JOIN auth_users u ON u.id=t.user_id WHERE u.username='provest' COLLATE NOCASE AND u.role='user' AND t.expires_at>(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))) AS reset_tickets_unexpired`;

export class OwnerBindingError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const fail = (code) => {
  throw new OwnerBindingError(code);
};
async function rows(query, sql, params = []) {
  const result = await query(sql, params);
  if (result?.success !== true || !Array.isArray(result.results))
    fail("D1_RESPONSE_INVALID");
  return result.results;
}
async function inspect(query) {
  const row = (await rows(query, OWNER_BINDING_COUNTS_SQL))[0];
  const keys = [
    "native_provest",
    "native_owners",
    "legacy_owners",
    "legacy_maps",
    "matching_owner",
    "inactive_target",
    "reset_tickets_all",
    "reset_tickets_unexpired",
  ];
  if (
    !row ||
    keys.some((key) => !Number.isSafeInteger(row[key]) || row[key] < 0)
  )
    fail("OWNER_COUNTS_INVALID");
  const counts = Object.fromEntries(keys.map((key) => [key, row[key]]));
  if (counts.reset_tickets_unexpired > counts.reset_tickets_all)
    fail("OWNER_COUNTS_INVALID");
  if (counts.native_provest !== 1 || counts.inactive_target !== 0)
    fail("NATIVE_PROVEST_NOT_ACTIVE_UNIQUE");
  if (
    counts.legacy_owners !== 0 ||
    counts.native_owners > 1 ||
    (counts.native_owners === 1 && counts.matching_owner !== 1)
  )
    fail("OWNER_BINDING_CONFLICT");
  // Identity metadata stays in memory; only counts leave this function.
  const targets = await rows(
    query,
    `SELECT u.id,
    (SELECT revision FROM platform_owner WHERE singleton=1 AND user_id=u.id) AS owner_revision,
    (SELECT COUNT(*) FROM account_legacy_owner_map WHERE account_id=u.id) AS legacy_mapping_count
    FROM auth_users u WHERE u.username=? COLLATE NOCASE AND u.role='user' LIMIT 2`,
    [USERNAME],
  );
  const target = targets[0];
  if (
    targets.length !== 1 ||
    !uuid.test(target?.id ?? "") ||
    target.legacy_mapping_count !== 0
  )
    fail("NATIVE_PROVEST_IDENTITY_CONFLICT");
  if (
    (counts.native_owners === 1) !==
      (typeof target.owner_revision === "string") ||
    (target.owner_revision !== null && !revision.test(target.owner_revision))
  )
    fail("OWNER_BINDING_CONFLICT");
  return {
    counts,
    targetId: target.id,
    ownerRevision: target.owner_revision,
    bound: counts.native_owners === 1,
  };
}

export async function bindNativeOwner({ query, apply = false }) {
  const before = await inspect(query);
  let resetTicketsRevoked = 0;
  if (apply) {
    // Revoke only this inspected UUID's tickets BEFORE granting owner. This is
    // deliberately two single-statement API calls, not an assumed D1 batch
    // transaction. If binding fails, cleared reset links stay revoked; replay
    // rechecks the same identity and safely resumes without touching credentials.
    const ownerGuard = before.bound
      ? "EXISTS(SELECT 1 FROM platform_owner WHERE singleton=1 AND user_id=? AND revision=?) AND (SELECT COUNT(*) FROM platform_owner)=1"
      : "NOT EXISTS(SELECT 1 FROM platform_owner)";
    const revoked = await rows(
      query,
      `DELETE FROM auth_password_reset_tokens WHERE user_id=? AND EXISTS(
        SELECT 1 FROM auth_users u WHERE u.id=? AND u.username=? COLLATE NOCASE AND u.role='user'
        AND NOT EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id=u.id AND state<>'active')
        AND NOT EXISTS(SELECT 1 FROM platform_legacy_owner)
        AND NOT EXISTS(SELECT 1 FROM account_legacy_owner_map WHERE account_id=u.id)
        AND ${ownerGuard}
      ) RETURNING 1 AS revoked`,
      [
        before.targetId,
        before.targetId,
        USERNAME,
        ...(before.bound ? [before.targetId, before.ownerRevision] : []),
      ],
    );
    if (revoked.some((row) => row.revoked !== 1)) fail("D1_RESPONSE_INVALID");
    resetTicketsRevoked = revoked.length;
    const cleared = await inspect(query);
    if (
      cleared.targetId !== before.targetId ||
      cleared.bound !== before.bound ||
      cleared.ownerRevision !== before.ownerRevision
    )
      fail("OWNER_BINDING_NOT_CONFIRMED");
    if (cleared.counts.reset_tickets_all !== 0)
      fail("RESET_TICKET_REVOCATION_NOT_CONFIRMED");
  }
  if (apply && !before.bound) {
    // The INSERT atomically requires this same active native UUID/name and no
    // reset ticket. A ticket inserted after revocation therefore blocks grant.
    await rows(
      query,
      `INSERT INTO platform_owner(singleton,user_id,revision)
      SELECT 1,u.id,? FROM auth_users u
      WHERE u.id=? AND u.username=? COLLATE NOCASE AND u.role='user'
      AND NOT EXISTS(SELECT 1 FROM platform_owner)
      AND NOT EXISTS(SELECT 1 FROM platform_legacy_owner)
      AND NOT EXISTS(SELECT 1 FROM account_legacy_owner_map WHERE account_id=u.id)
      AND NOT EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id=u.id AND state<>'active')
      AND NOT EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE user_id=u.id)
      ON CONFLICT(singleton) DO NOTHING`,
      [REVISION, before.targetId, USERNAME],
    );
  }
  const after = apply ? await inspect(query) : before;
  if (after.targetId !== before.targetId || (apply && !after.bound))
    fail("OWNER_BINDING_NOT_CONFIRMED");
  if (apply && after.counts.reset_tickets_all !== 0)
    fail("RESET_TICKET_REVOCATION_NOT_CONFIRMED");
  return {
    operation: "bind-native-owner",
    mode: apply ? "apply" : "dry-run",
    status: after.bound ? "already-bound" : "ready",
    ...(apply && !before.bound ? { status: "bound" } : {}),
    counts: after.counts,
    ...(apply ? { resetTicketsRevoked } : {}),
  };
}

export async function runOwnerBindingCli(args, env, query) {
  if (
    args.length > 1 ||
    (args.length === 1 && !["--apply", "--dry-run"].includes(args[0]))
  )
    fail("INVALID_ARGUMENT");
  if (env.GITHUB_ACTIONS !== "true") fail("GITHUB_ACTIONS_REQUIRED");
  const apply = args[0] === "--apply";
  if (apply && env.GITHUB_EVENT_NAME !== "workflow_dispatch")
    fail("USER_WORKFLOW_REQUIRED");
  return bindNativeOwner({ query, apply });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const { d1 } = await import("../../cloud-backup/cloud-api.mjs");
    console.log(
      JSON.stringify(
        await runOwnerBindingCli(process.argv.slice(2), process.env, d1),
      ),
    );
  } catch (error) {
    // Drivers can include SQL/values in errors. Emit only controlled codes.
    console.error(
      JSON.stringify({
        operation: "bind-native-owner",
        status: "failed",
        code:
          error instanceof OwnerBindingError
            ? error.code
            : "OWNER_OPERATION_FAILED",
      }),
    );
    process.exitCode = 1;
  }
}
