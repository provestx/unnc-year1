import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  zeroModelSchemaPreflight,
  schemaSql,
} from "./diagnose-zero-model-schema-20261017.mjs";
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/codex/diagnose-intake-quota-20261017",
  RUNNER_TEMP: "/tmp/local-only",
  CLOUDFLARE_API_TOKEN: "PRIVATE_LOCAL_PLACEHOLDER",
};
const ddl = fs.readFileSync(
  new URL(
    "../../90-System/workbench/cloud/migrations/0012-ai-daily-usage.sql",
    import.meta.url,
  ),
  "utf8",
);
function localRow(schema = ddl) {
  const db = new DatabaseSync(":memory:");
  try {
    if (schema) db.exec(schema);
    return { ...db.prepare(schemaSql).get() };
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
test("actual migration yields seven schema flags, seven checks and fourteen columns", async () => {
  let calls = 0;
  const result = await zeroModelSchemaPreflight(env, async (url, options) => {
    calls++;
    assert.equal(
      url,
      "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query",
    );
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), { sql: schemaSql });
    assert.match(schemaSql, /^WITH schema_rows AS/);
    assert.doesNotMatch(
      schemaSql,
      /\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/i,
    );
    return response();
  });
  assert.equal(calls, 1);
  assert.equal(result.status, "success");
  assert.equal(result.allPredicatesPass, true);
  assert.equal(Object.keys(result.checks).length, 7);
  assert.ok(Object.values(result.checks).every((v) => v === true));
  assert.deepEqual(result.counts, {
    tableCount: 1,
    checkCount: 7,
    columnCount: 14,
  });
  assert.deepEqual(result.readOnly, { rowsWritten: 0, changedDb: false });
  assert.equal(JSON.stringify(result).includes("PRIVATE_"), false);
  assert.equal(JSON.stringify(result).includes("中文"), false);
});
test("missing or changed schema fails closed; formatting remains accepted", async () => {
  const variants = [
    ["", null],
    [
      ddl.replace("CHECK(reserved_cost_micros>=0)", ""),
      "reservedCostConstraint",
    ],
    [
      ddl.replace("BETWEEN 0 AND reserved_cost_micros", "BETWEEN 0 AND 100"),
      "chargedCostConstraint",
    ],
    [
      ddl.replace(
        "'prepared','reserved','sent'",
        "'prepared','reserved','sending'",
      ),
      "stateConstraint",
    ],
    [
      ddl.replace(
        "CHECK(state!='settled' OR charged_cost_micros IS NOT NULL)",
        "CHECK(1)",
      ),
      "settledRequiresCharge",
    ],
    [
      ddl.replace(
        "questions BETWEEN 0 AND 1000",
        "questions BETWEEN 0 AND 1001",
      ),
      "questionsConstraint",
    ],
    [
      ddl.replace(
        "attempt_id TEXT PRIMARY KEY NOT NULL",
        "attempt_id TEXT PRIMARY KEY",
      ),
      "attemptKeyConstraint",
    ],
    [
      ddl.replace("sent_at TEXT,", "sent_at TEXT NOT NULL,"),
      "remainingColumnsMatch",
    ],
    [
      ddl.replace("result_hash TEXT,", "result_hash INTEGER,"),
      "remainingColumnsMatch",
    ],
    [
      ddl.replace("'practice','upload'", "'practice','other'"),
      "remainingColumnsMatch",
    ],
    [
      ddl.replace("length(request_hash)=64", "length(request_hash)=63"),
      "remainingColumnsMatch",
    ],
    [
      ddl.replace("day TEXT NOT NULL", "day INTEGER NOT NULL"),
      "remainingColumnsMatch",
    ],
  ];
  for (const [schema, flag] of variants) {
    const result = await zeroModelSchemaPreflight(env, async () =>
      response(localRow(schema)),
    );
    assert.equal(result.status, "success");
    assert.equal(result.allPredicatesPass, false);
    if (flag) assert.equal(result.checks[flag], false);
  }
  const formatted = ddl
    .replace(
      /\b(?:CREATE|TABLE|TEXT|INTEGER|PRIMARY|KEY|NOT|NULL|CHECK|BETWEEN|AND|OR|IN|INDEX|ON)\b/g,
      (word) => word.toLowerCase(),
    )
    .replaceAll(" ", "\t")
    .replaceAll("\n", "\r\n");
  assert.ok(
    Object.values(localRow(formatted)).every((value) =>
      Number.isSafeInteger(value),
    ),
  );
  const result = await zeroModelSchemaPreflight(env, async () =>
    response(localRow(formatted)),
  );
  assert.equal(result.allPredicatesPass, true);
});
test("runner scope failures make no requests", async () => {
  for (const key of Object.keys(env)) {
    const result = await zeroModelSchemaPreflight({ ...env, [key]: "" }, () =>
      assert.fail("unexpected network"),
    );
    assert.equal(result.code, "RUNNER_SCOPE_REQUIRED");
    assert.equal(result.queryCount, 0);
  }
});
test("401/403 immediately stop without parsing error body or fallback", async () => {
  for (const status of [401, 403]) {
    let calls = 0;
    const result = await zeroModelSchemaPreflight(env, async () => {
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
    const result = await zeroModelSchemaPreflight(env, async () =>
      response(localRow(), meta),
    );
    assert.equal(result.code, "READ_ONLY_UNCONFIRMED");
    assert.equal(result.checks, undefined);
  }
  for (const row of [
    { ...localRow(), privateValue: "PRIVATE_BODY" },
    { ...localRow(), reservedCostConstraint: "PRIVATE_BOOLEAN" },
  ]) {
    const result = await zeroModelSchemaPreflight(env, async () =>
      response(row),
    );
    assert.equal(result.code, "STRUCTURE_INVALID");
    assert.equal(JSON.stringify(result).includes("PRIVATE_"), false);
  }
});
test("metadata stays unread and no SQL or private fields enter the report", async () => {
  const result = await zeroModelSchemaPreflight(env, async () => {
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
