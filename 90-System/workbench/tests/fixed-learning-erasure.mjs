// Isolated synthetic records only; production identifiers bind the scope but
// no original answers, reports, credentials or remote database are imported.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { sqliteD1 } from "./stage2-intake-storage-helper.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-fixed-erasure-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
fs.writeFileSync(
  path.join(temp, "harness.ts"),
  [
    "cloud/learning/fixed-erasure.ts",
    "cloud/learning/repository.ts",
    "cloud/learning/service.ts",
    "cloud/access/native-learning-body-reader.ts",
    "cloud/stage2-router.ts",
  ]
    .map((file) => `export * from ${JSON.stringify(path.join(app, file))};`)
    .join("\n"),
);
await build({
  entryPoints: [path.join(temp, "harness.ts")],
  outdir: temp,
  bundle: true,
  format: "esm",
  platform: "node",
});
const {
  fixedErasureSetup,
  runFixedErasure,
  verifyFixedErasureSetup,
  D1LearningRepository,
  PrivateLearningService,
  createNativeLearningBodyReader,
  stage2Request,
} = await import(pathToFileURL(path.join(temp, "harness.js")));
const manifest = JSON.parse(
  fs.readFileSync(
    path.join(app, "cloud/learning/fixed-erasure-manifest.json"),
    "utf8",
  ),
);
const secret = "SYNTHETIC_LEARNING_CONTENT_TO_ERASE";
const sourceSha = "e".repeat(40),
  now = "2026-10-24T10:00:00.000Z";
