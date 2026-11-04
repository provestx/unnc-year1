import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { hashPassword, verifyPassword } from "../cloud/account-crypto.mjs";
import { issueEmailReset, redeemEmailReset } from "../cloud/password-reset.mjs";
import { resetAccessSchema } from "./stage2-access-reset-fixture.mjs";
import {
  syntheticRecoveryTables,
  quarantineSyntheticRestore,
} from "./fixtures/email-recovery-quarantine.mjs";

const user = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const operationId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  sourceSnapshotSha256 = "d".repeat(64);
const key = "synthetic-fixture-only-key-not-for-deployment",
  password = "Synthetic password only!",
  now = Date.now();

async function fixture() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  for (const name of [
    "0002-isolated-account-preview.sql",
    "0004-student-email.sql",
    "0005-password-reset.sql",
  ])
    sql.exec(
      readFileSync(
        new URL(`../cloud/migrations/${name}`, import.meta.url),
        "utf8",
      ),
    );
  sql.exec(resetAccessSchema);
  sql.exec(
    readFileSync(
      new URL(
        "../cloud/migrations/0016-email-verification.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  sql.exec(syntheticRecoveryTables);
  const passwordHash = await hashPassword(password);
  for (const [id, name] of [
    [user, "fixture_student"],
    [owner, "fixture_owner"],
  ])
    sql
      .prepare("INSERT INTO auth_users VALUES(?,?,?,'user',?,?)")
      .run(id, name, passwordHash, now, `${name}@synthetic.invalid`);
  sql.prepare("INSERT INTO platform_owner VALUES(1,?,'fixture')").run(owner);
  sql
    .prepare("INSERT INTO account_lifecycle VALUES(?, 'active', ?, ?)")
    .run(
      user,
      "12345678-1234-4234-8234-123456789abc",
      new Date(now).toISOString(),
    );
  sql
    .prepare("INSERT INTO verified_account_emails VALUES(?,?,?,?)")
    .run(
      user,
      "old@synthetic.invalid",
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      now,
    );
  sql
    .prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)")
    .run("a".repeat(64), user, now, now, now + 86400000);
  sql
    .prepare("INSERT INTO auth_sessions VALUES(?,NULL,'admin',?,?,?)")
    .run("b".repeat(64), now, now, now + 86400000);
  sql
    .prepare("INSERT INTO auth_form_tokens VALUES(?,?)")
    .run("c".repeat(64), now + 600000);
  sql
    .prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)")
    .run("d".repeat(64), user, now, now + 600000);
  sql
    .prepare(
      "INSERT INTO registration_email_invites(id,token_hash,email,created_by,created_at,expires_at) VALUES(?,?,?,?,?,?)",
    )
    .run(
      "ffffffff-ffff-4fff-8fff-ffffffffffff",
      "e".repeat(64),
      "invite@synthetic.invalid",
      owner,
      now,
      now + 86400000,
    );
  sql
    .prepare(
      "INSERT INTO registration_email_invite_events VALUES(?,?,?,'issued',?)",
    )
    .run(
      "11111111-1111-4111-8111-111111111111",
      "ffffffff-ffff-4fff-8fff-ffffffffffff",
      owner,
      now,
    );
  sql
    .prepare("INSERT INTO user_workbench_snapshots VALUES(?,?)")
    .run(user, '{"synthetic_original":"preserve"}');
  sql
    .prepare("INSERT INTO synthetic_answers VALUES(?,?)")
    .run(user, '{"synthetic_answer":"preserve","score":7}');
  const DB = {
    prepare(query) {
      const statement = sql.prepare(query);
      let args = [];
      const prepared = {
        bind(...values) {
          args = values;
          return prepared;
        },
        async first() {
          return statement.get(...args) || null;
        },
        async all() {
          return { success: true, results: statement.all(...args) };
        },
        run() {
          const r = statement.run(...args);
          return { success: true, meta: { changes: Number(r.changes) } };
        },
      };
      return prepared;
    },
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const result = statements.map((s) => s.run());
        sql.exec("COMMIT");
        return result;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
  let code;
  const reset = {
    username: "fixture_student",
    email: "old@synthetic.invalid",
    secret: key,
    now,
    send: async (message) => {
      code = message.code;
    },
  };
  await issueEmailReset(DB, reset);
  return { sql, DB, reset, code };
}
function rows(sql, table) {
  return sql
    .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
    .all()
    .map((row) => ({ ...row }));
}
const request = { operationId, sourceSnapshotSha256, now };

test("synthetic restore archives bindings and revokes temporary authority without losing study or account rows", async () => {
  const { sql, DB, reset, code } = await fixture();
  const preserved = Object.fromEntries(
    [
      "auth_users",
      "user_workbench_snapshots",
      "synthetic_answers",
      "account_admin_audit",
      "account_lifecycle",
    ].map((name) => [name, rows(sql, name)]),
  );
  const result = quarantineSyntheticRestore(sql, request);
  assert.equal(result.status, "applied");
  assert.equal(result.bindingCount, 1);
  assert.equal(result.identityAdmission, "blocked");
  assert.equal(result.productionAdmission, false);
  for (const [name, expected] of Object.entries(preserved))
    assert.deepEqual(rows(sql, name), expected);
  assert.equal(
    rows(sql, "email_recovery_binding_archive")[0].email,
    "old@synthetic.invalid",
  );
  for (const name of [
    "verified_account_emails",
    "email_verification_challenges",
    "auth_password_reset_tokens",
    "auth_sessions",
    "auth_form_tokens",
  ])
    assert.equal(rows(sql, name).length, 0);
  assert.ok(rows(sql, "registration_email_invites")[0].revoked_at !== null);
  assert.deepEqual(
    rows(sql, "registration_email_invite_events").map((row) => row.action),
    ["issued", "revoked"],
  );
  await assert.rejects(
    redeemEmailReset(DB, {
      ...reset,
      code,
      password: "Synthetic new password!",
      confirmPassword: "Synthetic new password!",
    }),
  );
  let sends = 0;
  await issueEmailReset(DB, {
    ...reset,
    send: async () => {
      sends++;
    },
  });
  assert.equal(sends, 0);
  // Replayed operation ID observes the receipt; it does not revoke newly
  // created sessions again. It is not proof of present quiescence.
  const freshSession = "f".repeat(64);
  sql
    .prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)")
    .run(freshSession, user, Date.now(), Date.now(), Date.now() + 86400000);
  assert.equal(
    quarantineSyntheticRestore(sql, request).status,
    "previously-applied",
  );
  assert.equal(rows(sql, "auth_sessions").length, 1);
  assert.throws(
    () =>
      quarantineSyntheticRestore(sql, {
        ...request,
        sourceSnapshotSha256: "a".repeat(64),
      }),
    /identity conflict/,
  );
  // The old hash still verifies cryptographically. This fixture intentionally
  // has no admission path: stale password possession is not current identity.
  assert.equal(
    await verifyPassword(
      password,
      rows(sql, "auth_users").find((row) => row.id === user).password_hash,
    ),
    true,
  );
  assert.equal(result.identityAdmission, "blocked");
  sql.close();
});

