// Actual disposable SQLite/D1 and native SELECT checks; synthetic actors/model.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage8-ledger-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: [
      'export * from "./cloud/learning/model-ledger.ts";',
      'export * from "./cloud/model-domain-bridges.ts";',
      'export * from "./cloud/model-request-proof.ts";',
      'export * from "./cloud/intake/budget.ts";',
      'export {learningModelHash} from "./cloud/learning/model.ts";',
      'export {learningSourceFingerprint} from "./cloud/learning/source.ts";',
      'export {strictGradeValidator} from "./lib/learning/validation.ts";',
    ].join("\n"),
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "api.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "api.mjs")));
let fetchAttempts = 0;
const fetchOriginal = globalThis.fetch;
globalThis.fetch = () => {
  fetchAttempts++;
  throw new Error("OUTBOUND_DISABLED");
};
after(() => {
  globalThis.fetch = fetchOriginal;
  assert.equal(fetchAttempts, 0);
});
const id = () => crypto.randomUUID(),
  clone = (v) => structuredClone(v),
  epoch = Date.parse("2026-10-13T12:00:00Z");
const code = (c) => (e) => {
  assert.equal(e.code, c);
  return true;
};
async function fixture(t, runtime = "SQLite") {
  let db;
  if (runtime === "D1") {
    let attempts = 0;
    const mf = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('synthetic')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      d1Databases: { DB: "stage8-real-ledger" },
      d1Persist: false,
      outboundService: () => {
        attempts++;
        throw new Error("OUTBOUND_DISABLED");
      },
    });
    t.after(async () => {
      await mf.dispose();
      assert.equal(attempts, 0);
    });
    db = await mf.getD1Database("DB");
  } else {
    const sql = new DatabaseSync(":memory:");
    t.after(() => sql.close());
    db = sqliteDriver(sql);
  }
  for (const ddl of [
    "CREATE TABLE auth_users(id TEXT PRIMARY KEY,role TEXT NOT NULL)",
    "CREATE TABLE account_grant_state(user_id TEXT PRIMARY KEY,revision TEXT NOT NULL)",
    "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
    ...stage3SchemaPlan("0009-private-learning.sql").statements,
  ])
    await db.prepare(ddl).run();
  const start = {
    attemptId: id(),
    operationId: id(),
    resource: { kind: "learning_session", id: id() },
    ownerId: id(),
    payloadHash: "a".repeat(64),
    sourceFingerprint: "b".repeat(64),
    provider: "deepseek",
    model: "deepseek-flash",
    startedAt: "2026-10-13T12:00:00Z",
    approvalId: "platform-ai-budget",
    reservedCostMicros: 2468135,
  };
  await db
    .prepare("INSERT INTO auth_users VALUES(?,'user')")
    .bind(start.ownerId)
    .run();
  await db
    .prepare("INSERT INTO account_grant_state VALUES(?,'grant-1')")
    .bind(start.ownerId)
    .run();
  const session = {
    ownerId: start.ownerId,
    sessionId: start.resource.id,
    revision: id(),
    state: "active",
    createdAt: start.startedAt,
    updatedAt: start.startedAt,
    job: {
      state: "running",
      attemptId: start.attemptId,
      operationId: start.operationId,
      requestHash: start.payloadHash,
    },
    source: { fingerprint: start.sourceFingerprint },
  };
  await db
    .prepare(
      "INSERT INTO private_learning_sessions(owner_id,session_id,revision,state,created_at,updated_at,payload) VALUES(?,?,?,'active',?,?,?)",
    )
    .bind(
      start.ownerId,
      start.resource.id,
      session.revision,
      session.createdAt,
      session.updatedAt,
      JSON.stringify(session),
    )
    .run();
  const checks = async () => [
    {
      sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM auth_users u JOIN account_grant_state g ON g.user_id=u.id WHERE u.id=? AND u.role='user' AND g.revision=?) THEN 1 ELSE 0 END",
      bindings: [start.ownerId, "grant-1"],
    },
  ];
  const ledger = (overrides = {}) =>
    api.createReviewedLearningModelLedger({
      database: db,
      transactionChecks: checks,
      ...overrides,
    });
  const read = () =>
    db
      .prepare("SELECT * FROM private_learning_model_calls WHERE attempt_id=?")
      .bind(start.attemptId)
      .first();
  const result = (billing = "reported") => ({
    ...start,
    finishedAt: "2026-10-13T12:00:00.010Z",
    durationMs: 10,
    outcome: billing === "reported" ? "succeeded" : "failed",
    code: billing === "reported" ? null : "UNAVAILABLE",
    billing,
    usage:
      billing === "reported"
        ? {
            provider: "deepseek",
            model: "deepseek-flash",
            promptTokens: 7,
            completionTokens: 3,
            totalTokens: 10,
            cacheHitTokens: null,
            cacheMissTokens: null,
            reasoningTokens: null,
          }
        : null,
    providerRequestId: billing === "reported" ? "synthetic-request" : null,
  });
  return { db, start, session, checks, ledger, read, result };
}
function lose(db, phase) {
  let lost = false;
  const underlying = new WeakMap(),
    sqls = new WeakMap();
  const wrap = (statement, sql) => {
    const port = {
      bind(...bindings) {
        return wrap(statement.bind(...bindings), sql);
      },
      first: (...args) => statement.first(...args),
      all: (...args) => statement.all(...args),
      raw: (...args) => statement.raw(...args),
      async run() {
        const result = await statement.run();
        if (
          phase === "finish" &&
          /^UPDATE private_learning_model_calls/i.test(sql) &&
          !lost
        ) {
          lost = true;
          throw new Error("LOST_FINISH_ACK");
        }
        return result;
      },
    };
    underlying.set(port, statement);
    sqls.set(port, sql);
    return port;
  };
  return {
    prepare: (sql) => wrap(db.prepare(sql), sql),
    async batch(statements) {
      const result = await db.batch(statements.map((s) => underlying.get(s)));
      if (
        phase === "begin" &&
        statements.some((s) =>
          /^INSERT INTO private_learning_model_calls/i.test(sqls.get(s)),
        ) &&
        !lost
      ) {
        lost = true;
        throw new Error("LOST_BEGIN_ACK");
      }
      return result;
    },
  };
}

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: real current-job/identity checks, arbitrary reserve and frozen v1 canonical exact result`, async (t) => {
    const f = await fixture(t, runtime),
      ledger = f.ledger();
    await ledger.begin(f.start);
    await ledger.begin(f.start);
    await ledger.beforeSend(f.start);
    assert.equal(
      JSON.parse((await f.read()).payload).start.reservedCostMicros,
      2468135,
    );
    const result = f.result();
    await ledger.finish(result);
    const saved = await f.read();
    assert.equal(saved.state, "complete");
    assert.equal(JSON.parse(saved.payload).version, 1);
    await ledger.finish(result);
    assert.equal((await f.read()).payload, saved.payload);
    await assert.rejects(ledger.begin(f.start), code("MODEL_DISABLED"));
    await assert.rejects(ledger.beforeSend(f.start), code("MODEL_DISABLED"));
  });
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: frozen migration rejects incompatible payload version before any record exists`, async (t) => {
    const f = await fixture(t, runtime);
    await assert.rejects(
      f.db
        .prepare(
          "INSERT INTO private_learning_model_calls VALUES(?,?,?,'pending',?)",
        )
        .bind(
          f.start.attemptId,
          f.start.ownerId,
          f.start.resource.id,
          JSON.stringify({ version: 2, start: f.start }),
        )
        .run(),
      /CHECK constraint failed/,
    );
    assert.equal(await f.read(), null);
  });
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: lost begin/finish writes are recovered by exact readback with one row`, async (t) => {
    const f = await fixture(t, runtime);
    await f.ledger({ database: lose(f.db, "begin") }).begin(f.start);
    await f.ledger().beforeSend(f.start);
    await f.ledger({ database: lose(f.db, "finish") }).finish(f.result());
    assert.equal((await f.read()).state, "complete");
    assert.equal(
      (
        await f.db
          .prepare("SELECT COUNT(*) n FROM private_learning_model_calls")
          .first()
      ).n,
      1,
    );
  });
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: grant/source/job change is atomically rejected before insert or dispatch`, async (t) => {
    const f = await fixture(t, runtime);
    let changed = false;
    const checks = async (start) => {
      const list = await f.checks(start);
      if (!changed) {
        changed = true;
        await f.db
          .prepare("UPDATE account_grant_state SET revision='grant-2'")
          .run();
      }
      return list;
    };
    await assert.rejects(
      f.ledger({ transactionChecks: checks }).begin(f.start),
    );
    assert.equal(await f.read(), null);
    await f.db
      .prepare("UPDATE account_grant_state SET revision='grant-1'")
      .run();
    await f.ledger().begin(f.start);
    const before = (await f.read()).payload;
    const session = clone(f.session);
    session.source.fingerprint = "c".repeat(64);
    await f.db
      .prepare("UPDATE private_learning_sessions SET payload=?")
      .bind(JSON.stringify(session))
      .run();
    await assert.rejects(f.ledger().beforeSend(f.start));
    assert.equal((await f.read()).payload, before);
    session.state = "archived";
    await f.db
      .prepare(
        "UPDATE private_learning_sessions SET state='archived',payload=?",
      )
      .bind(JSON.stringify(session))
      .run();
    await assert.rejects(f.ledger().beforeSend(f.start));
  });
