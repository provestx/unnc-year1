import test from "node:test";
import assert from "node:assert/strict";
import { code, setup, op } from "./stage3-learning-fixture.mjs";

function links(f) {
  f.sql.exec(
    "CREATE TABLE material_task_links(owner_id TEXT NOT NULL,task_id TEXT NOT NULL,material_version_id TEXT NOT NULL,draft_task_id TEXT NOT NULL,evidence_json TEXT NOT NULL,PRIMARY KEY(owner_id,task_id,material_version_id)); CREATE TABLE material_lifecycle(owner_id TEXT,version_id TEXT,state TEXT)",
  );
  return (owner, id, basis, value) =>
    f.sql.prepare("INSERT INTO material_task_links VALUES(?,?,?,?,?)").run(
      owner,
      id,
      op(),
      op(),
      JSON.stringify({
        deadline: { basis, value },
        sources: [{ text: "PRIVATE_SOURCE_TEXT" }],
      }),
    );
}
const task = (id, due) => ({ id, pageId: id, due });
test("only matching owner source deadline is attributed; conflicting or changed evidence stays unknown", async (t) => {
  const f = await setup(t),
    add = links(f),
    a = f.alice.accountId,
    b = f.bob.accountId;
  add(a, "source", "source", "2026-10-14T04:00:00Z");
  add(a, "proposed", "proposed", "2026-10-15T04:00:00Z");
  add(a, "changed", "source", "2026-10-14T04:00:00Z");
  add(a, "all-day", "source", "2026-10-14T04:00:00Z");
  add(a, "multi", "source", "2026-10-14T04:00:00Z");
  add(a, "multi", "proposed", "2026-10-14T04:00:00Z");
  add(b, "other", "source", "2026-10-14T04:00:00Z");
  const tasks = [
    task("source", "2026-10-14 12:00"),
    task("proposed", "2026-10-15 12:00"),
    task("changed", "2026-10-16 12:00"),
    task("all-day", "2026-10-14"),
    task("multi", "2026-10-14 12:00"),
    task("manual", "2026-10-14 12:00"),
    task("other", "2026-10-14 12:00"),
  ];
  const result = await f.service.readTaskDeadlineBasis(f.alice, tasks);
  assert.equal(result.coverage, "complete");
  assert.deepEqual(
    { ...result.basis },
    {
      source: "source",
      proposed: "proposed",
      changed: "unknown",
      "all-day": "unknown",
      multi: "unknown",
      manual: "unknown",
      other: "unknown",
    },
  );
  assert.equal(JSON.stringify(result).includes("PRIVATE_SOURCE_TEXT"), false);
  const bob = await f.service.readTaskDeadlineBasis(f.bob, [
    task("source", "2026-10-14 12:00"),
    task("other", "2026-10-14 12:00"),
  ]);
  assert.deepEqual({ ...bob.basis }, { source: "unknown", other: "source" });
});

test("invalid evidence, duplicate task IDs and incomplete link scans fail to unknown", async (t) => {
  const f = await setup(t),
    add = links(f),
    a = f.alice.accountId;
  add(a, "duplicate", "source", "2026-10-14T04:00:00Z");
  f.sql
    .prepare("INSERT INTO material_task_links VALUES(?,?,?,?,?)")
    .run(a, "malformed", op(), op(), '{"deadline":{}}');
  const result = await f.service.readTaskDeadlineBasis(f.alice, [
    task("duplicate", "2026-10-14 12:00"),
    task("duplicate", "2026-10-15 12:00"),
    task("malformed", "2026-10-14 12:00"),
  ]);
  assert.deepEqual(
    { ...result.basis },
    { duplicate: "unknown", malformed: "unknown" },
  );
  f.repository.taskDeadlineEvidence = async () => ({
    rows: [
      {
        taskId: "duplicate",
        evidence: JSON.stringify({
          deadline: { basis: "source", value: "2026-10-14T04:00:00Z" },
        }),
      },
    ],
    limited: true,
  });
  const partial = await f.service.readTaskDeadlineBasis(f.alice, [
    task("duplicate", "2026-10-14 12:00"),
  ]);
  assert.equal(partial.coverage, "partial");
  assert.equal(partial.basis.duplicate, "unknown");
});

test("authenticated route reads only server-owned tasks, and missing link table fails closed", async (t) => {
  const f = await setup(t),
    origin = "https://synthetic.invalid";
  const headers = { Cookie: "__Host-workbench=v2." + "1".repeat(64) };
  const tasks = [task("source", "2026-10-14 12:00")];
  const adapters = {
    identity: f.identity,
    learning: f.service,
    readTasks: async () => ({
      state: {
        version: 1,
        ownerId: f.alice.accountId,
        tasks,
        legacyPending: 0,
        updatedAt: null,
      },
      payload: null,
    }),
  };
  const request = () =>
    new Request(origin + "/api/local/v2/learning/task-deadlines", { headers });
  let response = await code.stage2Request(request(), adapters);
  assert.equal(response.status, 503);
  const add = links(f);
  add(f.alice.accountId, "source", "source", "2026-10-14T04:00:00Z");
  response = await code.stage2Request(request(), adapters);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).taskDeadlines, {
    coverage: "complete",
    basis: { source: "source" },
    due: { source: "2026-10-14 12:00" },
  });
  const denied = await code.stage2Request(request(), {
    ...adapters,
    readTasks: async () => ({
      state: {
        version: 1,
        ownerId: f.bob.accountId,
        tasks,
        legacyPending: 0,
        updatedAt: null,
      },
      payload: null,
    }),
  });
  assert.equal(denied.status, 403);
});

test("GET task-deadlines keeps D1 repository this through timing and remaining()", async (t) => {
  const f = await setup(t),
    origin = "https://synthetic.invalid";
  const add = links(f);
  add(f.alice.accountId, "source", "source", "2026-10-14T04:00:00Z");
  const headers = { Cookie: "__Host-workbench=v2." + "1".repeat(64) };
  const adapters = {
    identity: f.identity,
    learning: f.service,
    readTasks: async () => ({
      state: {
        version: 1,
        ownerId: f.alice.accountId,
        tasks: [task("source", "2026-10-14 12:00")],
        legacyPending: 0,
        updatedAt: null,
      },
      payload: null,
    }),
  };
  const response = await code.stage2Request(
    new Request(origin + "/api/local/v2/learning/task-deadlines", { headers }),
    adapters,
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.error, undefined);
  assert.deepEqual(body.taskDeadlines, {
    coverage: "complete",
    basis: { source: "source" },
    due: { source: "2026-10-14 12:00" },
  });
  assert.match(response.headers.get("Server-Timing") ?? "", /deadline_evidence/);
});