const schema = fs.readFileSync(
  path.join(app, "cloud/migrations/0009-private-learning.sql"),
  "utf8",
);
function fixture(t, { command = true } = {}) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "PRAGMA foreign_keys=ON; CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT UNIQUE);",
  );
  db.exec(fs.readFileSync(path.join(app, "cloud/schema.sql"), "utf8"));
  db.exec(schema);
  db.exec(
    "CREATE TABLE ai_daily_usage(attempt_id TEXT PRIMARY KEY, payload TEXT NOT NULL);",
  );
  const inserts = [];
  const insert = (sql, ...params) => {
    inserts.push({ sql, params });
    return db.prepare(sql).run(...params);
  };
  insert("INSERT INTO auth_users VALUES(?,?)", manifest.ownerId, "provestx");
  const other = crypto.randomUUID();
  insert("INSERT INTO auth_users VALUES(?,?)", other, "provest");
  const operations = [];
  function addSession(s, owner = manifest.ownerId) {
    const date = "2026-10-24T00:00:00.000Z";
    const payload = {
      ownerId: owner,
      sessionId: s.sessionId,
      revision: s.revision,
      state: s.archived ? "archived" : "active",
      createdAt: date,
      updatedAt: date,
      archivedAt: s.archived ? date : null,
      retentionUntil: s.archived ? "2026-11-24T00:00:00.000Z" : null,
      job: null,
      source: {
        selection: {
          materialVersionId: crypto.randomUUID(),
          setId: crypto.randomUUID(),
          setRevision: "synthetic-v1",
          questionIds: ["q1"],
        },
        fingerprint: "b".repeat(64),
        questions: [
          {
            questionId: "q1",
            prompt: "SYNTHETIC_ONLY",
            sources: [{ unit: "page", page: 1, excerptHash: "c".repeat(64) }],
          },
        ],
      },
      answers: Array.from({ length: s.answers }, (_, i) => ({
        answerId: crypto.randomUUID(),
        questionId: "q1",
        text: secret,
        ...(i < s.reports ? { grade: { report: { text: secret } } } : {}),
      })),
      ...(s.category === "drill"
        ? {
            mode: "drill",
            guided: { basis: { sessionId: manifest.sessions[0].sessionId } },
          }
        : {}),
      ...(s.jobState !== "none" ? { job: { state: s.jobState } } : {}),
    };
    insert(
      "INSERT INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)",
      owner,
      s.sessionId,
      s.revision,
      payload.state,
      date,
      date,
      JSON.stringify(payload),
    );
    for (let n = 0; n < s.operationSnapshots; n++) {
      const operationId = crypto.randomUUID(),
        revision = n === 0 ? s.revision : crypto.randomUUID(),
        requestHash = "a".repeat(64);
      const receipt = {
        status: "saved",
        operationId,
        requestHash,
        sessionId: s.sessionId,
        revision,
      };
      insert(
        "INSERT INTO private_learning_operations VALUES(?,?,?,?,?,?,?,?)",
        owner,
        "save",
        operationId,
        requestHash,
        s.sessionId,
        revision,
        JSON.stringify(receipt),
        JSON.stringify({ version: 1, session: { ...payload, revision } }),
      );
      operations.push({ owner, operationId, sessionId: s.sessionId });
    }
    for (let n = 0; n < s.masteryProjections; n++) {
      const key = crypto.randomUUID(),
        revision = crypto.randomUUID();
      insert(
        "INSERT INTO private_learning_mastery VALUES(?,?,?,?,?)",
        owner,
        key,
        revision,
        s.sessionId,
        JSON.stringify({
          ownerId: owner,
          key,
          revision,
          sessionId: s.sessionId,
          text: secret,
        }),
      );
    }
    for (let n = 0; n < s.modelCalls; n++) {
      const attemptId = crypto.randomUUID(),
        state = n < s.unknownModelCalls ? "unknown" : "complete";
      insert(
        "INSERT INTO private_learning_model_calls VALUES(?,?,?,?,?)",
        attemptId,
        owner,
        s.sessionId,
        state,
        JSON.stringify({
          version: 1,
          start: {
            attemptId,
            ownerId: owner,
            resource: { kind: "learning_session", id: s.sessionId },
          },
          billing: "unknown",
          reservedCostMicros: 10000,
        }),
      );
      insert(
        "INSERT INTO ai_daily_usage VALUES(?,?)",
        attemptId,
        JSON.stringify({ state, billing: "unknown", reserved: 10000 }),
      );
    }
    return payload;
  }
  for (const s of manifest.sessions) addSession(s);
  const unrelated = {
    sessionId: crypto.randomUUID(),
    revision: crypto.randomUUID(),
    answers: 0,
    reports: 0,
    operationSnapshots: 1,
    masteryProjections: 0,
    modelCalls: 0,
    unknownModelCalls: 0,
    category: "recall",
    jobState: "none",
  };
  addSession(unrelated, other);
  if (command) {
    for (const sql of fixedErasureSetup) db.exec(sql);
    const commandAt = Date.now();
    insert(
      "INSERT INTO private_learning_fixed_erasure VALUES(?,?,?,?,?,?,?,?)",
      manifest.manifestSha256,
      manifest.ownerId,
      sourceSha,
      "approved",
      new Date(commandAt).toISOString(),
      commandAt + 120000,
      null,
      null,
    );
  }
  const d1 = sqliteD1(db);
  const rows = (table, where = "", params = []) =>
    db.prepare(`SELECT * FROM ${table} ${where} ORDER BY rowid`).all(...params);
  const protectedData = () =>
    JSON.stringify({
      calls: rows("private_learning_model_calls"),
      fees: rows("ai_daily_usage"),
      other: rows("private_learning_sessions", "WHERE owner_id=?", [other]),
      otherOps: rows("private_learning_operations", "WHERE owner_id=?", [
        other,
      ]),
      tasks: rows("workbench_snapshot"),
    });
  return {
    db,
    d1,
    inserts,
    rows,
    protectedData,
    operations,
    other,
    unrelated,
    addSession,
  };
}

