import test from "node:test";
import assert from "node:assert/strict";
import { runLargeMigration } from "../scripts/large-upload-0024-workflow.mjs";
import { DatabaseSync } from "node:sqlite";
import { closedWorkerSource } from "../scripts/large-closed-source.mjs";
import { personalReleaseTargets as target } from "../scripts/personal-release-targets.mjs";
import {
  assertNoUnfinishedLargeRelease,
  largeReleaseCheckpointKey,
} from "../scripts/large-release-interlock.mjs";

const sha = "a".repeat(40);
function fixture() {
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: sha,
    EXPECTED_RELEASE_SHA: sha,
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_RUN_ID: "123",
    UNNC_LEASE_OWNER: "synthetic-lease",
    RELEASE_BACKUP_ARTIFACT_ID: "456",
  };
  const version = {
    annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
    resources: {
      bindings: [
        ["PDF", "Pdf"],
        ["OFFICE", "Office"],
        ["IMAGE", "Image"],
      ].map(([name, cls]) => ({
        name: `LARGE_${name}_CONTAINER`,
        type: "durable_object_namespace",
        class_name: `Large${cls}Container`,
        namespace_id: name,
      })),
    },
  };
  const calls = [];
  const sql = new DatabaseSync(":memory:");
  sql.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL); INSERT INTO study_writer_lease VALUES('study','synthetic-lease',9999999999999)",
  );
  sql.prepare("INSERT INTO task_sync_state VALUES(?,?)").run(
    largeReleaseCheckpointKey,
    JSON.stringify({
      phase: "container-health-verified",
      sourceSha: sha,
      candidateVersionId: "synthetic",
    }),
  );
  const query = async (statement, params = []) => {
    const s = sql.prepare(statement);
    return {
      results: /^SELECT/.test(statement)
        ? s.all(...params)
        : (s.run(...params), []),
    };
  };
  const args = {
    env,
    active: async () => ({ id: "synthetic", version }),
    assertInterlock: async () => {
      calls.push("interlock");
    },
    lock: async () => {
      calls.push("lease");
    },
    database: async () => ({}),
    verifySource: async () => {},
    query,
    verifyBackup: async () => "d".repeat(64),
    migrate: async (_db, options) => {
      calls.push("migrate");
      assert.deepEqual(options, {
        sourceRevision: sha,
        leaseOwner: "synthetic-lease",
        requireNew: true,
      });
      return {
        state: "applied-readback-confirmed",
        migration: "0024",
        sourceRevision: sha,
      };
    },
  };
  return { env, version, calls, args, query };
}
test("migration uses closed matching source, lease and new-only mode", async () => {
  const x = fixture();
  assert.deepEqual(await runLargeMigration(x.args), {
    state: "applied-readback-confirmed",
    migration: "0024",
    sourceRevision: sha,
  });
  assert.deepEqual(x.calls, [
    "lease",
    "interlock",
    "lease",
    "lease",
    "migrate",
    "lease",
  ]);
  await assertNoUnfinishedLargeRelease({ query: x.query });
});
test("migration retains the recovered Worker's older verified source identity", async () => {
  const x = fixture(),
    old = "b".repeat(40);
  const previous = {
    phase: "container-create-starting",
    requestSha256: "d".repeat(64),
    sourceSha: old,
    candidateVersionId: "synthetic",
    kind: "pdf",
    name: "unnc-study-large-pdf",
  };
  const record = {
    phase: "container-health-verified",
    sourceSha: old,
    candidateVersionId: "synthetic",
    rejectedContainerRecovery: {
      status: 400,
      originalRequestHashRecorded: true,
      requestEvidenceMethod: "recorded-hash",
      reconstructedRequestSha256: "d".repeat(64),
      recoverySourceSha: sha,
      recoveryRunId: "122",
      priorCheckpoint: previous,
    },
  };
  await x.query("UPDATE task_sync_state SET payload=? WHERE id=?", [
    JSON.stringify(record),
    largeReleaseCheckpointKey,
  ]);
  x.version.annotations["workers/message"] = `UNNC Study 1.1 ${old}`;
  x.args.closedSource = (checkpoint, current) =>
    closedWorkerSource(checkpoint, current, { run: () => "" });
  assert.equal((await runLargeMigration(x.args)).sourceRevision, sha);
  const row = await x.query("SELECT payload FROM task_sync_state WHERE id=?", [
    largeReleaseCheckpointKey,
  ]);
  assert.equal(JSON.parse(row.results[0].payload).sourceSha, old);
});
test("uncertain migration keeps intent and blocks ordinary publishing", async () => {
  const x = fixture();
  x.args.migrate = async () => {
    throw Error("synthetic response loss");
  };
  await assert.rejects(runLargeMigration(x.args), /response loss/);
  await assert.rejects(assertNoUnfinishedLargeRelease({ query: x.query }));
  const row = await x.query("SELECT payload FROM task_sync_state WHERE id=?", [
    largeReleaseCheckpointKey,
  ]);
  assert.equal(
    JSON.parse(row.results[0].payload).phase,
    "migration-0024-starting",
  );
  await assert.rejects(runLargeMigration(x.args), /checkpoint required/);
});
test("migration requires a same-run verified backup and rechecks it before execution", async () => {
  const missing = fixture();
  missing.args.verifyBackup = async () => {
    throw Error("backup unavailable");
  };
  await assert.rejects(runLargeMigration(missing.args), /backup unavailable/);
  assert.equal(missing.calls.includes("migrate"), false);
  const changed = fixture();
  let checks = 0;
  changed.args.verifyBackup = async () =>
    (++checks === 1 ? "d" : "e").repeat(64);
  await assert.rejects(runLargeMigration(changed.args), /backup changed/);
  assert.equal(changed.calls.includes("migrate"), false);
  const row = await changed.query(
    "SELECT payload FROM task_sync_state WHERE id=?",
    [largeReleaseCheckpointKey],
  );
  assert.equal(
    JSON.parse(row.results[0].payload).phase,
    "migration-0024-starting",
  );
});
test("rejects unsafe input, changing version and failed guards before migration", async () => {
  for (const mutate of [
    (x) => {
      x.env.GITHUB_RUN_ATTEMPT = "2";
    },
    (x) => {
      x.env.EXPECTED_RELEASE_SHA = "b".repeat(40);
    },
    (x) => {
      x.version.resources.bindings.push({
        name: "LARGE_UPLOADS_ENABLED",
        type: "plain_text",
        text: "true",
      });
    },
    (x) => {
      x.args.assertInterlock = async () => {
        throw Error("unfinished");
      };
    },
    (x) => {
      let n = 0;
      x.args.active = async () => ({ id: String(++n), version: x.version });
    },
  ]) {
    const x = fixture();
    mutate(x);
    await assert.rejects(runLargeMigration(x.args));
    assert.equal(x.calls.includes("migrate"), false);
  }
});

