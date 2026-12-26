// Exercise current task-view operations with deferred synthetic responses only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const ts = require("typescript");
const { build, transform } = createRequire(
  require.resolve("wrangler/package.json"),
)("esbuild");
const source = ts.createSourceFile(
  "tasks-view.tsx",
  fs.readFileSync(path.join(app, "app/tasks-view.tsx"), "utf8"),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const component = source.statements.find(
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === "TasksView",
);
const getFunction = (name) =>
  component?.body?.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
  );
const saveTask = getFunction("saveTask"),
  mutateTask = getFunction("mutateTask");
const errorClass = source.statements.find(
  (node) => ts.isClassDeclaration(node) && node.name?.text === "SaveError",
);
assert.ok(
  saveTask && mutateTask && errorClass,
  "exercise current task-view operations",
);
const compiled = await transform(
  [errorClass, saveTask, mutateTask]
    .map((node) => node.getText(source))
    .join("\n"),
  { loader: "ts" },
);
const factory = new Function(
  "context",
  "with(context){" + compiled.code + ";return {saveTask,mutateTask};}",
);
const { outputFiles } = await build({
  stdin: {
    contents:
      'export {confirmedSiteTask} from "./lib/site-task-save.ts";export {taskRouteId} from "./lib/workbench-state.mjs";',
    resolveDir: app,
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const { confirmedSiteTask, taskRouteId } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].text).toString("base64")
);
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const turn = () => new Promise(setImmediate);
const original = {
  pageId: "a".repeat(32),
  title: "Synthetic original",
  version: "v1",
  completed: false,
  archived: false,
};
function fixture() {
  const post = deferred(),
    calls = [];
  const state = {
    confirmed: {},
    error: "",
    pending: null,
    busy: false,
    changes: 0,
  };
  const context = {
    canWrite: true,
    beginPending: (update) => update(),
    setUndo: (task) => {
      state.undo = task;
    },
    stage2Write: false,
    requestsRef: { current: new Set() },
    liveRef: { current: true },
    busyRef: { current: false },
    attempts: { current: new Map() },
    confirmedSiteTask,
    taskRouteId,
    canMove: (t) => !!t.version && !!taskRouteId(t),
    canEdit: (t) => !t.archived && !!t.version && !!taskRouteId(t),
    setBusy: (v) => {
      state.busy = v;
    },
    setError: (v) => {
      state.error = v;
    },
    setTaskError: () => {},
    setSuccess: () => {},
    setPendingTask: (v) => {
      state.pending = v;
    },
    setConfirmedTasks: (update) => {
      state.confirmed = update(state.confirmed);
    },
    onChanged: () => {
      state.changes++;
    },
    fetch: (_url, options) => {
      calls.push(JSON.parse(options.body));
      return post.promise;
    },
  };
  const operations = factory(context);
  return { state, context, calls, post, mutate: operations.mutateTask };
}
const reply = (status, body) => ({
  status,
  ok: status === 200,
  json: async () => body,
});
const saved = (input) => ({
  saved: true,
  operationId: input.opId,
  task: {
    ...original,
    completed: true,
    version: "v2",
    savedAt: "2026-10-17T00:00:00.000Z",
  },
});

test("task completion is unconfirmed until matching durable receipt and blocks overlapping writes", async () => {
  const f = fixture(),
    body = deferred();
  const running = f.mutate(original, "completed");
  assert.equal(f.state.busy, true);
  assert.equal(f.state.pending.id, original.pageId);
  assert.deepEqual(f.state.confirmed, {});
  await f.mutate({ ...original, pageId: "b".repeat(32) }, "completed");
  assert.equal(f.calls.length, 1);
  f.post.resolve({ status: 200, ok: true, json: () => body.promise });
  await turn();
  assert.deepEqual(
    f.state.confirmed,
    {},
    "HTTP acceptance alone must not confirm a task",
  );
  body.resolve(saved(f.calls[0]));
  await running;
  assert.equal(f.state.confirmed[original.pageId].task.version, "v2");
  assert.equal(f.state.confirmed[original.pageId].task.completed, true);
  assert.equal(f.state.changes, 1);
  assert.equal(f.state.busy, false);
  assert.equal(f.state.pending, null);
});
for (const failure of ["network", "conflict", "wrong_receipt"])
  test(`${failure} does not confirm or overwrite a task and retains the operation`, async () => {
    const f = fixture(),
      running = f.mutate(original, "completed");
    if (failure === "network")
      f.post.reject(new Error("Synthetic network failure"));
    else
      f.post.resolve(
        reply(
          failure === "conflict" ? 409 : 200,
          failure === "conflict"
            ? { error: "版本冲突" }
            : { ...saved(f.calls[0]), operationId: crypto.randomUUID() },
        ),
      );
    await running;
    assert.deepEqual(f.state.confirmed, {});
    assert.ok(f.state.error);
    assert.equal(f.state.changes, 0);
    assert.equal(f.context.attempts.current.size, 1);
  });
test("late response after the task view ends cannot confirm the old account's operation", async () => {
  const f = fixture(),
    running = f.mutate(original, "completed");
  f.context.liveRef.current = false;
  f.post.resolve(reply(200, saved(f.calls[0])));
  await running;
  assert.deepEqual(f.state.confirmed, {});
  assert.equal(f.state.changes, 0);
  assert.equal(f.context.attempts.current.size, 1);
});
