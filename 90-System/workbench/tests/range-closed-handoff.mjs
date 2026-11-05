import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  runRangeClosedHandoff,
  verifyFailedMigrationRun,
  verifyMigrationRecoverySource,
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
