import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { rebindZeroPartUpload } from "../scripts/rebind-zero-part-upload.mjs";
import { resumeZeroPartLive } from "../scripts/resume-zero-part-live.mjs";
function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL);CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER);CREATE TABLE auth_users(id TEXT,username TEXT,role TEXT);CREATE TABLE platform_owner(singleton INTEGER,user_id TEXT);CREATE TABLE material_large_upload_operations(owner_id TEXT,operation_id TEXT,state TEXT,payload TEXT);CREATE TABLE material_intake_operations(actor_id TEXT,operation_id TEXT);CREATE TABLE material_intakes(intake_id TEXT,owner_id TEXT,state TEXT,payload TEXT);CREATE TABLE material_model_calls(intake_id TEXT)",
  );
  const runId = "42",
    oldOwner = "old:42",
    owner = "new:43",
    sourceSha = "a".repeat(40),
    candidateId = randomUUID(),
    accountId = randomUUID(),
    operationId = randomUUID();
  const checkpoint = {
    phase: "activation-live-unverified",
    sourceSha,
    activationVersionId: candidateId,
    activationRunId: runId,
    activationOwner: oldOwner,
  };
  const smoke = JSON.stringify({
    accountId,
    username: "provest",
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  const put = (key, value) =>
    db
      .prepare("INSERT INTO task_sync_state VALUES(?,?)")
      .run(key, typeof value === "string" ? value : JSON.stringify(value));
  put("release:large-container-provision:v1", checkpoint);
  put("site:release-smoke", smoke);
  put(`range-candidate:run:${runId}`, {
    version: 1,
    sourceSha,
    candidateId,
    runId,
    leaseOwner: oldOwner,
    accountId,
    operationId,
    state: "active",
  });
  put(`range-candidate:registration:${runId}`, {
    version: 1,
    sourceSha,
    candidateId,
    runId,
    leaseOwner: oldOwner,
    accountId,
    registration: smoke,
  });
  put(`scan-cutover:release-evidence:v1:${runId}`, {
    version: 1,
    sourceSha,
    candidateId,
    runId,
    leaseOwner: oldOwner,
    backupSha256: "b".repeat(64),
    artifactId: "1",
  });
  db.prepare("INSERT INTO study_writer_lease VALUES('study',?,?)").run(
    owner,
    Date.now() + 60000,
  );
  db.prepare("INSERT INTO auth_users VALUES(?,'provest','user')").run(
    accountId,
  );
  db.prepare("INSERT INTO platform_owner VALUES(1,?)").run(accountId);
  db.prepare(
    "INSERT INTO material_large_upload_operations VALUES(?,?,'uploading',?)",
  ).run(
    accountId,
    operationId,
    JSON.stringify({
      ownerId: accountId,
      operationId,
      state: "uploading",
      filename: "candidate-acceptance.pdf",
      uploadId: "synthetic-upload",
      parts: [],
      pending: null,
      byteLength: 100000000,
    }),
  );
  const query = async (sql, args = []) => ({
    results: db.prepare(sql).all(...args),
  });
  return {
    db,
    checkpoint,
    accountId,
    operationId,
    owner,
    input: {
      checkpoint,
      owner,
      recoveryRunId: "43",
      assertLease: async () => {},
      query,
    },
  };
}
test("new lease atomically rebinds only the existing zero-part operation and preserves audit", async (t) => {
  const f = fixture(t);
  const result = await rebindZeroPartUpload(f.input);
  assert.equal(result.operationId, f.operationId);
  assert.equal(result.leaseOwner, f.owner);
  assert.equal(
    f.db
      .prepare("SELECT count(*) n FROM material_large_upload_operations")
      .get().n,
    1,
  );
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) n FROM task_sync_state WHERE id LIKE 'range-candidate:zero-part-rebind:%'",
      )
      .get().n,
    1,
  );
  assert.equal(
    JSON.parse(
      f.db
        .prepare(
          "SELECT payload FROM task_sync_state WHERE id='release:large-container-provision:v1'",
        )
        .get().payload,
    ).activationOwner,
    f.owner,
  );
});
test("a reviewed replacement rebinds the same operation to its exact new version and source", async (t) => {
  const f = fixture(t),
    replacement = {
      sourceSha: "b".repeat(40),
      candidateVersionId: randomUUID(),
      previousResumeRunId: "41",
    };
  f.checkpoint.zeroPartResumeRunId = "41";
  f.db
    .prepare(
      "UPDATE task_sync_state SET payload=? WHERE id='release:large-container-provision:v1'",
    )
    .run(JSON.stringify(f.checkpoint));
  const result = await rebindZeroPartUpload({ ...f.input, replacement });
  assert.equal(result.operationId, f.operationId);
  assert.equal(result.sourceSha, replacement.sourceSha);
  assert.equal(result.candidateVersionId, replacement.candidateVersionId);
  for (const id of [
    "range-candidate:run:42",
    "range-candidate:registration:42",
    "scan-cutover:release-evidence:v1:42",
  ]) {
    const row = JSON.parse(
      f.db.prepare("SELECT payload FROM task_sync_state WHERE id=?").get(id)
        .payload,
    );
    assert.equal(row.sourceSha, replacement.sourceSha);
    assert.equal(row.candidateId, replacement.candidateVersionId);
  }
  const checkpoint = JSON.parse(
    f.db
      .prepare(
        "SELECT payload FROM task_sync_state WHERE id='release:large-container-provision:v1'",
      )
      .get().payload,
  );
  assert.equal(checkpoint.sourceSha, replacement.sourceSha);
  assert.equal(checkpoint.activationVersionId, replacement.candidateVersionId);
  assert.equal(
    f.db
      .prepare("SELECT count(*) n FROM material_large_upload_operations")
      .get().n,
    1,
  );
});
test("replacement must identify the prior resume and a different version", async (t) => {
  for (const mode of ["wrong resume", "same version", "invalid source"]) {
    const f = fixture(t);
    f.checkpoint.zeroPartResumeRunId = "41";
    f.db
      .prepare(
        "UPDATE task_sync_state SET payload=? WHERE id='release:large-container-provision:v1'",
      )
      .run(JSON.stringify(f.checkpoint));
    const replacement = {
      sourceSha: mode === "invalid source" ? "invalid" : "b".repeat(40),
      candidateVersionId:
        mode === "same version"
          ? f.checkpoint.activationVersionId
          : randomUUID(),
      previousResumeRunId: mode === "wrong resume" ? "40" : "41",
    };
    await assert.rejects(
      rebindZeroPartUpload({ ...f.input, replacement }),
      /authority invalid/,
    );
    assert.equal(
      f.db
        .prepare("SELECT count(*) n FROM material_large_upload_operations")
        .get().n,
      1,
    );
    assert.equal(
      f.db
        .prepare(
          "SELECT count(*) n FROM task_sync_state WHERE id LIKE 'range-candidate:zero-part-rebind:%'",
        )
        .get().n,
      0,
    );
  }
});
test("replacement preflight reads the zero-part state without writing", async (t) => {
  const f = fixture(t);
  f.checkpoint.zeroPartResumeRunId = "41";
  f.db
    .prepare(
      "UPDATE task_sync_state SET payload=? WHERE id='release:large-container-provision:v1'",
    )
    .run(JSON.stringify(f.checkpoint));
  const result = await rebindZeroPartUpload({
    ...f.input,
    checkOnly: true,
    replacement: {
      sourceSha: "b".repeat(40),
      candidateVersionId: randomUUID(),
      previousResumeRunId: "41",
    },
  });
  assert.equal(result.operationId, f.operationId);
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) n FROM task_sync_state WHERE id LIKE 'range-candidate:zero-part-rebind:%'",
      )
      .get().n,
    0,
  );
  f.db
    .prepare(
      "UPDATE material_large_upload_operations SET payload=json_set(payload,'$.pending',json_object('index',1))",
    )
    .run();
  await assert.rejects(
    rebindZeroPartUpload({
      ...f.input,
      checkOnly: true,
      replacement: {
        sourceSha: "b".repeat(40),
        candidateVersionId: randomUUID(),
        previousResumeRunId: "41",
      },
    }),
    /state changed/,
  );
});
test("90 MB acceptance receives a new operation while the old zero-part upload and audit remain intact", async (t) => {
  const f = fixture(t);
  f.checkpoint.zeroPartResumeRunId = "41";
  f.db
    .prepare(
      "UPDATE task_sync_state SET payload=? WHERE id='release:large-container-provision:v1'",
    )
    .run(JSON.stringify(f.checkpoint));
  const next = randomUUID();
  const result = await rebindZeroPartUpload({
    ...f.input,
    replacement: {
      sourceSha: "b".repeat(40),
      candidateVersionId: randomUUID(),
      previousResumeRunId: "41",
      newOperationId: next,
    },
  });
  assert.equal(result.operationId, next);
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) n FROM material_large_upload_operations WHERE operation_id=?",
      )
      .get(f.operationId).n,
    1,
  );
  const saved = JSON.parse(
    f.db
      .prepare(
        "SELECT payload FROM task_sync_state WHERE id='range-candidate:run:42'",
      )
      .get().payload,
  );
  assert.equal(saved.operationId, next);
  const audit = JSON.parse(
    f.db
      .prepare(
        "SELECT payload FROM task_sync_state WHERE id LIKE 'range-candidate:zero-part-rebind:%'",
      )
      .get().payload,
  );
  assert.equal(
    JSON.parse(
      audit.records.find((x) => x.key === "range-candidate:run:42").before,
    ).operationId,
    f.operationId,
  );
});
test("replacement refuses a new operation ID already used by an intake", async (t) => {
  const f = fixture(t),
    next = randomUUID();
  f.checkpoint.zeroPartResumeRunId = "41";
  f.db
    .prepare(
      "UPDATE task_sync_state SET payload=? WHERE id='release:large-container-provision:v1'",
    )
    .run(JSON.stringify(f.checkpoint));
  f.db
    .prepare("INSERT INTO material_intake_operations VALUES(?,?)")
    .run(f.accountId, next);
  await assert.rejects(
    rebindZeroPartUpload({
      ...f.input,
      checkOnly: true,
      replacement: {
        sourceSha: "b".repeat(40),
        candidateVersionId: randomUUID(),
        previousResumeRunId: "41",
        newOperationId: next,
      },
    }),
    /state changed/,
  );
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) n FROM material_large_upload_operations WHERE operation_id=?",
      )
      .get(f.operationId).n,
    1,
  );
});
test("published staged acceptance is rebound without creating or changing the upload", async (t) => {
  const f = fixture(t),
    intakeId = randomUUID(),
    digest = "d".repeat(64);
  f.checkpoint.zeroPartResumeRunId = "41";
  f.db
    .prepare(
      "UPDATE task_sync_state SET payload=? WHERE id='release:large-container-provision:v1'",
    )
    .run(JSON.stringify(f.checkpoint));
  const upload = {
    ownerId: f.accountId,
    operationId: f.operationId,
    state: "published",
    filename: "candidate-acceptance.pdf",
    byteLength: 90_000_000,
    parts: Array.from({ length: 18 }, () => ({})),
    pending: null,
    publishedIntakeId: intakeId,
    originalSha256: digest,
  };
  const intake = {
    status: { state: "staged", receipt: null },
    autoProcess: {
      uploadOperationId: f.operationId,
      state: "queued",
      stage: "parse",
      lease: null,
    },
    original: { serverSha256: digest },
  };
  f.db
    .prepare(
      "UPDATE material_large_upload_operations SET state='published',payload=? WHERE operation_id=?",
    )
    .run(JSON.stringify(upload), f.operationId);
  f.db
    .prepare("INSERT INTO material_intakes VALUES(?,?,'staged',?)")
    .run(intakeId, f.accountId, JSON.stringify(intake));
  const replacement = {
    sourceSha: "b".repeat(40),
    candidateVersionId: randomUUID(),
    previousResumeRunId: "41",
    published: true,
  };
  f.db.prepare("INSERT INTO material_model_calls VALUES(?)").run(intakeId);
  await assert.rejects(
    rebindZeroPartUpload({ ...f.input, replacement, checkOnly: true }),
    /cannot be safely resumed/,
  );
  f.db
    .prepare("DELETE FROM material_model_calls WHERE intake_id=?")
    .run(intakeId);
  const result = await rebindZeroPartUpload({ ...f.input, replacement });
  assert.equal(result.operationId, f.operationId);
  assert.equal(result.intakeId, intakeId);
  assert.equal(
    f.db
      .prepare(
        "SELECT payload FROM material_large_upload_operations WHERE operation_id=?",
      )
      .get(f.operationId).payload,
    JSON.stringify(upload),
  );
  assert.equal(
    f.db
      .prepare("SELECT payload FROM material_intakes WHERE intake_id=?")
      .get(intakeId).payload,
    JSON.stringify(intake),
  );
});
test("an unstarted acceptance retains its operation ID only when no upload or intake exists", async (t) => {
  const f = fixture(t);
  f.checkpoint.zeroPartResumeRunId = "41";
  f.db
    .prepare(
      "UPDATE task_sync_state SET payload=? WHERE id='release:large-container-provision:v1'",
    )
    .run(JSON.stringify(f.checkpoint));
  const replacement = {
    sourceSha: "b".repeat(40),
    candidateVersionId: randomUUID(),
    previousResumeRunId: "41",
    unstarted: true,
  };
  await assert.rejects(
    rebindZeroPartUpload({ ...f.input, replacement, checkOnly: true }),
    /state changed/,
  );
  f.db
    .prepare(
      "DELETE FROM material_large_upload_operations WHERE operation_id=?",
    )
    .run(f.operationId);
  f.db
    .prepare("INSERT INTO material_intake_operations VALUES(?,?)")
    .run(f.accountId, f.operationId);
  await assert.rejects(
    rebindZeroPartUpload({ ...f.input, replacement, checkOnly: true }),
    /state changed/,
  );
  f.db
    .prepare("DELETE FROM material_intake_operations WHERE operation_id=?")
    .run(f.operationId);
  const result = await rebindZeroPartUpload({ ...f.input, replacement });
  assert.equal(result.operationId, f.operationId);
  assert.equal(
    JSON.parse(
      f.db
        .prepare(
          "SELECT payload FROM task_sync_state WHERE id='range-candidate:run:42'",
        )
        .get().payload,
    ).operationId,
    f.operationId,
  );
});
test("existing or pending part, receipt, wrong lease or owner prevents all rebinding", async (t) => {
  for (const mode of [
    "part",
    "pending",
    "receipt",
    "lease",
    "owner",
    "filename",
    "uploadId",
  ]) {
    const f = fixture(t);
    const upload = JSON.parse(
      f.db.prepare("SELECT payload FROM material_large_upload_operations").get()
        .payload,
    );
    if (mode === "part")
      f.db.prepare("UPDATE material_large_upload_operations SET payload=?").run(
        JSON.stringify({
          ...upload,
          parts: [{ partNumber: 1 }],
        }),
      );
    if (mode === "pending")
      f.db.prepare("UPDATE material_large_upload_operations SET payload=?").run(
        JSON.stringify({
          ...upload,
          pending: { partNumber: 1 },
        }),
      );
    if (mode === "filename" || mode === "uploadId")
      f.db.prepare("UPDATE material_large_upload_operations SET payload=?").run(
        JSON.stringify({
          ...upload,
          ...(mode === "filename"
            ? { filename: "real-user.pdf" }
            : { uploadId: null }),
        }),
      );
    if (mode === "receipt")
      f.db
        .prepare("INSERT INTO task_sync_state VALUES(?,?)")
        .run("range-candidate:receipt:42", "{}");
    if (mode === "lease")
      f.db.prepare("UPDATE study_writer_lease SET expires_at=0").run();
    if (mode === "owner") f.db.prepare("DELETE FROM platform_owner").run();
    await assert.rejects(rebindZeroPartUpload(f.input));
    assert.equal(
      JSON.parse(
        f.db
          .prepare(
            "SELECT payload FROM task_sync_state WHERE id='release:large-container-provision:v1'",
          )
          .get().payload,
      ).activationOwner,
      "old:42",
    );
  }
});
test("lost atomic update response is resolved by reading exact records", async (t) => {
  const f = fixture(t);
  let writes = 0;
  const query = async (sql, args) => {
    const result = await f.input.query(sql, args);
    if (sql.startsWith("WITH allowed AS MATERIALIZED")) {
      writes++;
      throw Error("synthetic response lost");
    }
    return result;
  };
  const result = await rebindZeroPartUpload({ ...f.input, query });
  assert.equal(result.operationId, f.operationId);
  assert.equal(writes, 1);
});
test("a part appearing after the audit prevents every rebind", async (t) => {
  const f = fixture(t);
  let changed = false;
  const query = async (sql, args) => {
    const result = await f.input.query(sql, args);
    if (!changed && sql.startsWith("INSERT INTO task_sync_state(id,payload)")) {
      changed = true;
      const upload = JSON.parse(
        f.db
          .prepare("SELECT payload FROM material_large_upload_operations")
          .get().payload,
      );
      f.db
        .prepare("UPDATE material_large_upload_operations SET payload=?")
        .run(JSON.stringify({ ...upload, parts: [{ partNumber: 1 }] }));
    }
    return result;
  };
  await assert.rejects(
    rebindZeroPartUpload({ ...f.input, query }),
    /rebind unconfirmed/,
  );
  assert.equal(
    JSON.parse(
      f.db
        .prepare(
          "SELECT payload FROM task_sync_state WHERE id='release:large-container-provision:v1'",
        )
        .get().payload,
    ).activationOwner,
    "old:42",
  );
});

