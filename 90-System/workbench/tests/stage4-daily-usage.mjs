// Synthetic rows/quotes only; native disposable SQLite exercises real quota SQL.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteD1, aliceId, bobId } from "./stage2-intake-storage-helper.mjs";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-daily-usage-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/intake/daily-usage.ts"; export * from "./cloud/intake/budget.ts"; export { requestHash } from "./lib/intake/primitives.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "quota.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const code = await import(pathToFileURL(path.join(temp, "quota.mjs")));
const empty = () => ({
  schemaVersion: "platform-ai-budget-v2",
  policyHash: "a".repeat(64),
  revision: 0,
  reservations: [],
});
function fixture(t, options = {}) {
  const db = sqliteD1();
  t.after(() => db.db.close());
  db.db.exec(
    "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
  );
  db.db.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/0012-ai-daily-usage.sql"),
      "utf8",
    ),
  );
  db.db
    .prepare(
      "INSERT INTO workbench_snapshot VALUES('stage2-budget:platform-ai-budget',?)",
    )
    .run(JSON.stringify(empty()));
  let now = new Date("2026-10-14T12:00:00Z");
  const ledger = new code.D1DailyUsage(db, { now: () => now, ...options });
  return {
    db,
    ledger,
    clock: () => now,
    nextDay: () => {
      now = new Date("2026-10-15T16:00:00Z");
    },
    now: (value) => {
      now = new Date(value);
    },
  };
}
function finiteGuard(f, { intakeId, sessionId, ...policy }, resolve) {
  return new code.FiniteBudgetGuard({
    policy: {
      approvalId: "platform-ai-budget",
      currency: "CNY",
      model: "deepseek-flash",
      intakeIds: [intakeId],
      resourceScopes: [{ kind: "learning_session", id: sessionId }],
      expiresAt: "2026-11-01T00:00:00Z",
      maxCalls: 1000,
      maxDailyCostMicros: 10_000_000,
      maxTotalCostMicros: 100_000_000,
      maxAcceptanceCostMicros: 20_000_000,
      perCallCostMicros: 1_000_000,
      maxInputBytes: 100_000,
      maxOutputTokens: 8192,
      ...policy,
    },
    store: new code.D1BudgetStateStore(f.db),
    now: () => new Date("2026-10-14T12:00:00Z"),
    dailyUsage: { ledger: f.ledger, resolve },
  });
}
function runtimeGuard(f, policy, resolve) {
  return new code.RuntimePlatformBudgetGuard({
    policy: { ...code.RUNTIME_PLATFORM_BUDGET_POLICY, ...policy },
    store: new code.D1BudgetStateStore(f.db),
    now: () => f.clock(),
    dailyUsage: { ledger: f.ledger, resolve },
  });
}
test("configured runtime uses shared default limits without expiry, approval hashes or acceptance/call-count gates", async (t) => {
  const f = fixture(t),
    intakeId = crypto.randomUUID();
  const guard = runtimeGuard(
    f,
    {
      intakeIds: [intakeId],
      expiresAt: "2020-01-01T00:00:00Z",
      maxCalls: 1,
      maxAcceptanceCostMicros: 1,
      maxDailyCostMicros: 1,
      maxTotalCostMicros: 1,
    },
    async () => ({ principalKey: `native:${aliceId}`, questions: 0 }),
  );
  const input = () => ({
    attemptId: crypto.randomUUID(),
    intakeId,
    model: "deepseek-flash",
    inputBytes: 100,
    maxOutputTokens: 100,
    budgetStage: "acceptance",
  });
  for (let i = 0; i < 10; i++) {
    const current = input();
    assert.equal(
      (await guard.approveRequest(current)).reservedCostMicros,
      1_000_000,
    );
    assert.equal(
      JSON.parse(
        f.db.db
          .prepare(
            "SELECT budget_binding FROM ai_daily_usage WHERE attempt_id=?",
          )
          .get(current.attemptId).budget_binding,
      ).policyHash,
      undefined,
    );
  }
  await denied(guard.approveRequest(input()));
  assert.equal(
    (await f.ledger.remaining(`native:${aliceId}`)).dailyCostMicros,
    0,
  );
  assert.equal(
    (await f.ledger.remaining(`native:${aliceId}`)).totalCostMicros,
    90_000_000,
  );
  assert.equal(
    await guard.approveRequest({ ...input(), intakeId: crypto.randomUUID() }),
    null,
  );
});
test("configured runtime preserves an existing request binding across policy changes and never resends unknown attempts", async (t) => {
  const f = fixture(t),
    intakeId = crypto.randomUUID();
  const resolve = async () => ({
    principalKey: `native:${aliceId}`,
    questions: 0,
  });
  const oldGuard = finiteGuard(
    f,
    { intakeId, sessionId: crypto.randomUUID(), perCallCostMicros: 900_000 },
    resolve,
  );
  const input = {
    attemptId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    intakeId,
    model: "deepseek-flash",
    inputBytes: 100,
    maxOutputTokens: 100,
  };
  await oldGuard.approveRequest(input);
  const before = f.db.db
    .prepare(
      "SELECT request_hash,budget_binding FROM ai_daily_usage WHERE attempt_id=?",
    )
    .get(input.attemptId);
  const snapshot = f.db.db
    .prepare("SELECT payload FROM workbench_snapshot")
    .get().payload;
  const guard = runtimeGuard(f, { intakeIds: [intakeId] }, resolve);
  const approved = await guard.approveRequest(input);
  assert.equal(approved.reservedCostMicros, 900_000);
  const start = {
    attemptId: input.attemptId,
    operationId: input.operationId,
    intakeId,
    provider: "deepseek",
    model: "deepseek-flash",
    startedAt: "2026-10-14T12:00:00Z",
    approvalId: approved.approvalId,
    reservedCostMicros: approved.reservedCostMicros,
  };
  const ledger = guard.wrapLedger({
    async begin() {},
    async beforeSend() {},
    async finish() {},
  });
  await ledger.begin(start);
  await ledger.beforeSend(start);
  await assert.rejects(ledger.beforeSend(start));
  const result = {
    ...start,
    finishedAt: start.startedAt,
    durationMs: 0,
    outcome: "failed",
    code: "UNAVAILABLE",
    billing: "unknown",
    usage: null,
    providerRequestId: null,
  };
  await ledger.finish(result);
  await ledger.finish(result);
  assert.equal(await guard.approveRequest(input), null);
  assert.equal(
    (await f.ledger.remaining(`native:${aliceId}`)).totalCostMicros,
    99_100_000,
  );
  assert.deepEqual(
    f.db.db
      .prepare(
        "SELECT request_hash,budget_binding FROM ai_daily_usage WHERE attempt_id=?",
      )
      .get(input.attemptId),
    before,
  );
  assert.equal(
    f.db.db.prepare("SELECT payload FROM workbench_snapshot").get().payload,
    snapshot,
  );
});
test("configured runtime keeps whole-round question and money admission atomic and refunds only known-unsent attempts", async (t) => {
  const f = fixture(t),
    sessionId = crypto.randomUUID();
  let questions = 100;
  const guard = runtimeGuard(
    f,
    { resourceScopes: [{ kind: "learning_session", id: sessionId }] },
    async () => ({ principalKey: `native:${aliceId}`, questions }),
  );
  const input = {
    attemptId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    resource: { kind: "learning_session", id: sessionId },
    ownerId: aliceId,
    payloadHash: "c".repeat(64),
    sourceFingerprint: "d".repeat(64),
    model: "deepseek-flash",
    inputBytes: 100,
    maxOutputTokens: 100,
  };
  const approved = await guard.approveResourceRequest(input);
  questions = 1;
  await denied(
    guard.approveResourceRequest({ ...input, attemptId: crypto.randomUUID() }),
  );
  assert.equal(
    (await f.ledger.remaining(`native:${aliceId}`)).dailyCostMicros,
    9_000_000,
  );
  const start = {
    attemptId: input.attemptId,
    operationId: input.operationId,
    resource: input.resource,
    ownerId: aliceId,
    payloadHash: input.payloadHash,
    sourceFingerprint: input.sourceFingerprint,
    provider: "deepseek",
    model: "deepseek-flash",
    startedAt: "2026-10-14T12:00:00Z",
    approvalId: approved.approvalId,
    reservedCostMicros: approved.reservedCostMicros,
  };
  const ledger = guard.wrapResourceLedger({
    async begin() {},
    async beforeSend() {},
    async finish() {},
  });
  const result = {
    ...start,
    finishedAt: start.startedAt,
    durationMs: 0,
    outcome: "failed",
    code: "UNAVAILABLE",
    billing: "not_sent",
    usage: null,
    providerRequestId: null,
  };
  await ledger.finish(result);
  await ledger.finish(result);
  assert.equal((await f.ledger.remaining(`native:${aliceId}`)).questions, 100);
  assert.equal(
    (await f.ledger.remaining(`native:${aliceId}`)).dailyCostMicros,
    10_000_000,
  );
});
const request = (change = {}) => ({
  principalKey: `native:${aliceId}`,
  attemptId: crypto.randomUUID(),
  requestHash: "b".repeat(64),
  purpose: "practice",
  questions: 1,
  reservedCostMicros: 100_000,
  ...change,
});
const denied = (promise, error = "USAGE_LIMIT") =>
  assert.rejects(promise, { code: error });
