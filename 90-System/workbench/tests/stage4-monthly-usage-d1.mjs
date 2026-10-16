// Disposable Miniflare D1: production data and paid model transport are unused.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

test("real D1 monthly admission preserves nonzero history and charges only one concurrent whole round", async (t) => {
  const api = await stage2Api(t, {
    additionalExports: 'export * from "./cloud/intake/daily-usage.ts";',
  });
  const f = await runtimeFixture(t, { api, runtime: "D1", enabled: false });
  for (const sql of stage3SchemaPlan("0012-ai-daily-usage.sql").statements)
    await f.run(sql);
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES('stage2-budget:platform-ai-budget',?)",
    JSON.stringify({
      schemaVersion: "platform-ai-budget-v2",
      policyHash: "a".repeat(64),
      revision: 0,
      reservations: [],
    }),
  );
  for (const [day, cost] of [
    ["2026-09-30", 100_000_000],
    ["2026-10-01", 96_000_000],
  ])
    await f.run(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,?,'legacy:admin','upload',?,0,?,?,'settled')",
      crypto.randomUUID(),
      day,
      "b".repeat(64),
      cost,
      cost,
    );
  let now = new Date("2026-10-31T15:59:59Z");
  const ledger = new api.D1DailyUsage(f.DB, { now: () => now });
  const input = {
    principalKey: `native:${ALICE}`,
    requestHash: "c".repeat(64),
    purpose: "practice",
    questions: 60,
    reservedCostMicros: 1_000_000,
  };
  const replies = await Promise.allSettled([
    ledger.reserve({ ...input, attemptId: crypto.randomUUID() }),
    ledger.reserve({ ...input, attemptId: crypto.randomUUID() }),
  ]);
  assert.equal(replies.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    replies.find((r) => r.status === "rejected").reason.code,
    "USAGE_LIMIT",
  );
  const remaining = await ledger.remaining(input.principalKey);
  assert.equal(remaining.questions, 40);
  assert.equal(remaining.monthlyCostMicros, 3_000_000);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM ai_daily_usage WHERE state='settled'",
      ).first()
    ).n,
    2,
  );
  const admitted = replies.find((r) => r.status === "fulfilled").value;
  const dispatched = { ...input, attemptId: admitted.attemptId };
  await ledger.beforeSend(dispatched);
  now = new Date("2026-10-31T16:00:00Z");
  assert.equal(
    (await ledger.remaining(input.principalKey)).monthlyCostMicros,
    100_000_000,
  );
  assert.throws(() => ledger.assertSendPeriod(admitted.attemptId), {
    code: "DAY_CHANGED",
  });
  await ledger.confirmNotSent(dispatched);
  await ledger.settle(dispatched, { billing: "not_sent" });
  await ledger.settle(dispatched, { billing: "not_sent" });
  const refunded = await f.DB.prepare(
    "SELECT state,sent_at FROM ai_daily_usage WHERE attempt_id=?",
  )
    .bind(admitted.attemptId)
    .first();
  assert.equal(refunded.state, "not_sent");
  assert.equal(refunded.sent_at, null);
});
