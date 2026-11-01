// Disposable SQLite and Miniflare D1 only; no production ports or credentials.
import test from "node:test";
import assert from "node:assert/strict";
import { personalReleaseFixture } from "./fixtures/personal-release.mjs";
import {
  migrationDataSnapshot,
  migrationDigest,
} from "../scripts/production-migration-ledger.mjs";
import { inspectReviewTaskPredecessor } from "../scripts/task-material-schema-plan.mjs";
import { createReviewTaskMigrationRunner } from "../scripts/review-task-migration-ledger.mjs";

async function fixture(t, runtime = "SQLite") {
  const f = await personalReleaseFixture(t, { runtime });
  await f.runner().apply();
  f.syntheticOwners = [crypto.randomUUID(), crypto.randomUUID()];
  for (const [index, owner] of f.syntheticOwners.entries()) {
    await f.db
      .prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,?,?,'user',1)",
      )
      .bind(owner, `synthetic-${index}`, "synthetic-hash")
      .run();
    await f.db
      .prepare("INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)")
      .bind(
        `site-tasks:${owner}`,
        JSON.stringify({
          ownerId: owner,
          tasks: [
            { id: `site_synthetic_${index}`, title: `Synthetic task ${index}` },
          ],
        }),
      )
      .run();
    const sessionId = crypto.randomUUID(),
      revision = crypto.randomUUID(),
      stamp = "2026-10-30T00:00:00.000Z";
    const payload = JSON.stringify({
      ownerId: owner,
      sessionId,
      revision,
      state: "active",
      createdAt: stamp,
      updatedAt: stamp,
      answers: [
        {
          text: `Synthetic original answer ${index}`,
          grade: { verdict: "partial" },
        },
      ],
    });
    await f.db
      .prepare(
        "INSERT INTO private_learning_sessions VALUES(?,?,?,'active',?,?,?)",
      )
      .bind(owner, sessionId, revision, stamp, stamp, payload)
      .run();
  }
  await f.recover();
  const snapshot = await migrationDataSnapshot(f.db);
  const predecessor = await inspectReviewTaskPredecessor({
    db: f.db,
    resourceId: f.options.resourceId,
    sourceRevision: f.options.sourceRevision,
  });
  const entries = (
    await f.db
      .prepare(
        "SELECT * FROM workbench_migration_journal ORDER BY migration_id",
      )
      .all()
  ).results;
  const approval = {
    schemaVersion: "unnc-review-task-successor-v1",
    approvalId: "synthetic-successor",
    resourceId: f.options.resourceId,
    sourceRevision: f.options.sourceRevision,
    lease: f.lease,
    expiresAt: f.lease.expiresAt - 1,
    recovery: f.options.recovery,
    initialDataSnapshot: snapshot,
    predecessorJournalDigest: migrationDigest(entries),
    profiles: predecessor.profiles,
  };
  const options = {
    db: f.db,
    resourceId: f.options.resourceId,
    sourceRevision: f.options.sourceRevision,
    lease: f.lease,
    approvalId: approval.approvalId,
    approvalRoot: { read: async () => structuredClone(approval) },
    databaseIdentity: {
      database: f.db,
      read: async () => ({ resourceId: f.options.resourceId }),
    },
  };
  return {
    ...f,
    approval,
    options,
    runner: () => createReviewTaskMigrationRunner(options),
  };
}

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: successor commits both fixed steps and recovers lost responses exactly once`, async (t) => {
    const f = await fixture(t, runtime);
    assert.equal((await f.runner().inspect()).next, "0014");
    let writes = 0;
    f.hooks.batch = async (statements, db) => {
      const writesStep = statements.some((statement) =>
        statement.query?.startsWith(
          "INSERT INTO workbench_migration_journal VALUES",
        ),
      );
      const result = await db.batch(statements);
      if (writesStep && ++writes <= 2)
        throw Error("synthetic response lost after commit");
      return result;
    };
    const result = await f.runner().apply();
    assert.equal(writes, 2);
    assert.deepEqual(
      result.receipts.map((receipt) => receipt.migrationId),
      ["0014", "0015"],
    );
    for (const [index, owner] of f.syntheticOwners.entries()) {
      assert.match(
        (
          await f.db
            .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
            .bind(`site-tasks:${owner}`)
            .first()
        ).payload,
        new RegExp(`Synthetic task ${index}`),
      );
      assert.match(
        (
          await f.db
            .prepare(
              "SELECT payload FROM private_learning_sessions WHERE owner_id=?",
            )
            .bind(owner)
            .first()
        ).payload,
        new RegExp(`Synthetic original answer ${index}`),
      );
    }
    assert.deepEqual(await f.runner().apply(), result);
    assert.equal((await f.runner().inspect()).complete, true);
    const rows = (
      await f.db
        .prepare(
          "SELECT migration_id FROM workbench_migration_journal ORDER BY migration_id",
        )
        .all()
    ).results;
    assert.deepEqual(
      rows.slice(-3).map((row) => row.migration_id),
      ["0013", "0014", "0015"],
    );
  });

test("successor defaults closed and rejects wrong target, stale or changed evidence", async (t) => {
  const f = await fixture(t);
  assert.throws(
    () =>
      createReviewTaskMigrationRunner({
        ...f.options,
        approvalRoot: undefined,
      }),
    /independent approval/,
  );
  assert.throws(
    () =>
      createReviewTaskMigrationRunner({ ...f.options, resourceId: "wrong" }),
    /fixed target/,
  );
  await assert.rejects(
    createReviewTaskMigrationRunner({ ...f.options, now: () => NaN }).apply(),
    /clock unavailable/,
  );
  await assert.rejects(
    createReviewTaskMigrationRunner({
      ...f.options,
      databaseIdentity: {
        database: f.db,
        read: async () => ({ resourceId: "other" }),
      },
    }).apply(),
    /database identity mismatch/,
  );
  const mutableIdentity = {
    database: f.db,
    read: async () => ({ resourceId: f.options.resourceId }),
  };
  const bound = createReviewTaskMigrationRunner({
    ...f.options,
    databaseIdentity: mutableIdentity,
  });
  mutableIdentity.database = {};
  await assert.rejects(bound.apply(), /identity binding changed/);
  f.approval.recovery.replayedSnapshotHash = "f".repeat(64);
  await assert.rejects(f.runner().apply(), /approval/);
  f.approval.recovery.replayedSnapshotHash = f.approval.recovery.snapshotHash;
  f.approval.profiles[0].sha256 = "f".repeat(64);
  await assert.rejects(f.runner().apply(), /schema profile/);
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    8,
  );
});

test("same-database fence rejects maintenance removal and unknown tables without committing", async (t) => {
  const f = await fixture(t);
  await f.db.prepare("CREATE TABLE synthetic_unknown(value TEXT)").run();
  await assert.rejects(
    f.runner().apply(),
    /catalog|schema|predecessor contract/i,
  );
  await f.db.prepare("DROP TABLE synthetic_unknown").run();
  f.hooks.batch = async (statements, db) => {
    if (
      statements.some((statement) =>
        statement.query?.startsWith(
          "INSERT INTO workbench_migration_journal VALUES",
        ),
      )
    ) {
      await db
        .prepare(
          "UPDATE task_sync_state SET payload=? WHERE id='site:maintenance'",
        )
        .bind(JSON.stringify({ enabled: false }))
        .run();
    }
    return db.batch(statements);
  };
  await assert.rejects(f.runner().apply(), /fence|malformed|json/i);
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    8,
  );
});

test("second-step rejection preserves the first receipt and resumes only the unfinished fixed step", async (t) => {
  const f = await fixture(t);
  let injected = 0;
  f.hooks.batch = async (statements, db) => {
    if (
      statements.some((statement) =>
        statement.query?.startsWith(
          "CREATE TABLE IF NOT EXISTS task_manual_material_links",
        ),
      )
    ) {
      injected++;
      throw Error("synthetic second batch rejected before commit");
    }
    return db.batch(statements);
  };
  await assert.rejects(f.runner().apply(), /second batch rejected/);
  assert.equal(injected, 1);
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    9,
  );
  assert.equal((await f.runner().inspect()).next, "0015");
  f.hooks.batch = null;
  assert.deepEqual(
    (await f.runner().apply()).receipts.map((row) => row.migrationId),
    ["0014", "0015"],
  );
});

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: expired approval requires separately authorized continuation after lease renewal`, async (t) => {
    const f = await fixture(t, runtime);
    let step0014Writes = 0;
    f.hooks.batch = async (statements, db) => {
      if (
        statements.some((s) =>
          s.query?.startsWith(
            "CREATE TABLE IF NOT EXISTS task_manual_material_links",
          ),
        )
      )
        throw Error("stop before 0015");
      if (
        statements.some((s) =>
          s.query?.startsWith("INSERT INTO workbench_migration_journal VALUES"),
        )
      )
        step0014Writes++;
      return db.batch(statements);
    };
    await assert.rejects(f.runner().apply(), /stop before 0015/);
    const previous = structuredClone(f.approval);
    let clock = previous.expiresAt + 1;
    f.options.now = () => clock;
    await assert.rejects(f.runner().apply(), /expired/);
    const lease = {
      owner: "publish-654321-1",
      runId: "654321-1",
      expiresAt: previous.lease.expiresAt + 600000,
    };
    await f.db
      .prepare(
        "UPDATE study_writer_lease SET owner=?,expires_at=? WHERE id='study'",
      )
      .bind(lease.owner, lease.expiresAt)
      .run();
    const snapshot = await migrationDataSnapshot(f.db);
    const snapshotHash = migrationDigest(snapshot);
    const continuation = {
      ...previous,
      schemaVersion: "unnc-review-task-successor-continuation-v1",
      approvalId: "synthetic-continuation",
      lease,
      expiresAt: lease.expiresAt - 1,
      recovery: {
        ...previous.recovery,
        snapshotHash,
        replayedSnapshotHash: snapshotHash,
      },
      initialDataSnapshot: snapshot,
      priorApproval: structuredClone(previous),
    };
    f.options.lease = lease;
    f.options.approvalId = continuation.approvalId;
    f.options.approvalRoot = {
      read: async () => structuredClone(continuation),
    };
    const changedPrior = continuation.priorApproval.sourceRevision;
    continuation.priorApproval.sourceRevision = "a".repeat(40);
    await assert.rejects(f.runner().apply(), /prior successor approval/);
    continuation.priorApproval.sourceRevision = changedPrior;
    continuation.priorApproval.approvalId = "forged-old-approval";
    await assert.rejects(f.runner().apply(), /successor receipt mismatch/);
    continuation.priorApproval.approvalId = previous.approvalId;
    await f.db
      .prepare("UPDATE auth_users SET username='tampered' WHERE id=?")
      .bind(f.syntheticOwners[0])
      .run();
    await assert.rejects(
      f.runner().apply(),
      /original data changed|prestate changed/,
    );
    await f.db
      .prepare("UPDATE auth_users SET username='synthetic-0' WHERE id=?")
      .bind(f.syntheticOwners[0])
      .run();
    let lost = false;
    f.hooks.batch = async (statements, db) => {
      const result = await db.batch(statements);
      if (
        !lost &&
        statements.some((s) =>
          s.query?.startsWith(
            "CREATE TABLE IF NOT EXISTS task_manual_material_links",
          ),
        )
      ) {
        lost = true;
        clock = continuation.expiresAt + 1;
        throw Error("synthetic 0015 response lost after commit");
      }
      return result;
    };
    await assert.rejects(f.runner().apply(), /expired/);
    assert.equal(step0014Writes, 1);
    assert.equal(lost, true);
    await assert.rejects(f.runner().apply(), /expired/);
    const finalLease = {
      owner: "publish-999999-1",
      runId: "999999-1",
      expiresAt: lease.expiresAt + 600000,
    };
    await f.db
      .prepare(
        "UPDATE study_writer_lease SET owner=?,expires_at=? WHERE id='study'",
      )
      .bind(finalLease.owner, finalLease.expiresAt)
      .run();
    const finalSnapshot = await migrationDataSnapshot(f.db);
    const finalHash = migrationDigest(finalSnapshot);
    const confirm = {
      ...continuation,
      schemaVersion: "unnc-review-task-successor-confirmation-v1",
      approvalId: "synthetic-confirm-final",
      lease: finalLease,
      expiresAt: finalLease.expiresAt - 1,
      initialDataSnapshot: finalSnapshot,
      recovery: {
        ...continuation.recovery,
        snapshotHash: finalHash,
        replayedSnapshotHash: finalHash,
      },
      priorApproval: structuredClone(continuation),
    };
    Object.assign(f.options, {
      lease: finalLease,
      approvalId: confirm.approvalId,
      approvalRoot: { read: async () => structuredClone(confirm) },
    });
    let writes = 0;
    f.hooks.batch = async (statements, db) => {
      if (
        statements.some((s) =>
          /^(CREATE|INSERT INTO workbench_migration_journal)/i.test(
            s.query || "",
          ),
        )
      )
        writes++;
      return db.batch(statements);
    };
    assert.deepEqual(
      (await f.runner().apply()).receipts.map((row) => row.migrationId),
      ["0014", "0015"],
    );
    assert.equal(writes, 0);
  });

