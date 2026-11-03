import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";

async function fixture(t) {
  const api = await stage2Api(t, { additionalExports: 'export {confirmContainerReleaseHealth} from "./cloud/container-release-health.ts";' });
  const sql = new DatabaseSync(":memory:"); t.after(() => sql.close());
  sql.exec("CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER); INSERT INTO study_writer_lease VALUES('study','publish-123-1',9999999999999); INSERT INTO task_sync_state VALUES('site:maintenance','{\"enabled\":true}');");
  const source = "a".repeat(40), tree = "b".repeat(40);
  const checkpoint = { version: 1, runId: "123-1", phase: "container-probe-requested", previousVersionId: "00000000-0000-0000-0000-000000000001", candidateVersionId: "00000000-0000-0000-0000-000000000002", sha: source, tree };
  sql.prepare("INSERT INTO task_sync_state VALUES(?,?)").run("release:large-container-deploy:v1", JSON.stringify(checkpoint));
  return { api, sql, db: sqliteDriver(sql), source, checkpoint };
}
test("one-shot health confirms only the active source, lease and maintenance", async (t) => {
  const f = await fixture(t); let calls = 0;
  assert.equal(await f.api.confirmContainerReleaseHealth(f.db, f.source, async () => { calls++; return true; }), true);
  assert.equal(await f.api.confirmContainerReleaseHealth(f.db, f.source, async () => { calls++; return true; }), true);
  assert.equal(calls, 1);
  assert.equal(JSON.parse(f.sql.prepare("SELECT payload FROM task_sync_state WHERE id=?").get("release:large-container-health:v1").payload).state, "ready");
  f.sql.exec("UPDATE task_sync_state SET payload='{\"enabled\":false}' WHERE id='site:maintenance'");
  await assert.rejects(f.api.confirmContainerReleaseHealth(f.db, f.source, async () => true), /health unavailable/);
});
test("a failed health probe is recorded once and cannot be silently retried", async (t) => {
  const f = await fixture(t); let calls = 0;
  await assert.rejects(f.api.confirmContainerReleaseHealth(f.db, f.source, async () => { calls++; throw Error("synthetic"); }), /health unavailable/);
  await assert.rejects(f.api.confirmContainerReleaseHealth(f.db, f.source, async () => { calls++; return true; }), /health unavailable/);
  assert.equal(calls, 1);
  assert.equal(JSON.parse(f.sql.prepare("SELECT payload FROM task_sync_state WHERE id=?").get("release:large-container-health:v1").payload).state, "failed");
});
test("wrong source or absent lease never invokes the container", async (t) => {
  const f = await fixture(t); let calls = 0;
  await assert.rejects(f.api.confirmContainerReleaseHealth(f.db, "c".repeat(40), async () => { calls++; return true; }), /health unavailable/);
  f.sql.exec("DELETE FROM study_writer_lease");
  await assert.rejects(f.api.confirmContainerReleaseHealth(f.db, f.source, async () => { calls++; return true; }), /health unavailable/);
  assert.equal(calls, 0);
});
test("concurrent probes do not run twice and lease loss prevents a ready receipt", async (t) => {
  const f = await fixture(t); let calls = 0, release;
  const wait = new Promise((resolve) => { release = resolve; });
  const first = f.api.confirmContainerReleaseHealth(f.db, f.source, async () => { calls++; await wait; return true; });
  while (!calls) await new Promise((resolve) => setTimeout(resolve, 0));
  await assert.rejects(f.api.confirmContainerReleaseHealth(f.db, f.source, async () => { calls++; return true; }), /health unavailable/);
  f.sql.exec("DELETE FROM study_writer_lease"); release();
  await assert.rejects(first, /health unavailable/);
  assert.equal(calls, 1);
  assert.equal(JSON.parse(f.sql.prepare("SELECT payload FROM task_sync_state WHERE id=?").get("release:large-container-health:v1").payload).state, "pending");
});
