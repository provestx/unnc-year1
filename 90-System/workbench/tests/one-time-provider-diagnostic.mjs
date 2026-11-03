import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

test("one-shot diagnostic authenticates, limits dispatch and returns only safe metadata", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/one-time-provider-diagnostic.ts";',
  });
  const f = await runtimeFixture(t, { api, runtime: "SQLite", enabled: false });
  for (const name of [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
  ])
    for (const statement of stage3SchemaPlan(name).statements)
      await f.run(statement);
  await f.run("UPDATE auth_users SET username='provestx' WHERE id=?", ALICE);
  await f.run(
    "UPDATE account_profiles SET display_username='provestx' WHERE user_id=?",
    ALICE,
  );
  f.env.MODEL_PROVIDER = "openai";
  f.env.OPENAI_API_KEY = "synthetic-key";
  let sends = 0;
  const oldFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = oldFetch;
  });
  globalThis.fetch = async () => {
    sends++;
    return new Response(
      JSON.stringify({
        error: { code: "permission_denied", message: "never-expose-this" },
      }),
      { status: 403, headers: { "x-request-id": "req_1234567890abcdef" } },
    );
  };
  const request = (actor) =>
    f.request(actor, "/api/local/v2/diagnostics/openai-once", {
      method: "POST",
    });
  const rejected = await api.oneTimeProviderDiagnostic(
    await request(BOB),
    f.env,
  );
  assert.equal(rejected.status, 403);
  assert.equal(sends, 0);
  await f.run(
    "INSERT INTO study_writer_lease VALUES('study','synthetic-release',?)",
    Date.now() + 60_000,
  );
  await api.scheduledOneTimeProviderDiagnostic(f.env, "* * * * *");
  assert.equal(sends, 0);
  await f.run("DELETE FROM study_writer_lease WHERE id='study'");
  const [first, second] = await Promise.all([
    api.oneTimeProviderDiagnostic(await request(ALICE), f.env),
    api.oneTimeProviderDiagnostic(await request(ALICE), f.env),
    api.scheduledOneTimeProviderDiagnostic(f.env, "* * * * *"),
  ]);
  const outcomes = [await first.json(), await second.json()];
  assert.equal(sends, 1);
  assert.ok(outcomes.some((result) => result.state === "rejected"));
  assert.ok(
    outcomes.every((result) => ["started", "rejected"].includes(result.state)),
  );
  assert.doesNotMatch(
    JSON.stringify(outcomes),
    /never-expose-this|synthetic-key/,
  );
  const replay = await api.oneTimeProviderDiagnostic(
    await request(ALICE),
    f.env,
  );
  const result = await replay.json();
  assert.equal(result.state, "rejected");
  assert.equal(result.httpStatus, 403);
  assert.equal(result.category, "permission_denied");
  assert.equal(result.billing, "unknown");
  assert.equal(sends, 1);
});