test("new confirmation authorizes readback only when final response and original approval are lost", async (t) => {
  const f = await fixture(t);
  let clock = Date.now();
  f.options.now = () => clock;
  f.hooks.batch = async (statements, db) => {
    const result = await db.batch(statements);
    if (
      statements.some((s) =>
        s.query?.startsWith(
          "CREATE TABLE IF NOT EXISTS task_manual_material_links",
        ),
      )
    ) {
      clock = f.approval.expiresAt + 1;
      throw Error("final response lost");
    }
    return result;
  };
  await assert.rejects(f.runner().apply(), /expired/);
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    10,
  );
  const previous = structuredClone(f.approval);
  const lease = {
    owner: "publish-777777-1",
    runId: "777777-1",
    expiresAt: previous.lease.expiresAt + 600000,
  };
  await f.db
    .prepare(
      "UPDATE study_writer_lease SET owner=?,expires_at=? WHERE id='study'",
    )
    .bind(lease.owner, lease.expiresAt)
    .run();
  const snapshot = await migrationDataSnapshot(f.db);
  const snapshotHash = migrationDigest(snapshot);
  const confirmation = {
    ...previous,
    schemaVersion: "unnc-review-task-successor-confirmation-v1",
    approvalId: "synthetic-confirmation",
    lease,
    expiresAt: lease.expiresAt - 1,
    recovery: {
      ...previous.recovery,
      snapshotHash,
      replayedSnapshotHash: snapshotHash,
    },
    initialDataSnapshot: snapshot,
    priorApproval: previous,
  };
  Object.assign(f.options, {
    lease,
    approvalId: confirmation.approvalId,
    approvalRoot: { read: async () => structuredClone(confirmation) },
  });
  let migrationWrites = 0;
  f.hooks.batch = async (statements, db) => {
    if (
      statements.some((s) =>
        /^(CREATE|INSERT INTO workbench_migration_journal)/i.test(
          s.query || "",
        ),
      )
    )
      migrationWrites++;
    return db.batch(statements);
  };
  assert.equal((await f.runner().apply()).complete, true);
  assert.equal(migrationWrites, 0);
  await f.db
    .prepare("UPDATE auth_users SET username='tampered' WHERE id=?")
    .bind(f.syntheticOwners[0])
    .run();
  await assert.rejects(f.runner().apply(), /original data changed/);
  await f.db
    .prepare("UPDATE auth_users SET username='synthetic-0' WHERE id=?")
    .bind(f.syntheticOwners[0])
    .run();
  const trigger = await f.db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE name='workbench_migration_journal_update_immutable'",
    )
    .first();
  await f.db
    .prepare("DROP TRIGGER workbench_migration_journal_update_immutable")
    .run();
  await f.db
    .prepare(
      "UPDATE workbench_migration_journal SET sql_hash=? WHERE migration_id='0015'",
    )
    .bind("a".repeat(64))
    .run();
  await f.db.prepare(trigger.sql).run();
  await assert.rejects(f.runner().apply(), /successor receipt mismatch/);
  assert.equal(migrationWrites, 0);
});

