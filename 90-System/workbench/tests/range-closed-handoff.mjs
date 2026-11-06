import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  runRangeClosedHandoff,
  verifyFailedMigrationRun,
  verifyMigrationRecoverySource,
  verifyFailedActivationRun,
  verifyFailedHandoffRun,
  verifyCutoverRecoverySource,
} from "../scripts/range-closed-handoff.mjs";
import { largeReleaseCheckpointKey } from "../scripts/large-release-interlock.mjs";
import { personalReleaseTargets as target } from "../scripts/personal-release-targets.mjs";

const sha = "a".repeat(40),
  oldId = "11111111-1111-4111-8111-111111111111",
  newId = "22222222-2222-4222-8222-222222222222";
function fixture() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL); INSERT INTO study_writer_lease VALUES('study','owner',9999999999999)",
  );
  const prior = {
    phase: "container-create-rejected",
    httpStatus: 400,
    sourceSha: "b".repeat(40),
    runId: "122",
    candidateVersionId: oldId,
  };
  sql
    .prepare("INSERT INTO task_sync_state VALUES(?,?)")
    .run(largeReleaseCheckpointKey, JSON.stringify(prior));
  sql
    .prepare("INSERT INTO task_sync_state VALUES(?,?)")
    .run("site:maintenance", JSON.stringify({ enabled: true }));
  const query = async (statement, params = []) => {
    const s = sql.prepare(statement);
    return {
      results: /^SELECT/.test(statement)
        ? s.all(...params)
        : (s.run(...params), []),
    };
  };
  let current = { id: oldId, version: { resources: { bindings: [] } } };
  const selected = {
    id: newId,
    version: {
      id: newId,
      annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
      resources: {
        bindings: [
          {
            name: "DB",
            type: "d1",
            id: target.databaseId,
            database_id: target.databaseId,
          },
          {
            name: "MATERIAL_ORIGINALS",
            type: "r2_bucket",
            bucket_name: target.originals,
          },
          {
            name: "MATERIAL_CLEAN",
            type: "r2_bucket",
            bucket_name: target.clean,
          },
          { name: "ASSETS", type: "assets" },
          { name: "RANGE_BROWSER", type: "browser" },
          {
            name: "LARGE_RANGE_UPLOADS_ENABLED",
            type: "plain_text",
            text: "false",
          },
          ...[
            "LARGE_UPLOADS_ENABLED",
            "LARGE_OFFICE_UPLOADS_ENABLED",
            "LARGE_IMAGE_UPLOADS_ENABLED",
          ].map((name) => ({ name, type: "plain_text", text: "false" })),
        ],
      },
    },
  };
  const args = {
    env: {
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF: "refs/heads/main",
      GITHUB_SHA: sha,
      EXPECTED_RELEASE_SHA: sha,
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_RUN_ID: "123",
      UNNC_LEASE_OWNER: "owner",
      RELEASE_BACKUP_ARTIFACT_ID: "456",
    },
    config: "test",
    checkout: () => sha,
    query,
    lock: async () => {},
    verifySource: async () => {},
    verifyRejected: async () => {},
    verifyInventory: async () => true,
    verifyBackup: async () => "c".repeat(64),
    readActive: async () => current,
    readCandidate: async () => selected.version,
    matchesClosedConfiguration: () => true,
    upload: async ({ onUploadStarted, onUploaded }) => {
      await onUploadStarted();
      await onUploaded(newId);
      return newId;
    },
    select: async () => {
      current = selected;
    },
  };
  return {
    args,
    prior,
    query,
    sql,
    setCurrent: (value) => {
      current = value;
    },
  };
}
test("handoff journals both writes and preserves the old rejected checkpoint", async () => {
  const x = fixture();
  const result = await runRangeClosedHandoff(x.args);
  assert.equal(result.phase, "range-ready");
  const row = await x.query("SELECT payload FROM task_sync_state WHERE id=?", [
    largeReleaseCheckpointKey,
  ]);
  const checkpoint = JSON.parse(row.results[0].payload);
  assert.deepEqual(checkpoint.rangeHandoff.priorCheckpoint, x.prior);
  assert.equal(checkpoint.candidateVersionId, newId);
});
test("selection is blocked if any uploaded switch is missing or configuration differs", async () => {
  for (const problem of ["missing", "configuration", "version-id"]) {
    const x = fixture();
    const originalRead = x.args.readCandidate;
    let selections = 0;
    x.args.select = async () => {
      selections++;
    };
    if (problem === "missing")
      x.args.readCandidate = async (id) => {
        const value = structuredClone(await originalRead(id));
        value.resources.bindings = value.resources.bindings.filter(
          (row) => row.name !== "LARGE_IMAGE_UPLOADS_ENABLED",
        );
        return value;
      };
    if (problem === "configuration")
      x.args.matchesClosedConfiguration = () => false;
    if (problem === "version-id")
      x.args.readCandidate = async (id) => ({
        ...(await originalRead(id)),
        id: oldId,
      });
    await assert.rejects(
      runRangeClosedHandoff(x.args),
      /switches not closed|configuration differs|version id mismatch/,
    );
    assert.equal(selections, 0);
  }
});
test("selection readback must report the requested version id in both records", async () => {
  const x = fixture();
  const version = structuredClone(await x.args.readCandidate(newId));
  x.args.select = async () =>
    x.setCurrent({ id: newId, version: { ...version, id: oldId } });
  await assert.rejects(
    runRangeClosedHandoff(x.args),
    /selection outcome unconfirmed/,
  );
});
test("a changed candidate on the final readback is not selected", async () => {
  const x = fixture(),
    read = x.args.readCandidate;
  let reads = 0,
    selections = 0;
  x.args.readCandidate = async (id) => {
    const version = structuredClone(await read(id));
    if (++reads === 2)
      version.resources.bindings = version.resources.bindings.filter(
        (row) => row.name !== "LARGE_OFFICE_UPLOADS_ENABLED",
      );
    return version;
  };
  x.args.select = async () => {
    selections++;
  };
  await assert.rejects(runRangeClosedHandoff(x.args), /switches not closed/);
  assert.equal(selections, 0);
});
test("uncertain upload remains blocked with its original history", async () => {
  const x = fixture();
  x.args.upload = async ({ onUploadStarted }) => {
    await onUploadStarted();
    throw Error("lost response");
  };
  await assert.rejects(runRangeClosedHandoff(x.args), /lost response/);
  const row = await x.query("SELECT payload FROM task_sync_state WHERE id=?", [
    largeReleaseCheckpointKey,
  ]);
  const checkpoint = JSON.parse(row.results[0].payload);
  assert.equal(checkpoint.phase, "range-closed-upload-starting");
  assert.deepEqual(checkpoint.rangeHandoff.priorCheckpoint, x.prior);
  await assert.rejects(runRangeClosedHandoff(x.args), /checkpoint required/);
});

