// Disposable local ledgers only; no production balances or provider calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const held =
  "CASE WHEN state IN ('reserved','sent','unknown') THEN reserved_cost_micros ELSE 0 END";
const spent = "CASE WHEN state='settled' THEN charged_cost_micros ELSE 0 END";
const questions =
  "CASE WHEN state IN ('reserved','sent','unknown','settled') THEN questions ELSE 0 END";
// Preserve the previous all-history aggregate as an independent result oracle.
const reference = `SELECT COALESCE(SUM(CASE WHEN principal_key=? AND day=? THEN ${questions} ELSE 0 END),0) q,COALESCE(SUM(CASE WHEN purpose='practice' AND day=? THEN ${held}+${spent} ELSE 0 END),0) p,COALESCE(SUM(CASE WHEN day=? THEN ${held}+${spent} ELSE 0 END),0) d,COALESCE(SUM(CASE WHEN substr(day,1,7)=? THEN ${held}+${spent} ELSE 0 END),0) t FROM ai_daily_usage`;

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: displayed usage matches full history while searching the month index`, async (t) => {
    const api = await stage2Api(t, {
      additionalExports: 'export * from "./cloud/intake/daily-usage.ts";',
    });
    const f = await runtimeFixture(t, { api, runtime, enabled: false });
    for (const sql of stage3SchemaPlan("0012-ai-daily-usage.sql").statements)
      await f.run(sql);
    await f.run(
      "INSERT INTO workbench_snapshot VALUES('stage2-budget:platform-ai-budget',?)",
      JSON.stringify({
        schemaVersion: "platform-ai-budget-v2",
        policyHash: "a".repeat(64),
        revision: 0,
        reservations: [],
      }),
    );
    const dates = [
      "2025-10-19",
      "2026-09-30",
      "2026-10-00",
      "2026-10-01",
      "2026-10-19",
      "2026-10-31",
      "2026-11-01",
      "2026-12-31",
      "2027-01-01",
      "2028-02-29",
      "2028-03-01",
    ];
    const states = [
      "prepared",
      "reserved",
      "sent",
      "settled",
      "unknown",
      "not_sent",
      "imported",
    ];
    for (const day of dates)
      for (const [i, state] of states.entries())
        for (const account of [ALICE, BOB])
          await f.run(
            "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,?,?,?,?,?,?,?,?)",
            crypto.randomUUID(),
            day,
            `native:${account}`,
            i % 2 ? "practice" : "upload",
            "b".repeat(64),
            1,
            1000 + i,
            state === "settled" ? 800 : null,
            state,
          );
    const prepare = f.DB.prepare.bind(f.DB);
    let aggregate;
    f.DB.prepare = (sql) => {
      const statement = prepare(sql);
      if (!sql.startsWith("SELECT COALESCE(SUM")) return statement;
      return new Proxy(statement, {
        get(target, key) {
          if (key === "bind")
            return (...values) => {
              aggregate = { sql, values };
              return target.bind(...values);
            };
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    };
    for (const instant of [
      "2026-10-19T00:00:00+08:00",
      "2026-12-31T23:59:59+08:00",
      "2027-01-01T00:00:00+08:00",
      "2028-02-29T12:00:00+08:00",
    ])
      for (const account of [ALICE, BOB]) {
        const key = `native:${account}`;
        const ledger = new api.D1DailyUsage(f.DB, {
          now: () => new Date(instant),
        });
        const result = await ledger.remaining(key);
        const actualQuery = aggregate;
        const expected = await prepare(reference)
          .bind(key, result.day, result.day, result.day, result.month)
          .first();
        assert.equal(result.questions, Math.max(0, 100 - expected.q));
        assert.equal(
          result.dailyCostMicros,
          Math.max(0, 10_000_000 - expected.d),
        );
        assert.equal(
          result.monthlyCostMicros,
          Math.max(0, 100_000_000 - expected.t),
        );
        assert.equal(result.totalCostMicros, result.monthlyCostMicros);
        assert.equal(
          result.practiceCostMicros,
          Math.max(
            0,
            Math.min(
              7_000_000 - expected.p,
              10_000_000 - expected.d,
              100_000_000 - expected.t - 3_000_000,
            ),
          ),
        );
        const plan = await prepare("EXPLAIN QUERY PLAN " + actualQuery.sql)
          .bind(...actualQuery.values)
          .all();
        const detail = plan.results.map((row) => row.detail).join("\n");
        assert.match(
          detail,
          /SEARCH ai_daily_usage USING INDEX ai_daily_usage_day_subject/,
        );
        t.diagnostic(
          JSON.stringify({
            day: result.day,
            plan: detail,
            sameAsFullHistory: true,
          }),
        );
      }
  });
