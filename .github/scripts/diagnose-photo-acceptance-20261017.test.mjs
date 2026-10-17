import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import vm from "node:vm";

const source = fs.readFileSync(
  new URL("./diagnose-photo-acceptance-20261017.mjs", import.meta.url),
  "utf8",
);
const runtime = source.indexOf(
  "\ntry {\n  if (\n    process.env.GITHUB_ACTIONS",
);
assert.ok(runtime > 0);
const context = { process: { env: { DIAGNOSTIC_MODE: "acceptance" } } };
vm.runInNewContext(
  source.slice(0, runtime).replace(/^import .*;\n/gm, "") +
    "\nglobalThis.query = { acceptanceSql, acceptanceSpec, exact };",
  context,
);
const { acceptanceSql, acceptanceSpec, exact } = context.query;

test("only complete safe numeric output limits leave the fixed SELECT", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE auth_users(id TEXT,username TEXT);
    CREATE TABLE material_intakes(intake_id TEXT,owner_id TEXT,payload TEXT,state TEXT,attempt INTEGER);
    CREATE TABLE material_intake_operations(intake_id TEXT,actor_id TEXT,route TEXT,operation_id TEXT,state TEXT,receipt TEXT);
    CREATE TABLE material_model_calls(intake_id TEXT,attempt_id TEXT,state TEXT,payload TEXT);
    CREATE TABLE workbench_snapshot(id TEXT,payload TEXT);
    CREATE TABLE ai_daily_usage(principal_key TEXT,budget_binding TEXT,attempt_id TEXT,state TEXT,sent_at TEXT,reserved_cost_micros INTEGER,charged_cost_micros INTEGER);
  `);
  const retention = "2026-10-24T04:25:17.546Z";
  const intake = {
    ownerId: "owner-local",
    status: {
      intakeId: "intake-local",
      retentionUntil: retention,
      document: { mediaType: "image/jpeg", sourceUnit: "image", unitCount: 1 },
      modelJob: { state: "unknown", operationId: "op-local", attempt: 1 },
    },
    pages: [{ text: "local fixture" }],
    parseAttempts: 1,
  };
  db.prepare("INSERT INTO auth_users VALUES (?,?)").run(
    "owner-local",
    "provestx",
  );
  db.prepare("INSERT INTO material_intakes VALUES (?,?,?,?,?)").run(
    "intake-local",
    "owner-local",
    JSON.stringify(intake),
    "parsing",
    1,
  );
  db.prepare("INSERT INTO material_model_calls VALUES (?,?,?,?)").run(
    "intake-local",
    "attempt-local",
    "complete",
    JSON.stringify({
      usage: { reasoningTokens: 4096, completionTokens: 4096 },
    }),
  );
  const fixture = (maxOutputTokens) =>
    JSON.stringify({
      request: { intakeId: "intake-local", maxOutputTokens },
      privateField: "PRIVATE_BINDING_MUST_NOT_LEAVE_SELECT",
    });
  const cases = [
    ["4096 limit", [fixture(4096)], [1, 4096, 4096]],
    ["8192 limit", [fixture(8192)], [1, 8192, 8192]],
    ["no usage", [], [0, null, null]],
    ["missing limit", [fixture(undefined)], [0, null, null]],
    ["null limit", [fixture(null)], [0, null, null]],
    ["string limit", [fixture("4096")], [0, null, null]],
    ["fractional limit", [fixture(4096.5)], [0, null, null]],
    ["zero limit", [fixture(0)], [0, null, null]],
    ["negative limit", [fixture(-1)], [0, null, null]],
    ["unsafe limit", [fixture(9007199254740992)], [0, null, null]],
    ["malformed binding", ["not JSON"], [0, null, null]],
    ["absent binding", [null], [0, null, null]],
    ["multiple valid", [fixture(4096), fixture(8192)], [2, 4096, 8192]],
    ["mixed incomplete", [fixture(4096), fixture(null)], [1, null, null]],
  ];
  for (const [name, bindings, expected] of cases) {
    await t.test(name, () => {
      db.exec("DELETE FROM ai_daily_usage");
      for (const binding of bindings)
        db.prepare("INSERT INTO ai_daily_usage VALUES (?,?,?,?,?,?,?)").run(
          "native:owner-local",
          binding,
          "attempt-local",
          "settled",
          "2026-10-17T04:25:00.000Z",
          1000000,
          37208,
        );
      // Another principal's valid binding cannot influence this sample.
      db.prepare("INSERT INTO ai_daily_usage VALUES (?,?,?,?,?,?,?)").run(
        "native:other-owner",
        fixture(7777),
        "attempt-local",
        "settled",
        null,
        1000000,
        1,
      );
      const raw = db.prepare(acceptanceSql).get("provestx", retention);
      assert.equal(raw.matchedCount, 1);
      assert.equal(raw.sample.includes("PRIVATE_BINDING"), false);
      const sample = exact(JSON.parse(raw.sample), acceptanceSpec);
      assert.equal(sample.usageRecordCount, bindings.length);
      assert.deepEqual(
        [
          sample.usageMaxOutputTokensCount,
          sample.usageMaxOutputTokensMin,
          sample.usageMaxOutputTokensMax,
        ],
        expected,
      );
      assert.equal(sample.callReasoningTokens, 4096);
      assert.equal(sample.callCompletionTokens, 4096);
    });
  }
});
