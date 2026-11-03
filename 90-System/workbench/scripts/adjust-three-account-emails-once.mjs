// One user-authorized adjustment; preserves accounts and learning records.
import { randomUUID } from "node:crypto";
import { requireDispatch } from "./release-backup.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
requireDispatch();
const sourceRevision = process.env.EXPECTED_RELEASE_SHA,
  leaseOwner = process.env.UNNC_LEASE_OWNER;
if (
  !/^[a-f0-9]{40}$/.test(sourceRevision ?? "") ||
  process.env.GITHUB_SHA !== sourceRevision ||
  !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "")
)
  throw Error("Fixed source and lease required");
const db = await personalDatabase(undefined, { diagnostics: true });
const RECEIPT = "admin-adjust-three-account-emails:2026-11-02";
const guard = (sql, args = []) =>
  db
    .prepare(
      `SELECT CASE WHEN (${sql}) THEN 1 ELSE json('account-email-adjust-guard-failed') END`,
    )
    .bind(...args);
const fence = () =>
  guard(
    "EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))",
    [leaseOwner],
  );
const read = async () => {
  const r = await db
    .prepare(
      `SELECT u.id,u.username,u.role,u.student_email AS registered_email,v.email AS verified_email,v.revision AS verified_revision,COALESCE(l.state,'active') AS account_state,
 EXISTS(SELECT 1 FROM platform_owner p WHERE p.singleton=1 AND p.user_id=u.id) AS is_owner,
 (SELECT COUNT(*) FROM account_capability_grants g WHERE g.user_id=u.id AND g.revoked_at IS NULL) AS active_grants,
 (SELECT COUNT(*) FROM auth_sessions s WHERE s.user_id=u.id) AS session_count
 FROM auth_users u LEFT JOIN verified_account_emails v ON v.user_id=u.id LEFT JOIN account_lifecycle l ON l.user_id=u.id
 WHERE u.username IN ('provest','provestx','saliii') COLLATE NOCASE ORDER BY u.username COLLATE NOCASE`,
    )
    .all();
  if (!r.success || !Array.isArray(r.results) || r.results.length !== 3)
    throw Error("Three-account read unavailable");
  return r.results;
};
const prior = await db
  .prepare("SELECT payload FROM task_sync_state WHERE id=?")
  .bind(RECEIPT)
  .first();