test("range migration preserves rejected container history and records verified 0024", async () => {
  const x = fixture();
  const id = "11111111-1111-4111-8111-111111111111";
  x.env.RANGE_MIGRATION_ENABLED = "true";
  x.version.resources.bindings = [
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
    { name: "MATERIAL_CLEAN", type: "r2_bucket", bucket_name: target.clean },
    { name: "ASSETS", type: "assets" },
    { name: "RANGE_BROWSER", type: "browser" },
    { name: "LARGE_RANGE_UPLOADS_ENABLED", type: "plain_text", text: "false" },
  ];
  x.args.active = async () => ({ id, version: x.version });
  const priorCheckpoint = {
    phase: "container-create-rejected",
    httpStatus: 400,
    sourceSha: "b".repeat(40),
    runId: "122",
  };
  await x.query("UPDATE task_sync_state SET payload=? WHERE id=?", [
    JSON.stringify({
      phase: "range-ready",
      sourceSha: sha,
      candidateVersionId: id,
      rangeHandoff: { priorCheckpoint },
    }),
    largeReleaseCheckpointKey,
  ]);
  await x.query("INSERT INTO task_sync_state VALUES(?,?)", [
    "site:maintenance",
    JSON.stringify({ enabled: true }),
  ]);
  await runLargeMigration(x.args);
  const row = await x.query("SELECT payload FROM task_sync_state WHERE id=?", [
    largeReleaseCheckpointKey,
  ]);
  const record = JSON.parse(row.results[0].payload);
  assert.equal(record.phase, "range-ready");
  assert.equal(record.migration0024Verified, true);
  assert.deepEqual(record.rangeHandoff.priorCheckpoint, priorCheckpoint);
  assert.equal(x.calls.includes("interlock"), false);
});

test("range migration rejects unrelated checkpoints before writes", async () => {
  const x = fixture();
  x.env.RANGE_MIGRATION_ENABLED = "true";
  await assert.rejects(runLargeMigration(x.args));
  assert.equal(x.calls.includes("migrate"), false);
});