for (const completed of [0, 1])
  test(`confirmation rejects when only ${completed} successor steps committed`, async (t) => {
    const f = await fixture(t);
    if (completed === 1) {
      f.hooks.batch = async (statements, db) => {
        if (
          statements.some((s) =>
            s.query?.startsWith(
              "CREATE TABLE IF NOT EXISTS task_manual_material_links",
            ),
          )
        )
          throw Error("stop before final");
        return db.batch(statements);
      };
      await assert.rejects(f.runner().apply(), /stop before final/);
    }
    const previous = structuredClone(f.approval);
    const lease = {
      owner: "publish-888888-1",
      runId: "888888-1",
      expiresAt: previous.lease.expiresAt + 600000,
    };
    await f.db
      .prepare(
        "UPDATE study_writer_lease SET owner=?,expires_at=? WHERE id='study'",
      )
      .bind(lease.owner, lease.expiresAt)
      .run();
    const snapshot = await migrationDataSnapshot(f.db);
    const snapshotHash = migrationDigest(snapshot);
    const confirmation = {
      ...previous,
      schemaVersion: "unnc-review-task-successor-confirmation-v1",
      approvalId: "synthetic-confirm-incomplete",
      lease,
      expiresAt: lease.expiresAt - 1,
      recovery: {
        ...previous.recovery,
        snapshotHash,
        replayedSnapshotHash: snapshotHash,
      },
      initialDataSnapshot: snapshot,
      priorApproval: previous,
    };
    Object.assign(f.options, {
      lease,
      approvalId: confirmation.approvalId,
      approvalRoot: { read: async () => structuredClone(confirmation) },
    });
    f.hooks.batch = null;
    await assert.rejects(
      f.runner().apply(),
      /journal preservation|committed predecessor/,
    );
    assert.equal(
      (
        await f.db
          .prepare("SELECT count(*) n FROM workbench_migration_journal")
          .first()
      ).n,
      8 + completed,
    );
  });

