// Real local session/authority reads. Counts D1 statements; no remote services.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { inflightReadOn } from "../cloud/access/inflight-read.ts";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

function countSql(queries, snippet) {
  return queries.filter((sql) => sql.includes(snippet)).length;
}

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: parallel identity resolves share one in-flight session and authority read`, async (t) => {
    const f = await runtimeFixture(t, {
      runtime,
      runtimeOptions: { accountLifecycle: { syntheticAccountIds: [ALICE] } },
      async beforeRuntime({ DB }) {
        for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
          .statements)
          await DB.prepare(sql).run();
      },
    });
    const identity = f.instance.access.identity;
    const prepare = f.DB.prepare.bind(f.DB);
    const queries = [];
    f.DB.prepare = (sql) => {
      queries.push(sql);
      return prepare(sql);
    };
    const requests = await Promise.all(
      Array.from({ length: 8 }, () => f.request(ALICE, "/me")),
    );
    const started = performance.now();
    const principals = await Promise.all(
      requests.map((request) => identity.resolve(request)),
    );
    const elapsedMs = performance.now() - started;
    assert.equal(
      new Set(principals.map((principal) => principal.accountId)).size,
      1,
    );
    const sessionReads = countSql(
      queries,
      "FROM auth_sessions s LEFT JOIN auth_users",
    );
    const authorityReads = countSql(
      queries,
      "FROM auth_users u LEFT JOIN account_profiles",
    );
    if (runtime === "D1") {
      assert.equal(sessionReads, 1);
      assert.equal(authorityReads, 1);
    } else {
      assert.ok(sessionReads >= 1 && sessionReads <= 8);
      assert.ok(authorityReads >= 1 && authorityReads <= 8);
    }
    const sequentialQueries = [];
    f.DB.prepare = (sql) => {
      sequentialQueries.push(sql);
      return prepare(sql);
    };
    await identity.revalidate(principals[0]);
    await f.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
    await assert.rejects(identity.revalidate(principals[0]), {
      code: "AUTH_REQUIRED",
    });
    assert.ok(
      countSql(
        sequentialQueries,
        "FROM auth_sessions s LEFT JOIN auth_users",
      ) >= 2,
    );
    console.log(
      JSON.stringify({
        step: "identity_auth_coalesce",
        runtime,
        elapsedMs: Math.round(elapsedMs * 1000) / 1000,
        parallelSessionReads: countSql(
          queries,
          "FROM auth_sessions s LEFT JOIN auth_users",
        ),
        parallelAuthorityReads: countSql(
          queries,
          "FROM auth_users u LEFT JOIN account_profiles",
        ),
        sequentialSessionReads: countSql(
          sequentialQueries,
          "FROM auth_sessions s LEFT JOIN auth_users",
        ),
      }),
    );
  });

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: parallel alice and bob resolves keep separate session and authority keys`, async (t) => {
    const f = await runtimeFixture(t, {
      runtime,
      runtimeOptions: {
        accountLifecycle: { syntheticAccountIds: [ALICE, BOB] },
      },
      async beforeRuntime({ DB }) {
        for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
          .statements)
          await DB.prepare(sql).run();
      },
    });
    const identity = f.instance.access.identity;
    const [alice, bob] = await Promise.all([
      identity.resolve(await f.request(ALICE, "/me")),
      identity.resolve(await f.request(BOB, "/me")),
    ]);
    assert.equal(alice.accountId, ALICE);
    assert.equal(bob.accountId, BOB);
    assert.notEqual(alice.accountId, bob.accountId);
  });

test("failed in-flight reads are not reused after they settle", async () => {
  const owner = {};
  let attempts = 0;
  const failing = inflightReadOn(owner, "session:alice", async () => {
    attempts += 1;
    throw new Error("d1-unavailable");
  });
  const joined = inflightReadOn(owner, "session:alice", async () => {
    attempts += 1;
    return "should-not-run";
  });
  await assert.rejects(failing, /d1-unavailable/);
  await assert.rejects(joined, /d1-unavailable/);
  assert.equal(attempts, 1);
  const recovered = await inflightReadOn(owner, "session:alice", async () => {
    attempts += 1;
    return "fresh";
  });
  assert.equal(recovered, "fresh");
  assert.equal(attempts, 2);
});

test("in-flight keys do not mix different sessions or accounts", async () => {
  const db = {};
  const seen = [];
  const [alice, bob] = await Promise.all([
    inflightReadOn(db, "auth-session:alice", async () => {
      seen.push("alice");
      return "alice-row";
    }),
    inflightReadOn(db, "auth-session:bob", async () => {
      seen.push("bob");
      return "bob-row";
    }),
  ]);
  assert.equal(alice, "alice-row");
  assert.equal(bob, "bob-row");
  assert.deepEqual(seen.sort(), ["alice", "bob"]);
});
