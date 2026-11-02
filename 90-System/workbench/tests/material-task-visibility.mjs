import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const dir = mkdtempSync(join(tmpdir(), "material-task-visibility-"));
await build({
  entryPoints: [resolve("cloud/site-tasks.ts")],
  outfile: join(dir, "site-tasks.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { overlaySiteTasks } = await import(
  pathToFileURL(join(dir, "site-tasks.mjs"))
);
rmSync(dir, { recursive: true, force: true });

const alice = "11111111-1111-4111-8111-111111111111";
const bob = "22222222-2222-4222-8222-222222222222";
const first = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const second = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const reviewLink = {
  version: 1,
  materialVersionId: first,
  setId: first,
  setRevision: "r",
  questionId: "q",
  sessionId: first,
  answerId: second,
};
const task = (id, extra = {}) => ({
  id,
  title: id,
  completed: false,
  version: "site:1",
  ...extra,
});

test("withdrawal hides only exclusively associated tasks, restore reveals unchanged tasks", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT); CREATE TABLE material_lifecycle(owner_id TEXT,version_id TEXT,state TEXT); CREATE TABLE material_task_links(owner_id TEXT,task_id TEXT,material_version_id TEXT); CREATE TABLE task_manual_material_links(owner_id TEXT,task_id TEXT,material_version_id TEXT);",
  );
  const tasks = [
    task("manual"),
    task("exclusive", { completed: true }),
    task("shared"),
    task("manual-shared"),
    task("manual-review", { reviewLink }),
    task("review", { reviewLink }),
  ];
  const payload = JSON.stringify({
    version: 1,
    ownerId: alice,
    tasks,
    legacyPending: 0,
    updatedAt: null,
  });
  db.prepare("INSERT INTO workbench_snapshot VALUES(?,?)").run(
    `site-tasks:${alice}`,
    payload,
  );
  const link = db.prepare("INSERT INTO material_task_links VALUES(?,?,?)");
  link.run(alice, "exclusive", first);
  link.run(alice, "shared", first);
  link.run(alice, "shared", second);
  link.run(alice, "manual-shared", first);
  const manualLink = db.prepare(
    "INSERT INTO task_manual_material_links VALUES(?,?,?)",
  );
  manualLink.run(alice, "manual-shared", second);
  manualLink.run(alice, "manual-review", second);
  manualLink.run(alice, "manual", first);
  manualLink.run(bob, "exclusive", second);
  link.run(bob, "manual", first);
  db.prepare("INSERT INTO material_lifecycle VALUES(?,?,?)").run(
    alice,
    first,
    "withdrawn",
  );
  let onProjection;
  let projectionReads = 0;
  const env = {
    DB: {
      prepare(sql) {
        let args = [];
        return {
          bind(...v) {
            args = v;
            return this;
          },
          async first() {
            return db.prepare(sql).get(...args) ?? null;
          },
          async all() {
            if (onProjection && sql.includes("FROM json_each(?) j")) {
              const action = onProjection;
              onProjection = null;
              action();
            }
            const results = db.prepare(sql).all(...args);
            if (sql.includes("FROM json_each(?) j")) {
              projectionReads++;
              assert.ok(
                results.every(
                  (row) =>
                    typeof row.snapshotMatches === "number" &&
                    !Object.hasOwn(row, "statePayload"),
                ),
              );
            }
            return { success: true, results };
          },
        };
      },
    },
  };
  const scope = { ownerId: alice, source: "provided" };
  const data = () => ({ courses: [], tasks: [] });
  const hidden = data();
  await overlaySiteTasks(env, hidden, scope);
  assert.deepEqual(
    hidden.tasks.map((item) => item.id),
    ["manual", "shared", "manual-shared", "manual-review"],
  );
  assert.equal(
    db
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .get(`site-tasks:${alice}`).payload,
    payload,
  );
  db.prepare(
    "UPDATE material_lifecycle SET state='active' WHERE owner_id=? AND version_id=?",
  ).run(alice, first);
  const restored = data();
  await overlaySiteTasks(env, restored, scope);
  assert.deepEqual(
    restored.tasks.map((item) => item.id),
    [
      "manual",
      "exclusive",
      "shared",
      "manual-shared",
      "manual-review",
      "review",
    ],
  );
  assert.equal(
    restored.tasks.find((item) => item.id === "exclusive").completed,
    true,
  );
  db.exec(
    "CREATE TABLE task_manual_material_unlinks(owner_id TEXT,task_id TEXT,material_version_id TEXT,state TEXT,updated_at TEXT,operation_id TEXT,PRIMARY KEY(owner_id,task_id,material_version_id))",
  );
  db.prepare(
    "INSERT INTO task_manual_material_unlinks VALUES(?,?,?,?,?,?)",
  ).run(
    alice,
    "manual-shared",
    second,
    "unlinked",
    "2026-11-02T00:00:00Z",
    first,
  );
  db.prepare(
    "UPDATE material_lifecycle SET state='withdrawn' WHERE owner_id=? AND version_id=?",
  ).run(alice, first);
  const unlinked = data();
  await overlaySiteTasks(env, unlinked, scope);
  assert.equal(
    unlinked.tasks.some((item) => item.id === "manual-shared"),
    false,
  );
  db.prepare(
    "DELETE FROM task_manual_material_unlinks WHERE owner_id=? AND task_id=? AND material_version_id=?",
  ).run(alice, "manual-shared", second);
  const relinked = data();
  await overlaySiteTasks(env, relinked, scope);
  assert.equal(
    relinked.tasks.some((item) => item.id === "manual-shared"),
    true,
  );
  db.prepare("INSERT INTO material_lifecycle VALUES(?,?,?)").run(
    alice,
    second,
    "withdrawn",
  );
  const allWithdrawn = data();
  await overlaySiteTasks(env, allWithdrawn, scope);
  assert.deepEqual(
    allWithdrawn.tasks.map((item) => item.id),
    ["manual"],
  );
  onProjection = () => {
    const next = JSON.stringify({
      version: 1,
      ownerId: alice,
      tasks: [...tasks, task("new-manual")],
      legacyPending: 0,
      updatedAt: null,
    });
    db.prepare("UPDATE workbench_snapshot SET payload=? WHERE id=?").run(
      next,
      `site-tasks:${alice}`,
    );
  };
  const concurrent = data();
  await overlaySiteTasks(env, concurrent, scope);
  assert.deepEqual(
    concurrent.tasks.map((item) => item.id),
    ["manual", "new-manual"],
  );
  assert.ok(projectionReads > 0);
  db.close();
});