test("uncertain selection is not repeated and remains interlocked", async () => {
  const x = fixture();
  x.args.select = async () => {
    throw Error("lost response");
  };
  await assert.rejects(
    runRangeClosedHandoff(x.args),
    /selection outcome unconfirmed/,
  );
  const row = await x.query("SELECT payload FROM task_sync_state WHERE id=?", [
    largeReleaseCheckpointKey,
  ]);
  assert.equal(
    JSON.parse(row.results[0].payload).phase,
    "range-closed-selection-starting",
  );
  await assert.rejects(runRangeClosedHandoff(x.args), /checkpoint required/);
});

async function recoveryFixture() {
  const x = fixture(),
    oldSha = "b".repeat(40);
  x.sql.exec("CREATE TABLE workbench_migration_journal(migration_id TEXT)");
  const checkpoint = {
    phase: "migration-0024-starting",
    sourceSha: oldSha,
    candidateVersionId: oldId,
    migrationRunId: "99",
    migrationOwner: "old-owner",
    migrationBackupSha256: "d".repeat(64),
    migrationBackupArtifactId: "88",
    rangeHandoff: { priorCheckpoint: x.prior },
  };
  x.sql
    .prepare("UPDATE task_sync_state SET payload=? WHERE id=?")
    .run(JSON.stringify(checkpoint), largeReleaseCheckpointKey);
  const version = structuredClone(await x.args.readCandidate(newId));
  version.annotations["workers/message"] = `UNNC Study 1.1 ${oldSha}`;
  x.setCurrent({ id: oldId, version });
  x.args.env.RECOVER_MIGRATION_0024_RUN_ID = "99";
  x.args.verifyMigrationRun = async () => {};
  x.args.verifyRecoverySource = async () => {};
  return { ...x, checkpoint };
}
test("interrupted 0024 recovery preserves old history and refreshes closed version without migration", async () => {
  const x = await recoveryFixture();
  const result = await runRangeClosedHandoff(x.args);
  assert.equal(result.phase, "range-ready");
  const record = JSON.parse(
    (
      await x.query("SELECT payload FROM task_sync_state WHERE id=?", [
        largeReleaseCheckpointKey,
      ])
    ).results[0].payload,
  );
  assert.deepEqual(record.rangeHandoff.priorMigrationAttempt, x.checkpoint);
  assert.deepEqual(record.rangeHandoff.priorCheckpoint, x.prior);
  assert.equal(
    x.sql
      .prepare(
        "SELECT count(*) n FROM workbench_migration_journal WHERE migration_id='0024'",
      )
      .get().n,
    0,
  );
});
test("0024 recovery refuses an existing table or journal without altering checkpoint", async () => {
  for (const change of [
    "CREATE TABLE material_large_upload_operations(id TEXT)",
    "INSERT INTO workbench_migration_journal VALUES('0024')",
  ]) {
    const x = await recoveryFixture();
    x.sql.exec(change);
    await assert.rejects(runRangeClosedHandoff(x.args), /0024 result differs/);
    assert.deepEqual(
      JSON.parse(
        (
          await x.query("SELECT payload FROM task_sync_state WHERE id=?", [
            largeReleaseCheckpointKey,
          ])
        ).results[0].payload,
      ),
      x.checkpoint,
    );
  }
});
test("0024 recovery checkpoint CAS blocks a late table before any upload", async () => {
  const x = await recoveryFixture(),
    query = x.args.query;
  let uploads = 0;
  x.args.upload = async () => {
    uploads++;
    throw Error("unexpected");
  };
  x.args.query = async (statement, params) => {
    if (statement.startsWith("UPDATE task_sync_state SET payload="))
      x.sql.exec("CREATE TABLE material_large_upload_operations(id TEXT)");
    return query(statement, params);
  };
  await assert.rejects(runRangeClosedHandoff(x.args), /checkpoint changed/);
  assert.equal(uploads, 0);
});
test("0024 recovery requires the exact failed run and restricts source changes", () => {
  const old = "b".repeat(40),
    next = "a".repeat(40),
    previous = { migrationRunId: "99", sourceSha: old };
  const metadata = {
    status: "completed",
    conclusion: "failure",
    event: "workflow_dispatch",
    workflowName: "Publish site",
    headSha: old,
    jobs: [
      {
        name: "large-migrate",
        steps: [
          {
            name: "Apply and read back initial 0024 migration",
            conclusion: "failure",
          },
          { name: "Release own lease", conclusion: "success" },
        ],
      },
    ],
  };
  assert.doesNotThrow(() =>
    verifyFailedMigrationRun(previous, { run: () => JSON.stringify(metadata) }),
  );
  assert.throws(
    () =>
      verifyFailedMigrationRun(previous, {
        run: () => JSON.stringify({ ...metadata, status: "in_progress" }),
      }),
    /unconfirmed/,
  );
  const runner = (program, args) =>
    args[0] === "diff"
      ? "90-System/workbench/scripts/large-upload-0024.mjs\0"
      : "";
  assert.doesNotThrow(() =>
    verifyMigrationRecoverySource(old, next, { run: runner }),
  );
  assert.throws(
    () =>
      verifyMigrationRecoverySource(old, next, {
        run: (program, args) =>
          args[0] === "diff" ? "90-System/workbench/cloud/worker.ts\0" : "",
      }),
    /unconfirmed/,
  );
});

