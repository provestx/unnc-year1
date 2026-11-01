import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createTestSchema } from "./fixtures/test-schema.mjs";
import { emailVerificationSchemaPlan } from "../scripts/email-verification-schema-plan.mjs";
import {
  sealSyntheticPlanCSource,
  rehearseSyntheticPlanC,
  syntheticPlanCDiagnostic,
} from "../scripts/plan-c-synthetic-restore.mjs";
import { hashPassword, verifyPassword } from "../cloud/account-crypto.mjs";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const invite = "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  event = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const revisionOld = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  revisionNew = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const now = Date.now(),
  oldPassword = "Synthetic previous password!",
  newPassword = "Synthetic current password!";

async function fixture({ backup0015 = false } = {}) {
  const oldHash = await hashPassword(oldPassword),
    newHash = await hashPassword(newPassword);
  function build(current) {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys=ON");
    db.exec(createTestSchema().sql);
    if (current || !backup0015) db.exec(emailVerificationSchemaPlan().sql);
    for (const [id, name] of [
      [A, "fixture_alice"],
      [B, "fixture_bob"],
    ]) {
      db.prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,?,'user',?,?)",
      ).run(
        id,
        name,
        current ? newHash : oldHash,
        1,
        `${name}@synthetic.invalid`,
      );
      db.prepare("INSERT INTO user_workbench_snapshots VALUES(?,?)").run(
        id,
        JSON.stringify({
          syntheticOwner: name,
          answer: current ? "current" : "backed-up",
          score: current ? 99 : 7,
        }),
      );
    }
    db.prepare("INSERT INTO platform_owner VALUES(1,?,'owner-fixture')").run(A);
    if (current || !backup0015)
      db.prepare("INSERT INTO verified_account_emails VALUES(?,?,?,?)").run(
        A,
        current ? "new@synthetic.invalid" : "old@synthetic.invalid",
        current ? revisionNew : revisionOld,
        1,
      );
    db.prepare(
      "INSERT INTO account_capability_grants(user_id,capability,revision,revoked_at) VALUES(?,?,?,?)",
    ).run(
      B,
      "business:manage",
      "grant-fixture",
      current ? "2026-01-01T00:00:00.000Z" : null,
    );
    if (current || !backup0015) {
      db.prepare(
        "INSERT INTO registration_email_invites(id,token_hash,email,created_by,created_at,expires_at,revoked_at,revocation_id) VALUES(?,?,?,?,?,?,?,?)",
      ).run(
        invite,
        "a".repeat(64),
        "invite@synthetic.invalid",
        A,
        1,
        now + 100000,
        current ? now - 1 : null,
        current ? revisionNew : null,
      );
      db.prepare(
        "INSERT INTO registration_email_invite_events VALUES(?,?,?,'issued',?)",
      ).run(event, invite, A, 1);
      if (current)
        db.prepare(
          "INSERT INTO registration_email_invite_events VALUES(?,?,?,'revoked',?)",
        ).run(revisionOld, invite, A, now - 1);
      if (current) {
        const pending = "22222222-2222-4222-8222-222222222222";
        db.prepare(
          "INSERT INTO registration_email_invites(id,token_hash,email,created_by,created_at,expires_at) VALUES(?,?,?,?,?,?)",
        ).run(
          pending,
          "f".repeat(64),
          "pending@synthetic.invalid",
          A,
          1,
          now + 100000,
        );
        db.prepare(
          "INSERT INTO registration_email_invite_events VALUES(?,?,?,'issued',?)",
        ).run("33333333-3333-4333-8333-333333333333", pending, A, 1);
      }
    }
    db.prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)").run(
      (current ? "b" : "c").repeat(64),
      A,
      now - 1,
      now - 1,
      now + 100000,
    );
    db.prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)").run(
      (current ? "d" : "e").repeat(64),
      A,
      now - 1,
      now + 100000,
    );
    return db;
  }
  return { backup: build(false), current: build(true), oldHash, newHash };
}
const code = (expected) => (error) => {
  assert.equal(error.code, expected);
  return true;
};