test("D1 daily ledger registers new dispatch permits atomically and fences an older reserved attempt", async (t) => {
  const f = fixture(t, { disableMonetaryLimits: true });
  const old = request({ purpose: "upload", questions: 0 });
  await f.ledger.reserve(old);
  f.db.db.exec(`
    CREATE TRIGGER synthetic_permit_precedes_attempt BEFORE INSERT ON workbench_snapshot
      WHEN NEW.id LIKE 'model-dispatch-permit:%' AND EXISTS
        (SELECT 1 FROM ai_daily_usage WHERE attempt_id=substr(NEW.id,23))
      BEGIN SELECT RAISE(ABORT,'LEGACY_ATTEMPT'); END;
    CREATE TRIGGER synthetic_dispatch_fence BEFORE UPDATE OF state ON ai_daily_usage
      WHEN OLD.state='reserved' AND NEW.state='sent' AND NOT EXISTS
        (SELECT 1 FROM workbench_snapshot p WHERE p.id='model-dispatch-permit:'||NEW.attempt_id
          AND json_extract(p.payload,'$.requestHash')=NEW.request_hash
          AND json_extract(p.payload,'$.principalKey')=NEW.principal_key)
      BEGIN SELECT RAISE(ABORT,'OLD_DISPATCH_FENCED'); END;
    INSERT INTO workbench_snapshot VALUES('model-dispatch-fence:v1','{"version":1}');
  `);
  await assert.rejects(f.ledger.beforeSend(old), { code: "ATTEMPT_REPLAY" });
  const fresh = request({
    principalKey: `native:${bobId}`,
    purpose: "upload",
    questions: 0,
  });
  await f.ledger.reserve(fresh);
  assert.ok(
    f.db.db
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .get(`model-dispatch-permit:${fresh.attemptId}`),
  );
  await f.ledger.beforeSend(fresh);
  assert.equal(
    f.db.db
      .prepare("SELECT state FROM ai_daily_usage WHERE attempt_id=?")
      .get(fresh.attemptId).state,
    "sent",
  );
  assert.equal(
    f.db.db
      .prepare("SELECT state FROM ai_daily_usage WHERE attempt_id=?")
      .get(old.attemptId).state,
    "reserved",
  );
});

test("disabled monetary ceilings preserve question limits, recorded costs and unknown no-retry", async (t) => {
  const f = fixture(t, { disableMonetaryLimits: true, settledUsdLimits: true });
  f.db.db
    .prepare(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,'2026-10-14',?,'upload',?,0,100000000,100000000,'settled')",
    )
    .run(crypto.randomUUID(), `native:${aliceId}`, "c".repeat(64));
  const first = request({
    purpose: "upload",
    questions: 0,
    reservedCostMicros: 1_000_000,
  });
  const second = request({
    principalKey: `native:${bobId}`,
    purpose: "upload",
    questions: 0,
    reservedCostMicros: 1_000_000,
  });
  assert.deepEqual(
    (
      await Promise.all([f.ledger.reserve(first), f.ledger.reserve(second)])
    ).map((item) => item.state),
    ["reserved", "reserved"],
  );
  await f.ledger.beforeSend(first);
  await f.ledger.settle(first, { billing: "unknown" });
  assert.equal((await f.ledger.reserve(first)).state, "unknown");
  await denied(f.ledger.beforeSend(first), "ATTEMPT_REPLAY");
  const makeUsd = (cost) => {
    const attemptId = crypto.randomUUID();
    return request({
      attemptId,
      purpose: "upload",
      questions: 0,
      reservedCostMicros: cost,
      budgetBinding: code.encodeBudgetBinding({
        attemptId,
        intakeId: crypto.randomUUID(),
        budgetStage: "standard",
        model: "gpt-6-luna",
        budgetCurrency: "USD",
        quoteCostMicros: cost,
        inputBytes: 1,
        maxOutputTokens: 1,
      }),
    });
  };
  const usd = makeUsd(6_000_000);
  await f.ledger.reserve(usd);
  await f.ledger.beforeSend(usd);
  await f.ledger.settle(usd, {
    billing: "reported",
    chargedCostMicros: 6_000_000,
  });
  assert.equal((await f.ledger.reserve(makeUsd(1_000_000))).state, "reserved");
  const grade = request({ questions: 100 });
  assert.equal((await f.ledger.reserve(grade)).state, "reserved");
  await denied(f.ledger.reserve(request({ questions: 1 })));
  const row = f.db.db
    .prepare(
      "SELECT state,reserved_cost_micros FROM ai_daily_usage WHERE attempt_id=?",
    )
    .get(first.attemptId);
  assert.deepEqual(
    { state: row.state, amount: row.reserved_cost_micros },
    { state: "unknown", amount: 1_000_000 },
  );
  const acceptanceId = crypto.randomUUID();
  assert.equal(
    (
      await f.ledger.reserve(
        request({
          attemptId: acceptanceId,
          purpose: "upload",
          questions: 0,
          reservedCostMicros: 1_000_000,
          budgetBinding: code.encodeBudgetBinding({
            attemptId: acceptanceId,
            intakeId: crypto.randomUUID(),
            budgetStage: "acceptance",
            model: "deepseek-flash",
            inputBytes: 1,
            maxOutputTokens: 1,
          }),
        }),
        {
          approvalId: "platform-ai-budget",
          currency: "CNY",
          model: "deepseek-flash",
          intakeIds: [crypto.randomUUID()],
          expiresAt: "2026-11-01T00:00:00Z",
          maxCalls: 1000,
          maxDailyCostMicros: 1,
          maxTotalCostMicros: 1,
          maxAcceptanceCostMicros: 1,
          perCallCostMicros: 1_000_000,
          maxInputBytes: 100,
          maxOutputTokens: 1,
        },
      )
    ).state,
    "reserved",
  );
});