test("missing native SELECT, wrong owner, mutating or multiple statements never grant access", async (t) => {
  const f = await fixture(t);
  const authentic = f.ledger();
  api.assertLearningModelLedgerDatabase(authentic, f.db);
  assert.throws(
    () => api.assertLearningModelLedgerDatabase({ ...authentic }, f.db),
    code("MODEL_DISABLED"),
  );
  assert.throws(
    () => api.assertLearningModelLedgerDatabase(authentic, {}),
    code("MODEL_DISABLED"),
  );
  assert.throws(
    () => api.createReviewedLearningModelLedger({ database: f.db }),
    code("MODEL_DISABLED"),
  );
  for (const list of [
    [],
    [{ sql: "SELECT 1", bindings: [] }],
    [
      {
        sql: "SELECT 1; UPDATE auth_users SET role='owner'",
        bindings: [f.start.ownerId],
      },
    ],
    [{ sql: "DELETE FROM auth_users WHERE id=?", bindings: [f.start.ownerId] }],
    [{ sql: "SELECT 1 FROM auth_users WHERE id=?", bindings: [id()] }],
  ])
    await assert.rejects(
      f.ledger({ transactionChecks: async () => list }).begin(f.start),
      code("MODEL_DISABLED"),
    );
  const list = await f.checks();
  list.push({ sql: "SELECT 0", bindings: [] });
  await assert.rejects(
    f.ledger({ transactionChecks: async () => list }).begin(f.start),
  );
  assert.equal(await f.read(), null);
});
test("two CAS finish writers preserve winner, unknown is terminal, strict usage/time is enforced", async (t) => {
  const f = await fixture(t);
  await f.ledger().begin(f.start);
  const a = f.result(),
    b = { ...a, providerRequestId: "other-request" };
  const results = await Promise.allSettled([
    f.ledger().finish(a),
    f.ledger().finish(b),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const winner = (await f.read()).payload;
  await assert.rejects(
    f.ledger().finish({ ...a, durationMs: 9 }),
    code("UNAVAILABLE"),
  );
  await assert.rejects(
    f.ledger().finish({ ...a, usage: { ...a.usage, totalTokens: 11 } }),
    code("UNAVAILABLE"),
  );
  await assert.rejects(
    f.ledger().finish({
      ...a,
      usage: { ...a.usage, cacheHitTokens: 7, cacheMissTokens: 7 },
    }),
    code("UNAVAILABLE"),
  );
  assert.equal((await f.read()).payload, winner);
  const g = await fixture(t);
  await g.ledger().begin(g.start);
  await g.ledger().finish(g.result("unknown"));
  await assert.rejects(
    g.ledger().finish(g.result("not_sent")),
    code("IDEMPOTENCY_CONFLICT"),
  );
  await assert.rejects(
    g.ledger().finish(g.result()),
    code("IDEMPOTENCY_CONFLICT"),
  );
  await assert.rejects(g.ledger().beforeSend(g.start), code("MODEL_DISABLED"));
  assert.equal((await g.read()).state, "unknown");
});
test("zero is a valid compatibility amount, negative and fractional values are not", async (t) => {
  const f = await fixture(t);
  for (const reservedCostMicros of [-1, 1.5])
    await assert.rejects(
      f.ledger().begin({ ...f.start, reservedCostMicros }),
      code("UNAVAILABLE"),
    );
  const start = { ...f.start, reservedCostMicros: 0 };
  await f.ledger().begin(start);
  await f.ledger().begin(start);
  assert.deepEqual(JSON.parse((await f.read()).payload).start, start);
});
test("unsupported legacy shape and other-owner result cannot be overwritten", async (t) => {
  const f = await fixture(t);
  await f.db
    .prepare(
      "INSERT INTO private_learning_model_calls VALUES(?,?,?,'pending',?)",
    )
    .bind(
      f.start.attemptId,
      f.start.ownerId,
      f.start.resource.id,
      JSON.stringify({ version: 1, start: f.start, binding: {} }),
    )
    .run();
  const original = (await f.read()).payload;
  await assert.rejects(f.ledger().begin(f.start), code("UNAVAILABLE"));
  await assert.rejects(f.ledger().finish(f.result()), code("UNAVAILABLE"));
  assert.equal((await f.read()).payload, original);
  const g = await fixture(t);
  await g.ledger().begin(g.start);
  await assert.rejects(
    g.ledger().finish({ ...g.result(), ownerId: id() }),
    code("IDEMPOTENCY_CONFLICT"),
  );
  assert.equal((await g.read()).state, "pending");
});
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: frozen domain bridge -> actual reviewed learning ledger -> validated grade and one replayed charge`, async (t) => {
    const f = await fixture(t, runtime);
    const actor = {
      kind: "account",
      accountId: f.start.ownerId,
      dataOwner: f.start.ownerId,
      username: "Synthetic_User",
      role: "user",
      capabilities: ["own:learning:grade"],
      grantRevision: "grant-1",
    };
    const source = {
      selection: {
        materialVersionId: id(),
        setId: id(),
        setRevision: "set-1",
        questionIds: ["Q1"],
      },
      questions: [
        {
          questionId: "Q1",
          prompt: "Explain synthetic concept.",
          sources: [{ page: 1, excerptHash: "d".repeat(64) }],
        },
      ],
      fingerprint: "",
    };
    source.fingerprint = await api.learningSourceFingerprint(
      source.selection,
      source.questions,
    );
    const request = {
      actor,
      sessionId: f.start.resource.id,
      operationId: f.start.operationId,
      attemptId: f.start.attemptId,
      requestHash: "",
      source,
      answers: [
        {
          answerId: id(),
          questionId: "Q1",
          text: "Synthetic answer.",
          savedAt: "2026-10-13T10:00:00Z",
          grade: null,
        },
      ],
    };
    request.requestHash = await api.learningModelHash(request);
    const session = {
      ...f.session,
      job: {
        state: "running",
        attemptId: request.attemptId,
        operationId: request.operationId,
        requestHash: request.requestHash,
      },
      source,
    };
    await f.db
      .prepare("UPDATE private_learning_sessions SET payload=?")
      .bind(JSON.stringify(session))
      .run();
    const output = {
      schemaVersion: "unnc-private-grade-v1",
      items: [
        {
          answerId: request.answers[0].answerId,
          questionId: "Q1",
          verdict: "correct",
          errorKind: "none",
          feedback: "Synthetic feedback.",
          nextPrompt: "Apply concept.",
          sources: clone(source.questions[0].sources),
        },
      ],
    };
    // Source identity is bound by the server, not supplied by the model.
    const modelOutput = clone(output);
    delete modelOutput.items[0].sources;
    const evidence = {
      evidenceRef: "synthetic-ledger-proof",
      modelVersion: "SYNTHETIC",
      priceVersion: "SYNTHETIC",
      checkedAt: "2026-10-13T11:00:00Z",
      expiresAt: "2026-10-13T14:00:00Z",
      purposes: ["intake_draft", "private_learning_grade"],
      bound: {
        kind: "hosted_complete_input",
        inputTokens: 10000,
        completeAcceptedBillableInput: true,
        evidenceSha256: "a".repeat(64),
      },
      settlement: {
        currency: "CNY",
        peakUncachedInputMicrosPerMillion: 2000000,
        peakOutputMicrosPerMillion: 8000000,
        outputIncludesReasoning: true,
        roundingQuantumMicros: 1,
        minimumChargeMicros: 0,
        fixedRequestChargeMicros: 0,
        noOtherChargesInSupportedScope: true,
        evidenceSha256: "b".repeat(64),
      },
      maxOutputTokens: 512,
    };
    const authority = api.createSyntheticModelProofAuthority(evidence, [
        {
          id: "draft",
          purpose: "intake_draft",
          text: "Synthetic draft schema.",
        },
        {
          id: "grade",
          purpose: "private_learning_grade",
          text: "Synthetic grade schema.",
        },
      ]),
      store = new api.D1BudgetStateStore(f.db);
    const { timeZone, ...limits } = api.APPROVED_PLATFORM_AI_LIMITS;
    assert.equal(timeZone, "Asia/Shanghai");
    const guard = new api.FiniteBudgetGuard({
      store,
      now: () => new Date(epoch),
      policy: {
        ...limits,
        model: "deepseek-flash",
        intakeIds: [],
        resourceScopes: [{ kind: "learning_session", id: request.sessionId }],
        expiresAt: "2026-10-13T14:00:00Z",
        maxCalls: 1000,
        perCallCostMicros: 2468135,
        maxInputBytes: 256000,
        maxOutputTokens: 512,
      },
    });
    let sends = 0;
    const pair = api.createSyntheticModelDomainBridges({
      authority,
      execution: {
        store,
        guard,
        learningLedger: f.ledger(),
        now: () => epoch,
        transport: async () => {
          sends++;
          return Response.json(
            {
              model: "deepseek-flash",
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content: JSON.stringify(modelOutput),
                  },
                },
              ],
              usage: {
                prompt_tokens: 7,
                completion_tokens: 3,
                total_tokens: 10,
              },
            },
            { headers: { "x-request-id": "synthetic-ledger-grade" } },
          );
        },
        verifySettlement: async () => ({
          currency: "CNY",
          chargedCostMicros: 38,
          settlementRef: "synthetic-settlement",
        }),
      },
      revalidatePrepared: async () => {},
      resolveIntake: async () => {
        throw new Error("NOT_USED");
      },
      authorizeIntake: async () => {},
      learningEgress: { authorize: async () => {} },
      learningValidator: api.strictGradeValidator,
      templates: { intake: "draft", learning: "grade" },
      outputTokens: { intake: 512, learning: 512 },
      maxDomainBytes: 256000,
      permitTtlMs: 60000,
    });
    assert.deepEqual(
      await pair.learningModel.grade(request, undefined, async () => {}),
      output,
    );
    assert.deepEqual(
      await pair.learningModel.grade(request, undefined, async () => {}),
      output,
    );
    assert.equal(sends, 1);
    const saved = JSON.parse((await f.read()).payload);
    assert.equal(saved.version, 1);
    assert.equal(saved.start.payloadHash, request.requestHash);
    assert.equal(saved.start.sourceFingerprint, source.fingerprint);
    assert.equal(saved.start.reservedCostMicros, 2468135);
    const pool = JSON.parse(await store.read("platform-ai-budget"));
    assert.equal(pool.reservations.length, 1);
    assert.equal(pool.reservations[0].state, "consumed");
  });
