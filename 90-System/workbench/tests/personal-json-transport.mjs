// Local JSON loopback into a real Miniflare D1 binding; no REST atomicity claim.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createReviewedD1JsonRequest,
  createReviewedMigrationDatabase,
  migrationCommand,
} from "../scripts/migrate-cloud.mjs";
import {
  migrationCatalog,
  migrationDigest,
  migrationDataSnapshot,
} from "../scripts/production-migration-ledger.mjs";
import { personalReleaseFixture } from "./fixtures/personal-release.mjs";
import { cloudflare } from "../scripts/release-backup.mjs";
const resourceId = "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6";
const target = {
  resourceId,
  configuration: {
    account_id: "b47e61f0f5f8d4c78c85f941a07ffa50",
    d1_databases: [
      {
        binding: "DB",
        database_name: "unncstudy-personal",
        database_id: resourceId,
      },
    ],
  },
};
const endpoint = `https://api.cloudflare.com/client/v4/accounts/${target.configuration.account_id}/d1/database/${resourceId}`;
const identity = {
  uuid: resourceId,
  name: target.configuration.d1_databases[0].database_name,
};
const options = () => ({
  method: "POST",
  redirect: "error",
  signal: AbortSignal.timeout(30000),
});
const reply = (result) => ({
  ok: true,
  json: async () => ({ success: true, result }),
});
const unknown = (error) => {
  assert.equal(error.code, "UNNC_D1_JSON_OUTCOME_UNKNOWN");
  assert.equal(
    error.message,
    "Reviewed D1 JSON delivery outcome unknown; migration closed",
  );
  assert.equal(error.cause, undefined);
  assert.doesNotMatch(error.stack, /private-sentinel/);
  return true;
};

test("restore probe accepts only a positively identified provider SQL rejection", async () => {
  const sql = "SELECT json('personal-release-atomic-probe-reject')";
  const body = JSON.stringify({
    batch: [
      {
        sql: "INSERT INTO task_sync_state VALUES(?,?)",
        params: ["release:0013-atomic-probe:1-1", "{}"],
      },
      { sql, params: [] },
    ],
  });
  const targetRoute = "/d1/database/c8f74c6b-2225-4904-bb61-95cefe8f5e21/query";
  for (const [route, message, expected] of [
    [targetRoute, "D1_ERROR: malformed JSON: SQLITE_ERROR", true],
    [targetRoute, "Authentication error", false],
    [
      "/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query",
      "malformed JSON",
      false,
    ],
  ]) {
    await assert.rejects(
      cloudflare(route, { method: "POST", body }, async () => ({
        ok: false,
        status: 400,
        json: async () => ({
          success: false,
          errors: [{ code: 7500, message }],
        }),
      })),
      (error) =>
        error.expectedAtomicTail === expected &&
        !error.message.includes("malformed JSON"),
    );
  }
  const request = createReviewedD1JsonRequest({
    target,
    production: true,
    send: async () => {
      throw Object.assign(Error("provider details must stay private"), {
        expectedAtomicTail: true,
      });
    },
  });
  await assert.rejects(
    request(endpoint + "/query", { ...options(), body }),
    (error) =>
      error.code === "UNNC_D1_EXPECTED_ATOMIC_TAIL" &&
      error.cause === undefined,
  );
});