test("D1 configured no-money-limit mode keeps quota, accounting and unknown replay safeguards", async (t) => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "no-money-limits" },
    d1Persist: false,
    outboundService: () => {
      throw Error("OUTBOUND_DISABLED");
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await db
    .prepare(
      "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
    )
    .run();
  const migration = fs
    .readFileSync(
      path.join(app, "cloud/migrations/0012-ai-daily-usage.sql"),
      "utf8",
    )
    .replace(/^--.*$/gm, "");
  for (const sql of migration
    .split(";")
    .map((item) => item.trim())
    .filter(Boolean))
    await db.prepare(sql).run();
  await db
    .prepare("INSERT INTO workbench_snapshot VALUES(?,?)")
    .bind("stage2-budget:platform-ai-budget", JSON.stringify(empty()))
    .run();
  const ledger = new code.D1DailyUsage(db, {
    now: () => new Date("2026-11-05T12:00:00Z"),
    disableMonetaryLimits: true,
    settledUsdLimits: true,
  });
  await db
    .prepare(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,'2026-11-05',?,'upload',?,0,100000000,100000000,'settled')",
    )
    .bind(crypto.randomUUID(), `native:${aliceId}`, "c".repeat(64))
    .run();
  const a = request({
    purpose: "upload",
    questions: 0,
    reservedCostMicros: 1_000_000,
  });
  const b = request({
    principalKey: `native:${bobId}`,
    purpose: "upload",
    questions: 0,
    reservedCostMicros: 1_000_000,
  });
  assert.deepEqual(
    (await Promise.all([ledger.reserve(a), ledger.reserve(b)])).map(
      (item) => item.state,
    ),
    ["reserved", "reserved"],
  );
  await ledger.beforeSend(a);
  await ledger.settle(a, { billing: "unknown" });
  assert.equal((await ledger.reserve(a)).state, "unknown");
  await denied(ledger.beforeSend(a), "ATTEMPT_REPLAY");
  const makeUsd = (cost) => {
    const attemptId = crypto.randomUUID();
    return request({
      attemptId,
      purpose: "upload",
      questions: 0,
      reservedCostMicros: cost,
      budgetBinding: code.encodeBudgetBinding({
        attemptId,
        intakeId: crypto.randomUUID(),
        budgetStage: "standard",
        model: "gpt-6-luna",
        budgetCurrency: "USD",
        quoteCostMicros: cost,
        inputBytes: 1,
        maxOutputTokens: 1,
      }),
    });
  };
  const usd = makeUsd(100_000_000);
  await ledger.reserve(usd);
  await ledger.beforeSend(usd);
  await ledger.settle(usd, {
    billing: "reported",
    chargedCostMicros: 100_000_000,
  });
  assert.equal((await ledger.reserve(makeUsd(1_000_000))).state, "reserved");
  assert.equal(
    (await ledger.reserve(request({ questions: 100 }))).state,
    "reserved",
  );
  await denied(ledger.reserve(request({ questions: 1 })));
  const row = await db
    .prepare(
      "SELECT state,reserved_cost_micros FROM ai_daily_usage WHERE attempt_id=?",
    )
    .bind(a.attemptId)
    .first();
  assert.equal(row.state, "unknown");
  assert.equal(row.reserved_cost_micros, 1_000_000);
  const acceptanceId = crypto.randomUUID();
  assert.equal(
    (
      await ledger.reserve(
        request({
          attemptId: acceptanceId,
          purpose: "upload",
          questions: 0,
          reservedCostMicros: 1_000_000,
          budgetBinding: code.encodeBudgetBinding({
            attemptId: acceptanceId,
            intakeId: crypto.randomUUID(),
            budgetStage: "acceptance",
            model: "deepseek-flash",
            inputBytes: 1,
            maxOutputTokens: 1,
          }),
        }),
        {
          approvalId: "platform-ai-budget",
          currency: "CNY",
          model: "deepseek-flash",
          intakeIds: [crypto.randomUUID()],
          expiresAt: "2026-11-01T00:00:00Z",
          maxCalls: 1000,
          maxDailyCostMicros: 1,
          maxTotalCostMicros: 1,
          maxAcceptanceCostMicros: 1,
          perCallCostMicros: 1_000_000,
          maxInputBytes: 100,
          maxOutputTokens: 1,
        },
      )
    ).state,
    "reserved",
  );
});

