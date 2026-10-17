import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  d1ProcessingPreflight,
  processingSql,
} from "./diagnose-d1-processing-20261017.mjs";
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/codex/diagnose-intake-quota-20261017",
  RUNNER_TEMP: "/tmp/local-only",
  CLOUDFLARE_API_TOKEN: "PRIVATE_LOCAL_PLACEHOLDER",
};
function localRow(invalid = false) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT);CREATE TABLE material_intakes(payload TEXT);",
    );
    db.prepare("INSERT INTO material_intakes VALUES (?)").run(
      '{"private":"PRIVATE_BODY_NEVER_PROJECT"}',
    );
    if (invalid)
      db.prepare("INSERT INTO material_intakes VALUES (?)").run("not JSON");
    return { ...db.prepare(processingSql).get() };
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
test("actual SQLite confirms fixed JSON/ISO predicates; output stays scalar", async () => {
  let calls = 0;
  const result = await d1ProcessingPreflight(env, async (url, options) => {
    calls++;
    assert.equal(
      url,
      "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query",
    );
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), { sql: processingSql });
    assert.match(processingSql, /^WITH fixture AS/);
    assert.doesNotMatch(
      processingSql,
      /\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/i,
    );
    return response();
  });
  assert.equal(calls, 1);
  assert.equal(result.status, "success");
  assert.equal(result.allPredicatesPass, true);
  assert.equal(Object.keys(result.checks).length, 10);
  assert.ok(Object.values(result.checks).every((v) => v === true));
  assert.deepEqual(result.counts, {
    snapshotRequiredColumnCount: 2,
    intakeRowCount: 1,
    intakeInvalidJsonRowCount: 0,
  });
  assert.deepEqual(result.readOnly, { rowsWritten: 0, changedDb: false });
  assert.equal(JSON.stringify(result).includes("PRIVATE_"), false);
  assert.equal(JSON.stringify(result).includes("中文"), false);
});
test("invalid stored JSON is counted without returning the row", async () => {
  const result = await d1ProcessingPreflight(env, async () =>
    response(localRow(true)),
  );
  assert.equal(result.status, "success");
  assert.equal(result.allPredicatesPass, false);
  assert.equal(result.counts.intakeInvalidJsonRowCount, 1);
  assert.equal(JSON.stringify(result).includes("not JSON"), false);
});
test("runner scope failures make no requests", async () => {
  for (const key of Object.keys(env)) {
    const result = await d1ProcessingPreflight({ ...env, [key]: "" }, () =>
      assert.fail("unexpected network"),
    );
    assert.equal(result.code, "RUNNER_SCOPE_REQUIRED");
    assert.equal(result.queryCount, 0);
  }
});
test("401/403 immediately stop without parsing error body or fallback", async () => {
  for (const status of [401, 403]) {
    let calls = 0;
    const result = await d1ProcessingPreflight(env, async () => {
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
    const result = await d1ProcessingPreflight(env, async () =>
      response(localRow(), meta),
    );
    assert.equal(result.code, "READ_ONLY_UNCONFIRMED");
    assert.equal(result.checks, undefined);
  }
  for (const row of [
    { ...localRow(), privateValue: "PRIVATE_BODY" },
    { ...localRow(), jsonTrueIsIntegerOne: "PRIVATE_BOOLEAN" },
  ]) {
    const result = await d1ProcessingPreflight(env, async () => response(row));
    assert.equal(result.code, "STRUCTURE_INVALID");
    assert.equal(JSON.stringify(result).includes("PRIVATE_"), false);
  }
});