async function cutoverRecoveryFixture() {
  const x = fixture(),
    oldSha = "b".repeat(40),
    stageId = "33333333-3333-4333-8333-333333333333";
  x.sql.exec(
    "CREATE TABLE workbench_migration_journal(migration_id TEXT); INSERT INTO workbench_migration_journal VALUES('0024'); CREATE TABLE material_large_upload_operations(id TEXT); CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT)",
  );
  const checkpoint = {
    phase: "cutover-zero-selected",
    sourceSha: oldSha,
    candidateVersionId: oldId,
    activationVersionId: stageId,
    activationRunId: "99",
    activationOwner: "old-owner",
    migration0024Verified: true,
    migrationRunId: "88",
    migrationBackupSha256: "d".repeat(64),
    migrationBackupArtifactId: "77",
    rangeHandoff: { priorCheckpoint: x.prior },
  };
  x.sql
    .prepare("UPDATE task_sync_state SET payload=? WHERE id=?")
    .run(JSON.stringify(checkpoint), largeReleaseCheckpointKey);
  const version = structuredClone(await x.args.readCandidate(newId));
  version.annotations["workers/message"] = `UNNC Study 1.1 ${oldSha}`;
  version.resources.script_runtime = { assets: { run_worker_first: true } };
  const before = { id: oldId, version },
    next = structuredClone(version);
  next.resources.bindings = next.resources.bindings
    .filter(
      (b) =>
        ![
          "LARGE_UPLOADS_ENABLED",
          "LARGE_OFFICE_UPLOADS_ENABLED",
          "LARGE_IMAGE_UPLOADS_ENABLED",
          "LARGE_RANGE_UPLOADS_ENABLED",
        ].includes(b.name),
    )
    .concat(
      [
        "LARGE_UPLOADS_ENABLED",
        "LARGE_OFFICE_UPLOADS_ENABLED",
        "LARGE_IMAGE_UPLOADS_ENABLED",
        "LARGE_RANGE_UPLOADS_ENABLED",
      ].map((name) => ({ name, type: "plain_text", text: "true" })),
      [{ name: "WORKER_VERSION_METADATA", type: "version_metadata" }],
    );
  const staged = { active: before, candidate: { id: stageId, version: next } };
  x.setCurrent(before);
  const ordinaryRead = x.args.readActive;
  x.args.readActive = async () => {
    const value = await ordinaryRead();
    if (value.id === oldId)
      throw Error("A split deployment needs an explicit rollback decision");
    return value;
  };
  x.args.env.RECOVER_CUTOVER_RUN_ID = "99";
  x.args.verifyActivationRun = async () => {};
  x.args.verifyCutoverSource = async () => {};
  x.args.database = async () => ({});
  x.args.inspectMigration = async () => ({
    state: "already-applied-readback-confirmed",
    migration: "0024",
  });
  x.args.readStaged = async () => structuredClone(staged);
  return { ...x, checkpoint, staged };
}
test("failed owner handoff refreshes the closed version and preserves migration history", async () => {
  const x = await cutoverRecoveryFixture();
  const result = await runRangeClosedHandoff(x.args);
  assert.equal(result.phase, "range-ready");
  const record = JSON.parse(
    (
      await x.query("SELECT payload FROM task_sync_state WHERE id=?", [
        largeReleaseCheckpointKey,
      ])
    ).results[0].payload,
  );
  assert.deepEqual(record.rangeHandoff.priorCutoverAttempt, x.checkpoint);
  assert.equal(record.migration0024Verified, true);
  assert.equal(record.migrationRunId, "88");
});
test("an unstarted acceptance is reconciled while the existing fence remains installed", async () => {
  const x = await cutoverRecoveryFixture();
  x.checkpoint.phase = "cutover-fence-confirmed";
  x.sql
    .prepare("UPDATE task_sync_state SET payload=? WHERE id=?")
    .run(JSON.stringify(x.checkpoint), largeReleaseCheckpointKey);
  x.sql
    .exec(`INSERT INTO workbench_snapshot VALUES('model-dispatch-fence:v1','{"version":1}');
    CREATE TRIGGER model_dispatch_permit_precedes_attempt BEFORE INSERT ON workbench_snapshot BEGIN SELECT 1; END;
    CREATE TRIGGER model_dispatch_fence_update BEFORE INSERT ON workbench_snapshot BEGIN SELECT 1; END;
    CREATE TRIGGER model_dispatch_fence_insert BEFORE INSERT ON workbench_snapshot BEGIN SELECT 1; END;
    CREATE TRIGGER model_dispatch_permit_finish BEFORE INSERT ON workbench_snapshot BEGIN SELECT 1; END;`);
  delete x.args.env.RECOVER_CUTOVER_RUN_ID;
  x.args.env.RECOVER_UNSTARTED_RUN_ID = "99";
  x.args.verifyInstalledFence = async () => true;
  let reconciled = 0;
  x.args.reconcileUnstarted = async ({ previous }) => {
    assert.deepEqual(previous, x.checkpoint);
    reconciled++;
  };
  const result = await runRangeClosedHandoff(x.args);
  assert.equal(result.phase, "range-ready");
  assert.equal(reconciled, 3);
  assert.equal(
    x.sql
      .prepare(
        "SELECT count(*) AS n FROM workbench_snapshot WHERE id='model-dispatch-fence:v1'",
      )
      .get().n,
    1,
  );
});
test("an unconfirmed installed fence blocks unstarted reconciliation", async () => {
  const x = await cutoverRecoveryFixture();
  x.checkpoint.phase = "cutover-fence-confirmed";
  x.sql
    .prepare("UPDATE task_sync_state SET payload=? WHERE id=?")
    .run(JSON.stringify(x.checkpoint), largeReleaseCheckpointKey);
  x.sql
    .exec(`INSERT INTO workbench_snapshot VALUES('model-dispatch-fence:v1','{"version":1}');
    CREATE TRIGGER model_dispatch_permit_precedes_attempt BEFORE INSERT ON workbench_snapshot BEGIN SELECT 1; END;
    CREATE TRIGGER model_dispatch_fence_update BEFORE INSERT ON workbench_snapshot BEGIN SELECT 1; END;
    CREATE TRIGGER model_dispatch_fence_insert BEFORE INSERT ON workbench_snapshot BEGIN SELECT 1; END;
    CREATE TRIGGER model_dispatch_permit_finish BEFORE INSERT ON workbench_snapshot BEGIN SELECT 1; END;`);
  delete x.args.env.RECOVER_CUTOVER_RUN_ID;
  x.args.env.RECOVER_UNSTARTED_RUN_ID = "99";
  x.args.verifyInstalledFence = async () => false;
  let reconciled = 0;
  x.args.reconcileUnstarted = async () => {
    reconciled++;
  };
  await assert.rejects(
    runRangeClosedHandoff(x.args),
    /Installed scan fence differs/,
  );
  assert.equal(reconciled, 0);
});
test("cutover recovery refuses an installed fence or missing migration", async () => {
  for (const mutation of [
    "INSERT INTO workbench_snapshot VALUES('model-dispatch-fence:v1','{}')",
    "DELETE FROM workbench_migration_journal WHERE migration_id='0024'",
  ]) {
    const x = await cutoverRecoveryFixture();
    x.sql.exec(mutation);
    await assert.rejects(
      runRangeClosedHandoff(x.args),
      /requires reconciliation/,
    );
    assert.deepEqual(
      JSON.parse(
        (
          await x.query("SELECT payload FROM task_sync_state WHERE id=?", [
            largeReleaseCheckpointKey,
          ])
        ).results[0].payload,
      ),
      x.checkpoint,
    );
  }
});
test("cutover recovery refuses an unconfirmed migration receipt or changed 0% candidate", async () => {
  const x = await cutoverRecoveryFixture();
  x.args.inspectMigration = async () => ({ state: "unknown" });
  await assert.rejects(
    runRangeClosedHandoff(x.args),
    /0024 receipt unconfirmed/,
  );
  const y = await cutoverRecoveryFixture();
  y.args.readStaged = async () => ({
    ...y.staged,
    candidate: { ...y.staged.candidate, id: newId },
  });
  await assert.rejects(
    runRangeClosedHandoff(y.args),
    /staged candidate unavailable/,
  );
});
test("cutover recovery refuses a fence installed at checkpoint commit", async () => {
  const x = await cutoverRecoveryFixture(),
    query = x.args.query;
  let uploads = 0;
  x.args.upload = async () => {
    uploads++;
    throw Error("unexpected");
  };
  x.args.query = async (sql, params) => {
    if (sql.startsWith("UPDATE task_sync_state SET payload="))
      x.sql.exec(
        "INSERT INTO workbench_snapshot VALUES('model-dispatch-fence:v1','{}')",
      );
    return query(sql, params);
  };
  await assert.rejects(runRangeClosedHandoff(x.args), /checkpoint changed/);
  assert.equal(uploads, 0);
});

