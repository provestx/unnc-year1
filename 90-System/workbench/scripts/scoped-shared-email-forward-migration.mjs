// Exact one-time schema/data migration for provest, provestx and saliii only.
import { randomUUID } from "node:crypto";
import { scopedSharedEmailSchemaPlan } from "./scoped-shared-email-schema-plan.mjs";
import { migrateRegistrationEmailForward } from "./registration-email-forward-migration.mjs";
import {
  migrationCatalog,
  migrationDigest,
  migrationSchemaHash,
} from "./production-migration-ledger.mjs";
const fail = () => {
  throw Error("Scoped shared email migration unavailable or unconfirmed");
};
const guard = (db, sql, args = []) =>
  db
    .prepare(
      `SELECT CASE WHEN (${sql}) THEN 1 ELSE json('shared-email-guard-failed') END`,
    )
    .bind(...args);
export async function migrateScopedSharedEmail(
  db,
  { leaseOwner, sourceRevision } = {},
) {
  if (
    !db ||
    typeof db.prepare !== "function" ||
    typeof db.batch !== "function" ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "") ||
    !/^[a-f0-9]{40}$/.test(sourceRevision ?? "")
  )
    fail();
  const plan = scopedSharedEmailSchemaPlan();
  const entriesResult = await db
    .prepare("SELECT * FROM workbench_migration_journal ORDER BY migration_id")
    .all();
  if (
    !entriesResult.success ||
    !Array.isArray(entriesResult.results) ||
    entriesResult.results.some((r) => r.migration_id > "0020")
  )
    fail();
  const entries = entriesResult.results,
    done = entries.find((r) => r.migration_id === "0020");
  const actual = await migrationCatalog(db);
  const accountRows = await db
    .prepare(
      `SELECT u.id,u.username,u.student_email AS registered_email,v.email AS verified_email,v.revision AS verified_revision,COALESCE(l.state,'active') AS account_state
    FROM auth_users u LEFT JOIN verified_account_emails v ON v.user_id=u.id LEFT JOIN account_lifecycle l ON l.user_id=u.id
    WHERE u.username IN ('provest','provestx','saliii') COLLATE NOCASE ORDER BY u.username COLLATE NOCASE`,
    )
    .all();
  if (
    !accountRows.success ||
    !Array.isArray(accountRows.results) ||
    accountRows.results.length !== 3
  )
    fail();
  const accounts = accountRows.results,
    owner = accounts.find((x) => x.username === "provest"),
    partner = accounts.find((x) => x.username === "provestx"),
    saliii = accounts.find((x) => x.username === "saliii");
  if (
    !owner ||
    !partner ||
    !saliii ||
    accounts.some((x) => x.account_state !== "active") ||
    owner.registered_email?.toLowerCase() !== "hmyzx13@nottingham.edu.cn" ||
    partner.registered_email?.toLowerCase() !== "provestx@gmail.com" ||
    partner.verified_email?.toLowerCase() !== "hmyzx13@nottingham.edu.cn" ||
    saliii.registered_email?.toLowerCase() !== "provestx@gmail.com" ||
    saliii.verified_email?.toLowerCase() !== "provestx@gmail.com"
  )
    fail();
  if (done) {
    let receipt;
    try {
      receipt = JSON.parse(done.receipt);
    } catch {
      fail();
    }
    const priorOperation = migrationDigest({
      migration: "0020",
      sourceRevision: receipt.sourceRevision,
      sqlHash: plan.sha256,
      before: done.before_schema_hash,
      after: done.after_schema_hash,
    });
    if (
      !/^[a-f0-9]{40}$/.test(receipt.sourceRevision ?? "") ||
      done.sql_hash !== plan.sha256 ||
      done.operation_hash !== priorOperation ||
      done.approval_hash !== priorOperation ||
      done.after_schema_hash !== migrationSchemaHash(actual) ||
      receipt.migrationId !== "0020" ||
      receipt.operationHash !== priorOperation ||
      receipt.beforeSchemaHash !== done.before_schema_hash ||
      receipt.afterSchemaHash !== done.after_schema_hash ||
      receipt.sqlHash !== plan.sha256 ||
      owner.verified_email?.toLowerCase() !== "hmyzx13@nottingham.edu.cn"
    )
      fail();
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
      fail();
    return {
      state: "already-applied-readback-confirmed",
      migration: "0020",
      accounts: accounts.map(
        ({ username, registered_email, verified_email, account_state }) => ({
          username,
          registered_email,
          verified_email,
          account_state,
        }),
      ),
    };
  }
  if (
    owner.verified_email !== null ||
    !entries.some((r) => r.migration_id === "0019")
  )
    fail();
  if (
    (await migrateRegistrationEmailForward(db, { leaseOwner, sourceRevision }))
      .state !== "already-applied"
  )
    fail();
  const originalRows = await db
    .prepare(
      "SELECT user_id,email,revision,verified_at FROM verified_account_emails ORDER BY user_id",
    )
    .all();
  if (!originalRows.success || !Array.isArray(originalRows.results)) fail();
  if (
    originalRows.results.filter(
      (r) => String(r.email).toLowerCase() === "hmyzx13@nottingham.edu.cn",
    ).length !== 1
  )
    fail();
  const before = migrationSchemaHash(actual);
  const finalObjects = [
    {
      name: "trusted_shared_email_accounts",
      type: "table",
      sql: plan.statements[0],
    },
    { name: "verified_account_emails", type: "table", sql: plan.statements[3] },
    {
      name: "verified_email_unique_other",
      type: "index",
      sql: plan.statements[6],
    },
    ...[
      "verified_email_shared_insert",
      "verified_email_shared_update",
      "trusted_shared_email_no_insert",
      "trusted_shared_email_no_update",
    ].map((name, i) => ({
      name,
      type: "trigger",
      sql: plan.statements[7 + i],
    })),
  ];
  const after = migrationSchemaHash([
    ...actual.filter((x) => x.name !== "verified_account_emails"),
    ...finalObjects,
  ]);
  const op = migrationDigest({
    migration: "0020",
    sourceRevision,
    sqlHash: plan.sha256,
    before,
    after,
  });
  const receipt = JSON.stringify({
    migrationId: "0020",
    sqlHash: plan.sha256,
    sourceRevision,
    beforeSchemaHash: before,
    afterSchemaHash: after,
    operationHash: op,
    source: "administrator-trusted-not-email-challenge",
  });
  const fence = () =>
    guard(
      db,
      "EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))",
      [leaseOwner],
    );
  const columns = [
    "migration_id",
    "sql_hash",
    "approval_hash",
    "operation_hash",
    "before_schema_hash",
    "after_schema_hash",
    "closed_revision",
    "receipt",
  ];
  const ownerRevision = randomUUID(),
    now = Date.now();
  const operations = [
    fence(),
    guard(
      db,
      "NOT EXISTS(SELECT 1 FROM workbench_migration_journal WHERE migration_id>='0020')",
    ),
    guard(db, "(SELECT COUNT(*) FROM sqlite_schema WHERE sql IS NOT NULL)=?", [
      actual.length,
    ]),
    ...actual.map((r) =>
      guard(
        db,
        "EXISTS(SELECT 1 FROM sqlite_schema WHERE name=? AND type=? AND sql=?)",
        [r.name, r.type, r.sql],
      ),
    ),
    guard(db, "(SELECT COUNT(*) FROM workbench_migration_journal)=?", [
      entries.length,
    ]),
    ...entries.map((r) =>
      guard(
        db,
        `EXISTS(SELECT 1 FROM workbench_migration_journal WHERE ${columns.map((n) => `${n} IS ?`).join(" AND ")})`,
        columns.map((n) => r[n]),
      ),
    ),
    guard(db, "(SELECT COUNT(*) FROM verified_account_emails)=?", [
      originalRows.results.length,
    ]),
    ...originalRows.results.map((r) =>
      guard(
        db,
        "EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? AND email IS ? AND revision IS ? AND verified_at IS ?)",
        [r.user_id, r.email, r.revision, r.verified_at],
      ),
    ),
    ...accounts.map((r) =>
      guard(
        db,
        `EXISTS(SELECT 1 FROM auth_users u LEFT JOIN account_lifecycle l ON l.user_id=u.id LEFT JOIN verified_account_emails v ON v.user_id=u.id WHERE u.id=? AND u.username=? AND u.student_email IS ? AND v.email IS ? AND v.revision IS ? AND COALESCE(l.state,'active')=?)`,
        [
          r.id,
          r.username,
          r.registered_email,
          r.verified_email,
          r.verified_revision,
          r.account_state,
        ],
      ),
    ),
    db.prepare(plan.statements[0]),
    db
      .prepare(
        "INSERT INTO trusted_shared_email_accounts(user_id,slot) VALUES(?, 'provest'),(?, 'provestx')",
      )
      .bind(owner.id, partner.id),
    ...plan.statements.slice(1).map((sql) => db.prepare(sql)),
    db
      .prepare(
        "INSERT INTO verified_account_emails(user_id,email,revision,verified_at) VALUES(?,?,?,?)",
      )
      .bind(owner.id, "hmyzx13@nottingham.edu.cn", ownerRevision, now),
    db
      .prepare("DELETE FROM email_verification_challenges WHERE user_id=?")
      .bind(owner.id),
    db
      .prepare("DELETE FROM auth_password_reset_tokens WHERE user_id=?")
      .bind(owner.id),
    guard(
      db,
      `(SELECT COUNT(*) FROM verified_account_emails WHERE email='hmyzx13@nottingham.edu.cn' COLLATE NOCASE)=2 AND EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? AND email='hmyzx13@nottingham.edu.cn' COLLATE NOCASE) AND EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? AND email='hmyzx13@nottingham.edu.cn' COLLATE NOCASE) AND EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? AND email='provestx@gmail.com' COLLATE NOCASE)`,
      [owner.id, partner.id, saliii.id],
    ),
    guard(db, "NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)"),
    db
      .prepare(
        "INSERT INTO workbench_migration_journal VALUES(?,?,?,?,?,?,?,?)",
      )
      .bind("0020", plan.sha256, op, op, before, after, leaseOwner, receipt),
    fence(),
  ];
  if (operations.length > 1000) fail();
  try {
    const result = await db.batch(operations);
    if (
      !Array.isArray(result) ||
      result.length !== operations.length ||
      result.some((r) => r.success !== true)
    )
      fail();
  } catch {
    /* Outcome is unknown until the durable receipt is read. */
  }
  const confirmed = await db
    .prepare(
      "SELECT * FROM workbench_migration_journal WHERE migration_id='0020'",
    )
    .first();
  if (
    !confirmed ||
    confirmed.sql_hash !== plan.sha256 ||
    confirmed.operation_hash !== op ||
    confirmed.approval_hash !== op ||
    confirmed.receipt !== receipt ||
    confirmed.before_schema_hash !== before ||
    confirmed.after_schema_hash !== after ||
    migrationSchemaHash(await migrationCatalog(db)) !== after
  )
    throw Error("Shared email migration unconfirmed; do not replay");
  const afterRows = await db
    .prepare(
      `SELECT u.username,u.student_email AS registered_email,v.email AS verified_email,COALESCE(l.state,'active') AS account_state FROM auth_users u LEFT JOIN verified_account_emails v ON v.user_id=u.id LEFT JOIN account_lifecycle l ON l.user_id=u.id WHERE u.username IN ('provest','provestx','saliii') COLLATE NOCASE ORDER BY u.username COLLATE NOCASE`,
    )
    .all();
  if (
    !afterRows.success ||
    afterRows.results?.length !== 3 ||
    afterRows.results.some((r) => r.account_state !== "active") ||
    afterRows.results
      .find((r) => r.username === "provest")
      ?.registered_email?.toLowerCase() !== "hmyzx13@nottingham.edu.cn" ||
    afterRows.results
      .find((r) => r.username === "provestx")
      ?.registered_email?.toLowerCase() !== "provestx@gmail.com" ||
    afterRows.results
      .find((r) => r.username === "saliii")
      ?.registered_email?.toLowerCase() !== "provestx@gmail.com" ||
    afterRows.results
      .find((r) => r.username === "provest")
      ?.verified_email?.toLowerCase() !== "hmyzx13@nottingham.edu.cn" ||
    afterRows.results
      .find((r) => r.username === "provestx")
      ?.verified_email?.toLowerCase() !== "hmyzx13@nottingham.edu.cn" ||
    afterRows.results
      .find((r) => r.username === "saliii")
      ?.verified_email?.toLowerCase() !== "provestx@gmail.com"
  )
    throw Error("Shared email committed but readback differs");
  const afterAll = await db
    .prepare(
      "SELECT user_id,email,revision,verified_at FROM verified_account_emails ORDER BY user_id",
    )
    .all();
  if (
    !afterAll.success ||
    afterAll.results?.length !== originalRows.results.length + 1 ||
    originalRows.results.some(
      (old) =>
        !afterAll.results.some(
          (row) =>
            row.user_id === old.user_id &&
            row.email === old.email &&
            row.revision === old.revision &&
            row.verified_at === old.verified_at,
        ),
    )
  )
    throw Error("Shared email committed but original rows readback differs");
  return {
    state: "confirmed",
    migration: "0020",
    source: "administrator-trusted-not-email-challenge",
    accounts: afterRows.results,
  };
}
