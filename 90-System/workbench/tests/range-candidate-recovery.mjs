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
    "complete",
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

test("recovery removes only the exact run-attributed temporary registration", async (t) => {
  const f = fixture(t);
  f.addEvidence();
  const p = f.previous,
    registration = JSON.stringify({
      accountId: p.accountId,
      username: "provest",
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    });
  f.db
    .prepare("INSERT INTO task_sync_state VALUES(?,?)")
    .run("site:release-smoke", registration);
  f.put(`range-candidate:registration:${p.runId}`, {
    version: 1,
    sourceSha: p.sourceSha,
    candidateId: p.candidateId,
    runId: p.runId,
    leaseOwner: p.leaseOwner,
    accountId: p.accountId,
    registration,
  });
  await recoverPriorCandidate(f.input);
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) n FROM task_sync_state WHERE id='site:release-smoke'",
      )
      .get().n,
    0,
  );
  assert.equal(
    f.db
      .prepare("SELECT count(*) n FROM task_sync_state WHERE id=?")
      .get(`range-candidate:registration:${p.runId}`).n,
    1,
  );
  assert.equal((await recoverPriorCandidate(f.input)).previousRunId, p.runId);
});
test("recovery preserves a registration without attributable provenance", async (t) => {
  const f = fixture(t);
  f.addEvidence();
  const registration = JSON.stringify({
    accountId: f.previous.accountId,
    username: "provest",
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  f.db
    .prepare("INSERT INTO task_sync_state VALUES(?,?)")
    .run("site:release-smoke", registration);
  await assert.rejects(recoverPriorCandidate(f.input), /ownership unconfirmed/);
  assert.equal(
    f.db
      .prepare(
        "SELECT payload FROM task_sync_state WHERE id='site:release-smoke'",
      )
      .get().payload,
    registration,
  );
});

test("orphan owner registration is removed only when no old operation exists", async (t) => {
  const f = fixture(t),
    p = f.previous;
  f.db
    .prepare("DELETE FROM task_sync_state WHERE id=?")
    .run(`range-candidate:run:${p.runId}`);
  const registration = JSON.stringify({
    accountId: p.accountId,
    username: "provest",
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  f.db
    .prepare("INSERT INTO task_sync_state VALUES(?,?)")
    .run("site:release-smoke", registration);
  f.put(`range-candidate:registration:${p.runId}`, {
    version: 1,
    sourceSha: p.sourceSha,
    candidateId: p.candidateId,
    runId: p.runId,
    leaseOwner: p.leaseOwner,
    accountId: p.accountId,
    registration,
  });
  assert.equal(await recoverPriorCandidate(f.input), null);
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) n FROM task_sync_state WHERE id='site:release-smoke'",
      )
      .get().n,
    0,
  );
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) n FROM task_sync_state WHERE id='range-candidate:registration-recovery:43'",
      )
      .get().n,
    1,
  );
});

test("late discovered operation prevents orphan cleanup and retry", async (t) => {
  const f = fixture(t),
    p = f.previous;
  f.db
    .prepare("DELETE FROM task_sync_state WHERE id=?")
    .run(`range-candidate:run:${p.runId}`);
  const registration = JSON.stringify({
    accountId: p.accountId,
    username: "provest",
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  f.db
    .prepare("INSERT INTO task_sync_state VALUES(?,?)")
    .run("site:release-smoke", registration);
  f.put(`range-candidate:registration:${p.runId}`, {
    version: 1,
    sourceSha: p.sourceSha,
    candidateId: p.candidateId,
    runId: p.runId,
    leaseOwner: p.leaseOwner,
    accountId: p.accountId,
    registration,
  });
  const query = f.input.query;
  f.input.query = async (sql, args) => {
    if (sql.startsWith("INSERT INTO task_sync_state"))
      f.put(`range-candidate:run:${p.runId}`, p);
    return query(sql, args);
  };
  await assert.rejects(recoverPriorCandidate(f.input), /audit unconfirmed/);
  assert.equal(
    f.db
      .prepare(
        "SELECT payload FROM task_sync_state WHERE id='site:release-smoke'",
      )
      .get().payload,
    registration,
  );
});

test("lost terminal and cleanup responses are resolved by readback without a repeated write", async (t) => {
  const f = fixture(t),
    p = f.previous;
  f.addEvidence();
  const registration = JSON.stringify({
    accountId: p.accountId,
    username: "provest",
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  f.db
    .prepare("INSERT INTO task_sync_state VALUES(?,?)")
    .run("site:release-smoke", registration);
  f.put(`range-candidate:registration:${p.runId}`, {
    version: 1,
    sourceSha: p.sourceSha,
    candidateId: p.candidateId,
    runId: p.runId,
    leaseOwner: p.leaseOwner,
    accountId: p.accountId,
    registration,
  });
  const query = f.input.query;
  let updates = 0,
    deletes = 0;
  f.input.query = async (sql, args) => {
    const result = await query(sql, args);
    if (sql.startsWith("UPDATE task_sync_state")) {
      updates++;
      throw Error("lost");
    }
    if (sql.startsWith("DELETE FROM task_sync_state")) {
      deletes++;
      throw Error("lost");
    }
    return result;
  };
  assert.equal((await recoverPriorCandidate(f.input)).previousRunId, p.runId);
  assert.equal(updates, 1);
  assert.equal(deletes, 1);
});