test("plan C restores two owners' learning data with current credentials, binding, revocations and no old tickets", async () => {
  const f = await fixture();
  try {
    const backupProof = sealSyntheticPlanCSource(f.backup, "backup"),
      currentIdentityProof = sealSyntheticPlanCSource(
        f.current,
        "current-identity",
      );
    const { target, receipt } = await rehearseSyntheticPlanC({
      backupProof,
      currentIdentityProof,
      now,
    });
    try {
      assert.equal(receipt.state, "isolated");
      assert.equal(receipt.grantsProductionAdmission, false);
      assert.equal(receipt.identityFreshness, "synthetic-only");
      assert.equal(receipt.assetCoverage, "not-verified");
      const users = target
        .prepare("SELECT id,password_hash FROM auth_users ORDER BY id")
        .all();
      assert.equal(users.length, 2);
      assert.ok(users.every((r) => r.password_hash === f.newHash));
      assert.equal(
        await verifyPassword(oldPassword, users[0].password_hash),
        false,
      );
      assert.equal(
        await verifyPassword(newPassword, users[0].password_hash),
        true,
      );
      const learning = target
        .prepare(
          "SELECT user_id,payload FROM user_workbench_snapshots ORDER BY user_id",
        )
        .all();
      assert.deepEqual(
        learning.map((r) => [
          r.user_id,
          JSON.parse(r.payload).syntheticOwner,
          JSON.parse(r.payload).answer,
          JSON.parse(r.payload).score,
        ]),
        [
          [A, "fixture_alice", "backed-up", 7],
          [B, "fixture_bob", "backed-up", 7],
        ],
      );
      assert.equal(
        target
          .prepare("SELECT email FROM verified_account_emails WHERE user_id=?")
          .get(A).email,
        "new@synthetic.invalid",
      );
      assert.equal(
        target
          .prepare(
            "SELECT revoked_at FROM account_capability_grants WHERE user_id=?",
          )
          .get(B).revoked_at,
        "2026-01-01T00:00:00.000Z",
      );
      assert.ok(
        target
          .prepare(
            "SELECT revoked_at FROM registration_email_invites WHERE id=?",
          )
          .get(invite).revoked_at !== null,
      );
      assert.ok(
        target
          .prepare(
            "SELECT revoked_at FROM registration_email_invites WHERE email=?",
          )
          .get("pending@synthetic.invalid").revoked_at !== null,
      );
      for (const name of [
        "auth_sessions",
        "auth_password_reset_tokens",
        "auth_form_tokens",
        "email_verification_challenges",
        "legacy_owner_sessions",
      ])
        assert.equal(
          target.prepare(`SELECT count(*) n FROM ${name}`).get().n,
          0,
        );
      assert.equal(
        target.prepare("SELECT user_id FROM platform_owner").get().user_id,
        A,
      );
      assert.equal(target.prepare("PRAGMA foreign_key_check").all().length, 0);
      assert.equal(
        f.current
          .prepare("SELECT password_hash FROM auth_users WHERE id=?")
          .get(A).password_hash,
        f.newHash,
      );
      assert.equal(
        f.backup
          .prepare("SELECT password_hash FROM auth_users WHERE id=?")
          .get(A).password_hash,
        f.oldHash,
      );
    } finally {
      target.close();
    }
  } finally {
    f.backup.close();
    f.current.close();
  }
});

test("missing, unavailable, changed, mismatched and unknown identity sources fail closed", async () => {
  const f = await fixture();
  try {
    let backupProof = sealSyntheticPlanCSource(f.backup, "backup");
    await assert.rejects(
      () =>
        rehearseSyntheticPlanC({ backupProof, currentIdentityProof: {}, now }),
      code("IDENTITY_PROOF_REQUIRED"),
    );
    await assert.rejects(
      () =>
        rehearseSyntheticPlanC({ backupProof, currentIdentityProof: {}, now }),
      (error) => {
        assert.deepEqual(syntheticPlanCDiagnostic(error), {
          status: "blocked",
          code: "IDENTITY_PROOF_REQUIRED",
          next: "manual-identity-verification",
          grantsProductionAdmission: false,
        });
        return true;
      },
    );
    const aliased = sealSyntheticPlanCSource(f.backup, "current-identity");
    const identity = sealSyntheticPlanCSource(f.current, "current-identity");
    await assert.rejects(
      () =>
        rehearseSyntheticPlanC({
          backupProof: {},
          currentIdentityProof: identity,
          now,
        }),
      (error) => {
        assert.deepEqual(syntheticPlanCDiagnostic(error), {
          status: "blocked",
          code: "BACKUP_PROOF_REQUIRED",
          next: "investigate-backup-or-retry",
          grantsProductionAdmission: false,
        });
        return true;
      },
    );
    await assert.rejects(
      () =>
        rehearseSyntheticPlanC({
          backupProof,
          currentIdentityProof: aliased,
          now,
        }),
      code("SOURCE_ALIAS"),
    );
    f.current
      .prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,?,?,'user',?)",
      )
      .run(
        "11111111-1111-4111-8111-111111111111",
        "fixture_new",
        "synthetic",
        1,
      );
    let proof = sealSyntheticPlanCSource(f.current, "current-identity");
    await assert.rejects(
      () =>
        rehearseSyntheticPlanC({
          backupProof,
          currentIdentityProof: proof,
          now,
        }),
      code("ACCOUNT_SET_CONFLICT"),
    );
    f.current
      .prepare("DELETE FROM auth_users WHERE username='fixture_new'")
      .run();
    f.backup
      .prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,?,?,'user',?)",
      )
      .run(
        "44444444-4444-4444-8444-444444444444",
        "fixture_removed",
        "synthetic",
        1,
      );
    const removedBackup = sealSyntheticPlanCSource(f.backup, "backup");
    await assert.rejects(
      () =>
        rehearseSyntheticPlanC({
          backupProof: removedBackup,
          currentIdentityProof: sealSyntheticPlanCSource(
            f.current,
            "current-identity",
          ),
          now,
        }),
      code("ACCOUNT_SET_CONFLICT"),
    );
    f.backup
      .prepare("DELETE FROM auth_users WHERE username='fixture_removed'")
      .run();
    backupProof = sealSyntheticPlanCSource(f.backup, "backup");
    proof = sealSyntheticPlanCSource(f.current, "current-identity");
    f.current
      .prepare("UPDATE auth_users SET password_hash=? WHERE id=?")
      .run("synthetic-changed", A);
    await assert.rejects(
      () =>
        rehearseSyntheticPlanC({
          backupProof,
          currentIdentityProof: proof,
          now,
        }),
      code("IDENTITY_SOURCE_CHANGED"),
    );
    f.current.exec("CREATE TABLE synthetic_unknown(id TEXT)");
    assert.throws(
      () => sealSyntheticPlanCSource(f.current, "current-identity"),
      code("SCHEMA_MISMATCH"),
    );
    f.current.exec("DROP TABLE synthetic_unknown");
    proof = sealSyntheticPlanCSource(f.current, "current-identity");
    f.current.close();
    await assert.rejects(
      () =>
        rehearseSyntheticPlanC({
          backupProof,
          currentIdentityProof: proof,
          now,
        }),
      code("IDENTITY_SOURCE_UNAVAILABLE"),
    );
  } finally {
    f.backup.close();
    try {
      f.current.close();
    } catch {}
  }
});

