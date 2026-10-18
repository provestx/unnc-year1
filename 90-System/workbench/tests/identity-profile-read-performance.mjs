// Real local session/authority/lifecycle checks; only the display read is coalesced.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: authority supplies the fresh display name without a separate identity profile query`, async (t) => {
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
    const principal = await identity.resolve(await f.request(ALICE, "/me"));
    assert.equal(principal.username, "Alice_Demo");
    assert.equal(
      queries.filter((sql) =>
        sql.startsWith("SELECT display_username FROM account_profiles"),
      ).length,
      0,
    );
    assert.equal(
      queries.filter((sql) =>
        sql.includes("FROM auth_sessions s LEFT JOIN auth_users"),
      ).length,
      1,
    );
    assert.equal(
      queries.filter((sql) =>
        sql.includes("FROM auth_users u LEFT JOIN account_profiles"),
      ).length,
      1,
    );
    await f.run(
      "UPDATE account_profiles SET display_username='ALICE_DEMO' WHERE user_id=?",
      ALICE,
    );
    assert.equal((await identity.revalidate(principal)).username, "ALICE_DEMO");
    // Callers without the authority read (including /auth/me) retain the
    // existing default display lookup and return the current profile.
    const direct = await f.api.resolveAccountIdentity(
      f.env,
      await f.request(ALICE, "/auth/me"),
      async () => null,
    );
    assert.equal(direct.username, "ALICE_DEMO");
    assert.equal(
      queries.filter((sql) =>
        sql.startsWith("SELECT display_username FROM account_profiles"),
      ).length,
      1,
    );
    await f.run(
      "UPDATE account_profiles SET display_username='Wrong_Name' WHERE user_id=?",
      ALICE,
    );
    await assert.rejects(identity.revalidate(principal), {
      code: "UNAVAILABLE",
    });
    await f.run(
      "UPDATE account_profiles SET display_username='ALICE_DEMO' WHERE user_id=?",
      ALICE,
    );
    await assert.rejects(identity.revalidate({ ...principal }), {
      code: "FORBIDDEN",
    });
    await f.run("INSERT INTO account_grant_state VALUES(?,'grant-1')", ALICE);
    await f.run(
      "INSERT INTO account_capability_grants VALUES(?,'business:body:read','grant-1',NULL)",
      ALICE,
    );
    assert.ok(
      (
        await identity.revalidate(principal, "business:body:read")
      ).capabilities.includes("business:body:read"),
    );
    await f.run(
      "UPDATE account_capability_grants SET revoked_at=? WHERE user_id=?",
      new Date().toISOString(),
      ALICE,
    );
    await assert.rejects(identity.revalidate(principal, "business:body:read"), {
      code: "FORBIDDEN",
    });
    await f.run(
      "INSERT INTO account_lifecycle VALUES(?,'deactivated',?,?)",
      ALICE,
      crypto.randomUUID(),
      new Date().toISOString(),
    );
    await assert.rejects(identity.revalidate(principal), {
      code: "AUTH_REQUIRED",
    });
    await f.run("DELETE FROM account_lifecycle WHERE user_id=?", ALICE);
    await f.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
    await assert.rejects(identity.revalidate(principal), {
      code: "AUTH_REQUIRED",
    });
  });
