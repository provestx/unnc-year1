import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { readCutoverDetails } from "../scripts/read-large-release-state.mjs";

test("cutover details compare real trigger definitions and owner usage without leaking records", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {DISPATCH_FENCE_TRIGGERS} from "./cloud/intake/dispatch-cutover.ts";',
  });
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT); CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT); CREATE TABLE ai_daily_usage(attempt_id TEXT,principal_key TEXT,request_hash TEXT,state TEXT,questions INTEGER,day TEXT); CREATE TABLE auth_users(id TEXT,username TEXT,role TEXT); CREATE TABLE platform_owner(user_id TEXT,singleton INTEGER)",
  );
  for (const trigger of Object.values(api.DISPATCH_FENCE_TRIGGERS))
    db.exec(trigger);
  const id = "11111111-1111-4111-8111-111111111111",
    candidate = "22222222-2222-4222-8222-222222222222",
    sha = "a".repeat(40),
    runId = "456",
    lease = "release:456";
  const registration = JSON.stringify({
    accountId: id,
    username: "provest",
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  const put = (key, payload) =>
    db
      .prepare("INSERT INTO task_sync_state VALUES(?,?)")
      .run(key, JSON.stringify(payload));
  put(`range-candidate:run:${runId}`, {
    version: 1,
    state: "active",
    runId,
    sourceSha: sha,
    candidateId: candidate,
    leaseOwner: lease,
    accountId: id,
    operationId: "secret-operation",
  });
  put(`range-candidate:registration:${runId}`, {
    runId,
    sourceSha: sha,
    candidateId: candidate,
    leaseOwner: lease,
    accountId: id,
    registration,
  });
  db.prepare("INSERT INTO task_sync_state VALUES('site:release-smoke',?)").run(
    registration,
  );
  put(`scan-cutover:release-evidence:v1:${runId}`, {
    runId,
    sourceSha: sha,
    candidateId: candidate,
    leaseOwner: lease,
  });
  db.prepare("INSERT INTO auth_users VALUES(?,'provest','user')").run(id);
  db.prepare("INSERT INTO platform_owner VALUES(?,1)").run(id);
  const day = db.prepare("SELECT date('now','+8 hours') AS day").get().day;
  const add = db.prepare("INSERT INTO ai_daily_usage VALUES(?,?,?,?,?,?)");
  add.run("one", `native:${id}`, "x", "settled", 7, day);
  add.run("two", `native:${id}`, "x", "reserved", 3, day);
  add.run("three", `native:${id}`, "x", "not_sent", 70, day);
  const query = async (sql, args = []) => {
    assert.match(sql, /^SELECT\s/i);
    assert.doesNotMatch(sql, /\b(UPDATE|DELETE|INSERT|ALTER)\b/i);
    return { results: db.prepare(sql).all(...args) };
  };
  const input = {
    activationRunId: runId,
    activationVersion: candidate,
    sourceSha: sha,
    query,
  };
  const result = await readCutoverDetails(input);
  assert.equal(result.fence_definitions_match, true);
  assert.equal(result.registration_matches_owner, true);
  assert.equal(result.questions_used, 10);
  assert.equal(result.questions_remaining, 90);
  assert.doesNotMatch(
    JSON.stringify(result),
    /secret-operation|11111111|22222222/,
  );
  const marker = JSON.parse(
    db
      .prepare("SELECT payload FROM task_sync_state WHERE id=?")
      .get(`range-candidate:registration:${runId}`).payload,
  );
  db.prepare("UPDATE task_sync_state SET payload=? WHERE id=?").run(
    JSON.stringify({ ...marker, leaseOwner: "different" }),
    `range-candidate:registration:${runId}`,
  );
  assert.equal(
    (await readCutoverDetails(input)).registration_matches_owner,
    false,
  );
  db.prepare("UPDATE task_sync_state SET payload=? WHERE id=?").run(
    JSON.stringify(marker),
    `range-candidate:registration:${runId}`,
  );
  db.exec("DROP TRIGGER model_dispatch_fence_update");
  assert.equal(
    (await readCutoverDetails(input)).fence_definitions_match,
    false,
  );
  db.exec("DELETE FROM platform_owner");
  const missing = await readCutoverDetails(input);
  assert.equal(missing.registration_matches_owner, false);
  assert.equal(missing.questions_used, null);
});