async function handoffRecoveryFixture() {
  const x = await cutoverRecoveryFixture();
  const uploadedId = "44444444-4444-4444-8444-444444444444";
  const uploadedSha = "c".repeat(40);
  const old = {
    phase: "range-closed-uploaded",
    sourceSha: uploadedSha,
    runId: "98",
    owner: "previous-owner",
    activeVersionId: oldId,
    candidateVersionId: uploadedId,
    migration0024Verified: true,
    migrationRunId: "88",
    migrationBackupSha256: "d".repeat(64),
    migrationBackupArtifactId: "77",
    rangeHandoff: {
      priorCheckpoint: x.prior,
      priorCutoverAttempt: x.checkpoint,
    },
  };
  x.sql
    .prepare("UPDATE task_sync_state SET payload=? WHERE id=?")
    .run(JSON.stringify(old), largeReleaseCheckpointKey);
  delete x.args.env.RECOVER_CUTOVER_RUN_ID;
  x.args.env.RECOVER_HANDOFF_RUN_ID = "98";
  x.args.verifyHandoffRun = async () => {};
  x.args.matchesClosedConfiguration = () => true;
  const readCandidate = x.args.readCandidate;
  x.args.readCandidate = async (id) => {
    const version = structuredClone(await readCandidate(id));
    if (id === uploadedId)
      version.annotations["workers/message"] = `UNNC Study 1.1 ${uploadedSha}`;
    return version;
  };
  return { ...x, old };
}
test("reconciles a known uploaded candidate before creating the reviewed current-source version", async () => {
  const x = await handoffRecoveryFixture();
  const result = await runRangeClosedHandoff(x.args);
  assert.equal(result.phase, "range-ready");
  const record = JSON.parse(
    (
      await x.query("SELECT payload FROM task_sync_state WHERE id=?", [
        largeReleaseCheckpointKey,
      ])
    ).results[0].payload,
  );
  assert.deepEqual(record.rangeHandoff.priorHandoffAttempt, x.old);
});
test("does not upload or alter the checkpoint if the prior candidate configuration is unknown", async () => {
  const x = await handoffRecoveryFixture();
  let uploads = 0;
  x.args.matchesClosedConfiguration = () => false;
  x.args.upload = async () => {
    uploads++;
  };
  await assert.rejects(
    runRangeClosedHandoff(x.args),
    /configuration requires reconciliation/,
  );
  assert.equal(uploads, 0);
  assert.deepEqual(
    JSON.parse(
      (
        await x.query("SELECT payload FROM task_sync_state WHERE id=?", [
          largeReleaseCheckpointKey,
        ])
      ).results[0].payload,
    ),
    x.old,
  );
});
test("cutover recovery requires exact failed run and only reviewed UI source", () => {
  const old = "b".repeat(40),
    next = "a".repeat(40),
    previous = { activationRunId: "99", sourceSha: old };
  const metadata = {
    status: "completed",
    conclusion: "failure",
    event: "workflow_dispatch",
    workflowName: "Publish site",
    headSha: old,
    jobs: [
      {
        name: "large-activate",
        steps: [
          { name: "Activate after coordinated checks", conclusion: "failure" },
          { name: "Release own lease", conclusion: "success" },
        ],
      },
    ],
  };
  assert.doesNotThrow(() =>
    verifyFailedActivationRun(previous, {
      run: () => JSON.stringify(metadata),
    }),
  );
  assert.throws(
    () =>
      verifyFailedActivationRun(previous, {
        run: () => JSON.stringify({ ...metadata, status: "in_progress" }),
      }),
    /unconfirmed/,
  );
  assert.doesNotThrow(() =>
    verifyCutoverRecoverySource(old, next, {
      run: (program, args) =>
        args[0] === "diff"
          ? "90-System/workbench/app/account/owner-dispatch-cutover.tsx\0"
          : "",
    }),
  );
  assert.doesNotThrow(() =>
    verifyCutoverRecoverySource(old, next, {
      run: (program, args) =>
        args[0] === "diff"
          ? "90-System/workbench/tests/cutover-readonly-details.mjs\0"
          : "",
    }),
  );
  assert.throws(
    () =>
      verifyCutoverRecoverySource(old, next, {
        run: (program, args) =>
          args[0] === "diff" ? "90-System/workbench/cloud/worker.ts\0" : "",
      }),
    /unconfirmed/,
  );
});

test("handoff recovery requires the failed step and released lease", () => {
  const previous = { runId: "98", sourceSha: "b".repeat(40) };
  const metadata = {
    status: "completed",
    conclusion: "failure",
    event: "workflow_dispatch",
    workflowName: "Publish site",
    headSha: previous.sourceSha,
    jobs: [
      {
        name: "large-range-prepare",
        steps: [
          {
            name: "Reconcile rejected container and select closed range candidate",
            conclusion: "failure",
          },
          { name: "Release own lease", conclusion: "success" },
        ],
      },
    ],
  };
  assert.doesNotThrow(() =>
    verifyFailedHandoffRun(previous, { run: () => JSON.stringify(metadata) }),
  );
  metadata.jobs[0].steps[1].conclusion = "failure";
  assert.throws(
    () =>
      verifyFailedHandoffRun(previous, { run: () => JSON.stringify(metadata) }),
    /unconfirmed/,
  );
});
