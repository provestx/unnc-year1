import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { Miniflare, NoOpLog } from "miniflare";
import { reconcileUnstartedCandidate } from "../scripts/reconcile-unstarted-candidate.mjs";

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER); CREATE TABLE auth_users(id TEXT,username TEXT,role TEXT); CREATE TABLE platform_owner(user_id TEXT,singleton INTEGER); CREATE TABLE material_large_upload_operations(owner_id TEXT,operation_id TEXT); CREATE TABLE material_intake_operations(actor_id TEXT,operation_id TEXT)",
  );
  const accountId = randomUUID(),
    operationId = randomUUID(),
    candidateId = randomUUID(),
    sourceSha = "a".repeat(40),
    activationRunId = "42",
    activationOwner = "release:42",
    owner = "release:43";
  const previous = {
    phase: "cutover-fence-confirmed",
    activationRunId,
    sourceSha,
    activationVersionId: candidateId,
    activationOwner,
  };
  const old = {
    version: 1,
    sourceSha,
    candidateId,
    runId: activationRunId,
    leaseOwner: activationOwner,
    accountId,
    operationId,
    state: "active",
  };
  const registration = JSON.stringify({
    accountId,
    username: "provest",
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  const marker = {
    version: 1,
    sourceSha,
    candidateId,
    runId: activationRunId,
    leaseOwner: activationOwner,
    accountId,
    registration,
  };
  const put = (id, payload) =>
    db.prepare("INSERT INTO task_sync_state VALUES(?,?)").run(id, payload);
  put("site:maintenance", JSON.stringify({ enabled: true }));
  put(`range-candidate:run:${activationRunId}`, JSON.stringify(old));
  put(
    `range-candidate:registration:${activationRunId}`,
    JSON.stringify(marker),
  );
  put("site:release-smoke", registration);
  db.prepare("INSERT INTO study_writer_lease VALUES('study',?,?)").run(
    owner,
    Date.now() + 60000,
  );
  db.prepare("INSERT INTO auth_users VALUES(?,'provest','user')").run(
    accountId,
  );
  db.prepare("INSERT INTO platform_owner VALUES(?,1)").run(accountId);
  return {
    db,
    old,
    previous,
    owner,
    accountId,
    operationId,
    input: {
      previous,
      owner,
      assertLease: async () => {},
      query: async (sql, args = []) => ({
        results: db.prepare(sql).all(...args),
      }),
    },
  };
}

test("retire only an unstarted operation under a new lease and keep exact audit", async (t) => {
  const x = fixture(t),
    result = await reconcileUnstartedCandidate(x.input);
  assert.equal(result.auditKey, "range-candidate:unstarted:42");
  assert.equal(
    x.db
      .prepare(
        "SELECT count(*) AS n FROM task_sync_state WHERE id IN ('range-candidate:run:42','site:release-smoke')",
      )
      .get().n,
    0,
  );
  const audit = JSON.parse(
    x.db
      .prepare("SELECT payload FROM task_sync_state WHERE id=?")
      .get(result.auditKey).payload,
  );
  assert.deepEqual(JSON.parse(audit.run), x.old);
  assert.equal(
    (await reconcileUnstartedCandidate(x.input)).auditKey,
    result.auditKey,
  );
});
test("do not retire when a reservation, intake or receipt exists, or lease is lost", async (t) => {
  for (const kind of ["upload", "intake", "receipt", "lease"]) {
    const x = fixture(t);
    if (kind === "upload")
      x.db
        .prepare("INSERT INTO material_large_upload_operations VALUES(?,?)")
        .run(x.accountId, x.operationId);
    if (kind === "intake")
      x.db
        .prepare("INSERT INTO material_intake_operations VALUES(?,?)")
        .run(x.accountId, x.operationId);
    if (kind === "receipt")
      x.db
        .prepare("INSERT INTO task_sync_state VALUES(?,?)")
        .run("range-candidate:receipt:42", "{}");
    if (kind === "lease")
      x.db.prepare("UPDATE study_writer_lease SET expires_at=0").run();
    await assert.rejects(reconcileUnstartedCandidate(x.input));
    assert.equal(
      x.db
        .prepare(
          "SELECT count(*) AS n FROM task_sync_state WHERE id='range-candidate:run:42'",
        )
        .get().n,
      1,
    );
    assert.equal(
      x.db
        .prepare(
          "SELECT count(*) AS n FROM task_sync_state WHERE id='site:release-smoke'",
        )
        .get().n,
      1,
    );
  }
});
test("a late reservation blocks cleanup and a lost delete response is resolved by readback", async (t) => {
  const raced = fixture(t),
    query = raced.input.query;
  raced.input.query = async (sql, args) => {
    if (sql.startsWith("DELETE FROM task_sync_state"))
      raced.db
        .prepare("INSERT INTO material_large_upload_operations VALUES(?,?)")
        .run(raced.accountId, raced.operationId);
    return query(sql, args);
  };
  await assert.rejects(
    reconcileUnstartedCandidate(raced.input),
    /cleanup unconfirmed/,
  );
  assert.equal(
    raced.db
      .prepare(
        "SELECT count(*) AS n FROM task_sync_state WHERE id='range-candidate:run:42'",
      )
      .get().n,
    1,
  );
  const lost = fixture(t),
    base = lost.input.query;
  lost.input.query = async (sql, args) => {
    const result = await base(sql, args);
    if (sql.startsWith("DELETE FROM task_sync_state"))
      throw Error("lost response");
    return result;
  };
  assert.equal(
    (await reconcileUnstartedCandidate(lost.input)).auditKey,
    "range-candidate:unstarted:42",
  );
});
test("owner or maintenance changes after audit cannot clear registration", async (t) => {
  for (const change of ["owner", "maintenance"]) {
    const x = fixture(t),
      query = x.input.query;
    x.input.query = async (sql, args) => {
      if (sql.startsWith("DELETE FROM task_sync_state")) {
        if (change === "owner") x.db.exec("DELETE FROM platform_owner");
        else
          x.db
            .prepare(
              "UPDATE task_sync_state SET payload=? WHERE id='site:maintenance'",
            )
            .run(JSON.stringify({ enabled: false }));
      }
      return query(sql, args);
    };
    await assert.rejects(
      reconcileUnstartedCandidate(x.input),
      /cleanup unconfirmed/,
    );
    assert.equal(
      x.db
        .prepare(
          "SELECT count(*) AS n FROM task_sync_state WHERE id='range-candidate:run:42'",
        )
        .get().n,
      1,
    );
  }
});
test("D1 executes atomic cleanup and retains the original audit", async (t) => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "unstarted-recovery" },
    d1Persist: false,
    outboundService: () => {
      throw Error("OUTBOUND_DISABLED");
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await db.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER); CREATE TABLE auth_users(id TEXT,username TEXT,role TEXT); CREATE TABLE platform_owner(user_id TEXT,singleton INTEGER); CREATE TABLE material_large_upload_operations(owner_id TEXT,operation_id TEXT); CREATE TABLE material_intake_operations(actor_id TEXT,operation_id TEXT);",
  );
  const accountId = randomUUID(),
    operationId = randomUUID(),
    candidateId = randomUUID(),
    sourceSha = "a".repeat(40),
    activationRunId = "42",
    activationOwner = "release:42",
    owner = "release:43";
  const previous = {
    phase: "cutover-fence-confirmed",
    activationRunId,
    sourceSha,
    activationVersionId: candidateId,
    activationOwner,
  };
  const old = {
    version: 1,
    sourceSha,
    candidateId,
    runId: activationRunId,
    leaseOwner: activationOwner,
    accountId,
    operationId,
    state: "active",
  };
  const registration = JSON.stringify({
    accountId,
    username: "provest",
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  const marker = {
    version: 1,
    sourceSha,
    candidateId,
    runId: activationRunId,
    leaseOwner: activationOwner,
    accountId,
    registration,
  };
  const put = (id, payload) =>
    db.prepare("INSERT INTO task_sync_state VALUES(?,?)").bind(id, payload);
  await db.batch([
    put("site:maintenance", JSON.stringify({ enabled: true })),
    put("range-candidate:run:42", JSON.stringify(old)),
    put("range-candidate:registration:42", JSON.stringify(marker)),
    put("site:release-smoke", registration),
    db
      .prepare("INSERT INTO study_writer_lease VALUES('study',?,?)")
      .bind(owner, Date.now() + 60000),
    db
      .prepare("INSERT INTO auth_users VALUES(?,'provest','user')")
      .bind(accountId),
    db.prepare("INSERT INTO platform_owner VALUES(?,1)").bind(accountId),
  ]);
  const query = async (sql, args = []) => {
    const statement = db.prepare(sql).bind(...args);
    return /^\s*SELECT/i.test(sql)
      ? await statement.all()
      : await statement.run();
  };
  const result = await reconcileUnstartedCandidate({
    previous,
    owner,
    assertLease: async () => {},
    query,
  });
  assert.equal(result.auditKey, "range-candidate:unstarted:42");
  const remaining = await db
    .prepare(
      "SELECT id,payload FROM task_sync_state WHERE id IN ('range-candidate:run:42','site:release-smoke','range-candidate:unstarted:42')",
    )
    .all();
  assert.equal(remaining.results.length, 1);
  assert.deepEqual(
    JSON.parse(JSON.parse(remaining.results[0].payload).run),
    old,
  );
});