test("interruption or identity drift aborts the isolated target without changing either source", async () => {
  const f = await fixture();
  try {
    const backupProof = sealSyntheticPlanCSource(f.backup, "backup"),
      currentIdentityProof = sealSyntheticPlanCSource(
        f.current,
        "current-identity",
      );
    await assert.rejects(
      () =>
        rehearseSyntheticPlanC({
          backupProof,
          currentIdentityProof,
          now,
          beforeCommit: () => {
            throw Error("synthetic interruption");
          },
        }),
      code("RESTORE_FAILED"),
    );
    assert.equal(
      f.current
        .prepare("SELECT password_hash FROM auth_users WHERE id=?")
        .get(A).password_hash,
      f.newHash,
    );
    assert.equal(
      f.backup.prepare("SELECT password_hash FROM auth_users WHERE id=?").get(A)
        .password_hash,
      f.oldHash,
    );
    await assert.rejects(
      () =>
        rehearseSyntheticPlanC({
          backupProof,
          currentIdentityProof,
          now,
          beforeCommit: () =>
            f.current
              .prepare("UPDATE auth_users SET password_hash=? WHERE id=?")
              .run("synthetic-concurrent-change", A),
        }),
      code("IDENTITY_SOURCE_CHANGED"),
    );
    assert.equal(
      f.backup.prepare("SELECT password_hash FROM auth_users WHERE id=?").get(A)
        .password_hash,
      f.oldHash,
    );
  } finally {
    f.backup.close();
    f.current.close();
  }
});

test("pending durable work blocks the rehearsal instead of replaying or discarding it", async () => {
  const f = await fixture();
  try {
    f.backup
      .prepare(
        "INSERT INTO cloud_sync(id,fired_at,session_url,finished_at) VALUES(?,?,NULL,NULL)",
      )
      .run("synthetic-pending", "2026-01-01T00:00:00.000Z");
    const backupProof = sealSyntheticPlanCSource(f.backup, "backup"),
      currentIdentityProof = sealSyntheticPlanCSource(
        f.current,
        "current-identity",
      );
    await assert.rejects(
      () => rehearseSyntheticPlanC({ backupProof, currentIdentityProof, now }),
      code("PENDING_OR_UNKNOWN_WORK"),
    );
    assert.equal(
      f.backup.prepare("SELECT count(*) n FROM cloud_sync").get().n,
      1,
    );
  } finally {
    f.backup.close();
    f.current.close();
  }
});