for (const mode of ["success", "tail-failure", "lost-response"])
  test(`real local D1: complete bounded JSON batch ${mode}`, async (t) => {
    let mutationDeliveries = 0,
      statements,
      jsonBytes,
      argvBytes;
    const f = await personalReleaseFixture(t, {
      runtime: "D1",
      resourceId,
      databaseWrapper: async (native) => {
        const request = createReviewedD1JsonRequest({
          target,
          production: true,
          send: async (url, init) => {
            assert.equal(init.redirect, "error");
            assert.deepEqual(init.headers, {
              "Content-Type": "application/json",
            });
            if (url === endpoint) return reply(identity);
            assert.equal(url, endpoint + "/query");
            const { batch } = JSON.parse(init.body);
            const mutation = batch.some(
              (s) => s.sql === "PRAGMA defer_foreign_keys=ON",
            );
            if (mutation) {
              mutationDeliveries++;
              statements = batch.length;
              jsonBytes = Buffer.byteLength(init.body);
              argvBytes = Buffer.byteLength(migrationCommand(batch));
              assert.equal(statements, 195);
              assert.ok(argvBytes > 128 * 1024);
              assert.deepEqual(JSON.parse(init.body), { batch });
            }
            const prepared = batch.map(({ sql, params }) =>
              native.prepare(sql).bind(...params),
            );
            if (mutation && mode === "tail-failure")
              prepared.push(
                native.prepare("SELECT json('private-sentinel-tail-failure')"),
              );
            const results = await native.batch(prepared);
            if (mutation && mode === "lost-response")
              throw Error("private-sentinel-committed-disconnect");
            return reply(results);
          },
        });
        return createReviewedMigrationDatabase({
          target,
          request,
          production: true,
        });
      },
    });
    const beforeCatalog = migrationDigest(await migrationCatalog(f.db));
    const beforeData = migrationDigest(await migrationDataSnapshot(f.db));
    if (mode === "tail-failure") {
      await assert.rejects(f.runner().apply(), unknown);
      assert.equal(
        migrationDigest(await migrationCatalog(f.db)),
        beforeCatalog,
      );
      assert.equal(
        migrationDigest(await migrationDataSnapshot(f.db)),
        beforeData,
      );
      assert.equal(
        (
          await f.db
            .prepare(
              "SELECT count(*) n FROM workbench_migration_journal WHERE migration_id='0013'",
            )
            .first()
        ).n,
        0,
      );
    } else {
      const receipt = await f.runner().apply();
      assert.equal(receipt.migrationId, "0013");
      assert.deepEqual(await f.runner().apply(), receipt);
      assert.equal(
        (
          await f.db
            .prepare(
              "SELECT count(*) n FROM workbench_migration_journal WHERE migration_id='0013'",
            )
            .first()
        ).n,
        1,
      );
      assert.equal(
        JSON.parse(
          (
            await f.db
              .prepare(
                "SELECT payload FROM task_sync_state WHERE id='site:maintenance'",
              )
              .first()
          ).payload,
        ).enabled,
        true,
      );
    }
    assert.equal(mutationDeliveries, 1);
    console.log(
      JSON.stringify({
        backend: "Miniflare D1 binding",
        mode,
        statements,
        argvBytes,
        jsonBytes,
        mutationDeliveries,
      }),
    );
  });

test("exact target, framing and size rejection happens before delivery", async () => {
  let sends = 0;
  const request = createReviewedD1JsonRequest({
    target,
    production: true,
    send: async () => {
      sends++;
      return reply(identity);
    },
  });
  const db = await createReviewedMigrationDatabase({
    target,
    request,
    production: true,
  });
  assert.ok(db);
  assert.equal(sends, 1);
  for (const body of [
    "{}",
    "not-json",
    "null",
    JSON.stringify({ batch: [] }),
    JSON.stringify({ batch: [{ sql: "SELECT 1", params: [] }], extra: true }),
    JSON.stringify({ batch: [{ sql: "x".repeat(100001), params: [] }] }),
    JSON.stringify({ batch: [{ sql: "SELECT ?", params: [{}] }] }),
    JSON.stringify({
      batch: [{ sql: "SELECT ?", params: Array(101).fill(1) }],
    }),
    JSON.stringify({
      batch: [{ sql: "SELECT ?", params: ["x".repeat(2000001)] }],
    }),
  ])
    await assert.rejects(request(endpoint + "/query", { ...options(), body }));
  const body = JSON.stringify({ batch: [{ sql: "SELECT 1", params: [] }] });
  for (const url of [
    endpoint.replace(resourceId, "wrong"),
    endpoint + "/query/",
    endpoint + "/query?x=1",
    "https://external.invalid/query",
  ])
    await assert.rejects(request(url, { ...options(), body }));
  await assert.rejects(
    request(endpoint + "/query", {
      ...options(),
      body,
      credentials: "include",
    }),
  );
  await assert.rejects(
    request(endpoint, { ...options(), method: "GET", body }),
  );
  await assert.rejects(
    request(endpoint + "/query", {
      ...options(),
      signal: AbortSignal.abort(),
      body,
    }),
  );
  const small = createReviewedD1JsonRequest({
    target,
    production: true,
    maxBodyBytes: 16,
    send: async () => {
      sends++;
    },
  });
  await assert.rejects(small(endpoint + "/query", { ...options(), body }));
  assert.equal(sends, 1);
  assert.throws(() =>
    createReviewedD1JsonRequest({
      target: { ...target, resourceId: "wrong" },
      send: async () => {},
    }),
  );
});

