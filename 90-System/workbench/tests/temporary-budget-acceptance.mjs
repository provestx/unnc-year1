// Disposable SQLite executes the real quota SQL. No production rows or AI calls.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { sqliteD1, aliceId } from "./stage2-intake-storage-helper.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-temporary-budget-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
await createRequire(require.resolve("wrangler/package.json"))("esbuild").build({
  stdin: {
    contents:
      'export * from "./cloud/intake/daily-usage.ts";export * from "./cloud/intake/budget.ts";export {requestHash} from "./lib/intake/primitives.ts";export {practiceRemainingSchema} from "./lib/learning/client.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "quota.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const code = await import(pathToFileURL(path.join(temp, "quota.mjs")));
const daily = code.APPROVED_PLATFORM_AI_LIMITS.maxDailyCostMicros;
assert.ok([10_000_000, 13_000_000].includes(daily));
if (process.env.EXPECTED_DAILY_LIMIT_MICROS)
  assert.equal(daily, Number(process.env.EXPECTED_DAILY_LIMIT_MICROS));
const policy = code.RUNTIME_PLATFORM_BUDGET_POLICY,
  principalKey = `native:${aliceId}`;
test("client balance contract accepts exactly the effective daily limit", () => {
  const remaining = {
    day: "2026-10-17",
    month: "2026-10",
    questions: 100,
    practiceCostMicros: 7_000_000,
    dailyCostMicros: daily,
    monthlyCostMicros: 100_000_000,
    totalCostMicros: 100_000_000,
  };
  assert.equal(code.practiceRemainingSchema.safeParse(remaining).success, true);
  assert.equal(
    code.practiceRemainingSchema.safeParse({
      ...remaining,
      dailyCostMicros: daily + 1,
    }).success,
    false,
  );
});
const request = (overrides = {}) => ({
  principalKey,
  attemptId: crypto.randomUUID(),
  requestHash: "b".repeat(64),
  purpose: "practice",
  questions: 1,
  reservedCostMicros: policy.perCallCostMicros,
  ...overrides,
});
const denied = (work, code = "USAGE_LIMIT") => assert.rejects(work, { code });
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
    .run(
      JSON.stringify({
        schemaVersion: "platform-ai-budget-v2",
        policyHash: "a".repeat(64),
        revision: 0,
        reservations: [],
      }),
    );
  const ledger = new code.D1DailyUsage(db, {
    now: () => new Date("2026-10-17T12:00:00Z"),
  });
  const seed = async (
    r,
    {
      state = "settled",
      day = "2026-10-17",
      charged = r.reservedCostMicros,
    } = {},
  ) => {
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
        state === "settled" ? charged : null,
        state,
      );
  };
  return { db, ledger, seed };
}
test("runtime policy changes only the authorized daily ceiling and keeps fixed reservation", () => {
  assert.equal(policy.maxDailyCostMicros, daily);
  assert.equal(policy.maxTotalCostMicros, 100_000_000);
  assert.equal(policy.perCallCostMicros, 1_000_000);
  assert.equal(
    code.APPROVED_PLATFORM_AI_LIMITS.maxTotalCostMicros,
    100_000_000,
  );
});
test("9.253604 committed including two old unknowns admits fixed one only at 13; unknowns cannot replay or refund", async (t) => {
  const f = fixture(t),
    unknown = [request(), request()];
  await f.seed(
    request({ purpose: "upload", questions: 0, reservedCostMicros: 7_000_000 }),
    { state: "reserved" },
  );
  await f.seed(request({ reservedCostMicros: 19_104 }));
  await f.seed(
    request({ purpose: "upload", questions: 0, reservedCostMicros: 234_500 }),
  );
  for (const old of unknown) await f.seed(old, { state: "unknown" });
  const rows = () =>
    f.db.db
      .prepare(
        "SELECT * FROM ai_daily_usage WHERE state='unknown' ORDER BY attempt_id",
      )
      .all();
  const before = rows();
  assert.equal(
    (await f.ledger.remaining(principalKey)).dailyCostMicros,
    daily - 9_253_604,
  );
  await denied(
    f.ledger.reserve(request(), { ...policy, maxDailyCostMicros: 10_000_000 }),
  );
  if (daily === 13_000_000) {
    const receipt = await f.ledger.reserve(request(), policy);
    assert.equal(receipt.state, "reserved");
    assert.equal(receipt.remaining.dailyCostMicros, 2_746_396);
  } else await denied(f.ledger.reserve(request(), policy));
  for (const old of unknown) {
    assert.equal((await f.ledger.reserve(old, policy)).state, "unknown");
    await denied(f.ledger.beforeSend(old), "ATTEMPT_REPLAY");
    await denied(
      f.ledger.settle(old, { billing: "not_sent" }),
      "ATTEMPT_REPLAY",
    );
  }
  assert.deepEqual(rows(), before);
  assert.equal(
    before.reduce((sum, row) => sum + row.reserved_cost_micros, 0),
    2_000_000,
  );
});
test("one fixed reservation beyond the daily ceiling is refused", async (t) => {
  const f = fixture(t);
  await f.seed(
    request({
      purpose: "upload",
      questions: 0,
      reservedCostMicros: daily - 500_000,
    }),
  );
  await denied(f.ledger.reserve(request(), policy));
  assert.equal(
    (await f.ledger.remaining(principalKey)).dailyCostMicros,
    500_000,
  );
});
test("practice remains capped at seven and per-account questions remain capped at 100", async (t) => {
  const f = fixture(t);
  await f.seed(request({ reservedCostMicros: 0, questions: 100 }));
  await denied(f.ledger.reserve(request(), policy));
  const remaining = await f.ledger.remaining(principalKey);
  assert.equal(remaining.questions, 0);
  assert.equal(remaining.practiceCostMicros, 7_000_000);
  const g = fixture(t);
  await g.seed(request({ reservedCostMicros: 6_500_000 }));
  await denied(g.ledger.reserve(request(), policy), "USAGE_LIMIT");
  assert.equal(
    (await g.ledger.remaining(principalKey)).practiceCostMicros,
    500_000,
  );
});
test("natural month remains 100 and practice preserves three for upload", async (t) => {
  const f = fixture(t);
  await f.seed(
    request({
      purpose: "upload",
      questions: 0,
      reservedCostMicros: 96_000_000,
    }),
    { day: "2026-10-01" },
  );
  await f.ledger.reserve(request(), policy);
  assert.equal(
    (await f.ledger.remaining(principalKey)).monthlyCostMicros,
    3_000_000,
  );
  await denied(f.ledger.reserve(request(), policy));
  for (let i = 0; i < 3; i++)
    await f.ledger.reserve(
      request({ purpose: "upload", questions: 0 }),
      policy,
    );
  assert.equal((await f.ledger.remaining(principalKey)).monthlyCostMicros, 0);
  await denied(
    f.ledger.reserve(request({ purpose: "upload", questions: 0 }), policy),
  );
});
