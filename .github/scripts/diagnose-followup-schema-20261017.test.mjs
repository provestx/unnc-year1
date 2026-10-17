import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  followupSchemaPreflight,
  schemaSql,
  fixedSchemaRequest,
} from "./diagnose-followup-schema-20261017.mjs";
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/codex/diagnose-intake-quota-20261017",
  RUNNER_TEMP: "/tmp/local-only",
  DIAGNOSTIC_MODE: "followup-schema",
  CLOUDFLARE_API_TOKEN: "PRIVATE_LOCAL_PLACEHOLDER",
};
const ddl = fs.readFileSync(
  new URL(
    "../../90-System/workbench/cloud/migrations/0009-private-learning.sql",
    import.meta.url,
  ),
  "utf8",
);
function localRow(schema = ddl) {
  const db = new DatabaseSync(":memory:");
  try {
    if (schema) db.exec(schema);
    return {
      ...db.prepare(schemaSql).get(...fixedSchemaRequest().body.params),
    };
  } finally {
    db.close();
  }
}
const response = (
  row = localRow(),
  meta = { rows_written: 0, changed_db: false },
) => ({
  status: 200,
  ok: true,
  json: async () => ({
    success: true,
    result: [{ success: true, meta, results: [row] }],
  }),
});
test("actual migration exactly matches three tables, three immutable triggers, history index and new JSON/query shapes", async () => {
  let calls = 0;
  const result = await followupSchemaPreflight(env, async (url, options) => {
    calls++;
    assert.equal(
      url,
      "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query",
    );
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), fixedSchemaRequest().body);
    assert.match(schemaSql, /^WITH expected/);
    assert.doesNotMatch(
      schemaSql,
      /\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/i,
    );
    return response();
  });
  assert.equal(calls, 1);
  assert.equal(result.status, "success");
  assert.equal(result.allPredicatesPass, true);
  assert.equal(Object.keys(result.checks).length, 8);
  assert.ok(Object.values(result.checks).every((v) => v === true));
  assert.deepEqual(result.counts, {
    expectedObjectCount: 7,
    actualObjectCount: 7,
    passedProbeCount: 0,
    basesProbeCount: 0,
  });
  assert.deepEqual(result.readOnly, { rowsWritten: 0, changedDb: false });
  assert.equal(JSON.stringify(result).includes("PRIVATE_"), false);
  assert.equal(JSON.stringify(result).includes("中文"), false);
});
test("an extra JSON restriction or missing immutable trigger cannot pass exact structure equality", async () => {
  for (const [schema, flag] of [
    [
      ddl.replace(
        "CHECK (json_valid(payload))",
        "CHECK (json_valid(payload) AND json_extract(payload,'$.mode') IS NULL)",
      ),
      "sessionsMatch",
    ],
    [
      ddl.replace(
        "CREATE TRIGGER private_learning_operations_immutable_update",
        "CREATE TRIGGER altered_update",
      ),
      "immutableUpdateMatch",
    ],
    [
      ddl.replace("private_learning_history ON", "altered_history ON"),
      "historyIndexMatch",
    ],
  ]) {
    const result = await followupSchemaPreflight(env, async () =>
      response(localRow(schema)),
    );
    assert.equal(result.status, "success");
    assert.equal(result.allPredicatesPass, false);
    assert.equal(result.checks[flag], false);
  }
  const formatted = ddl.replaceAll(" ", "\t").replaceAll("\n", "\r\n");
  const result = await followupSchemaPreflight(env, async () =>
    response(localRow(formatted)),
  );
  assert.equal(result.allPredicatesPass, true);
});
test("runner scope failures make no requests", async () => {
  for (const key of Object.keys(env)) {
    const result = await followupSchemaPreflight({ ...env, [key]: "" }, () =>
      assert.fail("unexpected network"),
    );
    assert.equal(result.code, "RUNNER_SCOPE_REQUIRED");
    assert.equal(result.queryCount, 0);
  }
});
test("401/403 immediately stop without parsing error body or fallback", async () => {
  for (const status of [401, 403]) {
    let calls = 0;
    const result = await followupSchemaPreflight(env, async () => {
      calls++;
      return {
        status,
        ok: false,
        json() {
          assert.fail("error body read");
        },
      };
    });
    assert.equal(result.code, "PERMISSION_DENIED");
    assert.equal(calls, 1);
    assert.equal(result.httpStatus, status);
  }
});
test("nonzero writes, unconfirmed metadata, and unallowlisted output are rejected", async () => {
  for (const meta of [
    { rows_written: 1, changed_db: true },
    { rows_written: 0 },
    {},
  ]) {
    const result = await followupSchemaPreflight(env, async () =>
      response(localRow(), meta),
    );
    assert.equal(result.code, "READ_ONLY_UNCONFIRMED");
    assert.equal(result.checks, undefined);
  }
  for (const row of [
    { ...localRow(), privateValue: "PRIVATE_BODY" },
    { ...localRow(), sessionsMatch: "PRIVATE_BOOLEAN" },
  ]) {
    const result = await followupSchemaPreflight(env, async () =>
      response(row),
    );
    assert.equal(result.code, "STRUCTURE_INVALID");
    assert.equal(JSON.stringify(result).includes("PRIVATE_"), false);
  }
});
test("metadata stays unread and no SQL or private fields enter the report", async () => {
  const result = await followupSchemaPreflight(env, async () => {
    const reply = response();
    const body = await reply.json();
    Object.defineProperty(body, "errors", {
      get() {
        assert.fail("unneeded errors accessed");
      },
    });
    Object.defineProperty(body.result[0], "sql", {
      get() {
        assert.fail("schema SQL accessed");
      },
    });
    return { ...reply, json: async () => body };
  });
  assert.equal(result.allPredicatesPass, true);
  const output = JSON.stringify(result);
  for (const value of [
    schemaSql,
    ddl,
    env.CLOUDFLARE_API_TOKEN,
    "PRIVATE_",
    "CREATE TABLE",
  ])
    assert.equal(output.includes(value), false);
});

test("workflow has one exclusive mode and a separate fixed artifact", () => {
  const workflow = fs.readFileSync(
    new URL("../workflows/diagnose-smoke-pdf.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /options:[\s\S]*- followup-schema/);
  assert.match(
    workflow,
    /if: inputs.mode == 'followup-schema'[\s\S]*run: node \.github\/scripts\/diagnose-followup-schema-20261017\.mjs/,
  );
  assert.match(
    workflow,
    /if: always\(\) && inputs.mode == 'followup-schema'[\s\S]*name: followup-schema-20261017-/,
  );
  assert.equal(
    workflow.match(
      /run: node \.github\/scripts\/diagnose-followup-schema-20261017\.mjs/g,
    ).length,
    1,
  );
});