test("an upload refused by the quota proves no model dispatch and stays retryable", async (t) => {
  const f = fixture(t),
    intakeId = crypto.randomUUID();
  const guard = runtimeGuard(f, { intakeIds: [intakeId] }, async () => ({
    principalKey: `native:${aliceId}`,
    questions: 0,
  }));
  await f.ledger.reserve(
    request({
      purpose: "upload",
      questions: 0,
      reservedCostMicros: 10_000_000,
    }),
  );
  await assert.rejects(
    guard.approveRequest({
      attemptId: crypto.randomUUID(),
      intakeId,
      model: "deepseek-flash",
      inputBytes: 100,
      maxOutputTokens: 100,
    }),
    (error) => {
      assert.equal(error.name, "ModelNotSentError");
      assert.equal(error.code, "USAGE_LIMIT");
      assert.equal(error.status, 429);
      assert.equal(error.retryable, true);
      return true;
    },
  );
  assert.equal(
    f.db.db
      .prepare("SELECT COUNT(*) n FROM ai_daily_usage WHERE state!='imported'")
      .get().n,
    1,
  );
});
test("the same ledger refunds a proven unsent dispatch once after the final await crosses a Beijing day or month", async (t) => {
  for (const [before, after] of [
    ["2026-10-14T15:59:59.999Z", "2026-10-14T16:00:00.000Z"],
    ["2026-10-31T15:59:59.999Z", "2026-10-31T16:00:00.000Z"],
  ]) {
    const f = fixture(t),
      intakeId = crypto.randomUUID();
    f.now(before);
    const guard = runtimeGuard(f, { intakeIds: [intakeId] }, async () => ({
      principalKey: `native:${aliceId}`,
      questions: 0,
    }));
    const approval = await guard.approveRequest({
      attemptId: intakeId,
      intakeId,
      model: "deepseek-flash",
      inputBytes: 100,
      maxOutputTokens: 100,
    });
    const start = {
      attemptId: intakeId,
      intakeId,
      provider: "deepseek",
      model: "deepseek-flash",
      approvalId: approval.approvalId,
      reservedCostMicros: approval.reservedCostMicros,
      startedAt: before,
    };
    const ledger = guard.wrapLedger({
      async begin() {},
      async beforeSend() {},
      async finish() {},
    });
    await ledger.begin(start);
    await ledger.beforeSend(start);
    await Promise.resolve();
    f.now(after);
    assert.throws(() => guard.assertSendPeriod(start), { code: "DAY_CHANGED" });
    const stored = await f.ledger.settlementRequest(
      intakeId,
      await code.requestHash(
        code.parseBudgetRequest({
          attemptId: intakeId,
          intakeId,
          model: "deepseek-flash",
          inputBytes: 100,
          maxOutputTokens: 100,
        }),
      ),
    );
    await denied(
      new code.D1DailyUsage(f.db, { now: f.clock }).confirmNotSent(stored),
      "ATTEMPT_REPLAY",
    );
    await guard.confirmNotSent(start);
    await guard.confirmNotSent(start);
    const result = {
      ...start,
      finishedAt: after,
      durationMs: 1,
      outcome: "failed",
      code: "UNAVAILABLE",
      billing: "not_sent",
      usage: null,
      providerRequestId: null,
    };
    await ledger.finish(result);
    await ledger.finish(result);
    await guard.confirmNotSent(start);
    const row = f.db.db
      .prepare(
        "SELECT state,sent_at,reserved_cost_micros FROM ai_daily_usage WHERE attempt_id=?",
      )
      .get(intakeId);
    assert.equal(row.state, "not_sent");
    assert.equal(row.sent_at, null);
    assert.equal(row.reserved_cost_micros, 1_000_000);
    const remaining = await f.ledger.remaining(`native:${aliceId}`);
    assert.equal(remaining.dailyCostMicros, 10_000_000);
    assert.equal(remaining.monthlyCostMicros, 100_000_000);
    assert.equal(remaining.questions, 100);
  }
});
test("actual transport start closes the unsent proof and an uncertain send retains its charge", async (t) => {
  const f = fixture(t),
    input = request({ questions: 5 });
  await f.ledger.reserve(input);
  await f.ledger.beforeSend(input);
  f.ledger.markTransportStarted(input.attemptId);
  assert.throws(() => f.ledger.markTransportStarted(input.attemptId), {
    code: "ATTEMPT_REPLAY",
  });
  await denied(f.ledger.confirmNotSent(input), "ATTEMPT_REPLAY");
  await f.ledger.settle(input, { billing: "unknown" });
  await denied(f.ledger.confirmNotSent(input), "ATTEMPT_REPLAY");
  await denied(
    f.ledger.settle(input, { billing: "not_sent" }),
    "ATTEMPT_REPLAY",
  );
  assert.equal((await f.ledger.remaining(input.principalKey)).questions, 95);
  assert.equal(
    (await f.ledger.remaining(input.principalKey)).dailyCostMicros,
    9_900_000,
  );
});
test("a proven zero-send dispatch refunds its question count and money once on the same day", async (t) => {
  const f = fixture(t),
    input = request({ questions: 5 });
  await f.ledger.reserve(input);
  await f.ledger.beforeSend(input);
  assert.equal((await f.ledger.remaining(input.principalKey)).questions, 95);
  await f.ledger.confirmNotSent(input);
  await f.ledger.confirmNotSent(input);
  await f.ledger.settle(input, { billing: "not_sent" });
  await f.ledger.settle(input, { billing: "not_sent" });
  await f.ledger.confirmNotSent(input);
  const remaining = await f.ledger.remaining(input.principalKey);
  assert.equal(remaining.questions, 100);
  assert.equal(remaining.dailyCostMicros, 10_000_000);
  assert.equal(remaining.monthlyCostMicros, 100_000_000);
});
test("Beijing natural month uses retained historical rows from that month and resets only allowance at midnight", async (t) => {
  const f = fixture(t);
  for (const [day, cost] of [
    ["2026-09-30", 100_000_000],
    ["2026-10-01", 90_000_000],
  ])
    f.db.db
      .prepare(
        "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,?,'legacy:admin','upload',?,0,?,?,'settled')",
      )
      .run(crypto.randomUUID(), day, "c".repeat(64), cost, cost);
  f.now("2026-10-31T15:59:59.999Z");
  const before = await f.ledger.remaining(`native:${aliceId}`);
  assert.equal(before.monthlyCostMicros, 10_000_000);
  const input = request({ reservedCostMicros: 7_000_000 });
  await f.ledger.reserve(input);
  f.now("2026-10-31T16:00:00.000Z");
  await denied(f.ledger.beforeSend(input), "DAY_CHANGED");
  const after = await f.ledger.remaining(input.principalKey);
  assert.equal(after.day, "2026-11-01");
  assert.equal(after.month, "2026-11");
  assert.equal(after.monthlyCostMicros, 100_000_000);
  await f.ledger.settle(input, { billing: "not_sent" });
  const renewed = await f.ledger.reserve(input);
  assert.equal(renewed.day, "2026-11-01");
  assert.equal(renewed.remaining.monthlyCostMicros, 93_000_000);
  assert.equal(
    f.db.db
      .prepare("SELECT COUNT(*) n FROM ai_daily_usage WHERE state='settled'")
      .get().n,
    2,
  );
});
test("concurrent monthly admission reserves the whole round once and leaves denied questions uncharged", async (t) => {
  const f = fixture(t);
  f.db.db
    .prepare(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,'2026-10-01','legacy:admin','upload',?,0,96000000,96000000,'settled')",
    )
    .run(crypto.randomUUID(), "c".repeat(64));
  const replies = await Promise.allSettled([
    f.ledger.reserve(request({ questions: 60, reservedCostMicros: 1_000_000 })),
    f.ledger.reserve(
      request({
        principalKey: `native:${bobId}`,
        questions: 60,
        reservedCostMicros: 1_000_000,
      }),
    ),
  ]);
  assert.equal(replies.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    replies.find((r) => r.status === "rejected").reason.code,
    "USAGE_LIMIT",
  );
  assert.equal(
    f.db.db.prepare("SELECT SUM(questions) q FROM ai_daily_usage").get().q,
    60,
  );
  assert.equal(
    (await f.ledger.remaining(`native:${aliceId}`)).monthlyCostMicros,
    3_000_000,
  );
});
test("uncertain sends never become refundable or resendable when monthly allowance resets", async (t) => {
  const f = fixture(t),
    input = request();
  f.now("2026-10-31T15:59:59.000Z");
  await f.ledger.reserve(input);
  await f.ledger.beforeSend(input);
  f.ledger.assertSendPeriod(input.attemptId);
  f.now("2026-10-31T16:00:00.000Z");
  assert.throws(() => f.ledger.assertSendPeriod(input.attemptId), {
    code: "DAY_CHANGED",
  });
  await f.ledger.settle(input, { billing: "unknown" });
  await denied(
    f.ledger.settle(input, { billing: "not_sent" }),
    "ATTEMPT_REPLAY",
  );
  await denied(f.ledger.beforeSend(input), "ATTEMPT_REPLAY");
  assert.equal((await f.ledger.reserve(input)).state, "unknown");
  assert.equal(
    (await f.ledger.remaining(input.principalKey)).monthlyCostMicros,
    100_000_000,
  );
  assert.equal(
    f.db.db
      .prepare(
        "SELECT day,reserved_cost_micros FROM ai_daily_usage WHERE attempt_id=?",
      )
      .get(input.attemptId).day,
    "2026-10-31",
  );
});
test("whole-round question admission is atomic and uploads do not consume its hundred questions", async (t) => {
  const f = fixture(t),
    input = request({ questions: 100 });
  const first = await f.ledger.reserve(input);
  assert.equal(first.remaining.questions, 0);
  await denied(f.ledger.reserve(request({ questions: 1 })));
  await f.ledger.reserve(request({ purpose: "upload", questions: 0 }));
  assert.equal((await f.ledger.remaining(input.principalKey)).questions, 0);
  assert.equal(
    f.db.db
      .prepare("SELECT count(*) n FROM ai_daily_usage WHERE state='reserved'")
      .get().n,
    2,
  );
});
test("concurrent whole rounds cannot both pass a stale question count", async (t) => {
  const f = fixture(t);
  const replies = await Promise.allSettled([
    f.ledger.reserve(request({ questions: 60 })),
    f.ledger.reserve(request({ questions: 60 })),
  ]);
  assert.equal(replies.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    replies.find((r) => r.status === "rejected").reason.code,
    "USAGE_LIMIT",
  );
  assert.equal((await f.ledger.remaining(`native:${aliceId}`)).questions, 40);
  assert.equal(
    f.db.db
      .prepare("SELECT count(*) n FROM ai_daily_usage WHERE state!='imported'")
      .get().n,
    1,
  );
});
test("verified account and fixed preview subjects share money but each have one question counter", async (t) => {
  const f = fixture(t);
  for (const principalKey of [
    `native:${aliceId}`,
    `native:${bobId}`,
    "legacy:admin",
    "legacy:preview",
  ]) {
    await f.ledger.reserve(request({ principalKey, questions: 100 }));
    await denied(f.ledger.reserve(request({ principalKey })));
  }
  assert.equal(
    (await f.ledger.remaining("legacy:preview")).dailyCostMicros,
    9_600_000,
  );
});
test("practice cannot borrow recognition's three yuan and all paths share the ten yuan day", async (t) => {
  const f = fixture(t);
  await f.ledger.reserve(request({ reservedCostMicros: 7_000_000 }));
  await denied(f.ledger.reserve(request({ principalKey: "legacy:preview" })));
  await f.ledger.reserve(
    request({ purpose: "upload", questions: 0, reservedCostMicros: 3_000_000 }),
  );
  await denied(
    f.ledger.reserve(
      request({ purpose: "upload", questions: 0, reservedCostMicros: 1 }),
    ),
  );
  const remaining = await f.ledger.remaining(`native:${aliceId}`);
  assert.equal(remaining.practiceCostMicros, 0);
  assert.equal(remaining.dailyCostMicros, 0);
});
test("a failed whole-round money admission does not use any of its questions", async (t) => {
  const f = fixture(t);
  await f.ledger.reserve(
    request({
      purpose: "upload",
      questions: 0,
      reservedCostMicros: 10_000_000,
    }),
  );
  await denied(f.ledger.reserve(request({ questions: 100 })));
  assert.equal((await f.ledger.remaining(`native:${aliceId}`)).questions, 100);
  assert.equal(
    f.db.db.prepare("SELECT sum(questions) n FROM ai_daily_usage").get().n,
    0,
  );
});
test("the monthly hundred yuan survives day rollover and insufficient recognition reserve stops practice", async (t) => {
  const f = fixture(t);
  f.db.db
    .prepare(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,'2026-10-13','legacy:admin','upload',?,0,99000000,99000000,'settled')",
    )
    .run(crypto.randomUUID(), "c".repeat(64));
  await denied(f.ledger.reserve(request({ reservedCostMicros: 1 })));
  await f.ledger.reserve(
    request({ purpose: "upload", questions: 0, reservedCostMicros: 1_000_000 }),
  );
  f.nextDay();
  await denied(
    f.ledger.reserve(
      request({ purpose: "upload", questions: 0, reservedCostMicros: 1 }),
    ),
  );
  assert.equal(
    (await f.ledger.remaining(`native:${aliceId}`)).totalCostMicros,
    0,
  );
  const boundary = fixture(t);
  boundary.db.db
    .prepare(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,'2026-10-13','legacy:admin','upload',?,0,96500000,96500000,'settled')",
    )
    .run(crypto.randomUUID(), "c".repeat(64));
  const normal = await boundary.ledger.reserve(
    request({ reservedCostMicros: 500_000 }),
  );
  assert.deepEqual(normal.remaining, {
    day: "2026-10-14",
    month: "2026-10",
    questions: 99,
    practiceCostMicros: 0,
    dailyCostMicros: 9_500_000,
    totalCostMicros: 3_000_000,
    monthlyCostMicros: 3_000_000,
  });
  await denied(boundary.ledger.reserve(request({ reservedCostMicros: 1 })));
  assert.deepEqual(
    await boundary.ledger.remaining(`native:${aliceId}`),
    normal.remaining,
  );
});
test("same attempt and payload replay without extra reservation; any bound identity change conflicts", async (t) => {
  const f = fixture(t),
    input = request({ questions: 8 });
  assert.equal((await f.ledger.reserve(input)).replayed, false);
  assert.equal((await f.ledger.reserve(input)).replayed, true);
  for (const change of [
    { principalKey: "legacy:preview" },
    { questions: 9 },
    { reservedCostMicros: 200_000 },
    { requestHash: "c".repeat(64) },
  ])
    await denied(
      f.ledger.reserve({ ...input, ...change }),
      "IDEMPOTENCY_CONFLICT",
    );
  assert.equal((await f.ledger.remaining(input.principalKey)).questions, 92);
  const claims = await Promise.allSettled([
    f.ledger.beforeSend(input),
    f.ledger.beforeSend(input),
  ]);
  assert.equal(claims.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    claims.find((r) => r.status === "rejected").reason.code,
    "ATTEMPT_REPLAY",
  );
});
test("known not-sent refunds questions and money once, while a reported whole-round settles actual usage once", async (t) => {
  const f = fixture(t),
    input = request({ questions: 30 });
  await f.ledger.reserve(input);
  const refund = await f.ledger.settle(input, { billing: "not_sent" });
  assert.equal(refund.remaining.questions, 100);
  assert.equal(refund.remaining.dailyCostMicros, 10_000_000);
  assert.equal(
    f.db.db
      .prepare(
        "SELECT charged_cost_micros FROM ai_daily_usage WHERE attempt_id=?",
      )
      .get(input.attemptId).charged_cost_micros,
    0,
  );
  assert.equal(
    (await f.ledger.settle(input, { billing: "not_sent" })).replayed,
    true,
  );
  await denied(f.ledger.beforeSend(input), "ATTEMPT_REPLAY");
  const next = request({ questions: 10 });
  await f.ledger.reserve(next);
  await f.ledger.beforeSend(next);
  const done = await f.ledger.settle(next, {
    billing: "reported",
    chargedCostMicros: 2080,
  });
  assert.equal(done.remaining.questions, 90);
  assert.equal(done.remaining.totalCostMicros, 100_000_000 - 2080);
  assert.equal(
    (
      await f.ledger.settle(next, {
        billing: "reported",
        chargedCostMicros: 2080,
      })
    ).replayed,
    true,
  );
  await denied(
    f.ledger.settle(next, { billing: "reported", chargedCostMicros: 2081 }),
    "ATTEMPT_REPLAY",
  );
});