test("fixed native batch erases 34 answers/9 reports/102 evidence bodies and 19 projections; preserves all 13 calls, fees and unrelated records", async (t) => {
  const f = fixture(t),
    before = f.protectedData();
  assert.equal(await verifyFixedErasureSetup(f.d1), true);
  const result = await runFixedErasure(f.d1, sourceSha, () => now);
  assert.equal(result.status, "erased");
  assert.equal(f.protectedData(), before);
  const sessions = f.rows("private_learning_sessions", "WHERE owner_id=?", [
    manifest.ownerId,
  ]);
  assert.equal(sessions.length, 17);
  for (const row of sessions) {
    const payload = JSON.parse(row.payload);
    assert.equal(payload.erased, true);
    assert.equal(row.state, "archived");
    assert.ok(!row.payload.includes(secret));
    assert.notEqual(
      row.revision,
      manifest.sessions.find((s) => s.sessionId === row.session_id).revision,
    );
    assert.deepEqual(
      Object.keys(payload).sort(),
      [
        "ownerId",
        "sessionId",
        "revision",
        "state",
        "createdAt",
        "updatedAt",
        "erased",
      ].sort(),
    );
  }
  const ops = f.rows("private_learning_operations", "WHERE owner_id=?", [
    manifest.ownerId,
  ]);
  assert.equal(ops.length, 102);
  assert.ok(
    ops.every(
      (o) =>
        !o.evidence.includes(secret) &&
        JSON.parse(o.evidence).session.erased === true,
    ),
  );
  assert.equal(
    f.rows("private_learning_mastery", "WHERE owner_id=?", [manifest.ownerId])
      .length,
    0,
  );
  assert.deepEqual(f.db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(await verifyFixedErasureSetup(f.d1), true);
  const changes = f.db.prepare("SELECT total_changes() n").get().n;
  assert.equal(
    (await runFixedErasure(f.d1, sourceSha, () => now)).status,
    "already-erased",
  );
  assert.equal(f.db.prepare("SELECT total_changes() n").get().n, changes);
  assert.throws(
    () => f.db.exec("UPDATE private_learning_operations SET evidence=evidence"),
    /immutable/,
  );
  assert.throws(
    () => f.db.exec("DELETE FROM private_learning_operations"),
    /immutable/,
  );
  assert.throws(
    () =>
      f.db
        .prepare(
          "UPDATE private_learning_sessions SET payload=payload WHERE owner_id=?",
        )
        .run(manifest.ownerId),
    /erased/,
  );
  const row = sessions[0];
  assert.throws(
    () =>
      f.db
        .prepare(
          "INSERT OR REPLACE INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)",
        )
        .run(
          ...[
            "owner_id",
            "session_id",
            "revision",
            "state",
            "created_at",
            "updated_at",
            "payload",
          ].map((k) => row[k]),
        ),
    /erased/,
  );
  assert.throws(
    () =>
      f.db.exec(
        "UPDATE private_learning_fixed_erasure SET state='approved',completed_at=NULL,receipt=NULL",
      ),
    /immutable/,
  );
  const repo = new D1LearningRepository(f.d1);
  assert.equal(await repo.session(manifest.ownerId, row.session_id), null);
  assert.equal((await repo.history(manifest.ownerId, 100)).length, 0);
  assert.equal((await repo.historySummaries(manifest.ownerId, 100)).length, 0);
  assert.equal((await repo.history(f.other, 100)).length, 1);
  const op = f.operations.find((o) => o.owner === manifest.ownerId);
  await assert.rejects(
    repo.operation(manifest.ownerId, "save", op.operationId),
    (e) => e.code === "NOT_FOUND",
  );
});

test("actual scheduled Worker refuses erased execution when runtime is absent, disabled or isolated", async () => {
  const stubs = {
    "cloudflare:workers":
      "export class DurableObject {} export class WorkerEntrypoint {} export const env={}",
    "virtual:workbench-range-pdf-assets":
      'export function builtRangePdfAssets(){throw Error("not installed")}',
    "vinext/server/fetch-handler":
      'export default ()=>new Response("synthetic")',
    "virtual:workbench-version": `export default "synthetic";export const appCommit=${JSON.stringify(sourceSha)}`,
    "./handler":
      'export const cloudRequest=()=>new Response("synthetic"),sessionRole=()=>null',
    "./routine-fire": "export class RoutineFire {}",
    "./accounts":
      'export const isolatedAccountMode=env=>env.ACCOUNT_PREVIEW==="isolated-local",configureNativeAccountPolicy=()=>{throw Error("unexpected fetch-only policy")}',
    "./access/account-lifecycle":
      'export const bindAccountLifecycle=()=>{throw Error("unexpected fetch-only lifecycle")}',
    "./stage2-runtime":
      "export const consumeStage2ParseBatch=()=>{},reconcileScheduledStage2=()=>{},stage2Runtime=()=>null",
    "./production-assembly":
      'export const ensureConfiguredProductionRuntime=async env=>{if(env.RUNTIME==="throw")throw Error("synthetic");return env.RUNTIME==="ready"?{}:undefined}',
    "./access/site-maintenance":
      "export const bindSiteMaintenance=()=>{},withSiteMaintenanceRequest=(_,fn)=>fn(),siteMaintenanceResponse=()=>new Response(),readSiteMaintenance=async()=>({enabled:false})",
    "./learning/fixed-erasure":
      "export const runFixedErasure=async db=>{db.calls++}",
  };
  const outfile = path.join(temp, "worker-gates.mjs");
  await build({
    entryPoints: [path.join(app, "cloud/worker.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    plugins: [
      {
        name: "synthetic-gates",
        setup(api) {
          api.onResolve({ filter: /.*/ }, (args) =>
            Object.hasOwn(stubs, args.path)
              ? { path: args.path, namespace: "synthetic" }
              : undefined,
          );
          api.onLoad({ filter: /.*/, namespace: "synthetic" }, (args) => ({
            contents: stubs[args.path],
            loader: "js",
          }));
        },
      },
    ],
  });
  const worker = (await import(pathToFileURL(outfile))).default;
  const normal = {
    RUNTIME: "ready",
    ACCOUNTS_ENABLED: "true",
    STAGE2_ACCESS_ENABLED: "true",
  };
  for (const [patch, expected] of [
    [{}, 1],
    [{ RUNTIME: "missing" }, 0],
    [{ RUNTIME: "throw" }, 0],
    [{ LARGE_RANGE_UPLOADS_ENABLED: "true" }, 0],
    [{ ACCOUNT_PREVIEW: "isolated-local" }, 0],
    [{ ACCOUNTS_ENABLED: "false" }, 0],
    [{ STAGE2_ACCESS_ENABLED: "false" }, 0],
  ]) {
    const env = { ...normal, ...patch, DB: { calls: 0 } };
    await worker.scheduled({ cron: "* * * * *" }, env);
    assert.equal(env.DB.calls, expected);
  }
  const env = { ...normal, DB: { calls: 0 } };
  await worker.scheduled({ cron: "0 * * * *" }, env);
  assert.equal(env.DB.calls, 0);
});

test("no command means no mutation; source/revision/ledger/incoming-reference/maintenance/lease/expiry drift is fail-closed", async (t) => {
  const absent = fixture(t, { command: false });
  const before = absent.protectedData();
  assert.equal(
    (await runFixedErasure(absent.d1, sourceSha)).status,
    "not-requested",
  );
  assert.equal(absent.protectedData(), before);
  for (const kind of [
    "source",
    "revision",
    "ledger",
    "incoming",
    "maintenance",
    "lease",
    "expired",
  ]) {
    const f = fixture(t);
    if (kind === "maintenance")
      f.db
        .prepare("INSERT INTO task_sync_state VALUES('site:maintenance',?)")
        .run(JSON.stringify({ enabled: true }));
    if (kind === "lease")
      f.db
        .prepare(
          "INSERT INTO study_writer_lease VALUES('study','publish-other',?)",
        )
        .run(Date.now() + 120000);
    if (kind === "expired") {
      f.db.exec("DROP TRIGGER private_learning_fixed_erasure_complete_only");
      f.db
        .prepare("UPDATE private_learning_fixed_erasure SET deadline_ms=?")
        .run(Date.now() - 1);
      f.db.exec(fixedErasureSetup[3]);
    }
    if (kind === "revision")
      f.db
        .prepare(
          "UPDATE private_learning_sessions SET revision=?,payload=json_set(payload,'$.revision',?) WHERE session_id=?",
        )
        .run("9".repeat(36), "9".repeat(36), manifest.sessions[0].sessionId);
    if (kind === "ledger")
      f.db
        .prepare(
          "UPDATE private_learning_model_calls SET state='pending' WHERE attempt_id=(SELECT attempt_id FROM private_learning_model_calls LIMIT 1)",
        )
        .run();
    if (kind === "incoming") {
      const s = {
        sessionId: crypto.randomUUID(),
        revision: crypto.randomUUID(),
        answers: 0,
        reports: 0,
        operationSnapshots: 0,
        masteryProjections: 0,
        modelCalls: 0,
        unknownModelCalls: 0,
        category: "drill",
        jobState: "none",
      };
      f.addSession(s);
    }
    const data = JSON.stringify(f.rows("private_learning_sessions")),
      fees = f.protectedData();
    await assert.rejects(
      runFixedErasure(
        f.d1,
        kind === "source" ? "f".repeat(40) : sourceSha,
        () => now,
      ),
    );
    assert.equal(JSON.stringify(f.rows("private_learning_sessions")), data);
    assert.equal(f.protectedData(), fees);
    assert.equal(await verifyFixedErasureSetup(f.d1), true);
    assert.equal(f.rows("private_learning_fixed_erasure")[0].state, "approved");
  }
});

test("HTTP restore/old-answer retries stay 404; erased native ID cannot fall back to legacy body; normal audit target stays exactly five fields", async (t) => {
  const f = fixture(t),
    repo = new D1LearningRepository(f.d1);
  const native = createNativeLearningBodyReader(f.d1);
  const oldDescription = await native.describe(
    "practice_body",
    manifest.sessions[0].sessionId,
    null,
  );
  const normal = await native.describe(
    "practice_body",
    f.unrelated.sessionId,
    null,
  );
  assert.equal(Object.keys(normal).length, 5);
  assert.equal((await native.read(normal)).status, 200);
  await runFixedErasure(f.d1, sourceSha, () => now);
  let describes = 0,
    reads = 0;
  const collision = createNativeLearningBodyReader(f.d1, {
    async describe() {
      describes++;
      return { ...oldDescription };
    },
    async read() {
      reads++;
      return new Response(secret);
    },
  });
  assert.equal(
    await collision.describe(
      "practice_body",
      manifest.sessions[0].sessionId,
      null,
    ),
    null,
  );
  assert.equal(describes, 0);
  assert.equal(reads, 0);
  await assert.rejects(
    native.read(oldDescription),
    (e) => e.code === "REVISION_CONFLICT",
  );
  const principal = {
    kind: "account",
    accountId: manifest.ownerId,
    dataOwner: manifest.ownerId,
    username: "provestx",
    role: "user",
    grantRevision: "synthetic",
    capabilities: [
      "own:learning:read",
      "own:learning:write",
      "own:learning:grade",
    ],
  };
  const identity = {
    async resolve() {
      return principal;
    },
    async authorize() {},
    async revalidate() {
      return principal;
    },
  };
  const service = new PrivateLearningService({
    identity,
    repository: repo,
    materials: {},
    commitGuard: {
      checks() {
        assert.fail("no write guard should be reached");
      },
    },
    now: () => new Date(now),
    model: {
      remaining() {
        assert.fail("no model should be reached");
      },
    },
  });
  const adapters = {
    identity,
    mutationGuard: async () => {},
    learning: service,
  };
  const before = f.protectedData(),
    changes = f.db.prepare("SELECT total_changes() n").get().n;
  const old = f.operations.find((o) => o.owner === manifest.ownerId);
  for (const path of ["restore", "answer"]) {
    const input = {
      contractVersion: "unnc-stage2-v1",
      operationId: path === "answer" ? old.operationId : crypto.randomUUID(),
      sessionId: manifest.sessions[0].sessionId,
      expectedRevision: manifest.sessions[0].revision,
      ...(path === "answer"
        ? { questionId: "q1", answer: "synthetic late retry" }
        : {}),
    };
    const response = await stage2Request(
      new Request("http://127.0.0.1/api/local/v2/learning/" + path, {
        method: "POST",
        headers: {
          Origin: "http://127.0.0.1",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(input),
      }),
      adapters,
    );
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error.code, "NOT_FOUND");
  }
  assert.equal(f.protectedData(), before);
  assert.equal(f.db.prepare("SELECT total_changes() n").get().n, changes);
});

test("mid-batch failure rolls back content and DDL; lost response resolves the durable receipt without another write", async (t) => {
  const failed = fixture(t),
    body = JSON.stringify(failed.rows("private_learning_sessions")),
    ops = JSON.stringify(failed.rows("private_learning_operations"));
  const broken = {
    prepare: failed.d1.prepare.bind(failed.d1),
    batch: (statements) => {
      const copy = [...statements];
      copy.splice(25, 0, failed.d1.prepare("SELECT json('synthetic-failure')"));
      return failed.d1.batch(copy);
    },
  };
  await assert.rejects(runFixedErasure(broken, sourceSha, () => now));
  assert.equal(JSON.stringify(failed.rows("private_learning_sessions")), body);
  assert.equal(JSON.stringify(failed.rows("private_learning_operations")), ops);
  assert.equal(await verifyFixedErasureSetup(failed.d1), true);
  const lost = fixture(t);
  let batches = 0;
  const uncertain = {
    prepare: lost.d1.prepare.bind(lost.d1),
    async batch(s) {
      batches++;
      await lost.d1.batch(s);
      throw new Error("synthetic lost response");
    },
  };
  assert.equal(
    (await runFixedErasure(uncertain, sourceSha, () => now)).status,
    "erased",
  );
  assert.equal(
    (await runFixedErasure(uncertain, sourceSha, () => now)).status,
    "already-erased",
  );
  assert.equal(batches, 1);
});

test("two concurrent fixed callers can commit the irreversible body mutation only once", async (t) => {
  const f = fixture(t),
    before = f.db.prepare("SELECT total_changes() n").get().n,
    fees = f.protectedData();
  const results = await Promise.all([
    runFixedErasure(f.d1, sourceSha, () => now),
    runFixedErasure(f.d1, sourceSha, () => now),
  ]);
  assert.ok(
    results.every((r) => ["erased", "already-erased"].includes(r.status)),
  );
  assert.equal(f.db.prepare("SELECT total_changes() n").get().n - before, 139);
  assert.equal(f.protectedData(), fees);
});

test("actual isolated Miniflare native D1 batch rolls back trigger DDL and content together, then erases with FK and restored guards intact", async (t) => {
  const f = fixture(t);
  const { Miniflare } = require("miniflare");
  const mf = new Miniflare({
    modules: true,
    script: 'export default {fetch(){return new Response("ok")}}',
    d1Databases: ["DB"],
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  const legacy = fs
    .readFileSync(path.join(app, "cloud/schema.sql"), "utf8")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  const ddl = [
    "CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT UNIQUE)",
    ...legacy,
    ...stage3SchemaPlan("0009-private-learning.sql", schema).statements,
    "CREATE TABLE ai_daily_usage(attempt_id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
    ...fixedErasureSetup,
  ];
  for (const sql of ddl) await db.prepare(sql).run();
  for (let i = 0; i < f.inserts.length; i += 20)
    await db.batch(
      f.inserts
        .slice(i, i + 20)
        .map((s) => db.prepare(s.sql).bind(...s.params)),
    );
  const broken = {
    prepare: db.prepare.bind(db),
    batch: (statements) => {
      const copy = [...statements];
      copy.splice(25, 0, db.prepare("SELECT json('synthetic-failure')"));
      return db.batch(copy);
    },
  };
  await assert.rejects(runFixedErasure(broken, sourceSha, () => now));
  assert.equal(await verifyFixedErasureSetup(db), true);
  assert.equal(
    (
      await db
        .prepare(
          "SELECT COUNT(*) n FROM private_learning_sessions WHERE owner_id=? AND json_extract(payload,'$.erased')=1",
        )
        .bind(manifest.ownerId)
        .first()
    ).n,
    0,
  );
  assert.equal(
    (await runFixedErasure(db, sourceSha, () => now)).status,
    "erased",
  );
  assert.equal(await verifyFixedErasureSetup(db), true);
  assert.equal(
    (
      await db
        .prepare("SELECT COUNT(*) n FROM private_learning_model_calls")
        .first()
    ).n,
    13,
  );
  assert.equal(
    (await db.prepare("SELECT COUNT(*) n FROM ai_daily_usage").first()).n,
    13,
  );
  assert.equal(
    (await db.prepare("PRAGMA foreign_key_check").all()).results.length,
    0,
  );
  await assert.rejects(
    db
      .prepare("UPDATE private_learning_operations SET evidence=evidence")
      .run(),
    /immutable/,
  );
  await assert.rejects(
    db
      .prepare(
        "UPDATE private_learning_sessions SET payload=payload WHERE owner_id=?",
      )
      .bind(manifest.ownerId)
      .run(),
    /erased/,
  );
});
