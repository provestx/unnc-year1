import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { registerCandidateOperation } from "../scripts/range-candidate-registration.mjs";

test("candidate registration creates one new run-bound operation under the exact live lease", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT);CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER);CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT,role TEXT);CREATE TABLE material_large_upload_operations(owner_id TEXT,operation_id TEXT)",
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