test("coordinator resumes the same operation and verifies the receipt before completion", async (t) => {
  const f = fixture(t);
  let calls = 0;
  const input = {
    checkpoint: f.checkpoint,
    sourceSha: "c".repeat(40),
    runId: "43",
    leaseOwner: f.owner,
    assertLease: async () => {},
    query: f.input.query,
    verifyEnded: async () => {},
    verifyCompatible: async (old, current) => {
      assert.equal(old, f.checkpoint.sourceSha);
      assert.equal(current, "c".repeat(40));
    },
    makeRoute: () => async () => {},
    accept: async (args) => {
      calls++;
      assert.equal(args.runId, "42");
      assert.equal(
        await args.register({ accountId: f.accountId }),
        f.operationId,
      );
      const key = "range-candidate:run:42";
      const prior = JSON.parse(
        f.db.prepare("SELECT payload FROM task_sync_state WHERE id=?").get(key)
          .payload,
      );
      f.db
        .prepare("UPDATE task_sync_state SET payload=? WHERE id=?")
        .run(JSON.stringify({ ...prior, state: "complete" }), key);
      return {
        sourceSha: f.checkpoint.sourceSha,
        candidateVersionId: f.checkpoint.activationVersionId,
        activeVersionId: f.checkpoint.activationVersionId,
        runId: "42",
        leaseOwner: f.owner,
        actualCandidateVerified: true,
        uploadBytes: 90000000,
        archived: true,
        retrieved: true,
      };
    },
  };
  const result = await resumeZeroPartLive(input);
  assert.equal(result.fullUploadVerified, true);
  assert.equal(calls, 1);
  assert.equal(
    f.db
      .prepare("SELECT count(*) n FROM material_large_upload_operations")
      .get().n,
    1,
  );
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
});

