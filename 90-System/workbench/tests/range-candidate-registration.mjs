import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  registerCandidateOperation,
  completeCandidateOperation,
  registerExistingOwnerCandidate,
  unregisterExistingOwnerCandidate,
  readCompletedCandidateOperation,
} from "../scripts/range-candidate-registration.mjs";

test("candidate registration creates one new run-bound operation under the exact live lease", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT);CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER);CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT,role TEXT);CREATE TABLE platform_owner(singleton INTEGER,user_id TEXT);CREATE TABLE material_large_upload_operations(owner_id TEXT,operation_id TEXT,payload TEXT);CREATE TABLE material_intakes(owner_id TEXT,intake_id TEXT,state TEXT,payload TEXT)",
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
  db.prepare(
    "UPDATE task_sync_state SET payload=? WHERE id='site:maintenance'",
  ).run(JSON.stringify({ enabled: false }));
  const checkpoint = {
    phase: "activation-live-unverified",
    sourceSha,
    activationVersionId: candidateVersionId,
    activationRunId: runId,
    activationOwner: "different-owner",
  };
  put.run("release:large-container-provision:v1", JSON.stringify(checkpoint));
  await assert.rejects(
    registerCandidateOperation(input),
    /registration unconfirmed/,
  );
  checkpoint.activationOwner = leaseOwner;
  db.prepare(
    "UPDATE task_sync_state SET payload=? WHERE id='release:large-container-provision:v1'",
  ).run(JSON.stringify(checkpoint));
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
  await assert.rejects(
    completeCandidateOperation({ ...input, operationId: id, result }),
    /completion unconfirmed/,
  );
  put.run(
    `range-candidate:original-proof:${runId}`,
    JSON.stringify({
      sourceSha,
      candidateId: candidateVersionId,
      runId,
      leaseOwner,
      accountId,
      operationId: id,
      intakeId,
      materialVersionId,
      originalSha256,
      byteLength: 100000000,
    }),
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
  assert.deepEqual(
    await readCompletedCandidateOperation({ ...input, operationId: id }),
    { intakeId, materialVersionId, originalSha256 },
  );
  assert.equal(
    await readCompletedCandidateOperation({
      ...input,
      operationId: randomUUID(),
    }),
    null,
  );
  db.prepare("UPDATE study_writer_lease SET expires_at=? WHERE id='study'").run(
    Date.now() - 1,
  );
  assert.equal(
    await readCompletedCandidateOperation({ ...input, operationId: id }),
    null,
  );
  db.prepare("UPDATE study_writer_lease SET expires_at=? WHERE id='study'").run(
    Date.now() + 60000,
  );
  db.prepare(
    "UPDATE task_sync_state SET payload=? WHERE id='site:maintenance'",
  ).run(JSON.stringify({ enabled: true }));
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

test("existing provest owner can be registered for a bounded candidate without changing accounts or sessions", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT);CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER);CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT,role TEXT);CREATE TABLE platform_owner(singleton INTEGER,user_id TEXT)",
  );
  const accountId = randomUUID(),
    candidateVersionId = randomUUID(),
    sourceSha = "a".repeat(40),
    runId = "234",
    leaseOwner = "release:234";
  const put = db.prepare("INSERT INTO task_sync_state VALUES(?,?)");
  put.run("site:maintenance", JSON.stringify({ enabled: true }));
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
  db.prepare("INSERT INTO auth_users VALUES(?,'provest','user')").run(
    accountId,
  );
  db.prepare("INSERT INTO platform_owner VALUES(1,?)").run(accountId);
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
  await assert.rejects(
    registerExistingOwnerCandidate({ ...input, accountId: randomUUID() }),
    /registration unconfirmed/,
  );
  db.prepare("DELETE FROM platform_owner WHERE singleton=1").run();
  await assert.rejects(
    registerExistingOwnerCandidate(input),
    /registration unconfirmed/,
  );
  db.prepare("INSERT INTO platform_owner VALUES(1,?)").run(accountId);
  await assert.rejects(
    registerExistingOwnerCandidate({
      ...input,
      candidateVersionId: randomUUID(),
    }),
    /registration unconfirmed/,
  );
  put.run(
    "site:release-smoke",
    JSON.stringify({
      accountId: randomUUID(),
      username: "release_smoke",
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    }),
  );
  const existing = db
    .prepare(
      "SELECT payload FROM task_sync_state WHERE id='site:release-smoke'",
    )
    .get().payload;
  await assert.rejects(
    registerExistingOwnerCandidate(input),
    /preserve existing registration/,
  );
  assert.equal(
    db
      .prepare(
        "SELECT payload FROM task_sync_state WHERE id='site:release-smoke'",
      )
      .get().payload,
    existing,
  );
  db.prepare("DELETE FROM task_sync_state WHERE id='site:release-smoke'").run();
  const result = await registerExistingOwnerCandidate(input);
  assert.equal(result.accountId, accountId);
  assert.ok(Date.parse(result.expiresAt) > Date.now());
  assert.equal(
    db.prepare("SELECT username FROM auth_users WHERE id=?").get(accountId)
      .username,
    "provest",
  );
  await assert.rejects(
    registerExistingOwnerCandidate({ ...input, now: Date.now() + 1000 }),
    /preserve existing registration/,
  );
  assert.equal(
    JSON.parse(
      db
        .prepare(
          "SELECT payload FROM task_sync_state WHERE id='site:release-smoke'",
        )
        .get().payload,
    ).accountId,
    accountId,
  );
  await assert.rejects(
    unregisterExistingOwnerCandidate({
      accountId,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      leaseOwner,
      assertLease: async () => {},
      query,
    }),
    /removal unconfirmed/,
  );
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM task_sync_state WHERE id='site:release-smoke'",
      )
      .get().n,
    1,
  );
  await unregisterExistingOwnerCandidate({
    accountId,
    expiresAt: result.expiresAt,
    leaseOwner,
    assertLease: async () => {},
    query,
  });
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM task_sync_state WHERE id='site:release-smoke'",
      )
      .get().n,
    0,
  );
});
