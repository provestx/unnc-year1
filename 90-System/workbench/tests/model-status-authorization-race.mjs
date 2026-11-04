// Synthetic identities and local D1; no provider/network request is made.
import { test } from "node:test";
import assert from "node:assert/strict";
import { stage3Fixture, ALICE } from "./fixtures/stage3-runtime-fixture.mjs";

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: model status refuses a grant revision changed after resolve`, async (t) => {
    const f = await stage3Fixture(t, { runtime });
    const identity = f.instance.access.identity;
    const authorize = identity.authorize.bind(identity);
    let injected = false;
    identity.authorize = async (principal, route) => {
      if (route.path === "/api/local/v2/model-status") {
        injected = true;
        await f.run(
          "INSERT INTO account_grant_state(user_id,revision) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET revision=excluded.revision",
          ALICE,
          crypto.randomUUID(),
        );
      }
      return authorize(principal, route);
    };
    t.after(() => {
      identity.authorize = authorize;
    });
    const response = await f.call(ALICE, "/model-status");
    assert.equal(injected, true);
    assert.equal(response.status, 403);
    assert.equal(f.sendCount, 0);
  });