test("delivery, decoding and abort errors are redacted and never retried", async () => {
  const body = JSON.stringify({ batch: [{ sql: "SELECT 1", params: [] }] });
  for (const mode of [
    "throw",
    "decode",
    "http",
    "envelope",
    "abort-send",
    "abort-decode",
  ]) {
    let sends = 0;
    const controller = new AbortController();
    const request = createReviewedD1JsonRequest({
      target,
      production: true,
      send: async () => {
        sends++;
        if (mode === "throw") throw Error("private-sentinel-auth-and-SQL");
        if (mode === "abort-send") {
          controller.abort();
          return new Promise(() => {});
        }
        if (mode === "http")
          return { ok: false, statusText: "private-sentinel-auth-and-SQL" };
        return {
          ok: true,
          json: async () => {
            if (mode === "decode") throw Error("private-sentinel-auth-and-SQL");
            if (mode === "abort-decode") {
              controller.abort();
              return new Promise(() => {});
            }
            return {
              success: false,
              errors: [{ message: "private-sentinel-auth-and-SQL" }],
            };
          },
        };
      },
    });
    await assert.rejects(
      request(endpoint + "/query", {
        ...options(),
        signal: controller.signal,
        body,
      }),
      unknown,
    );
    assert.equal(sends, 1, mode);
  }
});

test("timeout bounds an ignoring port and validated request options are captured", async () => {
  const body = JSON.stringify({ batch: [{ sql: "SELECT 1", params: [] }] });
  let sends = 0;
  const timeout = createReviewedD1JsonRequest({
    target,
    production: true,
    send: async () => {
      sends++;
      return new Promise((resolve) => setTimeout(() => resolve(reply([])), 25));
    },
  });
  await assert.rejects(
    timeout(endpoint + "/query", {
      ...options(),
      signal: AbortSignal.timeout(1),
      body,
    }),
    unknown,
  );
  assert.equal(sends, 1);
  const request = createReviewedD1JsonRequest({
    target,
    production: true,
    send: async (_url, init) => {
      assert.equal(init.body, body);
      assert.deepEqual(init.headers, { "Content-Type": "application/json" });
      return reply([]);
    },
  });
  const mutable = {
    ...options(),
    body,
    headers: { Authorization: "private-sentinel" },
  };
  const pending = request(endpoint + "/query", mutable);
  mutable.body = "{}";
  mutable.signal = AbortSignal.abort();
  await pending;
});

test("database retains native identity and exact ordered result count validation", async () => {
  for (const native of [
    { ...identity, uuid: "wrong" },
    { ...identity, name: "wrong" },
  ]) {
    const request = createReviewedD1JsonRequest({
      target,
      production: true,
      send: async () => reply(native),
    });
    await assert.rejects(
      createReviewedMigrationDatabase({ target, request, production: true }),
    );
  }
  for (const result of [
    [],
    [{ success: false, results: [] }],
    [{ success: true }],
    [
      { success: true, results: [] },
      { success: true, results: [] },
    ],
  ]) {
    const request = createReviewedD1JsonRequest({
      target,
      production: true,
      send: async (url) => reply(url === endpoint ? identity : result),
    });
    const db = await createReviewedMigrationDatabase({
      target,
      request,
      production: true,
    });
    await assert.rejects(db.prepare("SELECT 1").all());
  }
  const request = createReviewedD1JsonRequest({
    target,
    production: true,
    send: async (url) =>
      reply(
        url === endpoint
          ? identity
          : [
              { success: true, results: [{ position: 1 }] },
              { success: true, results: [{ position: 2 }] },
            ],
      ),
  });
  const db = await createReviewedMigrationDatabase({
    target,
    request,
    production: true,
  });
  assert.deepEqual(
    (await db.batch([db.prepare("SELECT 1"), db.prepare("SELECT 2")])).map(
      (r) => r.results[0].position,
    ),
    [1, 2],
  );
});

test("stable DB facade permits in-place guards while retaining statement ownership", async () => {
  let deliveries = 0;
  const request = createReviewedD1JsonRequest({
    target,
    production: true,
    send: async (url) => {
      if (url === endpoint) return reply(identity);
      deliveries++;
      return reply([{ success: true, results: [{ n: 1 }] }]);
    },
  });
  const db = await createReviewedMigrationDatabase({
    target,
    request,
    production: true,
  });
  const foreign = await createReviewedMigrationDatabase({
    target,
    request,
    production: true,
  });
  const originalPrepare = db.prepare;
  const originalBatch = db.batch;
  let guarded = 0;
  Object.defineProperties(db, {
    prepare: {
      configurable: true,
      writable: true,
      value: (sql) => originalPrepare(sql),
    },
    batch: {
      configurable: true,
      writable: true,
      value: (statements) => {
        guarded++;
        return originalBatch(statements);
      },
    },
    withSession: {
      configurable: true,
      writable: true,
      value: () => {
        throw Error("closed");
      },
    },
  });
  const statement = db.prepare("SELECT 1 n");
  assert.deepEqual((await db.batch([statement]))[0].results, [{ n: 1 }]);
  assert.equal(guarded, 1);
  await assert.rejects(db.batch([foreign.prepare("SELECT 1 n")]));
  await assert.rejects(foreign.batch([statement]));
  await assert.rejects(db.batch([{ ...statement }]));
  assert.equal(deliveries, 1);
});