test("historical not-sent rows with a nullable charge still replay as a zero-cost refund without rewriting evidence", async (t) => {
  const f = fixture(t),
    input = request();
  await f.ledger.reserve(input);
  await f.ledger.settle(input, { billing: "not_sent" });
  f.db.db
    .prepare(
      "UPDATE ai_daily_usage SET charged_cost_micros=NULL WHERE attempt_id=?",
    )
    .run(input.attemptId);
  const before = f.db.db
    .prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
    .get(input.attemptId);
  const replay = await f.ledger.settle(input, { billing: "not_sent" });
  assert.equal(replay.replayed, true);
  assert.equal(replay.remaining.dailyCostMicros, 10_000_000);
  assert.deepEqual(
    f.db.db
      .prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
      .get(input.attemptId),
    before,
  );
});
test("sent or unknown work cannot refund or resend; its monthly hold survives the reset of Beijing daily allowances", async (t) => {
  const f = fixture(t),
    input = request({ questions: 2, reservedCostMicros: 7_000_000 });
  await f.ledger.reserve(input);
  await f.ledger.beforeSend(input);
  await denied(
    f.ledger.settle(input, { billing: "not_sent" }),
    "ATTEMPT_REPLAY",
  );
  await f.ledger.settle(input, { billing: "unknown" });
  const stored = f.db.db
    .prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
    .get(input.attemptId);
  const replay = await f.ledger.reserve(input);
  assert.equal(replay.replayed, true);
  assert.equal(replay.state, "unknown");
  assert.deepEqual(
    f.db.db
      .prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
      .get(input.attemptId),
    stored,
  );
  await denied(f.ledger.beforeSend(input), "ATTEMPT_REPLAY");
  f.nextDay();
  await denied(f.ledger.beforeSend(input), "ATTEMPT_REPLAY");
  const remaining = await f.ledger.remaining(input.principalKey);
  assert.equal(remaining.questions, 100);
  assert.equal(remaining.practiceCostMicros, 7_000_000);
  assert.equal(remaining.dailyCostMicros, 10_000_000);
  assert.equal(remaining.totalCostMicros, 93_000_000);
});
test("queued work cannot use yesterday's permit; a confirmed not-sent attempt reuses its ID once with fresh daily metadata", async (t) => {
  const f = fixture(t),
    input = request({ questions: 100 });
  f.now("2026-10-14T15:59:59Z");
  assert.equal((await f.ledger.reserve(input)).day, "2026-10-14");
  f.now("2026-10-14T16:00:00Z");
  await denied(f.ledger.beforeSend(input), "DAY_CHANGED");
  const remaining = await f.ledger.remaining(input.principalKey);
  assert.equal(remaining.day, "2026-10-15");
  assert.equal(remaining.questions, 100);
  assert.equal(remaining.dailyCostMicros, 10_000_000);
  assert.equal(remaining.totalCostMicros, 99_900_000);
  await f.ledger.settle(input, {
    billing: "not_sent",
    resultHash: "d".repeat(64),
  });
  const stopped = f.db.db
    .prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
    .get(input.attemptId);
  assert.equal(stopped.state, "not_sent");
  assert.equal(stopped.result_hash, "d".repeat(64));
  const restarted = await f.ledger.reserve(input);
  assert.equal(restarted.replayed, false);
  assert.equal(restarted.state, "reserved");
  assert.equal(restarted.day, "2026-10-15");
  assert.equal(restarted.remaining.questions, 0);
  assert.equal(restarted.remaining.totalCostMicros, 99_900_000);
  assert.equal((await f.ledger.reserve(input)).replayed, true);
  assert.deepEqual(
    {
      ...f.db.db
        .prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
        .get(input.attemptId),
    },
    {
      ...stopped,
      day: "2026-10-15",
      state: "reserved",
      charged_cost_micros: null,
      reserved_at: "2026-10-14T16:00:00.000Z",
      sent_at: null,
      settled_at: null,
      result_hash: null,
    },
  );
  assert.equal(
    f.db.db
      .prepare("SELECT count(*) n FROM ai_daily_usage WHERE attempt_id=?")
      .get(input.attemptId).n,
    1,
  );
});
test("a not-sent attempt cannot bypass a full daily quota or lose its terminal metadata when readmission is refused", async (t) => {
  const f = fixture(t),
    input = request({ questions: 40 });
  await f.ledger.reserve(input);
  await f.ledger.settle(input, {
    billing: "not_sent",
    resultHash: "d".repeat(64),
  });
  const stopped = f.db.db
    .prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
    .get(input.attemptId);
  f.now("2026-10-14T12:01:00Z");
  await f.ledger.reserve(request({ questions: 100 }));
  const remaining = await f.ledger.remaining(input.principalKey);
  assert.equal(remaining.questions, 0);
  await denied(f.ledger.reserve(input));
  assert.deepEqual(
    f.db.db
      .prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
      .get(input.attemptId),
    stopped,
  );
  assert.deepEqual(await f.ledger.remaining(input.principalKey), remaining);
});
test("a real quota update failure rolls back its prepared row and leaves imported history unchanged", async (t) => {
  const f = fixture(t),
    input = request();
  const old = f.db.db
    .prepare("SELECT payload FROM workbench_snapshot")
    .get().payload;
  f.db.db.exec(
    "CREATE TRIGGER synthetic_usage_abort BEFORE UPDATE OF state ON ai_daily_usage WHEN NEW.state='reserved' BEGIN SELECT RAISE(ABORT,'SYNTHETIC_TRANSACTION_FAILURE'); END",
  );
  await denied(f.ledger.reserve(input), "UNAVAILABLE");
  assert.equal(
    f.db.db.prepare("SELECT payload FROM workbench_snapshot").get().payload,
    old,
  );
  assert.equal(
    f.db.db
      .prepare("SELECT count(*) n FROM ai_daily_usage WHERE state!='imported'")
      .get().n,
    0,
  );
  assert.equal((await f.ledger.remaining(input.principalKey)).questions, 100);
});
test("settlement restores the persisted binding but refuses a changed opaque hash or stored principal without releasing the hold", async (t) => {
  const f = fixture(t),
    input = request({ questions: 3 });
  await f.ledger.reserve(input);
  await f.ledger.beforeSend(input);
  assert.deepEqual(
    await f.ledger.settlementRequest(input.attemptId, input.requestHash),
    input,
  );
  await denied(
    f.ledger.settlementRequest(input.attemptId, "c".repeat(64)),
    "IDEMPOTENCY_CONFLICT",
  );
  f.db.db
    .prepare(
      "UPDATE ai_daily_usage SET principal_key='legacy:preview' WHERE attempt_id=?",
    )
    .run(input.attemptId);
  await denied(
    f.ledger.settlementRequest(input.attemptId, input.requestHash),
    "IDEMPOTENCY_CONFLICT",
  );
  const stored = f.db.db
    .prepare(
      "SELECT state,reserved_cost_micros,charged_cost_micros FROM ai_daily_usage WHERE attempt_id=?",
    )
    .get(input.attemptId);
  assert.deepEqual(
    { ...stored },
    { state: "sent", reserved_cost_micros: 100_000, charged_cost_micros: null },
  );
});
test("missing and malformed old pool state never become a fabricated zero baseline", async (t) => {
  for (const value of [
    null,
    "{}",
    "not-json",
    JSON.stringify(empty()) + " ".repeat(1_000_000),
  ]) {
    const f = fixture(t);
    f.db.db.exec("DELETE FROM workbench_snapshot");
    if (value !== null)
      f.db.db
        .prepare(
          "INSERT INTO workbench_snapshot VALUES('stage2-budget:platform-ai-budget',?)",
        )
        .run(value);
    await denied(f.ledger.reserve(request()), "UNAVAILABLE");
    assert.equal(
      f.db.db.prepare("SELECT count(*) n FROM ai_daily_usage").get().n,
      0,
    );
  }
});
test("zero-question followups spend practice money, and conservative old practice import never blocks question-free uploads", async (t) => {
  const f = fixture(t),
    old = empty();
  old.reservations = [1, 2].map(() => ({
    attemptId: crypto.randomUUID(),
    resource: { kind: "learning_session", id: crypto.randomUUID() },
    ownerId: aliceId,
    payloadHash: "a".repeat(64),
    sourceFingerprint: "a".repeat(64),
    budgetStage: "standard",
    model: "deepseek-flash",
    inputBytes: 100,
    maxOutputTokens: 100,
    requestHash: "a".repeat(64),
    reservedCostMicros: 100_000,
    reservedAt: "2026-10-14T12:00:00Z",
    dispatchedAt: null,
    settledAt: null,
    state: "reserved",
    resultHash: null,
  }));
  for (const r of old.reservations)
    r.requestHash = await code.requestHash(code.parseBudgetRequest(r));
  f.db.db
    .prepare("UPDATE workbench_snapshot SET payload=?")
    .run(JSON.stringify(old));
  assert.equal((await f.ledger.remaining(`native:${aliceId}`)).questions, 0);
  await denied(f.ledger.reserve(request()));
  await f.ledger.reserve(request({ purpose: "upload", questions: 0 }));
  await f.ledger.reserve(request({ purpose: "practice", questions: 0 }));
  const remaining = await f.ledger.remaining(`native:${aliceId}`);
  assert.equal(remaining.questions, 0);
  assert.equal(remaining.practiceCostMicros, 6_700_000);
  assert.equal(remaining.dailyCostMicros, 9_600_000);
});
test("FiniteBudgetGuard admits native practice and upload in the authoritative table, validates dispatch time, and settles once without rewriting import history", async (t) => {
  const f = fixture(t),
    intakeId = crypto.randomUUID(),
    sessionId = crypto.randomUUID();
  let allowExecution = true;
  const guard = finiteGuard(f, { intakeId, sessionId }, async (input) => {
    assert.equal(
      allowExecution,
      true,
      "settling an already sent charge must not reauthorize cancelled execution",
    );
    return {
      principalKey: `native:${aliceId}`,
      questions: input.resource ? 2 : 0,
    };
  });
  const binding = await code.platformBudgetGuardBinding(guard, f.db);
  f.db.db
    .prepare("UPDATE workbench_snapshot SET payload=?")
    .run(JSON.stringify({ ...empty(), policyHash: binding.policyHash }));
  const importedSnapshot = f.db.db
    .prepare("SELECT payload FROM workbench_snapshot")
    .get().payload;
  const base = {
    operationId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    budgetStage: "standard",
    model: "deepseek-flash",
    inputBytes: 100,
    maxOutputTokens: 100,
  };
  const approval = await guard.approveResourceRequest({
    ...base,
    resource: { kind: "learning_session", id: sessionId },
    ownerId: aliceId,
    payloadHash: "c".repeat(64),
    sourceFingerprint: "d".repeat(64),
  });
  assert.equal(approval.approved, true);
  await guard.approveRequest({
    ...base,
    attemptId: crypto.randomUUID(),
    intakeId,
  });
  assert.equal((await f.ledger.remaining(`native:${aliceId}`)).questions, 98);
  assert.equal(
    (await f.ledger.remaining(`native:${aliceId}`)).dailyCostMicros,
    8_000_000,
  );
  const start = {
    attemptId: base.attemptId,
    operationId: base.operationId,
    provider: "deepseek",
    model: "deepseek-flash",
    approvalId: approval.approvalId,
    reservedCostMicros: approval.reservedCostMicros,
    startedAt: "2026-10-14T12:00:00Z",
    resource: { kind: "learning_session", id: sessionId },
    ownerId: aliceId,
    payloadHash: "c".repeat(64),
    sourceFingerprint: "d".repeat(64),
  };
  let sends = 0,
    settlements = 0;
  const ledger = guard.wrapResourceLedger({
    async begin() {},
    async beforeSend() {
      sends++;
    },
    async finish() {
      settlements++;
    },
  });
  await ledger.begin(start);
  await ledger.beforeSend(start);
  allowExecution = false;
  const result = {
    ...start,
    completedAt: "2026-10-14T12:00:00Z",
    outcome: "succeeded",
    billing: "reported",
    usage: {
      promptTokens: 1000,
      completionTokens: 10,
      totalTokens: 1010,
      cacheHitTokens: 0,
      cacheMissTokens: 1000,
      reasoningTokens: null,
      model: "deepseek-flash",
      provider: "deepseek",
    },
    providerRequestId: "synthetic-quota-response",
  };
  const dispatchedAt = f.db.db
    .prepare("SELECT sent_at FROM ai_daily_usage WHERE attempt_id=?")
    .get(start.attemptId).sent_at;
  f.db.db
    .prepare(
      "UPDATE ai_daily_usage SET sent_at='not-a-date' WHERE attempt_id=?",
    )
    .run(start.attemptId);
  await assert.rejects(ledger.finish(result), { name: "ZodError" });
  assert.equal(settlements, 0);
  assert.equal(
    (await f.ledger.remaining(`native:${aliceId}`)).totalCostMicros,
    98_000_000,
  );
  assert.deepEqual(
    {
      ...f.db.db
        .prepare(
          "SELECT state,charged_cost_micros FROM ai_daily_usage WHERE attempt_id=?",
        )
        .get(start.attemptId),
    },
    { state: "sent", charged_cost_micros: null },
  );
  // Restore captured synthetic metadata to preserve the original success/replay checks.
  f.db.db
    .prepare("UPDATE ai_daily_usage SET sent_at=? WHERE attempt_id=?")
    .run(dispatchedAt, start.attemptId);
  await ledger.finish(result);
  await ledger.finish(result);
  assert.equal(sends, 1);
  assert.equal(settlements, 2);
  const stored = f.db.db
    .prepare(
      "SELECT state,charged_cost_micros FROM ai_daily_usage WHERE attempt_id=?",
    )
    .get(start.attemptId);
  assert.deepEqual(
    { ...stored },
    { state: "settled", charged_cost_micros: 2080 },
  );
  assert.equal(
    f.db.db.prepare("SELECT payload FROM workbench_snapshot").get().payload,
    importedSnapshot,
  );
  assert.equal(
    (await f.ledger.remaining(`native:${aliceId}`)).totalCostMicros,
    100_000_000 - 1_000_000 - 2080,
  );
});
// Synthetic policy bounds; real SQLite admission, no provider or HTTP port.
test("every finite policy cap admits its exact bound, replays once, and refuses a new round without an audit begin or quota row", async (t) => {
  for (const [field, limit, budgetStage] of [
    ["maxDailyCostMicros", 1_000_000, "standard"],
    ["maxTotalCostMicros", 1_000_000, "standard"],
    ["maxCalls", 1, "standard"],
    ["maxAcceptanceCostMicros", 1_000_000, "acceptance"],
  ]) {
    const f = fixture(t),
      intakeId = crypto.randomUUID();
    const guard = finiteGuard(
      f,
      { intakeId, sessionId: crypto.randomUUID(), [field]: limit },
      async () => ({ principalKey: `native:${aliceId}`, questions: 0 }),
    );
    const input = {
      attemptId: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      intakeId,
      budgetStage,
      model: "deepseek-flash",
      inputBytes: 100,
      maxOutputTokens: 100,
    };
    const approval = await guard.approveRequest(input);
    assert.equal(approval.approved, true, field);
    assert.deepEqual(await guard.approveRequest(input), approval, field);
    let begins = 0;
    const audit = guard.wrapLedger({
      async begin() {
        begins++;
      },
      async finish() {
        assert.fail("a refused quota must not settle an unsent call");
      },
    });
    const start = {
      attemptId: input.attemptId,
      operationId: input.operationId,
      intakeId,
      startedAt: "2026-10-14T12:00:00Z",
      provider: "deepseek",
      model: "deepseek-flash",
      approvalId: approval.approvalId,
      reservedCostMicros: approval.reservedCostMicros,
    };
    await audit.begin(start);
    const before = await f.ledger.remaining(`native:${aliceId}`),
      next = {
        ...input,
        attemptId: crypto.randomUUID(),
        operationId: crypto.randomUUID(),
      };
    await assert.rejects(
      guard.approveRequest(next),
      { code: "USAGE_LIMIT", status: 429 },
      field,
    );
    await assert.rejects(
      audit.begin({
        ...start,
        attemptId: next.attemptId,
        operationId: next.operationId,
      }),
      { code: "UNAVAILABLE" },
      field,
    );
    assert.equal(begins, 1, field);
    assert.equal(
      f.db.db
        .prepare(
          "SELECT count(*) n FROM ai_daily_usage WHERE state!='imported'",
        )
        .get().n,
      1,
      field,
    );
    assert.equal(
      f.db.db
        .prepare("SELECT count(*) n FROM ai_daily_usage WHERE attempt_id=?")
        .get(next.attemptId).n,
      0,
      field,
    );
    assert.deepEqual(
      await f.ledger.remaining(`native:${aliceId}`),
      before,
      field,
    );
  }
});
test("first import preserves a genuine synthetic request hash, prior attempts and acceptance stage; duplicate history never becomes a cheaper baseline", async (t) => {
  for (const [field, limit, budgetStage] of [
    ["maxCalls", 2, "standard"],
    ["maxAcceptanceCostMicros", 2_000_000, "acceptance"],
  ]) {
    const f = fixture(t),
      intakeId = crypto.randomUUID();
    const guard = finiteGuard(
      f,
      { intakeId, sessionId: crypto.randomUUID(), [field]: limit },
      async () => ({ principalKey: `native:${aliceId}`, questions: 0 }),
    );
    const binding = await code.platformBudgetGuardBinding(guard, f.db);
    const historicalRequest = {
      attemptId: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      intakeId,
      budgetStage,
      model: "deepseek-flash",
      inputBytes: 100,
      maxOutputTokens: 100,
    };
    const historicalHash = await code.requestHash(historicalRequest);
    const historical = {
      ...historicalRequest,
      requestHash: historicalHash,
      reservedCostMicros: 1_000_000,
      chargedCostMicros: 1_000_000,
      reservedAt: "2026-10-13T12:00:00Z",
      dispatchedAt: "2026-10-13T12:00:00Z",
      settledAt: "2026-10-13T12:00:00Z",
      state: "consumed",
      resultHash: "d".repeat(64),
    };
    const snapshot = JSON.stringify({
      ...empty(),
      policyHash: binding.policyHash,
      reservations: [historical],
    });
    f.db.db.prepare("UPDATE workbench_snapshot SET payload=?").run(snapshot);
    await f.ledger.remaining(`native:${aliceId}`);
    const imported = await f.ledger.settlementRequest(
      historical.attemptId,
      historicalHash,
    );
    assert.equal(imported.requestHash, historicalHash, field);
    assert.equal(imported.reservedCostMicros, 1_000_000, field);
    assert.deepEqual(
      JSON.parse(imported.budgetBinding).request,
      historicalRequest,
      field,
    );
    assert.equal(
      f.db.db
        .prepare("SELECT request_hash FROM ai_daily_usage WHERE attempt_id=?")
        .get(historical.attemptId).request_hash,
      await code.requestHash(imported),
      field,
    );
    const next = {
      ...historicalRequest,
      attemptId: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
    };
    assert.equal((await guard.approveRequest(next)).approved, true, field);
    const before = await f.ledger.remaining(`native:${aliceId}`);
    assert.equal(
      f.db.db.prepare("SELECT payload FROM workbench_snapshot").get().payload,
      snapshot,
      field,
    );
    f.db.db.exec("DELETE FROM workbench_snapshot");
    await assert.rejects(
      guard.approveRequest({
        ...next,
        attemptId: crypto.randomUUID(),
        operationId: crypto.randomUUID(),
      }),
      { code: "USAGE_LIMIT", status: 429 },
      field,
    );
    assert.equal(
      f.db.db
        .prepare(
          "SELECT count(*) n FROM ai_daily_usage WHERE state!='imported'",
        )
        .get().n,
      2,
      field,
    );
    assert.deepEqual(
      await f.ledger.remaining(`native:${aliceId}`),
      before,
      field,
    );
    if (field === "maxCalls") {
      for (const [risk, reservations] of [
        ["duplicate attempt", [historical, { ...historical }]],
        ["request hash", [{ ...historical, requestHash: "a".repeat(64) }]],
        [
          "charge/state",
          [
            {
              ...historical,
              state: "reserved",
              resultHash: null,
              settledAt: null,
            },
          ],
        ],
        ["result/state", [{ ...historical, resultHash: null }]],
        [
          "time order",
          [{ ...historical, dispatchedAt: "2026-10-13T11:59:59Z" }],
        ],
      ]) {
        const malformed = fixture(t);
        malformed.db.db
          .prepare("UPDATE workbench_snapshot SET payload=?")
          .run(JSON.stringify({ ...empty(), reservations }));
        await assert.rejects(
          malformed.ledger.remaining(`native:${aliceId}`),
          { code: "UNAVAILABLE", status: 503 },
          risk,
        );
        assert.equal(
          malformed.db.db.prepare("SELECT count(*) n FROM ai_daily_usage").get()
            .n,
          0,
          risk,
        );
      }
    }
  }
});