test("interruptions before and after revocation roll back the entire synthetic quarantine", async () => {
  const tables = [
    "verified_account_emails",
    "email_verification_challenges",
    "registration_email_invites",
    "registration_email_invite_events",
    "auth_password_reset_tokens",
    "auth_sessions",
    "auth_form_tokens",
    "email_recovery_binding_archive",
    "email_recovery_receipts",
    "synthetic_answers",
  ];
  for (const failure of [
    { failAfterArchive: true },
    { failBeforeReceipt: true },
  ]) {
    const { sql } = await fixture();
    const before = Object.fromEntries(
      tables.map((name) => [name, rows(sql, name)]),
    );
    assert.throws(
      () => quarantineSyntheticRestore(sql, { ...request, ...failure }),
      /synthetic interruption/,
    );
    for (const [name, expected] of Object.entries(before))
      assert.deepEqual(rows(sql, name), expected);
    sql.close();
  }
});

test("prototype rejects disk, attached and unknown-schema databases", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "synthetic-recovery-")),
    disk = new DatabaseSync(path.join(dir, "test.sqlite"));
  try {
    assert.throws(
      () => quarantineSyntheticRestore(disk, request),
      /memory database/,
    );
  } finally {
    disk.close();
    rmSync(dir, { recursive: true, force: true });
  }
  const { sql } = await fixture();
  sql.exec("CREATE TABLE unknown_fixture_table(id TEXT)");
  assert.throws(
    () => quarantineSyntheticRestore(sql, request),
    /unknown synthetic schema/,
  );
  sql.exec("DROP TABLE unknown_fixture_table");
  sql.exec("ATTACH DATABASE ':memory:' AS extra");
  assert.throws(
    () => quarantineSyntheticRestore(sql, request),
    /memory database/,
  );
  sql.close();
});

test("a stale snapshot cannot authorize an older password after an independent password change", async () => {
  const stale = await fixture(),
    newer = await fixture();
  const updated = "Synthetic newer password!",
    newerHash = await hashPassword(updated);
  newer.sql
    .prepare("UPDATE auth_users SET password_hash=? WHERE id=?")
    .run(newerHash, user);
  const outcome = quarantineSyntheticRestore(stale.sql, request);
  const staleHash = stale.sql
    .prepare("SELECT password_hash FROM auth_users WHERE id=?")
    .get(user).password_hash;
  assert.equal(await verifyPassword(password, staleHash), true);
  assert.equal(await verifyPassword(password, newerHash), false);
  assert.equal(await verifyPassword(updated, newerHash), true);
  assert.equal(outcome.identityAdmission, "blocked");
  assert.equal(outcome.productionAdmission, false);
  assert.equal(
    newer.sql
      .prepare("SELECT password_hash FROM auth_users WHERE id=?")
      .get(user).password_hash,
    newerHash,
  );
  stale.sql.close();
  newer.sql.close();
});
