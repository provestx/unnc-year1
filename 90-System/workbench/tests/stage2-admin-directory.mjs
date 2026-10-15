// Actual owner-only lookup and assignment against synthetic native accounts.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runtimeFixture,
  ALICE,
  BOB,
  OWNER,
} from "./fixtures/stage2-runtime-fixture.mjs";

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: owner resolves exact case-insensitive username to trusted UUID; other roles cannot discover targets`, async (t) => {
    const f = await runtimeFixture(t, { runtime, ownerPreview: true });
    const route = "/admins/target?username=bOb_DeMo";
    assert.equal((await f.call(ALICE, route)).status, 403);
    const response = await f.call(OWNER, route);
    assert.equal(response.status, 200, await response.clone().text());
    const { target } = await response.json();
    assert.deepEqual(target, {
      kind: "account",
      accountId: BOB,
      username: "Bob_Demo",
      role: "user",
      grantRevision: "g:ungranted.o:-",
    });
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    for (const query of ["bob", "missing_demo", "owner_demo"])
      assert.equal(
        (await (await f.call(OWNER, "/admins/target?username=" + query)).json())
          .target,
        null,
      );
    for (const query of [
      "username=bob_demo&username=alice_demo",
      "username=bob_demo&accountId=" + ALICE,
      "username=%25",
      "username=" + "x".repeat(33),
    ])
      assert.equal(
        (await f.call(OWNER, "/admins/target?" + query)).status,
        422,
      );
    const input = {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      targetAccountId: target.accountId,
      administrator: true,
      expectedRevision: target.grantRevision,
    };
    const assigned = await f.call(OWNER, "/admins/assign", {
      method: "POST",
      input,
    });
    assert.equal(assigned.status, 200, await assigned.clone().text());
    const current = (await (await f.call(OWNER, route)).json()).target;
    assert.equal(current.role, "administrator");
    assert.notEqual(current.grantRevision, target.grantRevision);
    assert.equal(
      (await f.call(BOB, "/admins/target?username=alice_demo")).status,
      403,
    );
    const stale = await f.call(OWNER, "/admins/assign", {
      method: "POST",
      input: {
        ...input,
        operationId: crypto.randomUUID(),
        administrator: false,
      },
    });
    assert.equal(stale.status, 409);
    assert.equal(
      (
        await f.DB.prepare("SELECT role FROM auth_users WHERE id=?")
          .bind(BOB)
          .first()
      ).role,
      "user",
    );
  });

test("lookup denial/revocation precedes target disclosure, and a disabled endpoint cannot enumerate accounts", async (t) => {
  const f = await runtimeFixture(t, { ownerPreview: true });
  const prepare = f.DB.prepare;
  let reads = 0;
  f.DB.prepare = (query) => {
    if (query.includes("SELECT id FROM auth_users WHERE username=")) reads++;
    return prepare(query);
  };
  assert.equal(
    (await f.call(ALICE, "/admins/target?username=bob_demo")).status,
    403,
  );
  assert.equal(reads, 0);
  const target = prepare(
    "SELECT id FROM auth_users WHERE username=? COLLATE NOCASE AND role='user' LIMIT 2",
  );
  f.DB.prepare = (query) =>
    query.startsWith("SELECT id FROM auth_users WHERE username=")
      ? {
          bind(...values) {
            return {
              async all() {
                await f.run("DELETE FROM platform_owner");
                return target.bind(...values).all();
              },
            };
          },
        }
      : prepare(query);
  const denied = await f.call(OWNER, "/admins/target?username=bob_demo");
  assert.equal(denied.status, 403);
  assert.doesNotMatch(await denied.text(), /Bob_Demo|22222222/);
  const disabled = await runtimeFixture(t, { enabled: false });
  assert.equal(
    (await disabled.call(ALICE, "/admins/target?username=bob_demo")).status,
    503,
  );
});
