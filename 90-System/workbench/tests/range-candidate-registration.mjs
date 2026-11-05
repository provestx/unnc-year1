import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  registerCandidateOperation,
  completeCandidateOperation,
} from "../scripts/range-candidate-registration.mjs";

test("candidate registration creates one new run-bound operation under the exact live lease", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT);CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER);CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT,role TEXT);CREATE TABLE material_large_upload_operations(owner_id TEXT,operation_id TEXT,payload TEXT);CREATE TABLE material_intakes(owner_id TEXT,intake_id TEXT,state TEXT,payload TEXT)",
  );
  const accountId = randomUUID(),
    candidateVersionId = randomUUID(),
    sourceSha = "a".repeat(40),
    runId = "123",
    leaseOwner = "release:123";
  const put = db.prepare("INSERT INTO task_sync_state(id,payload) VALUES(?,?)");
  put.run("site:maintenance", JSON.stringify({ enabled: true }));
  put.run(
    "site:release-smoke",
    JSON.stringify({
      username: "release_smoke",
      accountId,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    }),
  );
  put.run(
    `scan-cutover:release-evidence:v1:${runId}`,
    JSON.stringify({
      sourceSha,
      candidateId: candidateVersionId,
      runId,
      leaseOwner,
    }),
  );
  db.prepare("INSERT INTO study_writer_lease VALUES('study',?,?)").run(
    leaseOwner,
    Date.now() + 60000,
  );
  db.prepare("INSERT INTO auth_users VALUES(?,'release_smoke','user')").run(
    accountId,
  );
  const query = async (sql, args) => ({
    results: db.prepare(sql).all(...args),
  });
  const input = {
    sourceSha,
    candidateVersionId,
    runId,
    leaseOwner,
    accountId,
    assertLease: async () => {},
    query,
  };
  const id = await registerCandidateOperation(input);
  assert.equal(
    JSON.parse(
      db
        .prepare("SELECT payload FROM task_sync_state WHERE id=?")
        .get(`range-candidate:run:${runId}`).payload,
    ).operationId,
    id,
  );
  await assert.rejects(
    registerCandidateOperation(input),
    /reconcile existing run/,
  );
  const otherRun = "124";
  put.run(
    `scan-cutover:release-evidence:v1:${otherRun}`,
    JSON.stringify({
      sourceSha,
      candidateId: candidateVersionId,
      runId: otherRun,
      leaseOwner,
    }),
  );
  await assert.rejects(
    registerCandidateOperation({ ...input, runId: otherRun }),
    /registration unconfirmed/,
  );
  const intakeId = randomUUID(),
    materialVersionId = randomUUID(),
    originalSha256 = "b".repeat(64);
  const result = {
    intakeId,
    materialVersionId,
    originalSha256,
    uploadBytes: 100_000_000,
    archived: true,
    retrieved: true,
  };
  db.prepare("INSERT INTO material_large_upload_operations VALUES(?,?,?)").run(
    accountId,
    id,
    JSON.stringify({ publishedIntakeId: intakeId }),
  );
  db.prepare("INSERT INTO material_intakes VALUES(?,?,?,?)").run(
    accountId,
    intakeId,
    "committed",
    JSON.stringify({
      autoProcess: { uploadOperationId: id },
      status: {
        receipt: {
          materialVersionId,
          serverSha256: originalSha256,
          byteLength: 100_000_000,
        },
      },
    }),
  );
  await assert.rejects(
    completeCandidateOperation({
      ...input,
      operationId: id,
      result: { ...result, originalSha256: "c".repeat(64) },
    }),
    /completion unconfirmed/,
  );
  let updates = 0;
  const lostCompletionResponse = async (sql, args) => {
    const value = await query(sql, args);
    if (sql.startsWith("UPDATE task_sync_state SET payload=")) {
      updates++;
      throw Error("synthetic response lost");
    }
    return value;
  };
  await completeCandidateOperation({
    ...input,
    query: lostCompletionResponse,
    operationId: id,
    result,
  });
  assert.equal(updates, 1);
  assert.equal(
    JSON.parse(
      db
        .prepare("SELECT payload FROM task_sync_state WHERE id=?")
        .get(`range-candidate:run:${runId}`).payload,
    ).state,
    "complete",
  );
  const nextId = await registerCandidateOperation({
    ...input,
    runId: otherRun,
  });
  assert.notEqual(nextId, id);
  db.prepare("DELETE FROM task_sync_state WHERE id=?").run(
    `range-candidate:run:${otherRun}`,
  );
  db.prepare("DELETE FROM task_sync_state WHERE id=?").run(
    `range-candidate:run:${runId}`,
  );
  db.prepare("UPDATE study_writer_lease SET expires_at=? WHERE id='study'").run(
    Date.now() - 1,
  );
  await assert.rejects(
    registerCandidateOperation(input),
    /registration unconfirmed/,
  );
  assert.equal(
    db
      .prepare("SELECT count(*) n FROM task_sync_state WHERE id=?")
      .get(`range-candidate:run:${runId}`).n,
    0,
  );
});
