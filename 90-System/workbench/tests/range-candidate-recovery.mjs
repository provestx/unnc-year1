import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { recoverPriorCandidate } from "../scripts/range-candidate-recovery.mjs";
function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT);CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER);CREATE TABLE material_large_upload_operations(owner_id TEXT,operation_id TEXT,payload TEXT);CREATE TABLE material_intakes(owner_id TEXT,intake_id TEXT,state TEXT,payload TEXT)",
  );
  const sourceSha = "a".repeat(40),
    candidateVersionId = randomUUID(),
    accountId = randomUUID(),
    operationId = randomUUID(),
    intakeId = randomUUID(),
    materialVersionId = randomUUID(),
    originalSha256 = "b".repeat(64),
    runId = "43",
    leaseOwner = "release:43",
    previousRunId = "42",
    previousLease = "release:42";
  const put = (key, value) =>
    db
      .prepare("INSERT INTO task_sync_state VALUES(?,?)")
      .run(key, JSON.stringify(value));
  const previous = {
    version: 1,
    sourceSha,
    candidateId: candidateVersionId,
    runId: previousRunId,
    leaseOwner: previousLease,
    accountId,
    operationId,
    state: "active",
  };
  const result = {
    intakeId,
    materialVersionId,
    originalSha256,
    uploadBytes: 100000000,
    archived: true,
    retrieved: true,
  };
  put("site:maintenance", { enabled: true });
  put(`scan-cutover:release-evidence:v1:${runId}`, {
    sourceSha,
    candidateId: candidateVersionId,
    runId,
    leaseOwner,
  });
  put(`range-candidate:run:${previousRunId}`, previous);
  db.prepare("INSERT INTO study_writer_lease VALUES('study',?,?)").run(
    leaseOwner,
    Date.now() + 60000,
  );
  db.prepare("INSERT INTO material_large_upload_operations VALUES(?,?,?)").run(
    accountId,
    operationId,
    JSON.stringify({ publishedIntakeId: intakeId }),
  );
  db.prepare("INSERT INTO material_intakes VALUES(?,?,?,?)").run(
    accountId,
    intakeId,
    "committed",
    JSON.stringify({
      autoProcess: { uploadOperationId: operationId },
      status: {
        receipt: {
          materialVersionId,
          serverSha256: originalSha256,
          byteLength: 100000000,
        },
      },
    }),
  );
  const bind = {
    sourceSha,
    candidateId: candidateVersionId,
    runId: previousRunId,
    leaseOwner: previousLease,
    accountId,
    operationId,
  };
  const addEvidence = () => {
    put(`range-candidate:receipt:${previousRunId}`, { ...bind, ...result });
    put(`range-candidate:original-proof:${previousRunId}`, {
      ...bind,
      intakeId,
      materialVersionId,
      originalSha256,
      byteLength: 100000000,
    });
  };
  return {
    db,
    put,
    addEvidence,
    input: {
      sourceSha,
      candidateVersionId,
      accountId,
      runId,
      leaseOwner,
      assertLease: async () => {},
      query: async (sql, args) => ({ results: db.prepare(sql).all(...args) }),
    },
    previous,
    result,
  };
}
test("new lease reuses complete prior result without another upload", async (t) => {
  const f = fixture(t);
  f.addEvidence();
  const got = await recoverPriorCandidate(f.input);
  assert.equal(got.previousRunId, "42");
  assert.equal(got.originalSha256, f.result.originalSha256);
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) n FROM task_sync_state WHERE id='range-candidate:recovery:43'",
      )
      .get().n,
    1,
  );
  assert.equal(
    JSON.parse(
      f.db
        .prepare(
          "SELECT payload FROM task_sync_state WHERE id='range-candidate:run:42'",
        )
        .get().payload,
    ).state,
    "active",
  );
});
test("unknown prior outcome blocks recovery without changing records", async (t) => {
  const f = fixture(t);
  await assert.rejects(recoverPriorCandidate(f.input), /no complete receipt/);
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) n FROM task_sync_state WHERE id='range-candidate:recovery:43'",
      )
      .get().n,
    0,
  );
});
test("changed archived result and lost lease cannot be recovered", async (t) => {
  const f = fixture(t);
  f.addEvidence();
  f.db.prepare("UPDATE material_intakes SET state='failed'").run();
  await assert.rejects(recoverPriorCandidate(f.input), /recovery unconfirmed/);
  f.db.prepare("UPDATE material_intakes SET state='committed'").run();
  f.db
    .prepare("UPDATE study_writer_lease SET expires_at=?")
    .run(Date.now() - 1);
  await assert.rejects(recoverPriorCandidate(f.input), /recovery unconfirmed/);
});
