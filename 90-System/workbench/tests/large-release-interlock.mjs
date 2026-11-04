import test from "node:test";
import assert from "node:assert/strict";
import { assertNoUnfinishedLargeRelease } from "../scripts/large-release-interlock.mjs";

test("only absent or verified checkpoints allow ordinary publishing", async () => {
  const query = (payloads) => async () => ({
    results: payloads.map((payload) => ({ payload })),
  });
  await assertNoUnfinishedLargeRelease({ query: query([]) });
  await assertNoUnfinishedLargeRelease({
    query: query([JSON.stringify({ phase: "container-health-verified" })]),
  });
  for (const value of [
    "bad",
    "null",
    JSON.stringify({ phase: "upload-starting" }),
    JSON.stringify({ phase: "closed-selection-starting" }),
    JSON.stringify({ phase: "container-health-failed" }),
  ])
    await assert.rejects(
      assertNoUnfinishedLargeRelease({ query: query([value]) }),
    );
  await assert.rejects(
    assertNoUnfinishedLargeRelease({ query: async () => ({}) }),
  );
});

test("health recovery verifies applications and atomically resolves only the active candidate", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { reconcileLargeHealth } =
    await import("../scripts/large-release-interlock.mjs");
  const sql = new DatabaseSync(":memory:");
  sql.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL)",
  );
  sql
    .prepare("INSERT INTO study_writer_lease VALUES('study',?,?)")
    .run("holder", Date.now() + 60000);
  const initial = {
    phase: "container-health-failed",
    sourceSha: "source",
    candidateVersionId: "candidate",
    images: {},
    applications: [],
  };
  sql
    .prepare("INSERT INTO task_sync_state VALUES(?,?)")
    .run("release:large-container-provision:v1", JSON.stringify(initial));
  const query = async (statement, params = []) => {
    const parsed = sql.prepare(statement);
    return {
      results: /^SELECT/.test(statement)
        ? parsed.all(...params)
        : (parsed.run(...params), []),
    };
  };
  let checked = 0;
  const options = {
    query,
    owner: "holder",
    sha: "source",
    active: { id: "candidate", version: {} },
    readActive: async () => ({ id: "candidate" }),
    verifyApps: async () => {
      checked++;
    },
  };
  await assert.rejects(
    reconcileLargeHealth({ ...options, active: { id: "other" } }),
    /reconciliation/,
  );
  assert.equal(checked, 0);
  await assert.rejects(
    reconcileLargeHealth({ ...options, owner: "wrong" }),
    /not confirmed/,
  );
  assert.equal(
    JSON.parse(sql.prepare("SELECT payload FROM task_sync_state").get().payload)
      .phase,
    "container-health-failed",
  );
  assert.equal(await reconcileLargeHealth(options), true);
  await assertNoUnfinishedLargeRelease({ query });
});
