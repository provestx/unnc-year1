// Real local session/authority reads. Counts D1 statements; no remote services.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import {
  inflightReadOn,
  withInflightReadScope,
  withLiveIdentityRead,
} from "../cloud/access/inflight-read.ts";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

function countSql(queries, snippet) {
  return queries.filter((sql) => sql.includes(snippet)).length;
}

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: one request reuses in-flight session and authority reads`, async (t) => {
    const f = await runtimeFixture(t, {
      runtime,
      runtimeOptions: { accountLifecycle: { syntheticAccountIds: [ALICE] } },
      async beforeRuntime({ DB }) {
        for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
          .statements)
          await DB.prepare(sql).run();
      },
    });
    const prepare = f.DB.prepare.bind(f.DB);
    const queries = [];
    f.DB.prepare = (sql) => {
      queries.push(sql);
      return prepare(sql);
    };
    const started = performance.now();
    const response = await f.call(ALICE, "/me");
    const elapsedMs = performance.now() - started;
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.accountId, ALICE);
    const sessionReads = countSql(
      queries,
      "FROM auth_sessions s LEFT JOIN auth_users",
    );
    const authorityReads = countSql(
      queries,
      "FROM auth_users u LEFT JOIN account_profiles",
    );
    assert.ok(sessionReads >= 2 && sessionReads <= 3, String(sessionReads));
    assert.ok(
      authorityReads >= 2 && authorityReads <= 3,
      String(authorityReads),
    );
    const sequentialQueries = [];
    f.DB.prepare = (sql) => {
      sequentialQueries.push(sql);
      return prepare(sql);
    };
    const identity = f.instance.access.identity;
    const principal = await identity.resolve(await f.request(ALICE, "/me"));
    await identity.revalidate(principal);
    await f.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
    await assert.rejects(identity.revalidate(principal), {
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
        requestSessionReads: sessionReads,
        requestAuthorityReads: authorityReads,
        sequentialSessionReads: countSql(
          sequentialQueries,
          "FROM auth_sessions s LEFT JOIN auth_users",
        ),
      }),
    );
  });

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: concurrent callers do not share session I/O promises`, async (t) => {
    const f = await runtimeFixture(t, {
      runtime,
      runtimeOptions: { accountLifecycle: { syntheticAccountIds: [ALICE] } },
      async beforeRuntime({ DB }) {
        for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
          .statements)
          await DB.prepare(sql).run();
      },
    });
    const prepare = f.DB.prepare.bind(f.DB);
    const queries = [];
    f.DB.prepare = (sql) => {
      queries.push(sql);
      return prepare(sql);
    };
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => f.call(ALICE, "/me")),
    );
    assert.ok(responses.every((response) => response.status === 200));
    const bodies = await Promise.all(
      responses.map((response) => response.json()),
    );
    assert.equal(new Set(bodies.map((body) => body.accountId)).size, 1);
    const sessionReads = countSql(
      queries,
      "FROM auth_sessions s LEFT JOIN auth_users",
    );
    const authorityReads = countSql(
      queries,
      "FROM auth_users u LEFT JOIN account_profiles",
    );
    assert.ok(sessionReads >= 8, String(sessionReads));
    assert.ok(authorityReads >= 8, String(authorityReads));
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
  await withInflightReadScope(async () => {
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
});

test("in-flight keys do not mix different sessions or accounts", async () => {
  const db = {};
  const seen = [];
  const [alice, bob] = await withInflightReadScope(() =>
    Promise.all([
      inflightReadOn(db, "auth-session:alice", async () => {
        seen.push("alice");
        return "alice-row";
      }),
      inflightReadOn(db, "auth-session:bob", async () => {
        seen.push("bob");
        return "bob-row";
      }),
    ]),
  );
  assert.equal(alice, "alice-row");
  assert.equal(bob, "bob-row");
  assert.deepEqual(seen.sort(), ["alice", "bob"]);
});

test("a live fence sees session revocation after a cached identity read", async () => {
  const owner = {};
  let row = "present";
  await withInflightReadScope(async () => {
    const first = await inflightReadOn(owner, "session:alice", async () => row);
    row = "revoked";
    const cached = await inflightReadOn(owner, "session:alice", async () => row);
    assert.equal(first, "present");
    assert.equal(cached, "present");
    const fenced = await withLiveIdentityRead(() =>
      inflightReadOn(owner, "session:alice", async () => row),
    );
    assert.equal(fenced, "revoked");
  });
});

test("one request reuses a completed session read until a live fence", async () => {
  const owner = {};
  let attempts = 0;
  await withInflightReadScope(async () => {
    const first = await inflightReadOn(owner, "session:alice", async () => {
      attempts += 1;
      return "row";
    });
    const second = await inflightReadOn(owner, "session:alice", async () => {
      attempts += 1;
      return "should-not-run";
    });
    assert.equal(first, "row");
    assert.equal(second, "row");
    assert.equal(attempts, 1);
    const fenced = await withLiveIdentityRead(() =>
      inflightReadOn(owner, "session:alice", async () => {
        attempts += 1;
        return "fresh";
      }),
    );
    assert.equal(fenced, "fresh");
    assert.equal(attempts, 2);
  });
});

test("without a request scope each caller runs its own work", async () => {
  const owner = {};
  let attempts = 0;
  const [first, second] = await Promise.all([
    inflightReadOn(owner, "session:alice", async () => {
      attempts += 1;
      return "a";
    }),
    inflightReadOn(owner, "session:alice", async () => {
      attempts += 1;
      return "b";
    }),
  ]);
  assert.equal(attempts, 2);
  assert.deepEqual([first, second].sort(), ["a", "b"]);
});
