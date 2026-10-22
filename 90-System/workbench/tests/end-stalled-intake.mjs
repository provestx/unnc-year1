import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Miniflare } from "miniflare";
import {
  endStalledIntake,
  RESOLUTION_REVISION,
} from "../scripts/end-stalled-intake.mjs";

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT,role TEXT);
    CREATE TABLE account_lifecycle(user_id TEXT,state TEXT);
    CREATE TABLE material_intakes(intake_id TEXT PRIMARY KEY,owner_id TEXT,revision TEXT,attempt INTEGER,state TEXT,retention_until TEXT,payload TEXT);
    CREATE TABLE material_model_calls(payload TEXT);
    CREATE TABLE ai_daily_usage(payload TEXT);
    CREATE TABLE material_intake_operations(actor_id TEXT,route TEXT,operation_id TEXT,request_hash TEXT,state TEXT,receipt TEXT,intake_id TEXT, PRIMARY KEY(actor_id,route,operation_id));
    INSERT INTO auth_users VALUES('user-one','provest','user'),('user-two','someone-else','user');
    INSERT INTO material_model_calls VALUES('unchanged unknown call');
    INSERT INTO ai_daily_usage VALUES('unchanged reserved fee');
    INSERT INTO material_intake_operations VALUES('user-one','/intake/upload','upload-op','hash','complete','{"state":"staged"}','upload-one');
    INSERT INTO material_intake_operations VALUES('user-one','/intake/draft','draft-op','hash','pending','{"state":"awaiting_confirmation"}','upload-one');
    INSERT INTO material_intake_operations VALUES('user-one','/materials/regenerate-questions','regenerate-op','hash','pending','{"state":"awaiting_confirmation"}','upload-one');
    INSERT INTO material_intake_operations VALUES('user-two','/intake/draft','draft-op','hash','pending','{"state":"awaiting_confirmation"}','foreign-upload');`);
  const source = {
    ownerId: "user-one",
    filename: "check-1.png",
    uploadedAt: "2026-10-16T19:23:49.188Z",
    touchedAt: "2026-10-16T19:23:55.588Z",
    original: {
      privateStorageKey: "synthetic-original",
      serverSha256: "a".repeat(64),
    },
    workDeadline: null,
    draft: null,
    status: {
      intakeId: "upload-one",
      revision: "old-revision",
      attempt: 1,
      state: "awaiting_confirmation",
      retentionUntil: "2026-10-29T06:45:51.969Z",
      draft: null,
      failure: { code: "UNAVAILABLE", retryable: false },
      modelJob: {
        operationId: "unchanged-model-operation",
        state: "unknown",
        revision: "old-revision",
        attempt: 1,
      },
      receipt: { originalId: "unchanged-original-id" },
    },
  };
  function save(record) {
    db.prepare(
      "INSERT OR REPLACE INTO material_intakes VALUES(?,?,?,?,?,?,?)",
    ).run(
      record.status.intakeId,
      record.ownerId,
      record.status.revision,
      record.status.attempt,
      record.status.state,
      record.status.retentionUntil,
      JSON.stringify(record),
    );
  }
  save(source);
  save({
    ...structuredClone(source),
    ownerId: "user-two",
    status: { ...structuredClone(source.status), intakeId: "foreign-upload" },
  });
  const query = async (sql, params = []) => ({
    success: true,
    results: db.prepare(sql).all(...params),
  });
  const batch = async (statements) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const results = [];
      for (const { sql, params } of statements)
        results.push(await query(sql, params));
      db.exec("COMMIT");
      return results;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  const read = () =>
    JSON.parse(
      db
        .prepare(
          "SELECT payload FROM material_intakes WHERE intake_id='upload-one'",
        )
        .get().payload,
    );
  const snapshot = () =>
    [
      "material_intakes",
      "material_model_calls",
      "ai_daily_usage",
      "material_intake_operations",
    ].map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  return {
    db,
    source,
    save,
    query,
    batch,
    read,
    snapshot,
    now: "2026-10-22T07:00:00.000Z",
  };
}

test("dry run reads the fixed target without writing", async (t) => {
  const f = fixture(t),
    before = f.snapshot();
  assert.equal((await endStalledIntake(f)).status, "ready");
  assert.deepEqual(f.snapshot(), before);
});

test("native D1 batch commits the cancellation and all receipts together", async (t) => {
  const f = fixture(t);
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('fixture'); } }",
    d1Databases: ["DB"],
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  for (const { name, sql } of f.db
    .prepare("SELECT name,sql FROM sqlite_master WHERE type='table'")
    .all()) {
    await db.prepare(sql).run();
    for (const row of f.db.prepare(`SELECT * FROM ${name}`).all()) {
      const values = Object.values(row);
      await db
        .prepare(
          `INSERT INTO ${name} VALUES(${values.map(() => "?").join(",")})`,
        )
        .bind(...values)
        .run();
    }
  }
  const prepare = ({ sql, params }) => db.prepare(sql).bind(...params);
  const result = await endStalledIntake({
    now: f.now,
    apply: true,
    query: (sql, params) => prepare({ sql, params }).all(),
    batch: (statements) => db.batch(statements.map(prepare)),
  });
  assert.equal(result.status, "ended");
  const operations = (
    await db
      .prepare(
        "SELECT state,receipt FROM material_intake_operations WHERE actor_id='user-one' AND route<>'/intake/upload'",
      )
      .all()
  ).results;
  assert.equal(operations.length, 3);
  assert.ok(
    operations.every(
      (op) =>
        op.state === "complete" &&
        JSON.parse(op.receipt).revision === RESOLUTION_REVISION,
    ),
  );
});

test("one atomic cancellation preserves all source references, historical operations, fees and other accounts", async (t) => {
  const f = fixture(t),
    before = f.snapshot();
  const result = await endStalledIntake({ ...f, apply: true });
  assert.equal(result.status, "ended");
  const expected = structuredClone(f.source);
  expected.status.state = "cancelled";
  expected.status.revision = expected.status.modelJob.revision =
    RESOLUTION_REVISION;
  expected.status.attempt++;
  expected.status.failure = null;
  expected.touchedAt = f.now;
  assert.deepEqual(f.read(), expected);
  const after = f.snapshot();
  assert.deepEqual(after[0][1], before[0][1]);
  assert.deepEqual(after.slice(1, 3), before.slice(1, 3));
  assert.deepEqual(after[3][0], before[3][0]);
  assert.deepEqual(after[3][3], before[3][3]);
  for (const operation of after[3].filter(
    (op) => op.actor_id === "user-one" && op.route !== "/intake/upload",
  )) {
    assert.equal(operation.state, "complete");
    assert.equal(JSON.parse(operation.receipt).revision, RESOLUTION_REVISION);
    assert.equal(JSON.parse(operation.receipt).state, "cancelled");
  }
  assert.equal(after[3].length, before[3].length + 1);
  assert.equal(
    (await endStalledIntake({ ...f, apply: true })).status,
    "already-ended",
  );
  assert.deepEqual(f.snapshot(), after);
});

test("lost update response is reconciled without issuing another update", async (t) => {
  const f = fixture(t);
  let writes = 0;
  const batch = async (statements) => {
    await f.batch(statements);
    writes++;
    throw new Error("lost response");
  };
  assert.equal(
    (await endStalledIntake({ ...f, batch, apply: true })).status,
    "ended",
  );
  assert.equal(writes, 1);
});

test("stale running projection can be ended while a live or malformed deadline cannot", async (t) => {
  const f = fixture(t);
  for (const deadline of ["2026-10-23T00:00:00.000Z", "not-a-date"]) {
    const record = structuredClone(f.source);
    record.status.modelJob.state = "running";
    record.workDeadline = deadline;
    f.save(record);
    const before = f.snapshot();
    await assert.rejects(
      endStalledIntake({ ...f, apply: true }),
      /TARGET_NO_LONGER_STALLED/,
    );
    assert.deepEqual(f.snapshot(), before);
  }
  const stale = structuredClone(f.source);
  stale.status.modelJob.state = "running";
  stale.workDeadline = "2026-10-16T19:30:00.000Z";
  f.save(stale);
  assert.equal((await endStalledIntake({ ...f, apply: true })).status, "ended");
  assert.equal(f.read().status.modelJob.state, "unknown");
});

test("saved work, archived results, automated uploads and non-uncertain results are refused", async (t) => {
  const f = fixture(t);
  for (const alter of [
    (r) => {
      r.draft = { value: "saved" };
    },
    (r) => {
      r.status.draft = { value: "saved" };
    },
    (r) => {
      r.status.receipt.materialVersionId = "archived";
    },
    (r) => {
      r.autoProcess = { version: 1 };
    },
    (r) => {
      r.status.modelJob.state = "complete";
    },
    (r) => {
      r.status.state = "committed";
    },
  ]) {
    const record = structuredClone(f.source);
    alter(record);
    f.save(record);
    const before = f.snapshot();
    await assert.rejects(
      endStalledIntake({ ...f, apply: true }),
      /TARGET_NO_LONGER_STALLED/,
    );
    assert.deepEqual(f.snapshot(), before);
  }
});

test("a concurrent completed draft prevents cancellation", async (t) => {
  const f = fixture(t);
  const updated = structuredClone(f.source);
  updated.status.revision = "completed-revision";
  updated.status.modelJob.state = "complete";
  updated.status.draft = updated.draft = { value: "late saved draft" };
  let raced = false;
  const batch = async (statements) => {
    if (!raced) {
      raced = true;
      f.save(updated);
    }
    return f.batch(statements);
  };
  await assert.rejects(
    endStalledIntake({ ...f, batch, apply: true }),
    /CANCELLATION_NOT_CONFIRMED/,
  );
  assert.deepEqual(f.read(), updated);
});

test("account suspension during inspection prevents the winning write", async (t) => {
  const f = fixture(t),
    before = f.snapshot();
  const batch = async (statements) => {
    f.db
      .prepare("INSERT INTO account_lifecycle VALUES('user-one','suspended')")
      .run();
    return f.batch(statements);
  };
  await assert.rejects(
    endStalledIntake({ ...f, batch, apply: true }),
    /TARGET_ACCOUNT_NOT_UNIQUE_ACTIVE/,
  );
  assert.deepEqual(f.snapshot(), before);
});

test("receipt insert failure rolls back cancellation and pending receipt changes", async (t) => {
  const f = fixture(t),
    before = f.snapshot();
  const batch = async (statements) =>
    f.batch([
      ...statements,
      { sql: "SELECT json_extract('','$.fail_after_receipts')", params: [] },
    ]);
  await assert.rejects(
    endStalledIntake({ ...f, batch, apply: true }),
    /CANCELLATION_NOT_CONFIRMED/,
  );
  assert.deepEqual(f.snapshot(), before);
});

test("changed file time, multiple matches and inactive accounts cannot be acted on", async (t) => {
  const f = fixture(t);
  const another = structuredClone(f.source);
  another.uploadedAt = "2026-10-17T19:23:49.188Z";
  f.save(another);
  await assert.rejects(
    endStalledIntake({ ...f, apply: true }),
    /TARGET_UPLOAD_NOT_UNIQUE/,
  );
  f.save(f.source);
  another.uploadedAt = f.source.uploadedAt;
  another.status.intakeId = "duplicate";
  f.save(another);
  await assert.rejects(
    endStalledIntake({ ...f, apply: true }),
    /TARGET_UPLOAD_NOT_UNIQUE/,
  );
  f.db
    .prepare("DELETE FROM material_intakes WHERE intake_id='duplicate'")
    .run();
  f.db
    .prepare("INSERT INTO account_lifecycle VALUES('user-one','suspended')")
    .run();
  await assert.rejects(
    endStalledIntake({ ...f, apply: true }),
    /TARGET_ACCOUNT_NOT_UNIQUE_ACTIVE/,
  );
});