test("concurrent data change and approval mutation fail closed without applying a step", async (t) => {
  const f = await fixture(t);
  f.hooks.batch = async (statements, db) => {
    if (
      statements.some((statement) =>
        statement.query?.startsWith(
          "INSERT INTO workbench_migration_journal VALUES",
        ),
      )
    )
      await db
        .prepare(
          "INSERT INTO workbench_snapshot VALUES('synthetic-race','retained')",
        )
        .run();
    return db.batch(statements);
  };
  await assert.rejects(f.runner().apply(), /fence|malformed|json/i);
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    8,
  );
  assert.equal(
    (
      await f.db
        .prepare(
          "SELECT payload FROM workbench_snapshot WHERE id='synthetic-race'",
        )
        .first()
    ).payload,
    "retained",
  );
  f.hooks.batch = null;
  await assert.rejects(f.runner().apply(), /data changed|prestate/i);
});

test("approval change after a committed step stops progression and a restored root resumes from its receipt", async (t) => {
  const f = await fixture(t);
  let reads = 0;
  const changed = structuredClone(f.approval);
  changed.expiresAt--;
  f.options.approvalRoot = {
    read: async () => structuredClone(++reads >= 3 ? changed : f.approval),
  };
  await assert.rejects(f.runner().apply(), /approval changed/);
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    9,
  );
  f.options.approvalRoot = { read: async () => structuredClone(f.approval) };
  assert.equal((await f.runner().inspect()).next, "0015");
  assert.equal((await f.runner().apply()).complete, true);
});