test("failed resumed acceptance stays interlocked and cannot automatically resume twice", async (t) => {
  const f = fixture(t);
  const input = {
    checkpoint: f.checkpoint,
    sourceSha: "c".repeat(40),
    runId: "43",
    leaseOwner: f.owner,
    assertLease: async () => {},
    query: f.input.query,
    verifyEnded: async () => {},
    verifyCompatible: async () => {},
    makeRoute: () => async () => {},
    accept: async () => {
      throw Error("uncertain");
    },
  };
  await assert.rejects(resumeZeroPartLive(input), /uncertain/);
  const checkpoint = JSON.parse(
    f.db
      .prepare(
        "SELECT payload FROM task_sync_state WHERE id='release:large-container-provision:v1'",
      )
      .get().payload,
  );
  assert.equal(checkpoint.phase, "activation-live-unverified");
  await assert.rejects(
    rebindZeroPartUpload({
      checkpoint,
      owner: "new:44",
      recoveryRunId: "44",
      assertLease: async () => {},
      query: f.input.query,
    }),
    /authority invalid/,
  );
});
test("a changed live version or incompatible source stops before rebinding", async (t) => {
  for (const mode of ["source", "version"]) {
    const f = fixture(t);
    const input = {
      checkpoint: f.checkpoint,
      sourceSha: "c".repeat(40),
      runId: "43",
      leaseOwner: f.owner,
      assertLease: async () => {},
      query: f.input.query,
      verifyEnded: async () => {},
      verifyCompatible: async () => {
        if (mode === "source") throw Error("source differs");
      },
      makeRoute: () => async () => {
        if (mode === "version") throw Error("version differs");
      },
      accept: async () => assert.fail("must not upload"),
    };
    await assert.rejects(resumeZeroPartLive(input), /differs/);
    assert.equal(
      f.db
        .prepare(
          "SELECT count(*) n FROM task_sync_state WHERE id LIKE 'range-candidate:zero-part-rebind:%'",
        )
        .get().n,
      0,
    );
  }
});