if (!prior) {
  const a = await read(),
    owner = a.find((x) => x.username === "provest"),
    partner = a.find((x) => x.username === "provestx"),
    target = a.find((x) => x.username === "saliii");
  if (
    !owner ||
    !partner ||
    !target ||
    [owner, partner, target].some(
      (x) => x.account_state !== "active" || x.role !== "user",
    ) ||
    owner.is_owner !== 1 ||
    partner.is_owner !== 0 ||
    target.is_owner !== 0 ||
    owner.registered_email?.toLowerCase() !== "hmyzx13@nottingham.edu.cn" ||
    owner.verified_email?.toLowerCase() !== "hmyzx13@nottingham.edu.cn" ||
    partner.registered_email?.toLowerCase() !== "provestx@gmail.com" ||
    partner.verified_email?.toLowerCase() !== "hmyzx13@nottingham.edu.cn" ||
    target.registered_email?.toLowerCase() !== "provestx@gmail.com" ||
    target.verified_email?.toLowerCase() !== "provestx@gmail.com"
  )
    throw Error("Captured accounts differ; no write");
  const shared = await db
    .prepare(
      "SELECT user_id,slot FROM trusted_shared_email_accounts ORDER BY slot",
    )
    .all();
  if (
    !shared.success ||
    shared.results?.length !== 2 ||
    !shared.results.some(
      (x) => x.user_id === owner.id && x.slot === "provest",
    ) ||
    !shared.results.some(
      (x) => x.user_id === partner.id && x.slot === "provestx",
    )
  )
    throw Error("Shared exception differs; no write");
  const ownerRevision = randomUUID(),
    inactiveRevision = randomUUID(),
    now = Date.now(),
    iso = new Date(now).toISOString();
  const receipt = JSON.stringify({
    version: 1,
    kind: "admin-account-email-adjustment-not-otp",
    sourceRevision,
    ownerId: owner.id,
    partnerId: partner.id,
    deactivatedId: target.id,
    ownerRevision,
    inactiveRevision,
    ownerGrants: owner.active_grants,
    partnerGrants: partner.active_grants,
    targetGrants: target.active_grants,
    revokedSessions: target.session_count,
    at: now,
  });
  const conditions = a.map((x) =>
    guard(
      `EXISTS(SELECT 1 FROM auth_users u LEFT JOIN verified_account_emails v ON v.user_id=u.id LEFT JOIN account_lifecycle l ON l.user_id=u.id WHERE u.id=? AND u.username=? AND u.role=? AND u.student_email IS ? AND v.email IS ? AND v.revision IS ? AND COALESCE(l.state,'active')=? AND (SELECT COUNT(*) FROM account_capability_grants g WHERE g.user_id=u.id AND g.revoked_at IS NULL)=?)`,
      [
        x.id,
        x.username,
        x.role,
        x.registered_email,
        x.verified_email,
        x.verified_revision,
        x.account_state,
        x.active_grants,
      ],
    ),
  );
  const operations = [
    fence(),
    ...conditions,
    guard(
      "EXISTS(SELECT 1 FROM platform_owner WHERE singleton=1 AND user_id=?)",
      [owner.id],
    ),
    guard(
      "(SELECT COUNT(*) FROM trusted_shared_email_accounts)=2 AND EXISTS(SELECT 1 FROM trusted_shared_email_accounts WHERE user_id=? AND slot='provest') AND EXISTS(SELECT 1 FROM trusted_shared_email_accounts WHERE user_id=? AND slot='provestx')",
      [owner.id, partner.id],
    ),
    guard(
      "(SELECT COUNT(*) FROM verified_account_emails WHERE email='hmyzx13@nottingham.edu.cn' COLLATE NOCASE)=2 AND (SELECT COUNT(*) FROM verified_account_emails WHERE email='provestx@gmail.com' COLLATE NOCASE)=1",
    ),
    guard("(SELECT COUNT(*) FROM auth_sessions WHERE user_id=?)=?", [
      target.id,
      target.session_count,
    ]),
    guard("NOT EXISTS(SELECT 1 FROM task_sync_state WHERE id=?)", [RECEIPT]),
    db
      .prepare(
        "DELETE FROM verified_account_emails WHERE user_id=? AND revision=?",
      )
      .bind(target.id, target.verified_revision),
    db
      .prepare(
        "UPDATE verified_account_emails SET email=?,revision=?,verified_at=? WHERE user_id=? AND revision=?",
      )
      .bind(
        "provestx@gmail.com",
        ownerRevision,
        now,
        owner.id,
        owner.verified_revision,
      ),
    db
      .prepare("UPDATE auth_users SET student_email=? WHERE id=?")
      .bind("provestx@gmail.com", owner.id),
    db
      .prepare("UPDATE auth_users SET student_email=? WHERE id=?")
      .bind("hmyzx13@nottingham.edu.cn", partner.id),
    db
      .prepare(
        "DELETE FROM trusted_shared_email_accounts WHERE user_id IN (?,?)",
      )
      .bind(owner.id, partner.id),
    db
      .prepare(
        "INSERT INTO account_lifecycle(user_id,state,revision,updated_at) VALUES(?,'deactivated',?,?) ON CONFLICT(user_id) DO UPDATE SET state=excluded.state,revision=excluded.revision,updated_at=excluded.updated_at",
      )
      .bind(target.id, inactiveRevision, iso),
    db.prepare("DELETE FROM auth_sessions WHERE user_id=?").bind(target.id),
    db
      .prepare("DELETE FROM auth_password_reset_tokens WHERE user_id IN (?,?)")
      .bind(owner.id, target.id),
    db
      .prepare(
        "DELETE FROM email_verification_challenges WHERE user_id IN (?,?)",
      )
      .bind(owner.id, target.id),
    db
      .prepare("INSERT INTO task_sync_state(id,payload) VALUES(?,?)")
      .bind(RECEIPT, receipt),
    guard(
      "EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? AND email='provestx@gmail.com' COLLATE NOCASE AND revision=?) AND EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? AND email='hmyzx13@nottingham.edu.cn' COLLATE NOCASE AND revision=?) AND NOT EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=?) AND NOT EXISTS(SELECT 1 FROM trusted_shared_email_accounts) AND EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id=? AND state='deactivated' AND revision=?) AND NOT EXISTS(SELECT 1 FROM auth_sessions WHERE user_id=?) AND EXISTS(SELECT 1 FROM platform_owner WHERE singleton=1 AND user_id=?) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)",
      [
        owner.id,
        ownerRevision,
        partner.id,
        partner.verified_revision,
        target.id,
        target.id,
        inactiveRevision,
        target.id,
        owner.id,
        RECEIPT,
        receipt,
      ],
    ),
    fence(),
  ];
  try {
    await db.batch(operations);
  } catch {
    /* Unknown outcome: inspect receipt, never replay blindly. */
  }
}
const saved = await db
  .prepare("SELECT payload FROM task_sync_state WHERE id=?")
  .bind(RECEIPT)
  .first();
if (!saved) throw Error("Outcome unconfirmed; do not replay");
const receipt = JSON.parse(saved.payload);
if (
  receipt.version !== 1 ||
  receipt.kind !== "admin-account-email-adjustment-not-otp"
)
  throw Error("Receipt mismatch");
const after = await read(),
  owner = after.find((x) => x.username === "provest"),
  partner = after.find((x) => x.username === "provestx"),
  target = after.find((x) => x.username === "saliii");
if (
  !owner ||
  !partner ||
  !target ||
  owner.id !== receipt.ownerId ||
  partner.id !== receipt.partnerId ||
  target.id !== receipt.deactivatedId ||
  owner.is_owner !== 1 ||
  owner.active_grants !== receipt.ownerGrants ||
  partner.active_grants !== receipt.partnerGrants ||
  target.active_grants !== receipt.targetGrants ||
  owner.registered_email !== "provestx@gmail.com" ||
  owner.verified_email !== "provestx@gmail.com" ||
  owner.verified_revision !== receipt.ownerRevision ||
  partner.registered_email !== "hmyzx13@nottingham.edu.cn" ||
  partner.verified_email?.toLowerCase() !== "hmyzx13@nottingham.edu.cn" ||
  target.registered_email?.toLowerCase() !== "provestx@gmail.com" ||
  target.verified_email !== null ||
  target.account_state !== "deactivated" ||
  target.session_count !== 0
)
  throw Error("Committed result readback differs");
const remaining = await db
  .prepare("SELECT COUNT(*) AS n FROM trusted_shared_email_accounts")
  .first();
if (remaining?.n !== 0) throw Error("Shared exception readback differs");
console.log(
  JSON.stringify({
    state: "confirmed",
    source: "administrator-trusted-not-otp",
    accounts: after.map(
      ({
        username,
        registered_email,
        verified_email,
        account_state,
        is_owner,
        active_grants,
        session_count,
      }) => ({
        username,
        registered_email,
        verified_email,
        account_state,
        is_owner,
        active_grants,
        session_count,
      }),
    ),
    sharedExceptions: remaining.n,
    revokedSaliiiSessions: receipt.revokedSessions,
  }),
);
