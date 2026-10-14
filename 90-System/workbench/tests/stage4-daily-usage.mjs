// Synthetic rows/quotes only; native disposable SQLite exercises real quota SQL.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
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
      'export * from "./cloud/intake/daily-usage.ts"; export * from "./cloud/intake/budget.ts";',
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
function fixture(t) {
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
  const ledger = new code.D1DailyUsage(db, { now: () => now });
  return {
    db,
    ledger,
    nextDay: () => {
      now = new Date("2026-10-15T16:00:00Z");
    },
    now: (value) => {
      now = new Date(value);
    },
  };
}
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
test("the lifetime hundred yuan survives day rollover and insufficient recognition reserve stops practice", async (t) => {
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
    questions: 99,
    practiceCostMicros: 0,
    dailyCostMicros: 9_500_000,
    totalCostMicros: 3_000_000,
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
test("sent or unknown work cannot refund or resend; its lifetime hold survives the reset of Beijing daily allowances", async (t) => {
  const f = fixture(t),
    input = request({ questions: 2, reservedCostMicros: 7_000_000 });
  await f.ledger.reserve(input);
  await f.ledger.beforeSend(input);
  await denied(
    f.ledger.settle(input, { billing: "not_sent" }),
    "ATTEMPT_REPLAY",
  );
  await f.ledger.settle(input, { billing: "unknown" });
  await denied(f.ledger.beforeSend(input), "ATTEMPT_REPLAY");
  f.nextDay();
  await denied(f.ledger.beforeSend(input), "ATTEMPT_REPLAY");
  const remaining = await f.ledger.remaining(input.principalKey);
  assert.equal(remaining.questions, 100);
  assert.equal(remaining.practiceCostMicros, 7_000_000);
  assert.equal(remaining.dailyCostMicros, 10_000_000);
  assert.equal(remaining.totalCostMicros, 93_000_000);
});
test("queued work cannot use yesterday's permit across Beijing midnight", async (t) => {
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
  await f.ledger.settle(input, { billing: "not_sent" });
  await f.ledger.reserve(request({ questions: 100 }));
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
  for (const value of [null, "{}", "not-json"]) {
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
  const guard = new code.FiniteBudgetGuard({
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
    },
    store: new code.D1BudgetStateStore(f.db),
    now: () => new Date("2026-10-14T12:00:00Z"),
    dailyUsage: {
      ledger: f.ledger,
      async resolve(input) {
        assert.equal(
          allowExecution,
          true,
          "settling an already sent charge must not reauthorize cancelled execution",
        );
        return {
          principalKey: `native:${aliceId}`,
          questions: input.resource ? 2 : 0,
        };
      },
    },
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