test("isolated D1 atomically rebinds the original zero-part upload", async (t) => {
  const { Miniflare, NoOpLog } = await import("miniflare");
  const f = fixture(t);
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('isolated')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "resume-zero-part-test" },
    d1Persist: false,
    outboundService: () => {
      throw Error("external calls forbidden");
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  for (const sql of [
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
    "CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER)",
    "CREATE TABLE auth_users(id TEXT,username TEXT,role TEXT)",
    "CREATE TABLE platform_owner(singleton INTEGER,user_id TEXT)",
    "CREATE TABLE material_large_upload_operations(owner_id TEXT,operation_id TEXT,state TEXT,payload TEXT)",
  ])
    await db.prepare(sql).run();
  for (const [table, columns] of [
    ["task_sync_state", 2],
    ["study_writer_lease", 3],
    ["auth_users", 3],
    ["platform_owner", 2],
    ["material_large_upload_operations", 4],
  ]) {
    for (const row of f.db.prepare(`SELECT * FROM ${table}`).all())
      await db
        .prepare(
          `INSERT INTO ${table} VALUES(${Array(columns).fill("?").join(",")})`,
        )
        .bind(...Object.values(row))
        .run();
  }
  const query = async (sql, args = []) =>
    await db
      .prepare(sql)
      .bind(...args)
      .all();
  const result = await rebindZeroPartUpload({ ...f.input, query });
  assert.equal(result.operationId, f.operationId);
  const count = await db
    .prepare("SELECT count(*) n FROM material_large_upload_operations")
    .first();
  assert.equal(count.n, 1);
  const checkpoint = JSON.parse(
    (
      await db
        .prepare(
          "SELECT payload FROM task_sync_state WHERE id='release:large-container-provision:v1'",
        )
        .first()
    ).payload,
  );
  assert.equal(checkpoint.activationOwner, f.owner);
  assert.equal(checkpoint.zeroPartResumeRunId, "43");
});
