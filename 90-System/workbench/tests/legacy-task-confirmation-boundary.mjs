// Actual page operation and receipt validator, with local gated fetch/state only.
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
  "page.tsx",
  fs.readFileSync(path.join(app, "app/page.tsx"), "utf8"),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const workbench = source.statements.find(
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === "Workbench",
);
const operation = workbench.body.statements.find(
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === "checkTask",
);
assert.ok(
  operation,
  "exercise the real page operation, not a copied algorithm",
);
const compiled = await transform(operation.getText(source), { loader: "ts" });
const factory = new Function(
  "context",
  "with(context){" + compiled.code + ";return checkTask;}",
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
  webChecked: false,
};
function fixture() {
  const post = deferred(),
    background = deferred(),
    calls = [];
  const state = {
    data: { tasks: [original] },
    checking: null,
    error: "",
    writes: 0,
    refreshes: 0,
  };
  const context = {
    sessionEnded: { current: false },
    sessionIdentity: { current: "synthetic-a" },
    taskWriteBusy: { current: false },
    taskAttempts: { current: new Map() },
    isAccountPreview: false,
    canWriteStage2Tasks: false,
    isPreview: false,
    confirmedSiteTask,
    taskRouteId,
    setData(update) {
      state.writes++;
      state.data = update(state.data);
    },
    setCheckingTask(value) {
      state.checking = value;
    },
    setError(value) {
      state.error = value;
    },
    fetch(url, options) {
      calls.push({ url, input: JSON.parse(options.body) });
      return post.promise;
    },
    refreshTasks() {
      state.refreshes++;
      return background.promise;
    },
  };
  return { state, context, post, background, calls, check: factory(context) };
}
const reply = (status, body) => ({
  status,
  ok: status === 200,
  json: async () => body,
});
function saved(input) {
  return {
    saved: true,
    operationId: input.opId,
    task: {
      ...original,
      completed: true,
      webChecked: true,
      version: "v2",
      savedAt: "2026-10-17T00:00:00.000Z",
    },
  };
}

test("legacy completion stays unconfirmed through POST and body wait, then accepts a matching receipt without awaiting background refresh", async () => {
  const f = fixture(),
    body = deferred();
  let finished = false;
  const running = f.check(original, true).then(() => {
    finished = true;
  });
  assert.equal(f.state.checking, original.pageId);
  assert.equal(f.context.taskWriteBusy.current, true);
  assert.equal(f.state.writes, 0);
  assert.equal(f.state.data.tasks[0].webChecked, false);
  await f.check({ ...original, pageId: "b".repeat(32) }, true);
  assert.equal(f.calls.length, 1);
  f.post.resolve({ status: 200, ok: true, json: () => body.promise });
  await turn();
  assert.equal(f.state.writes, 0, "HTTP acceptance alone must not mark saved");
  body.resolve(saved(f.calls[0].input));
  await turn();
  assert.equal(finished, true, "auxiliary refresh must not hold write busy");
  assert.equal(f.state.data.tasks[0].version, "v2");
  assert.equal(f.state.data.tasks[0].completed, true);
  assert.equal(f.state.refreshes, 1);
  assert.equal(f.state.checking, null);
  assert.equal(f.context.taskWriteBusy.current, false);
  f.background.resolve();
  await running;
});

for (const failure of ["network", "conflict", "wrong_receipt"])
  test(
    "a late legacy " + failure + " does not replace a newly read task version",
    async () => {
      const f = fixture(),
        running = f.check(original, true);
      const latest = {
        ...original,
        title: "Synthetic newer task",
        version: "v2",
      };
      f.state.data = { tasks: [latest] }; // An independent current GET completed.
      if (failure === "network")
        f.post.reject(new Error("Synthetic transport failure"));
      else
        f.post.resolve(
          reply(
            failure === "conflict" ? 409 : 200,
            failure === "conflict"
              ? { error: "版本冲突" }
              : {
                  ...saved(f.calls[0].input),
                  operationId: crypto.randomUUID(),
                },
          ),
        );
      await running;
      assert.equal(f.state.data.tasks[0], latest);
      assert.equal(f.state.writes, 0);
      assert.ok(f.state.error);
      assert.equal(f.state.refreshes, 0);
      assert.equal(
        f.context.taskAttempts.current.size,
        1,
        "retain the exact original operation for an explicit retry",
      );
    },
  );

test("late legacy failure after identity ends cannot alter the new account's task or error", async () => {
  const f = fixture(),
    running = f.check(original, true);
  const latest = {
    ...original,
    title: "Synthetic other account",
    version: "other-v2",
  };
  f.context.sessionEnded.current = true;
  f.context.sessionIdentity.current = "synthetic-b";
  f.state.data = { tasks: [latest] };
  f.state.checking = null;
  f.post.reject(new Error("Synthetic old request failure"));
  await running;
  assert.equal(f.state.data.tasks[0], latest);
  assert.equal(f.state.error, "");
  assert.equal(f.state.checking, null);
  assert.equal(f.state.writes, 0);
});
