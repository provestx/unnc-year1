// Disposable SQLite executes production quota SQL; no provider or network calls.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteD1, aliceId } from "./stage2-intake-storage-helper.mjs";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-budget-window-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
await createRequire(require.resolve("wrangler/package.json"))("esbuild").build({
  stdin: {
    contents:
      'export * from "./cloud/intake/daily-usage.ts";export * from "./cloud/intake/budget.ts";export * from "./cloud/intake/quota-window.ts";export { requestHash } from "./lib/intake/primitives.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "budget.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const code = await import(pathToFileURL(path.join(temp, "budget.mjs")));
const principalKey = `native:${aliceId}`;
const start = Date.parse(code.TEMPORARY_QUOTA_START);
const until = Date.parse(code.TEMPORARY_QUOTA_UNTIL);
const request = (overrides = {}) => ({
  principalKey,
  attemptId: crypto.randomUUID(),
  requestHash: "b".repeat(64),
  purpose: "practice",
  questions: 1,
  reservedCostMicros: 1_000_000,
  ...overrides,
});
function fixture(
  t,
  initial = "2026-11-02T15:00:00Z",
  settledUsdLimits = false,
) {
  const db = sqliteD1(),
    trace = [];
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
  const empty = JSON.stringify({
    schemaVersion: "platform-ai-budget-v2",
    policyHash: "a".repeat(64),
    revision: 0,
    reservations: [],
  });
  db.db
    .prepare(
      "INSERT INTO workbench_snapshot VALUES('stage2-budget:platform-ai-budget',?)",
    )
    .run(empty);
  // Test the actual SQLite built-in before substituting only its current clock.
  assert.equal(
    db.db.prepare("SELECT typeof(unixepoch('now')) t").get().t,
    "integer",
  );
  assert.equal(
    db.db.prepare("SELECT unixepoch(?) t").get(code.TEMPORARY_QUOTA_UNTIL).t,
    until / 1000,
  );
  let now = new Date(initial),
    sqlNow = now.getTime(),
    beforeBatch,
    afterBatch,
    beforeFirst;
  db.db.function("unixepoch", (value) => {
    assert.equal(value, "now");
    return Math.floor(sqlNow / 1000);
  });
  const prepare = db.prepare,
    batch = db.batch;
  db.prepare = (sql) => {
    const wrap = (statement) => ({
      ...statement,
      bind(...args) {
        return wrap(statement.bind(...args));
      },
      async first() {
        trace.push(sql);
        await beforeFirst?.(sql);
        return statement.first();
      },
    });
    return wrap(prepare(sql));
  };
  db.batch = async (statements) => {
    trace.push(...statements.map((s) => s.sql));
    await beforeBatch?.(statements);
    const result = await batch(statements);
    await afterBatch?.(statements);
    return result;
  };
  const ledger = new code.D1DailyUsage(db, {
    now: () => now,
    settledUsdLimits,
  });
  return {
    db,
    ledger,
    trace,
    clock(value) {
      now = new Date(value);
      sqlNow = now.getTime();
    },
    sqlClock(value) {
      sqlNow = new Date(value).getTime();
    },
    onBatch(fn) {
      beforeBatch = fn;
    },
    onAfterBatch(fn) {
      afterBatch = fn;
    },
    onFirst(fn) {
      beforeFirst = fn;
    },
    async seed(r, state = "unknown", day = "2026-11-02") {
      db.db
        .prepare(
          "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,?,?,?,?,?,?,?,?)",
        )
        .run(
          r.attemptId,
          day,
          r.principalKey,
          r.purpose,
          await code.requestHash(r),
          r.questions,
          r.reservedCostMicros,
          state === "settled" ? r.reservedCostMicros : null,
          state,
        );
    },
    row(r) {
      return db.db
        .prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
        .get(r.attemptId);
    },
  };
}
const denied = (promise, value = "USAGE_LIMIT") =>
  assert.rejects(promise, { code: value });

test("USD settled-only admission keeps thresholds, replay safety and Beijing reset", async (t) => {
  const f = fixture(t, "2026-11-30T15:59:59Z", true);
  const makeUsd = (cost = 1_000_000) => {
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
  const uncertain = makeUsd();
  await f.ledger.reserve(uncertain);
  await f.ledger.beforeSend(uncertain);
  await f.ledger.settle(uncertain, { billing: "unknown" });
  assert.equal((await f.ledger.reserve(uncertain)).state, "unknown");
  const seed = makeUsd(4_900_000);
  await f.ledger.reserve(seed);
  await f.ledger.beforeSend(seed);
  await f.ledger.settle(seed, {
    billing: "reported",
    chargedCostMicros: 4_900_000,
  });
  const one = makeUsd(),
    two = makeUsd();
  const both = await Promise.all([
    f.ledger.reserve(one),
    f.ledger.reserve(two),
  ]);
  assert.deepEqual(
    both.map((r) => r.state),
    ["reserved", "reserved"],
  );
  await f.ledger.beforeSend(one);
  await f.ledger.settle(one, {
    billing: "reported",
    chargedCostMicros: 100_000,
  });
  await denied(f.ledger.reserve(makeUsd()));
  await f.ledger.beforeSend(two);
  await f.ledger.settle(two, { billing: "unknown" });
  assert.equal((await f.ledger.reserve(two)).state, "unknown");
  f.clock("2026-11-30T16:00:00Z");
  assert.equal((await f.ledger.reserve(makeUsd())).state, "reserved");
});

test("USD settled-only admission permits concurrent requests to settle above the daily threshold", async (t) => {
  const f = fixture(t, "2026-11-30T12:00:00Z", true);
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
  const seed = makeUsd(4_900_000);
  await f.ledger.reserve(seed);
  await f.ledger.beforeSend(seed);
  await f.ledger.settle(seed, {
    billing: "reported",
    chargedCostMicros: 4_900_000,
  });
  const pending = [makeUsd(1_000_000), makeUsd(1_000_000)];
  assert.deepEqual(
    (await Promise.all(pending.map((item) => f.ledger.reserve(item)))).map(
      (item) => item.state,
    ),
    ["reserved", "reserved"],
  );
  for (const item of pending) {
    await f.ledger.beforeSend(item);
    await f.ledger.settle(item, {
      billing: "reported",
      chargedCostMicros: 1_000_000,
    });
  }
  const total = f.db.db
    .prepare(
      "SELECT SUM(charged_cost_micros) AS total FROM ai_daily_usage WHERE state='settled'",
    )
    .get().total;
  assert.equal(
    total,
    6_900_000,
    "settled-only admission is a threshold, not a strict reservation ceiling",
  );
});

test("D1 USD settled-only mode can settle concurrent admissions beyond the daily threshold", async (t) => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "synthetic-usd-budget" },
    d1Persist: false,
    outboundService: () => {
      throw Error("OUTBOUND_DISABLED");
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await db.exec(
    "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
  );
  const migration = fs
    .readFileSync(
      path.join(app, "cloud/migrations/0012-ai-daily-usage.sql"),
      "utf8",
    )
    .replace(/^--.*$/gm, "");
  for (const statement of migration
    .split(";")
    .map((item) => item.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
  await db
    .prepare("INSERT INTO workbench_snapshot VALUES(?,?)")
    .bind(
      "stage2-budget:platform-ai-budget",
      JSON.stringify({
        schemaVersion: "platform-ai-budget-v2",
        policyHash: "a".repeat(64),
        revision: 0,
        reservations: [],
      }),
    )
    .run();
  const ledger = new code.D1DailyUsage(db, {
    now: () => new Date("2026-11-30T12:00:00Z"),
    settledUsdLimits: true,
  });
  const usd = (cost) => {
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
  const seed = usd(4_900_000);
  await ledger.reserve(seed);
  await ledger.beforeSend(seed);
  await ledger.settle(seed, {
    billing: "reported",
    chargedCostMicros: 4_900_000,
  });
  const pending = [usd(1_000_000), usd(1_000_000)];
  assert.deepEqual(
    (await Promise.all(pending.map((item) => ledger.reserve(item)))).map(
      (item) => item.state,
    ),
    ["reserved", "reserved"],
  );
  for (const item of pending) {
    await ledger.beforeSend(item);
    await ledger.settle(item, {
      billing: "reported",
      chargedCostMicros: 1_000_000,
    });
  }
  const total = await db
    .prepare(
      "SELECT SUM(charged_cost_micros) AS total FROM ai_daily_usage WHERE state='settled'",
    )
    .first();
  assert.equal(total.total, 6_900_000);
});

test("USD monthly threshold checks only settled records in the Beijing month", async (t) => {
  const f = fixture(t, "2026-11-30T12:00:00Z", true);
  await f.ledger.remaining(principalKey);
  const insert = f.db.db.prepare(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state,budget_binding) VALUES(?,?,?,'upload',?,0,?,?,'settled',?)",
  );
  const cost = 100_000_000;
  insert.run(
    crypto.randomUUID(),
    "2026-11-01",
    principalKey,
    "a".repeat(64),
    cost,
    cost,
    JSON.stringify({ request: { budgetCurrency: "USD" } }),
  );
  const attemptId = crypto.randomUUID();
  const next = request({
    attemptId,
    purpose: "upload",
    questions: 0,
    budgetBinding: code.encodeBudgetBinding({
      attemptId,
      intakeId: crypto.randomUUID(),
      budgetStage: "standard",
      model: "gpt-6-luna",
      budgetCurrency: "USD",
      quoteCostMicros: 1_000_000,
      inputBytes: 1,
      maxOutputTokens: 1,
    }),
  });
  await denied(f.ledger.reserve(next));
  f.clock("2026-11-30T16:00:00Z");
  assert.equal((await f.ledger.reserve(next)).state, "reserved");
});

test("fixed window has exact start/end, no runtime extension, and normal constants stay intact", () => {
  assert.equal(code.TEMPORARY_QUOTA_START, "2026-11-01T16:00:00.000Z");
  assert.equal(code.TEMPORARY_QUOTA_UNTIL, "2026-11-03T16:00:00.000Z");
  for (const [time, expected] of [
    [start - 1, false],
    [start, true],
    [until - 1, true],
    [until, false],
    [until + 1, false],
  ])
    assert.equal(code.temporaryQuotaActive(new Date(time)), expected);
  assert.equal(code.temporaryQuotaActive(new Date(NaN)), false);
  assert.equal(
    code.RUNTIME_PLATFORM_BUDGET_POLICY.maxDailyCostMicros,
    10_000_000,
  );
  assert.equal(
    code.RUNTIME_PLATFORM_BUDGET_POLICY.maxTotalCostMicros,
    100_000_000,
  );
  assert.equal(
    code.RUNTIME_PLATFORM_BUDGET_POLICY.perCallCostMicros,
    1_000_000,
  );
});

test("active window lifts cumulative money/questions but preserves old unknowns and fixed reservation", async (t) => {
  const f = fixture(t),
    old = request({ reservedCostMicros: 100_000_000, questions: 100 });
  await f.seed(old);
  const previous = f.row(old),
    r = request();
  const receipt = await f.ledger.reserve(r);
  assert.equal(receipt.state, "reserved");
  assert.equal(
    receipt.remaining.temporaryUnlimitedUntil,
    code.TEMPORARY_QUOTA_UNTIL,
  );
  assert.equal(receipt.remaining.dailyCostMicros, 0);
  assert.equal(receipt.remaining.monthlyCostMicros, 0);
  assert.equal(receipt.remaining.questions, 0);
  assert.equal(f.row(r).reserved_cost_micros, 1_000_000);
  f.clock(code.TEMPORARY_QUOTA_UNTIL);
  const remaining = await f.ledger.remaining(principalKey);
  assert.equal(remaining.temporaryUnlimitedUntil, undefined);
  assert.equal(remaining.monthlyCostMicros, 0);
  await denied(f.ledger.reserve(request()));
  await denied(f.ledger.beforeSend(r), "DAY_CHANGED");
  await denied(f.ledger.beforeSend(old), "ATTEMPT_REPLAY");
  await denied(f.ledger.settle(old, { billing: "not_sent" }), "ATTEMPT_REPLAY");
  assert.deepEqual(f.row(old), previous);
});

test("atomic SQL refuses a queued reservation crossing expiry even with stale active app clock", async (t) => {
  const f = fixture(t, new Date(until - 1).toISOString()),
    r = request();
  await f.seed(request({ reservedCostMicros: 100_000_000 }));
  f.onBatch((statements) => {
    if (
      statements.some((s) =>
        s.sql.startsWith("UPDATE ai_daily_usage SET state='reserved'"),
      )
    )
      f.sqlClock(code.TEMPORARY_QUOTA_UNTIL);
  });
  await denied(f.ledger.reserve(r));
  assert.equal(f.row(r), undefined);
});

test("either inactive app clock or inactive database clock refuses extra allowance", async (t) => {
  for (const appTime of [
    new Date(start - 1).toISOString(),
    new Date(until).toISOString(),
  ]) {
    const f = fixture(t, appTime);
    await f.seed(request({ reservedCostMicros: 100_000_000 }));
    f.sqlClock(new Date(start + 1).toISOString());
    await denied(f.ledger.reserve(request()));
  }
  const f = fixture(t);
  await f.seed(request({ reservedCostMicros: 100_000_000 }));
  f.sqlClock(new Date(start - 1).toISOString());
  await denied(f.ledger.reserve(request()));
});

test("deterministic question-only practice uses the same atomic expiring allowance", async (t) => {
  const f = fixture(t),
    r = request({ reservedCostMicros: 0, questions: 100 });
  await f.seed(r, "settled");
  const raw = () => ({
    principalKey,
    attemptId: crypto.randomUUID(),
    requestHash: "c".repeat(64),
    questions: 1,
  });
  await f.ledger.deterministicPractice(raw(), "d".repeat(64));
  f.onBatch((statements) => {
    if (statements.some((s) => s.sql.includes("SELECT ?,?,?,'practice'")))
      f.sqlClock(code.TEMPORARY_QUOTA_UNTIL);
  });
  await denied(f.ledger.deterministicPractice(raw(), "d".repeat(64)));
});

test("beforeSend atomic write and final synchronous transport gate both stop expired window permits", async (t) => {
  const f = fixture(t, new Date(until - 1).toISOString()),
    r = request();
  await f.ledger.reserve(r);
  f.onBatch((statements) => {
    if (
      statements.some((s) =>
        s.sql.startsWith("UPDATE ai_daily_usage SET state='sent'"),
      )
    )
      f.sqlClock(code.TEMPORARY_QUOTA_UNTIL);
  });
  await denied(f.ledger.beforeSend(r), "ATTEMPT_REPLAY");
  assert.equal(f.row(r).state, "reserved");
  assert.equal(f.row(r).sent_at, null);
  f.onBatch(undefined);
  f.clock(new Date(until - 1).toISOString());
  await f.ledger.beforeSend(r);
  f.ledger.assertSendPeriod(r.attemptId);
  f.clock(code.TEMPORARY_QUOTA_UNTIL);
  assert.throws(() => f.ledger.markTransportStarted(r.attemptId), {
    code: "DAY_CHANGED",
  });
  await f.ledger.confirmNotSent(r);
  await f.ledger.settle(r, { billing: "not_sent" });
  assert.equal(f.row(r).state, "not_sent");
});

test("a transport already started before expiry remains unknown and never refundable or resendable", async (t) => {
  const f = fixture(t),
    r = request();
  await f.ledger.reserve(r);
  await f.ledger.beforeSend(r);
  f.ledger.markTransportStarted(r.attemptId);
  f.clock(code.TEMPORARY_QUOTA_UNTIL);
  await denied(f.ledger.confirmNotSent(r), "ATTEMPT_REPLAY");
  await f.ledger.settle(r, { billing: "unknown" });
  const previous = f.row(r);
  await denied(f.ledger.settle(r, { billing: "not_sent" }), "ATTEMPT_REPLAY");
  assert.equal((await f.ledger.reserve(r)).state, "unknown");
  assert.deepEqual(f.row(r), previous);
});

test("successful boot is shared once and internal receipts skip unused SUM without skipping write verification", async (t) => {
  const f = fixture(t, "2026-10-14T12:00:00Z"),
    r = request();
  await f.ledger.reserve(r, undefined, false);
  await f.ledger.beforeSend(r, undefined, false);
  await f.ledger.settle(
    r,
    { billing: "reported", chargedCostMicros: 42 },
    false,
  );
  const markers = f.trace.filter(
    (s) =>
      s.startsWith("SELECT *,attempt_id") && s.includes("WHERE attempt_id=?"),
  );
  const verifiers = f.trace.filter((s) => s.includes("AS verified"));
  assert.equal(verifiers.length, 5);
  assert.equal(
    verifiers.filter((s) => s.includes("DISPATCH_FENCE_CONFLICT")).length,
    1,
  );
  assert.equal(
    f.trace.filter((s) =>
      s.startsWith("SELECT COALESCE(SUM(CASE WHEN principal_key="),
    ).length,
    0,
  );
  assert.equal(f.row(r).charged_cost_micros, 42);
  // One marker read plus fresh match/readback pairs for each state transition.
  assert.equal(markers.length, 7);
  // This fixture opts into the legacy bounded ledger rather than the
  // production adapter's disabled monetary ceilings.
  const receipt = await f.ledger.reserve(r);
  assert.equal(receipt.remaining.dailyCostMicros, 10_000_000 - 42);
});

test("failed boot is not cached and concurrent later readers share the successful retry", async (t) => {
  const f = fixture(t, "2026-10-14T12:00:00Z");
  let fail = true,
    markers = 0;
  f.onFirst((sql) => {
    if (sql.startsWith("SELECT *,attempt_id")) {
      markers++;
      if (fail) {
        fail = false;
        throw Error("LOCAL_BOOT_READ_FAILURE");
      }
    }
  });
  await assert.rejects(
    f.ledger.remaining(principalKey),
    /LOCAL_BOOT_READ_FAILURE/,
  );
  await Promise.all([
    f.ledger.remaining(principalKey),
    f.ledger.remaining(principalKey),
  ]);
  assert.equal(markers, 2);
  await f.ledger.remaining(principalKey);
  assert.equal(markers, 2);
});

test("runtime guard cycle uses fresh single-row validation and never computes unused receipt balances", async (t) => {
  const f = fixture(t, "2026-10-14T12:00:00Z"),
    sessionId = crypto.randomUUID();
  const base = {
    attemptId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    resource: { kind: "learning_session", id: sessionId },
    ownerId: aliceId,
    model: "deepseek-flash",
    inputBytes: 100,
    maxOutputTokens: 100,
    payloadHash: "c".repeat(64),
    sourceFingerprint: "d".repeat(64),
    budgetStage: "standard",
  };
  const guard = new code.RuntimePlatformBudgetGuard({
    policy: {
      ...code.RUNTIME_PLATFORM_BUDGET_POLICY,
      resourceScopes: [base.resource],
    },
    store: new code.D1BudgetStateStore(f.db),
    now: () => new Date("2026-10-14T12:00:00Z"),
    dailyUsage: {
      ledger: f.ledger,
      resolve: async () => ({ principalKey, questions: 1 }),
    },
  });
  const approval = await guard.approveResourceRequest(base);
  assert.equal(approval.reservedCostMicros, 1_000_000);
  const start = {
    attemptId: base.attemptId,
    operationId: base.operationId,
    resource: base.resource,
    ownerId: aliceId,
    payloadHash: base.payloadHash,
    sourceFingerprint: base.sourceFingerprint,
    provider: "deepseek",
    model: "deepseek-flash",
    approvalId: approval.approvalId,
    reservedCostMicros: approval.reservedCostMicros,
    startedAt: "2026-10-14T12:00:00Z",
  };
  let begun = 0,
    checked = 0,
    finished = 0;
  const ledger = guard.wrapResourceLedger({
    async begin() {
      begun++;
    },
    async beforeSend() {
      checked++;
    },
    async finish() {
      finished++;
    },
  });
  await ledger.begin(start);
  await ledger.beforeSend(start);
  guard.assertSendPeriod(start);
  guard.markTransportStarted(start);
  await ledger.finish({
    ...start,
    completedAt: "2026-10-14T12:00:00Z",
    outcome: "failed",
    billing: "unknown",
    usage: null,
    providerRequestId: null,
  });
  assert.deepEqual([begun, checked, finished], [1, 1, 1]);
  assert.equal(f.row(base).state, "unknown");
  const selects = f.trace.filter((s) => /^SELECT/.test(s));
  const aggregate = selects.filter((s) =>
    s.startsWith("SELECT COALESCE(SUM(CASE WHEN principal_key="),
  );
  assert.equal(aggregate.length, 0);
  // Includes immutable import, dispatch-fence and atomic mutation verifiers.
  assert.equal(selects.length, 20);
  assert.equal(
    selects.filter((s) => s.includes("DISPATCH_FENCE_CONFLICT")).length,
    1,
  );
  console.log(
    JSON.stringify({
      budgetCycleSelectStatements: selects.length,
      unusedBalanceAggregates: aggregate.length,
      transitionVerifications: selects.filter((s) => s.includes("AS verified"))
        .length,
    }),
  );
  f.db.db
    .prepare("UPDATE ai_daily_usage SET request_hash=? WHERE attempt_id=?")
    .run("e".repeat(64), base.attemptId);
  await denied(ledger.begin(start), "IDEMPOTENCY_CONFLICT");
  assert.equal(begun, 1);
});

test("concurrent window admission retains one attempt and account hundred-question rule returns at expiry", async (t) => {
  const f = fixture(t, new Date(until - 1000).toISOString()),
    old = request({ questions: 100, reservedCostMicros: 0 });
  await f.seed(old, "settled", "2026-11-04");
  const r = request();
  const receipts = await Promise.all([
    f.ledger.reserve(r),
    f.ledger.reserve(r),
  ]);
  assert.ok(
    receipts.every(
      (receipt) =>
        receipt.attemptId === r.attemptId && receipt.state === "reserved",
    ),
  );
  assert.equal(f.row(r).reserved_cost_micros, 1_000_000);
  assert.equal(
    f.db.db
      .prepare("SELECT COUNT(*) n FROM ai_daily_usage WHERE attempt_id=?")
      .get(r.attemptId).n,
    1,
  );
  f.clock(code.TEMPORARY_QUOTA_UNTIL);
  assert.equal((await f.ledger.remaining(principalKey)).questions, 0);
  await denied(f.ledger.reserve(request()));
  assert.equal(
    (await f.ledger.reserve(request({ purpose: "upload", questions: 0 })))
      .state,
    "reserved",
  );
});

test("write acknowledgement crossing expiry blocks transport while allowing proven-unsent settlement", async (t) => {
  const f = fixture(t, new Date(until - 1).toISOString()),
    r = request();
  await f.ledger.reserve(r);
  f.onAfterBatch((statements) => {
    if (
      statements.some((s) =>
        s.sql.startsWith("UPDATE ai_daily_usage SET state='sent'"),
      )
    )
      f.clock(code.TEMPORARY_QUOTA_UNTIL);
  });
  await f.ledger.beforeSend(r, undefined, false);
  assert.equal(f.row(r).state, "sent");
  assert.throws(() => f.ledger.markTransportStarted(r.attemptId), {
    code: "DAY_CHANGED",
  });
  await f.ledger.confirmNotSent(r);
  await f.ledger.settle(r, { billing: "not_sent" });
  assert.equal(f.row(r).state, "not_sent");
});

test("abort after a sent-write ACK preserves the same zero-send proof and does not cancel accounting", async (t) => {
  const f = fixture(t),
    r = request(),
    controller = new AbortController();
  await f.ledger.reserve(r);
  f.onAfterBatch((statements) => {
    if (
      statements.some((s) =>
        s.sql.startsWith("UPDATE ai_daily_usage SET state='sent'"),
      )
    )
      controller.abort();
  });
  await denied(f.ledger.beforeSend(r, controller.signal, false), "UNAVAILABLE");
  assert.equal(f.row(r).state, "sent");
  await f.ledger.confirmNotSent(r);
  await f.ledger.settle(r, { billing: "not_sent" });
  assert.equal(f.row(r).state, "not_sent");
});

test("USD cumulative limits are suspended only inside the window and remain recorded", async (t) => {
  const f = fixture(t);
  const makeUsd = () => {
    const attemptId = crypto.randomUUID();
    return request({
      attemptId,
      questions: 100,
      reservedCostMicros: 5_000_000,
      budgetBinding: code.encodeBudgetBinding({
        attemptId,
        intakeId: crypto.randomUUID(),
        budgetStage: "standard",
        model: "gpt-6-luna",
        budgetCurrency: "USD",
        quoteCostMicros: 5_000_000,
        inputBytes: 1,
        maxOutputTokens: 1,
      }),
    });
  };
  const first = makeUsd(),
    second = makeUsd();
  await f.ledger.reserve(first);
  await f.ledger.reserve(second);
  assert.equal(f.row(first).state, "reserved");
  assert.equal(f.row(second).state, "reserved");
  f.clock(code.TEMPORARY_QUOTA_UNTIL);
  await denied(f.ledger.reserve(makeUsd()));
  assert.equal(f.row(first).reserved_cost_micros, 5_000_000);
  assert.equal(f.row(second).reserved_cost_micros, 5_000_000);
});
