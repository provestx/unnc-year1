import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  reconcileLiveAcceptance,
  verifyEndedLiveRun,
} from "../scripts/reconcile-live-acceptance.mjs";
function fixture(t, proof = true) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER); CREATE TABLE material_large_upload_operations(owner_id TEXT,operation_id TEXT,payload TEXT); CREATE TABLE material_intakes(owner_id TEXT,intake_id TEXT,state TEXT,payload TEXT); CREATE TABLE auth_users(id TEXT,username TEXT,role TEXT); CREATE TABLE platform_owner(singleton INTEGER,user_id TEXT)",
  );
  const sourceSha = "a".repeat(40),
    candidateVersionId = randomUUID(),
    accountId = randomUUID(),
    operationId = randomUUID(),
    intakeId = randomUUID(),
    materialVersionId = randomUUID(),
    originalSha256 = "b".repeat(64),
    runId = "44",
    leaseOwner = "release:44",
    oldRun = "43",
    oldLease = "release:43";
  const checkpoint = {
    phase: "activation-live-unverified",
    sourceSha,
    activationVersionId: candidateVersionId,
    activationRunId: oldRun,
    activationOwner: oldLease,
  };
  const put = (id, value) =>
    db
      .prepare("INSERT INTO task_sync_state VALUES(?,?)")
      .run(id, JSON.stringify(value));
  put("release:large-container-provision:v1", checkpoint);
  put("site:maintenance", { enabled: false });
  put(`scan-cutover:release-evidence:v1:${oldRun}`, {
    version: 1,
    sourceSha,
    candidateId: candidateVersionId,
    runId: oldRun,
    leaseOwner: oldLease,
    backupSha256: "c".repeat(64),
    artifactId: "1",
  });
  const binding = {
    sourceSha,
    candidateId: candidateVersionId,
    runId: oldRun,
    leaseOwner: oldLease,
    accountId,
    operationId,
  };
  put(`range-candidate:run:${oldRun}`, {
    version: 1,
    ...binding,
    state: "active",
  });
  if (proof) {
    put(`range-candidate:receipt:${oldRun}`, {
      ...binding,
      intakeId,
      materialVersionId,
      originalSha256,
      uploadBytes: 100_000_000,
      archived: true,
      retrieved: true,
    });
    put(`range-candidate:original-proof:${oldRun}`, {
      ...binding,
      intakeId,
      materialVersionId,
      originalSha256,
      byteLength: 100_000_000,
    });
  }
  db.prepare("INSERT INTO study_writer_lease VALUES('study',?,?)").run(
    leaseOwner,
    Date.now() + 60000,
  );
  db.prepare("INSERT INTO auth_users VALUES(?,'provest','user')").run(
    accountId,
  );
  db.prepare("INSERT INTO platform_owner VALUES(1,?)").run(accountId);
  db.prepare("INSERT INTO material_large_upload_operations VALUES(?,?,?)").run(
    accountId,
    operationId,
    JSON.stringify({ publishedIntakeId: intakeId }),
  );
  db.prepare("INSERT INTO material_intakes VALUES(?,?,'committed',?)").run(
    accountId,
    intakeId,
    JSON.stringify({
      autoProcess: { uploadOperationId: operationId },
      status: {
        receipt: {
          materialVersionId,
          serverSha256: originalSha256,
          byteLength: 100_000_000,
        },
      },
    }),
  );
  const query = async (sql, args = []) => ({
    results: db.prepare(sql).all(...args),
  });
  return {
    db,
    checkpoint,
    input: {
      checkpoint,
      sourceSha,
      runId,
      leaseOwner,
      assertLease: async () => {},
      query,
      verifyEnded: async () => {},
      makeRoute: () => async () => {},
    },
  };
}
test("new lease reconciles a real stored receipt with maintenance open, without another upload", async (t) => {
  const f = fixture(t);
  const result = await reconcileLiveAcceptance(f.input);
  assert.equal(result.fullUploadVerified, true);
  assert.equal(
    JSON.parse(
      f.db
        .prepare(
          "SELECT payload FROM task_sync_state WHERE id='release:large-container-provision:v1'",
        )
        .get().payload,
    ).phase,
    "activation-verified",
  );
  assert.equal(
    f.db
      .prepare("SELECT count(*) n FROM material_large_upload_operations")
      .get().n,
    1,
  );
});
test("unknown result leaves checkpoint and operation interlocked", async (t) => {
  const f = fixture(t, false);
  await assert.rejects(reconcileLiveAcceptance(f.input), /no complete receipt/);
  assert.equal(
    JSON.parse(
      f.db
        .prepare(
          "SELECT payload FROM task_sync_state WHERE id='release:large-container-provision:v1'",
        )
        .get().payload,
    ).phase,
    "activation-live-unverified",
  );
  assert.equal(
    JSON.parse(
      f.db
        .prepare(
          "SELECT payload FROM task_sync_state WHERE id='range-candidate:run:43'",
        )
        .get().payload,
    ).state,
    "active",
  );
});
test("wrong active version or expired lease cannot reconcile", async (t) => {
  const f = fixture(t);
  await assert.rejects(
    reconcileLiveAcceptance({
      ...f.input,
      makeRoute: () => async () => {
        throw Error("version changed");
      },
    }),
    /version changed/,
  );
  f.db.prepare("UPDATE study_writer_lease SET expires_at=0").run();
  await assert.rejects(
    reconcileLiveAcceptance(f.input),
    /Recovery evidence unconfirmed/,
  );
});

test("previous run must be terminal and match the source and publish workflow", () => {
  const checkpoint = { activationRunId: "43", sourceSha: "a".repeat(40) };
  const record = {
    status: "completed",
    conclusion: "timed_out",
    headSha: checkpoint.sourceSha,
    event: "workflow_dispatch",
    workflowName: "Publish site",
  };
  verifyEndedLiveRun(checkpoint, () => JSON.stringify(record));
  for (const change of [
    { status: "in_progress" },
    { conclusion: "success" },
    { headSha: "b".repeat(40) },
    { event: "push" },
  ])
    assert.throws(
      () =>
        verifyEndedLiveRun(checkpoint, () =>
          JSON.stringify({ ...record, ...change }),
        ),
      /outcome unconfirmed/,
    );
});