test("old 0013 receipt, invalid predecessor digest and unconfirmed empty batch never authorize a successor", async (t) => {
  const f = await fixture(t);
  const old = JSON.parse(
    (
      await f.db
        .prepare(
          "SELECT receipt FROM workbench_migration_journal WHERE migration_id='0013'",
        )
        .first()
    ).receipt,
  );
  f.options.approvalRoot = { read: async () => structuredClone(old) };
  await assert.rejects(f.runner().apply(), /approval/);
  f.approval.predecessorJournalDigest = "a".repeat(64);
  f.options.approvalRoot = { read: async () => structuredClone(f.approval) };
  await assert.rejects(f.runner().apply(), /predecessor journal changed/);
  f.approval.predecessorJournalDigest = migrationDigest(
    (
      await f.db
        .prepare(
          "SELECT * FROM workbench_migration_journal ORDER BY migration_id",
        )
        .all()
    ).results,
  );
  let writes = 0;
  f.hooks.batch = async (statements, db) => {
    if (
      statements.some((statement) =>
        statement.query?.startsWith(
          "INSERT INTO workbench_migration_journal VALUES",
        ),
      )
    ) {
      writes++;
      return [];
    }
    return db.batch(statements);
  };
  await assert.rejects(f.runner().apply(), /batch rejected/);
  assert.equal(writes, 1);
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    8,
  );
});

test("concurrent successor attempts cannot create duplicate migration receipts", async (t) => {
  const f = await fixture(t);
  const outcomes = await Promise.allSettled([
    f.runner().apply(),
    f.runner().apply(),
  ]);
  assert.ok(outcomes.some((outcome) => outcome.status === "fulfilled"));
  const rows = (
    await f.db
      .prepare(
        "SELECT migration_id FROM workbench_migration_journal ORDER BY migration_id",
      )
      .all()
  ).results;
  assert.deepEqual(
    rows.slice(-3).map((row) => row.migration_id),
    ["0013", "0014", "0015"],
  );
  assert.equal(rows.length, 10);
  assert.equal((await f.runner().apply()).complete, true);
});
