// Local SQLite transaction backend only; not D1 binding or REST atomicity proof.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createReviewedD1JsonRequest,
  createReviewedMigrationDatabase,
  migrationCommand,
} from "../scripts/migrate-cloud.mjs";
import { personalReleaseFixture } from "./fixtures/personal-release.mjs";
const resourceId = "c8f74c6b-2225-4904-bb61-95cefe8f5e21";
const target = {
  resourceId,
  configuration: {
    account_id: "b47e61f0f5f8d4c78c85f941a07ffa50",
    d1_databases: [
      {
        binding: "DB",
        database_name: "unncstudy-restore-verification-20261013",
        database_id: resourceId,
      },
    ],
  },
};
const options = {
  method: "POST",
  redirect: "error",
  signal: AbortSignal.timeout(30000),
};

test("complete 0013 compiled argv is replaced with one exact structured body and ordered SQLite results", async (t) => {
  const f = await personalReleaseFixture(t);
  let nativeBatch,
    jsonBytes,
    argvBytes,
    deliveries = 0;
  f.hooks.batch = async (stmts, db) => {
    if (!stmts.some((s) => s.query === "PRAGMA defer_foreign_keys=ON"))
      return db.batch(stmts);
    const batch = stmts.map((s) => ({
      sql: s.query,
      params: s._native.values,
    }));
    argvBytes = Buffer.byteLength(migrationCommand(batch));
    const body = JSON.stringify({ batch });
    jsonBytes = Buffer.byteLength(body);
    const request = createReviewedD1JsonRequest({
      target,
      send: async (url, init) => {
        deliveries++;
        assert.equal(init.body, body);
        const parsed = JSON.parse(init.body);
        assert.deepEqual(parsed.batch, batch);
        nativeBatch = await db.batch(
          parsed.batch.map((item) => db.prepare(item.sql).bind(...item.params)),
        );
        return {
          ok: true,
          json: async () => ({ success: true, result: nativeBatch }),
        };
      },
    });
    const response = await request(
      "https://api.cloudflare.com/client/v4/accounts/" +
        target.configuration.account_id +
        "/d1/database/" +
        resourceId +
        "/query",
      { ...options, body },
    );
    return (await response.json()).result;
  };
  const receipt = await f.runner().apply();
  assert.equal(receipt.migrationId, "0013");
  assert.equal(deliveries, 1);
  assert.equal(nativeBatch.length, 195);
  assert.ok(argvBytes > 128 * 1024);
  assert.ok(jsonBytes < argvBytes);
  console.log(
    JSON.stringify({
      argvBytes,
      jsonBytes,
      statements: nativeBatch.length,
      deliveries,
    }),
  );
});

test("transport preserves API identity and rejects wrong target, malformed body and oversized statement before send", async () => {
  let sends = 0;
  const request = createReviewedD1JsonRequest({
    target,
    send: async () => {
      sends++;
      return {
        ok: true,
        json: async () => ({
          success: true,
          result: {
            uuid: resourceId,
            name: target.configuration.d1_databases[0].database_name,
          },
        }),
      };
    },
  });
  const db = await createReviewedMigrationDatabase({ target, request });
  assert.ok(db);
  assert.equal(sends, 1);
  for (const body of [
    "{}",
    JSON.stringify({ batch: [{ sql: "x".repeat(100001), params: [] }] }),
    JSON.stringify({ batch: [{ sql: "SELECT ?", params: [{}] }] }),
  ])
    await assert.rejects(
      request(
        "https://api.cloudflare.com/client/v4/accounts/" +
          target.configuration.account_id +
          "/d1/database/" +
          resourceId +
          "/query",
        { ...options, body },
      ),
    );
  await assert.rejects(
    request("https://external.invalid/query", { ...options, body: "{}" }),
  );
  assert.equal(sends, 1);
});

test("unknown delivered request is never resent; SQLite tail failure rolls back the complete local batch", async (t) => {
  const f = await personalReleaseFixture(t);
  let sends = 0;
  const lost = createReviewedD1JsonRequest({
    target,
    send: async () => {
      sends++;
      throw Error("synthetic lost response");
    },
  });
  const body = JSON.stringify({ batch: [{ sql: "SELECT 1", params: [] }] });
  await assert.rejects(
    lost(
      "https://api.cloudflare.com/client/v4/accounts/" +
        target.configuration.account_id +
        "/d1/database/" +
        resourceId +
        "/query",
      { ...options, body },
    ),
  );
  assert.equal(sends, 1);
  const request = createReviewedD1JsonRequest({
    target,
    send: async (_url, init) => {
      const { batch } = JSON.parse(init.body);
      return f.base.batch(
        batch.map((s) => f.base.prepare(s.sql).bind(...s.params)),
      );
    },
  });
  await assert.rejects(
    request(
      "https://api.cloudflare.com/client/v4/accounts/" +
        target.configuration.account_id +
        "/d1/database/" +
        resourceId +
        "/query",
      {
        ...options,
        body: JSON.stringify({
          batch: [
            {
              sql: "INSERT INTO workbench_snapshot VALUES('transport-proof','{}')",
              params: [],
            },
            { sql: "SELECT json('synthetic-failure')", params: [] },
          ],
        }),
      },
    ),
  );
  assert.equal(
    (
      await f.db
        .prepare(
          "SELECT count(*) n FROM workbench_snapshot WHERE id='transport-proof'",
        )
        .first()
    ).n,
    0,
  );
});

test("parameter/body bounds and missing POST result rows fail closed", async () => {
  let sends = 0;
  const request = createReviewedD1JsonRequest({
    target,
    send: async () => {
      sends++;
      return { ok: true, json: async () => ({ success: true, result: [] }) };
    },
  });
  const endpoint =
    "https://api.cloudflare.com/client/v4/accounts/" +
    target.configuration.account_id +
    "/d1/database/" +
    resourceId +
    "/query";
  await assert.rejects(
    request(endpoint, {
      ...options,
      body: JSON.stringify({
        batch: [{ sql: "SELECT 1", params: Array(101).fill(1) }],
      }),
    }),
  );
  const small = createReviewedD1JsonRequest({
    target,
    maxBodyBytes: 64,
    send: async () => {
      sends++;
    },
  });
  await assert.rejects(
    small(endpoint, {
      ...options,
      body: JSON.stringify({
        batch: [{ sql: "SELECT " + "1".repeat(100), params: [] }],
      }),
    }),
  );
  assert.equal(sends, 0);
  const bad = createReviewedD1JsonRequest({
    target,
    send: async (url) => ({
      ok: true,
      json: async () => ({
        success: true,
        result: url.endsWith("/query")
          ? []
          : {
              uuid: resourceId,
              name: target.configuration.d1_databases[0].database_name,
            },
      }),
    }),
  });
  const db = await createReviewedMigrationDatabase({ target, request: bad });
  await assert.rejects(db.prepare("SELECT 1").all());
});
