import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { runRangeClosedHandoff } from "../scripts/range-closed-handoff.mjs";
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
  return { args, prior, query };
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