test("a session deleted from current identity state is not revived from the older backup", async () => {
  const f = await fixture();
  try {
    assert.equal(
      f.backup.prepare("SELECT count(*) n FROM auth_sessions").get().n,
      1,
    );
    f.current.prepare("DELETE FROM auth_sessions").run();
    const backupProof = sealSyntheticPlanCSource(f.backup, "backup"),
      currentIdentityProof = sealSyntheticPlanCSource(
        f.current,
        "current-identity",
      );
    const { target, receipt } = await rehearseSyntheticPlanC({
      backupProof,
      currentIdentityProof,
      now,
    });
    try {
      assert.equal(
        target.prepare("SELECT count(*) n FROM auth_sessions").get().n,
        0,
      );
      assert.equal(receipt.grantsProductionAdmission, false);
    } finally {
      target.close();
    }
  } finally {
    f.backup.close();
    f.current.close();
  }
});

test("missing identity audit history rejects the allegedly current source", async () => {
  const f = await fixture();
  try {
    f.backup
      .prepare(
        "INSERT INTO account_admin_audit(event_id,request_id,action,phase,target_kind,created_at) VALUES(?,?,'password_reset','succeeded','account',?)",
      )
      .run(
        "55555555-5555-4555-8555-555555555555",
        "66666666-6666-4666-8666-666666666666",
        "2026-01-01T00:00:00.000Z",
      );
    const backupProof = sealSyntheticPlanCSource(f.backup, "backup"),
      currentIdentityProof = sealSyntheticPlanCSource(
        f.current,
        "current-identity",
      );
    await assert.rejects(
      () => rehearseSyntheticPlanC({ backupProof, currentIdentityProof, now }),
      code("IDENTITY_HISTORY_CONFLICT"),
    );
    assert.equal(
      f.backup.prepare("SELECT count(*) n FROM account_admin_audit").get().n,
      1,
    );
  } finally {
    f.backup.close();
    f.current.close();
  }
});

test("an identity change reverted to its old bytes still invalidates the synthetic source fence", async () => {
  const f = await fixture();
  try {
    const backupProof = sealSyntheticPlanCSource(f.backup, "backup"),
      currentIdentityProof = sealSyntheticPlanCSource(
        f.current,
        "current-identity",
      );
    await assert.rejects(
      () =>
        rehearseSyntheticPlanC({
          backupProof,
          currentIdentityProof,
          now,
          beforeCommit: () => {
            f.current
              .prepare("UPDATE auth_users SET password_hash=? WHERE id=?")
              .run("synthetic-brief-change", A);
            f.current
              .prepare("UPDATE auth_users SET password_hash=? WHERE id=?")
              .run(f.newHash, A);
          },
        }),
      code("IDENTITY_SOURCE_CHANGED"),
    );
    assert.equal(
      f.current
        .prepare("SELECT password_hash FROM auth_users WHERE id=?")
        .get(A).password_hash,
      f.newHash,
    );
  } finally {
    f.backup.close();
    f.current.close();
  }
});

test("0015 backup is strictly converted in isolation and never supplies identity", async () => {
  const f = await fixture({ backup0015: true });
  try {
    const backupProof = sealSyntheticPlanCSource(f.backup, "backup-0015");
    const currentIdentityProof = sealSyntheticPlanCSource(
      f.current,
      "current-identity",
    );
    const { target, receipt } = await rehearseSyntheticPlanC({
      backupProof,
      currentIdentityProof,
      now,
    });
    try {
      assert.equal(receipt.backupSchema, "task-material-0015-v1");
      assert.match(receipt.migrationDigest, /^[0-9a-f]{64}$/);
      assert.equal(receipt.grantsProductionAdmission, false);
      assert.equal(
        target.prepare("SELECT password_hash FROM auth_users WHERE id=?").get(A)
          .password_hash,
        f.newHash,
      );
      assert.equal(
        target
          .prepare("SELECT email FROM verified_account_emails WHERE user_id=?")
          .get(A).email,
        "new@synthetic.invalid",
      );
      assert.equal(
        JSON.parse(
          target
            .prepare(
              "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
            )
            .get(B).payload,
        ).score,
        7,
      );
      assert.equal(
        target.prepare("SELECT count(*) AS n FROM auth_sessions").get().n,
        0,
      );
      assert.ok(
        target
          .prepare(
            "SELECT revoked_at FROM registration_email_invites WHERE id=?",
          )
          .get(invite).revoked_at,
      );
      assert.equal(
        f.backup
          .prepare(
            "SELECT count(*) AS n FROM sqlite_master WHERE name='verified_account_emails'",
          )
          .get().n,
        0,
      );
    } finally {
      target.close();
    }
    f.backup.exec("CREATE TABLE unknown_old_schema(id TEXT)");
    assert.throws(
      () => sealSyntheticPlanCSource(f.backup, "backup-0015"),
      code("SCHEMA_MISMATCH"),
    );
  } finally {
    f.backup.close();
    f.current.close();
  }
});
