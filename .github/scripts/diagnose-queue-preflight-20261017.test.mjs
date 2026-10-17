import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  queueSql,
  queuePreflight,
} from "./diagnose-queue-preflight-20261017.mjs";
const now = new Date(),
  stamp = now.toISOString(),
  day = stamp.slice(0, 10) + "T00:00:00.000Z";
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/codex/diagnose-intake-quota-20261017",
  RUNNER_TEMP: "/tmp/local",
  CLOUDFLARE_API_TOKEN: "PRIVATE_TEST_ONLY",
  DIAGNOSTIC_USERNAME: "provestx",
};
function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE auth_users(id TEXT,username TEXT);CREATE TABLE material_intakes(owner_id TEXT,state TEXT,payload TEXT,retention_until TEXT);CREATE TABLE workbench_snapshot(id TEXT,payload TEXT);",
  );
  db.prepare("INSERT INTO auth_users VALUES(?,?)").run(
    "local-owner",
    "provestx",
  );
  return db;
}
function add(
  db,
  { state = "awaiting_confirmation", extra = {}, bytes = 104592 } = {},
) {
  db.prepare("INSERT INTO material_intakes VALUES(?,?,?,?)").run(
    "local-owner",
    state,
    JSON.stringify({
      uploadedAt: stamp,
      byteLength: bytes,
      status: { state, modelJob: { state: "complete" } },
      draft: { private: "PRIVATE_BODY" },
      ...extra,
    }),
    new Date(now.getTime() + 86400000).toISOString(),
  );
}
const row = (db) => ({ ...db.prepare(queueSql).get("provestx", stamp, day) });
const response = (raw) => ({
  status: 200,
  ok: true,
  json: async () => ({
    success: true,
    result: [
      {
        success: true,
        meta: { rows_written: 0, changed_db: false },
        results: [raw],
      },
    ],
  }),
});
test("five retained drafts reject the 104592-byte sample without a byte-limit hit", async () => {
  const db = fixture();
  try {
    for (let i = 0; i < 5; i++) add(db);
    const r = row(db);
    assert.equal(r.activeCount, 5);
    assert.equal(r.activeWouldReject, 1);
    assert.equal(r.bytesWouldReject, 0);
    assert.equal(r.sampleWouldReject, 1);
    const report = await queuePreflight(
      env,
      async (_url, options) => {
        assert.deepEqual(JSON.parse(options.body), {
          sql: queueSql,
          params: ["provestx", stamp, day],
        });
        return response(r);
      },
      now,
    );
    assert.equal(report.status, "success");
    assert.equal(report.checks.sampleWouldReject, true);
    assert.equal(JSON.stringify(report).includes("PRIVATE_"), false);
  } finally {
    db.close();
  }
});
test("exact expired draftless-running exception releases slots but either draft retains one", () => {
  const db = fixture();
  try {
    const deadline = new Date(now.getTime() - 10000).toISOString();
    for (let i = 0; i < 5; i++)
      add(db, {
        extra: {
          draft: null,
          status: {
            state: "awaiting_confirmation",
            modelJob: { state: "running" },
          },
          workDeadline: deadline,
        },
      });
    assert.equal(row(db).activeCount, 0);
    add(db, {
      extra: {
        status: {
          state: "awaiting_confirmation",
          modelJob: { state: "running" },
        },
        workDeadline: deadline,
      },
    });
    assert.equal(row(db).activeCount, 1);
  } finally {
    db.close();
  }
});
test("daily bytes, auto buckets, eligibility and global runner lease are counted safely", () => {
  const db = fixture();
  try {
    add(db, { state: "committed", bytes: 104857600 });
    add(db, {
      state: "staged",
      bytes: 0,
      extra: {
        autoProcess: {
          version: 1,
          state: "queued",
          revokedAt: null,
          lease: null,
        },
        draft: null,
      },
    });
    db.prepare("INSERT INTO workbench_snapshot VALUES(?,?)").run(
      "automatic-upload-runner:v1",
      JSON.stringify({
        schemaVersion: "automatic-upload-runner-v1",
        until: new Date(now.getTime() + 300000).toISOString(),
      }),
    );
    const r = row(db);
    assert.equal(r.bytesWouldReject, 1);
    assert.equal(r.auto_queued, 1);
    assert.equal(r.eligibleQueuedCount, 1);
    assert.equal(r.globalRunnerLeaseCount, 1);
    assert.equal(r.globalRunnerLeaseActive, 1);
    assert.equal(r.globalRunnerLeaseMalformedCount, 0);
  } finally {
    db.close();
  }
});
test("scope, username, permission and zero-write guards stop safely", async () => {
  for (const override of [
    { GITHUB_REF: "refs/heads/main" },
    { DIAGNOSTIC_USERNAME: "other" },
  ]) {
    const r = await queuePreflight(
      { ...env, ...override },
      () => assert.fail("must not fetch"),
      now,
    );
    assert.equal(r.queryCount, 0);
  }
  let calls = 0;
  const denied = await queuePreflight(
    env,
    async () => {
      calls++;
      return {
        status: 403,
        ok: false,
        json() {
          assert.fail("error body read");
        },
      };
    },
    now,
  );
  assert.equal(denied.code, "PERMISSION_DENIED");
  assert.equal(calls, 1);
  const rejected = await queuePreflight(
    env,
    async () => ({
      status: 200,
      ok: true,
      json: async () => ({
        success: true,
        result: [
          {
            success: true,
            meta: { rows_written: 1, changed_db: true },
            results: [],
          },
        ],
      }),
    }),
    now,
  );
  assert.equal(rejected.code, "READ_ONLY_UNCONFIRMED");
});
