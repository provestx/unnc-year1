// Test-only experiment. This file is not imported by runtime or migration code.
// It accepts only a private in-memory SQLite DB containing synthetic fixtures.
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";

const expectedTables = [
  "account_admin_audit",
  "account_capability_grants",
  "account_legacy_owner_map",
  "account_lifecycle",
  "auth_form_tokens",
  "auth_password_reset_tokens",
  "auth_rate_limits",
  "auth_revoked_legacy",
  "auth_sessions",
  "auth_users",
  "email_recovery_binding_archive",
  "email_recovery_receipts",
  "email_verification_challenges",
  "platform_owner",
  "registration_email_invite_events",
  "registration_email_invites",
  "synthetic_answers",
  "user_files",
  "user_workbench_snapshots",
  "verified_account_emails",
].sort();
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const hash = /^[a-f0-9]{64}$/;

export const syntheticRecoveryTables = `
CREATE TABLE email_recovery_binding_archive (
 operation_id TEXT NOT NULL, user_id TEXT NOT NULL, email TEXT NOT NULL,
 revision TEXT NOT NULL, verified_at INTEGER NOT NULL,
 PRIMARY KEY(operation_id,user_id)
);
CREATE TABLE email_recovery_receipts (
 operation_id TEXT PRIMARY KEY, source_snapshot_sha256 TEXT NOT NULL,
 binding_sha256 TEXT NOT NULL, binding_count INTEGER NOT NULL, completed_at INTEGER NOT NULL
);
CREATE TABLE synthetic_answers (user_id TEXT NOT NULL, payload TEXT NOT NULL);
`;

function validateFixture(db) {
  if (!(db instanceof DatabaseSync)) throw Error("synthetic database required");
  const databases = db.prepare("PRAGMA database_list").all();
  if (
    databases.length !== 1 ||
    databases[0].name !== "main" ||
    databases[0].file !== ""
  )
    throw Error("only an isolated memory database is allowed");
  const names = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
  if (JSON.stringify(names) !== JSON.stringify(expectedTables))
    throw Error("unknown synthetic schema");
  const users = db
    .prepare("SELECT username,student_email FROM auth_users")
    .all();
  if (
    users.some(
      (row) =>
        !/^fixture_[a-z0-9_]+$/.test(row.username) ||
        (row.student_email !== null &&
          !row.student_email.endsWith("@synthetic.invalid")),
    )
  )
    throw Error("synthetic identities required");
  const emailRows = db
    .prepare(
      "SELECT email FROM verified_account_emails UNION ALL SELECT email FROM registration_email_invites UNION ALL SELECT email FROM email_verification_challenges",
    )
    .all();
  if (emailRows.some((row) => !row.email.endsWith("@synthetic.invalid")))
    throw Error("synthetic addresses required");
}

// Source authenticity, the closed epoch and publication barrier must be proven
// by a future integration. A caller-provided snapshot hash here is only a test
// label; this experiment makes no production-admission claim.
export function quarantineSyntheticRestore(
  db,
  {
    operationId,
    sourceSnapshotSha256,
    now,
    failAfterArchive = false,
    failBeforeReceipt = false,
  },
) {
  validateFixture(db);
  if (
    !uuid.test(operationId || "") ||
    !hash.test(sourceSnapshotSha256 || "") ||
    !Number.isSafeInteger(now) ||
    now < 0
  )
    throw Error("invalid synthetic recovery identity");
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db
      .prepare("SELECT * FROM email_recovery_receipts WHERE operation_id=?")
      .get(operationId);
    if (existing) {
      if (existing.source_snapshot_sha256 !== sourceSnapshotSha256)
        throw Error("operation identity conflict");
      db.exec("COMMIT");
      return {
        status: "previously-applied",
        operationId,
        identityAdmission: "blocked",
        productionAdmission: false,
      };
    }
    const bindings = db
      .prepare(
        "SELECT user_id,email,revision,verified_at FROM verified_account_emails ORDER BY user_id",
      )
      .all();
    const bindingSha256 = createHash("sha256")
      .update(JSON.stringify(bindings))
      .digest("hex");
    const archive = db.prepare(
      "INSERT INTO email_recovery_binding_archive VALUES(?,?,?,?,?)",
    );
    for (const row of bindings)
      archive.run(
        operationId,
        row.user_id,
        row.email,
        row.revision,
        row.verified_at,
      );
    if (failAfterArchive) throw Error("synthetic interruption");
    db.prepare("DELETE FROM verified_account_emails").run();
    const pending = db
      .prepare(
        "SELECT id FROM registration_email_invites WHERE claimed_by IS NULL AND revoked_at IS NULL ORDER BY id",
      )
      .all();
    const revoke = db.prepare(
      "UPDATE registration_email_invites SET revoked_at=?,revocation_id=? WHERE id=? AND claimed_by IS NULL AND revoked_at IS NULL",
    );
    const event = db.prepare(
      "INSERT INTO registration_email_invite_events VALUES(?,?,NULL,'revoked',?)",
    );
    for (const row of pending) {
      if (Number(revoke.run(now, operationId, row.id).changes) !== 1)
        throw Error("invite conflict");
      event.run(randomUUID(), row.id, now);
    }
    for (const table of [
      "email_verification_challenges",
      "auth_password_reset_tokens",
      "auth_form_tokens",
      "auth_sessions",
    ])
      db.prepare(`DELETE FROM ${table}`).run();
    for (const table of [
      "verified_account_emails",
      "email_verification_challenges",
      "auth_password_reset_tokens",
      "auth_form_tokens",
      "auth_sessions",
    ])
      if (Number(db.prepare(`SELECT count(*) n FROM ${table}`).get().n) !== 0)
        throw Error("incomplete quarantine");
    if (
      Number(
        db
          .prepare(
            "SELECT count(*) n FROM registration_email_invites WHERE claimed_by IS NULL AND revoked_at IS NULL",
          )
          .get().n,
      ) !== 0
    )
      throw Error("live invite remains");
    if (
      Number(
        db
          .prepare(
            "SELECT count(*) n FROM email_recovery_binding_archive WHERE operation_id=?",
          )
          .get(operationId).n,
      ) !== bindings.length
    )
      throw Error("archive incomplete");
    if (failBeforeReceipt)
      throw Error("synthetic interruption after revocation");
    db.prepare("INSERT INTO email_recovery_receipts VALUES(?,?,?,?,?)").run(
      operationId,
      sourceSnapshotSha256,
      bindingSha256,
      bindings.length,
      now,
    );
    db.exec("COMMIT");
    return {
      status: "applied",
      operationId,
      bindingCount: bindings.length,
      bindingSha256,
      identityAdmission: "blocked",
      productionAdmission: false,
    };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