test("external accounting keeps historical rows, enforces 100 questions and fences unknown delivery without any money reservation", async (t) => {
  const f = fixture(t, { disableMonetaryLimits: true });
  f.now("2026-12-22T04:00:00Z");
  const principalKey = "native:" + aliceId;
  f.db.db
    .prepare(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES('old','2026-12-22',?,'upload',?,0,100000000,100000000,'settled')",
    )
    .run(principalKey, "c".repeat(64));
  const sessionId = crypto.randomUUID();
  let questions = 100;
  const guard = new code.RuntimePlatformBudgetGuard({
    externalAccounting: true,
    policy: {
      ...code.RUNTIME_PLATFORM_BUDGET_POLICY,
      resourceScopes: [{ kind: "learning_session", id: sessionId }],
    },
    store: new code.D1BudgetStateStore(f.db),
    now: () => f.clock(),
    dailyUsage: {
      ledger: f.ledger,
      resolve: async () => ({ principalKey, questions }),
    },
  });
  const input = {
    attemptId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    resource: { kind: "learning_session", id: sessionId },
    ownerId: aliceId,
    payloadHash: "c".repeat(64),
    sourceFingerprint: "d".repeat(64),
    model: "deepseek-flash",
    inputBytes: 100,
    maxOutputTokens: 100,
  };
  const approval = await guard.approveResourceRequest(input);
  assert.equal(approval.reservedCostMicros, 0);
  const row = f.db.db
    .prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
    .get(input.attemptId);
  assert.equal(JSON.parse(row.budget_binding).accounting, "external");
  const request = await f.ledger.settlementRequest(
    input.attemptId,
    await code.requestHash(
      code.parseBudgetRequest(JSON.parse(row.budget_binding).request),
    ),
  );
  await f.ledger.beforeSend(request);
  await f.ledger.settle(request, {
    billing: "unknown",
    resultHash: "a".repeat(64),
  });
  assert.equal(await guard.approveResourceRequest(input), null);
  await denied(f.ledger.beforeSend(request), "ATTEMPT_REPLAY");
  questions = 1;
  await denied(
    guard.approveResourceRequest({ ...input, attemptId: crypto.randomUUID() }),
  );
  assert.equal((await f.ledger.remaining(principalKey)).questions, 0);
  assert.equal((await f.ledger.remaining("native:" + bobId)).questions, 100);
  assert.equal(
    f.db.db
      .prepare(
        "SELECT charged_cost_micros n FROM ai_daily_usage WHERE attempt_id='old'",
      )
      .get().n,
    100000000,
  );
});
