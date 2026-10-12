// Synthetic SQLite / Notion REST only; never accesses the real account or D1.
// Legacy Notion queue regressions invoke the retained helpers directly. Public
// webpage API tests independently verify retirement; no HTTP queue stub is used.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import {
  TASK_SOURCE,
  fromPage,
  notionId,
  mergeFields,
  validDate,
} from "../lib/tasks.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-task-tests-")),
  require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/handler.ts")],
  outfile: path.join(temp, "handler.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "worker-base",
      setup(b) {
        b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({
          path: "worker-base",
          namespace: "mock",
        }));
        b.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
          contents: "export class DurableObject {}",
        }));
      },
    },
  ],
});
await build({
  entryPoints: [path.join(app, "cloud/tasks.ts")],
  outfile: path.join(temp, "tasks.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
await build({
  entryPoints: [path.join(app, "cloud/archives.ts")],
  outfile: path.join(temp, "archives.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { archiveCapability } = await import(
  pathToFileURL(path.join(temp, "archives.mjs"))
);
const {
  syncTasks,
  pullTasks,
  queueTask,
  retryTask,
  overlayTasks,
  TaskQueueConflict,
} = await import(pathToFileURL(path.join(temp, "tasks.mjs")));
const { cloudRequest, sessionToken, digest } = await import(
  pathToFileURL(path.join(temp, "handler.mjs"))
);
const sql = new DatabaseSync(":memory:");
sql.exec(fs.readFileSync(path.join(app, "cloud/schema.sql"), "utf8"));
const db = {
  prepare(query) {
    const st = sql.prepare(query);
    let args = [];
    const api = {
      bind(...v) {
        args = v;
        return api;
      },
      async first() {
        return st.get(...args) || null;
      },
      async all() {
        return { success: true, results: st.all(...args) };
      },
      async run() {
        const r = st.run(...args);
        return { meta: { changes: Number(r.changes) } };
      },
    };
    return api;
  },
};
const origin = "https://synthetic.invalid",
  pid = "a".repeat(32),
  cid = "b".repeat(32),
  sid = "22222222-2222-4222-8222-222222222222";
const courses = [
  {
    id: "CALC",
    name: "Synthetic maths",
    notion: "https://app.notion.com/" + cid,
    files: [],
    mastery: {},
    questions: 1,
    due: 0,
  },
];
const data = {
  today: "2026-10-10",
  courses,
  questions: [
    {
      id: "CALC-W03-RQ01",
      course: "CALC",
      week: "Week03",
      mastery: "未作答",
      next: "2026-10-10",
      active: true,
    },
  ],
  tasks: [
    {
      id: "T-001",
      notion: "https://app.notion.com/" + pid,
      title: "CALC misleading title",
      type: "作业",
      completed: false,
      due: "2026-10-12",
      next: "",
      course: null,
      optional: false,
    },
  ],
  sessions: [],
  feedback: [],
  sync: { notionReadAt: null, notionTotal: 1, liveConfigured: false },
  fileAssets: {},
};
const env = {
  DB: db,
  SESSION_SECRET: "synthetic",
  LOGIN_PASSWORD_HASH: await digest("synthetic"),
  NOTION_TOKEN: "synthetic-only",
  NOTION_TASK_SYNC_ENABLED: "true",
  ASSETS: { fetch: () => new Response("fixture") },
};
const cookies = {
  admin:
    "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "admin")),
  preview:
    "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "preview")),
};
let pages,
  blocks,
  requests,
  clock,
  createCalls,
  patchCalls,
  failCreate,
  failPatch,
  limited,
  limitedRoute,
  changeAfterCreate;
function tick() {
  return new Date(
    Date.parse("2026-10-10T00:00:00Z") + ++clock * 1000,
  ).toISOString();
}
const makePage = (id, title = "Notion original", ids = [cid]) => ({
  id,
  url: "https://app.notion.com/" + id,
  parent: { type: "data_source_id", data_source_id: TASK_SOURCE },
  last_edited_time: tick(),
  properties: {
    作业名称: { type: "title", title: [{ plain_text: title }] },
    截止日期: { type: "date", date: { start: "2026-10-12" } },
    开始日期: { type: "date", date: null },
    课程: { type: "relation", relation: ids.map((id) => ({ id })) },
    已完成: { type: "checkbox", checkbox: false },
    类型: { type: "select", select: { name: "作业" } },
    参加要求: { type: "select", select: { name: "必须" } },
  },
});
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const u = new URL(url),
    route = u.pathname.replace("/v1/", ""),
    input = options.body ? JSON.parse(options.body) : null;
  requests.push({ route, method: options.method, input });
  assert.equal(u.host, "api.notion.com", "no model or other external endpoint");
  if (limited && (!limitedRoute || route === limitedRoute)) {
    limited = false;
    return new Response("{}", { status: 429, headers: { "Retry-After": "2" } });
  }
  if (route === "data_sources/" + TASK_SOURCE)
    return Response.json({ properties: pages.get(pid).properties });
  if (route.endsWith("/query")) {
    let found = [...pages.values()].filter((p) => !p.archived);
    if (input.filter?.property === "作业名称")
      found = found.filter(
        (p) =>
          p.properties["作业名称"].title
            .map((t) => t.plain_text ?? t.text?.content)
            .join("") === input.filter.title.equals,
      );
    if (input.filter?.timestamp)
      found = found.filter(
        (p) => p.last_edited_time >= input.filter.last_edited_time.on_or_after,
      );
    return Response.json({ results: found, has_more: false });
  }
  if (route === "pages" && options.method === "POST") {
    createCalls++;
    const id = "c".repeat(32),
      p = makePage(id);
    p.properties = { ...p.properties, ...input.properties };
    if (changeAfterCreate)
      p.properties["作业名称"].title = [
        { plain_text: "Phone changed new task" },
      ];
    pages.set(id, p);
    blocks.set(id, input.children);
    if (failCreate) {
      failCreate = false;
      throw new Error("synthetic create response lost");
    }
    return Response.json(p);
  }
  if (route.startsWith("pages/")) {
    const id = notionId(route),
      p = pages.get(id);
    if (!p) return new Response("{}", { status: 404 });
    if (options.method === "PATCH") {
      patchCalls++;
      p.properties = { ...p.properties, ...input.properties };
      p.last_edited_time = tick();
      if (failPatch) {
        failPatch = false;
        throw new Error("synthetic patch response lost");
      }
    }
    return Response.json(p);
  }
  if (route.startsWith("blocks/"))
    return Response.json({
      results: blocks.get(notionId(route)) || [],
      has_more: false,
    });
  throw new Error("Unexpected synthetic path " + route);
};
async function call(route, body, role = "admin", override = {}) {
  const r = await cloudRequest(
    new Request(origin + route, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Origin: origin,
        Cookie: cookies[role],
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { ...env, ...override },
  );
  return { status: r.status, body: await r.json() };
}
const sync = (override = {}) =>
  syncTasks({ ...env, ...override }, structuredClone(data));
const view = async () => (await call("/api/local/data")).body;
// This fixture reproduces the historical helper's input, not the website's
// current persisted view. Old task_checks stay available to its compatibility flow.
const legacyView = async (override = {}) => {
  const legacy = structuredClone(data),
    checks = sql.prepare("SELECT * FROM task_checks").all();
  for (const task of legacy.tasks) {
    const check = checks.find((row) => row.page_id === notionId(task.notion));
    if (!task.completed && check) {
      task.webChecked = true;
      task.webCheckedAt = check.checked_at;
      task.webSyncedAt = check.synced_at;
    }
  }
  await overlayTasks({ ...env, ...override }, legacy);
  return legacy;
};
// Explicit helper outcomes keep legacy validation/queue conflict assertions
// separate from real HTTP retirement and authorization behavior below.
const legacyQueue = async (input, override = {}) => {
  try {
    return {
      outcome: "queued",
      operation: await queueTask(
        { ...env, ...override },
        await legacyView(override),
        input,
      ),
    };
  } catch (error) {
    return {
      outcome: error instanceof TaskQueueConflict ? "conflict" : "invalid",
      error: error.message,
    };
  }
};
const retry = (input) => retryTask(env, input);
const operation = async (patch) => {
  const t = (await legacyView()).tasks.find((t) => t.pageId === pid),
    body = {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: pid,
      baseVersion: t.version,
      patch,
    };
  const r = await legacyQueue(body);
  assert.equal(r.outcome, "queued", JSON.stringify(r));
  return body;
};
function queueRow(id) {
  return sql.prepare("SELECT * FROM task_operations WHERE op_id=?").get(id);
}
function queueRaceDb(wrapError = (error) => error) {
  let release;
  const barrier = new Promise((resolve) => {
      release = resolve;
    }),
    reads = [],
    errors = [];
  let inserts = 0;
  return {
    reads,
    errors,
    get inserts() {
      return inserts;
    },
    DB: {
      prepare(query) {
        const statement = db.prepare(query),
          api = {
            bind(...values) {
              statement.bind(...values);
              return api;
            },
            async first() {
              const row = await statement.first();
              if (/WHERE entity_id=\? AND status!='confirmed'/.test(query)) {
                reads.push(row);
                if (reads.length === 2) release();
                await barrier;
              }
              return row;
            },
            all: () => statement.all(),
            async run() {
              if (query.startsWith("INSERT INTO task_operations(")) inserts++;
              try {
                return await statement.run();
              } catch (error) {
                errors.push(error);
                throw wrapError(error);
              }
            },
          };
        return api;
      },
    },
  };
}
beforeEach(() => {
  for (const table of [
    "task_versions",
    "task_operations",
    "task_cache",
    "task_sync_state",
    "task_checks",
    "practice_archives",
    "study_writer_lease",
    "cloud_sessions",
    "cloud_reviews",
  ])
    sql.exec("DELETE FROM " + table);
  clock = 0;
  pages = new Map([[pid, makePage(pid)]]);
  blocks = new Map();
  requests = [];
  createCalls = patchCalls = 0;
  failCreate = failPatch = limited = false;
  limitedRoute = "";
  changeAfterCreate = false;
  sql
    .prepare(
      "INSERT INTO workbench_snapshot VALUES('personal',?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
    )
    .run(JSON.stringify(data));
});
after(() => {
  globalThis.fetch = originalFetch;
  sql.close();
  fs.rmSync(temp, { recursive: true, force: true });
});
test("relation mapping never guesses from title; calendar dates remain all-day or Beijing time", () => {
  const p = makePage(pid, "CALC task without relation", []);
  assert.equal(fromPage(p, courses).course, null);
  p.properties["课程"].relation = [{ id: cid }];
  assert.equal(fromPage(p, courses).course, "CALC");
  assert.equal(validDate("2026-10-12 23:59"), "2026-10-12 23:59");
  assert.throws(() => validDate("2026-02-30"));
  p.properties["截止日期"].date = { start: "2026-10-12T15:59:00Z" };
  assert.equal(fromPage(p, courses).due, "2026-10-12 23:59");
});
test("create replay is idempotent and confirmation requires Notion reread", async () => {
  await sync();
  const body = {
    opId: crypto.randomUUID(),
    kind: "create",
    patch: { title: "Synthetic new", due: "2026-10-12", courseIds: [cid] },
  };
  assert.equal((await legacyQueue(body)).outcome, "queued");
  assert.equal((await legacyQueue(body)).outcome, "queued");
  assert.equal(
    (await legacyView()).tasks.find((t) => t.operationId === body.opId)
      .syncStatus,
    "pending",
  );
  await sync();
  assert.equal(createCalls, 1);
  assert.equal(queueRow(body.opId).status, "confirmed");
  assert.equal(requests.length, 5, "cold read2 + create3 Notion HTTP calls");
  await legacyQueue(body);
  await sync();
  assert.equal(createCalls, 1);
  assert.equal(
    (
      await legacyQueue({
        ...body,
        patch: { title: "changed", due: null },
      })
    ).outcome,
    "invalid",
  );
});
test("create timeout recovers by UUID block marker without creating twice", async () => {
  await sync();
  const body = {
    opId: crypto.randomUUID(),
    kind: "create",
    patch: { title: "Synthetic retry", due: null },
  };
  await legacyQueue(body);
  failCreate = true;
  await sync();
  assert.equal(queueRow(body.opId).status, "uncertain");
  await retry({ opId: body.opId });
  sql
    .prepare("UPDATE task_operations SET next_attempt_at=NULL WHERE op_id=?")
    .run(body.opId);
  await sync();
  assert.equal(queueRow(body.opId).status, "confirmed");
  assert.equal(createCalls, 1);
});
test("create readback conflict resolves against the existing page without a second create", async () => {
  await sync();
  const opId = crypto.randomUUID();
  await legacyQueue({
    opId,
    kind: "create",
    patch: { title: "Synthetic initial", due: null },
  });
  changeAfterCreate = true;
  await sync();
  assert.equal(queueRow(opId).status, "conflict");
  await retry({
    opId,
    conflictVersion: JSON.parse(queueRow(opId).conflict).version,
    choices: { title: "local" },
  });
  await sync();
  assert.equal(queueRow(opId).status, "confirmed");
  assert.equal(createCalls, 1);
  assert.equal(patchCalls, 1);
});
test("different fields merge; PATCH response loss rereads instead of rewriting", async () => {
  await sync();
  const body = await operation({ due: "2026-10-13" });
  pages.get(pid).properties["类型"].select.name = "考试";
  pages.get(pid).last_edited_time = tick();
  failPatch = true;
  await sync();
  assert.equal(queueRow(body.opId).status, "uncertain");
  await retry({ opId: body.opId });
  sql
    .prepare("UPDATE task_operations SET next_attempt_at=NULL WHERE op_id=?")
    .run(body.opId);
  await sync();
  assert.equal(queueRow(body.opId).status, "confirmed");
  assert.equal(patchCalls, 1);
  assert.equal(pages.get(pid).properties["类型"].select.name, "考试");
});
test("same field conflict preserves both versions and applies explicit per-field selection", async () => {
  await sync();
  const body = await operation({ due: "2026-10-13", title: "Web title" });
  pages.get(pid).properties["截止日期"].date.start = "2026-10-14";
  pages.get(pid).last_edited_time = tick();
  await sync();
  assert.equal(queueRow(body.opId).status, "conflict");
  assert.equal(patchCalls, 0);
  assert.equal(
    JSON.parse(queueRow(body.opId).conflict).fields.due.remote,
    "2026-10-14",
  );
  await assert.rejects(retry({ opId: body.opId }), /冲突/);
  await retry({
    opId: body.opId,
    conflictVersion: JSON.parse(queueRow(body.opId).conflict).version,
    choices: { due: "remote" },
  });
  await sync();
  assert.equal(queueRow(body.opId).status, "confirmed");
  assert.equal(pages.get(pid).properties["截止日期"].date.start, "2026-10-14");
  assert.equal(
    pages.get(pid).properties["作业名称"].title[0].text.content,
    "Web title",
  );
});
test("completion and reopening are Notion-confirmed; old positive task check retires", async () => {
  await sync();
  await operation({ completed: true });
  assert.equal((await legacyView()).tasks[0].completed, false);
  await sync();
  assert.equal((await legacyView()).tasks[0].completed, true);
  sql
    .prepare("INSERT INTO task_checks VALUES(?,?,?,?,?,?)")
    .run(
      pid,
      "T-001",
      "Old",
      data.tasks[0].notion,
      "2026-10-09T00:00:00Z",
      "2026-10-09T00:00:01Z",
    );
  const open = await operation({ completed: false });
  await sync();
  const t = (await legacyView()).tasks[0];
  assert.equal(t.completed, false);
  assert.equal(t.webChecked, false);
  assert.equal(queueRow(open.opId).status, "confirmed");
  assert.equal(sql.prepare("SELECT count(*) n FROM task_checks").get().n, 0);
});
test("unconfirmed legacy task checks survive unrelated newer Notion edits", async () => {
  sql
    .prepare("INSERT INTO task_checks VALUES(?,?,?,?,?,NULL)")
    .run(
      pid,
      "T-001",
      "Legacy pending",
      data.tasks[0].notion,
      "2026-10-09T00:00:00Z",
    );
  await sync();
  const t = (await legacyView()).tasks[0];
  assert.equal(t.completed, false);
  assert.equal(t.webChecked, true);
  assert.equal(t.syncStatus, "pending");
  assert.equal(sql.prepare("SELECT count(*) n FROM task_checks").get().n, 1);
});
test("legacy writer lease blocks all Notion calls; missing auth stays explicit", async () => {
  sql
    .prepare("INSERT INTO study_writer_lease VALUES('study','other',?)")
    .run(Date.now() + 10000);
  assert.equal((await sync()).busy, true);
  assert.equal(requests.length, 0);
  await assert.rejects(
    sync({ NOTION_TOKEN: undefined }),
    /持续Notion连接尚未授权配置/,
  );
});
test("public Notion task routes are retired without queue mutations or external calls; preview stays forbidden", async () => {
  await sync();
  const body = await operation({ completed: true }),
    before = queueRow(body.opId);
  requests = [];
  for (const route of [
    "/api/local/tasks/pull",
    "/api/local/tasks/body",
    "/api/local/tasks/operations",
    "/api/local/tasks/retry",
    "/api/local/tasks/sync",
    "/api/local/tasks/check",
    "/api/local/notion-refresh",
  ]) {
    const retired = await call(route, {});
    assert.equal(retired.status, 410, route);
    assert.match(retired.body.error, /刷新页面/);
    assert.equal((await call(route, {}, "preview")).status, 403);
  }
  assert.equal((await call("/api/local/tasks/body?id=" + pid)).status, 410);
  assert.deepEqual(queueRow(body.opId), before);
  assert.equal(requests.length, 0);
  assert.equal(
    (await call("/api/local/history/archive", {}, "preview")).status,
    403,
  );
  assert.equal(
    (await call("/api/local/tasks/body?id=" + pid, undefined, "preview"))
      .status,
    403,
  );
  assert.equal(
    (await call("/api/local/data", undefined, "preview")).body.taskSync,
    undefined,
  );
});
test("legacy first-connection pull does not write queued changes; website status uses its own authority", async () => {
  await sync();
  const body = await operation({ completed: true });
  requests = [];
  await pullTasks(env, structuredClone(data), false, true);
  assert.equal(patchCalls, 0);
  assert.equal(queueRow(body.opId).status, "pending");
  const status = await call("/api/local/tasks/status");
  assert.equal(status.status, 200);
  assert.equal(status.body.authority, "website");
  assert.equal(status.body.pending, 0);
  assert.equal(status.body.tasks, undefined);
  assert.equal(
    (await call("/api/local/tasks/status", undefined, "preview")).status,
    403,
  );
  assert.equal(
    (await call("/api/local/tasks/pull", {}, "preview")).status,
    403,
  );
  assert.equal(
    (await call("/api/local/notion-refresh", {}, "preview")).status,
    403,
  );
});
test("active operation precheck and stale version rejection protect subsequent edits", async () => {
  await sync();
  const t = (await legacyView()).tasks[0];
  await operation({ completed: true });
  const blocked = await legacyQueue({
    opId: crypto.randomUUID(),
    kind: "update",
    pageId: pid,
    baseVersion: t.version,
    patch: { title: "another" },
  });
  assert.equal(blocked.outcome, "conflict");
  assert.equal(blocked.error, "该任务还有待同步操作，请先重试或处理冲突");
  assert.equal(
    (
      await legacyQueue({
        opId: crypto.randomUUID(),
        kind: "update",
        pageId: pid,
        baseVersion: "stale",
        patch: { title: "another" },
      })
    ).outcome,
    "invalid",
  );
  assert.deepEqual(
    mergeFields(
      { due: "a", title: "a" },
      { due: "b", title: "a" },
      { title: "c" },
    ).write,
    { title: "c" },
  );
});
for (const [label, wrapError] of [
  ["SQLite", (error) => error],
  [
    "D1 message",
    (error) => new Error("D1_ERROR: " + error.message + ": SQLITE_CONSTRAINT"),
  ],
  [
    "D1 cause",
    (error) =>
      new Error("D1_ERROR: statement failed", {
        cause: new Error(error.message + ": SQLITE_CONSTRAINT_UNIQUE"),
      }),
  ],
])
  test(
    "concurrent legacy task enqueue returns one pending operation and a typed conflict (" +
      label +
      ")",
    { timeout: 6000 },
    async () => {
      await sync();
      const task = (await legacyView()).tasks[0],
        race = queueRaceDb(wrapError),
        inputs = ["first", "second"].map((title) => ({
          opId: crypto.randomUUID(),
          kind: "update",
          pageId: pid,
          baseVersion: task.version,
          patch: { title },
        }));
      // Both actual helper invocations read an empty queue before either INSERT.
      const results = await Promise.all(
        inputs.map((input) => legacyQueue(input, { DB: race.DB })),
      );
      assert.deepEqual(race.reads, [null, null]);
      assert.equal(race.inserts, 2);
      assert.equal(race.errors.length, 1);
      assert.match(
        race.errors[0].message,
        /^UNIQUE constraint failed: task_operations\.entity_id$/,
      );
      assert.deepEqual(results.map((result) => result.outcome).sort(), [
        "conflict",
        "queued",
      ]);
      assert.equal(
        results.find((result) => result.outcome === "conflict").error,
        "该任务还有待同步操作，请先重试或处理冲突",
      );
      const rows = sql
        .prepare(
          "SELECT * FROM task_operations WHERE entity_id=? AND status!='confirmed'",
        )
        .all(pid);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].status, "pending");
      assert.equal(
        rows[0].op_id,
        results.find((result) => result.outcome === "queued").operation.op_id,
      );
      assert.equal(patchCalls, 0);
    },
  );
test(
  "concurrent identical op_id replays remain idempotent",
  { timeout: 6000 },
  async () => {
    await sync();
    const task = (await legacyView()).tasks[0],
      race = queueRaceDb(),
      input = {
        opId: crypto.randomUUID(),
        kind: "update",
        pageId: pid,
        baseVersion: task.version,
        patch: { title: "same replay" },
      };
    const results = await Promise.all([
      legacyQueue(input, { DB: race.DB }),
      legacyQueue(input, { DB: race.DB }),
    ]);
    assert.deepEqual(race.reads, [null, null]);
    assert.equal(race.inserts, 2);
    assert.deepEqual(
      results.map((result) => result.outcome),
      ["queued", "queued"],
    );
    assert.deepEqual(results[0].operation, results[1].operation);
    assert.equal(
      sql.prepare("SELECT count(*) n FROM task_operations").get().n,
      1,
    );
  },
);
test(
  "concurrent op_id reuse with different content fails hash validation",
  { timeout: 6000 },
  async () => {
    await sync();
    const task = (await legacyView()).tasks[0],
      race = queueRaceDb(),
      opId = crypto.randomUUID(),
      inputs = ["first", "changed"].map((title) => ({
        opId,
        kind: "update",
        pageId: pid,
        baseVersion: task.version,
        patch: { title },
      }));
    const results = await Promise.all(
      inputs.map((input) => legacyQueue(input, { DB: race.DB })),
    );
    assert.deepEqual(race.reads, [null, null]);
    assert.equal(race.inserts, 2);
    assert.deepEqual(results.map((result) => result.outcome).sort(), [
      "invalid",
      "queued",
    ]);
    assert.equal(
      results.find((result) => result.outcome === "invalid").error,
      "同一操作 ID 的内容不能改变",
    );
    assert.equal(
      sql.prepare("SELECT count(*) n FROM task_operations").get().n,
      1,
    );
  },
);
for (const changed of [false, true])
  test(
    "op_id replay arriving between its lookup and active check validates content (changed=" +
      changed +
      ")",
    { timeout: 6000 },
    async () => {
      await sync();
      const task = (await legacyView()).tasks[0],
        input = {
          opId: crypto.randomUUID(),
          kind: "update",
          pageId: pid,
          baseVersion: task.version,
          patch: { title: "winner" },
        };
      let resume, arrive;
      const gate = new Promise((resolve) => {
          resume = resolve;
        }),
        arrived = new Promise((resolve) => {
          arrive = resolve;
        }),
        delayedDb = {
          prepare(query) {
            const statement = db.prepare(query);
            if (query === "SELECT * FROM task_operations WHERE op_id=?") {
              const first = statement.first;
              statement.first = async () => {
                const row = await first();
                arrive(row);
                await gate;
                return row;
              };
            }
            return statement;
          },
        };
      const delayed = legacyQueue(
        changed ? { ...input, patch: { title: "changed" } } : input,
        { DB: delayedDb },
      );
      assert.equal(await arrived, null);
      const winner = await legacyQueue(input);
      resume();
      const replay = await delayed;
      assert.equal(winner.outcome, "queued");
      assert.equal(replay.outcome, changed ? "invalid" : "queued");
      if (changed) assert.equal(replay.error, "同一操作 ID 的内容不能改变");
      else assert.deepEqual(replay.operation, winner.operation);
      assert.equal(
        sql.prepare("SELECT count(*) n FROM task_operations").get().n,
        1,
      );
    },
  );
test("queue insert preserves unrelated database errors for diagnosis", async () => {
  await sync();
  const current = await legacyView(),
    input = {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: pid,
      baseVersion: current.tasks[0].version,
      patch: { title: "diagnostic" },
    };
  for (const error of [
    new Error("UNIQUE constraint failed: other_table.entity_id"),
    new Error("UNIQUE constraint failed: task_operations.entity_id_extra"),
    new Error(
      "UNIQUE constraint failed: task_operations.entity_id, task_operations.kind",
    ),
    new Error("SQLITE_CONSTRAINT"),
    new Error("database disk image is malformed"),
    new Error("D1 transport unavailable"),
    new Error("D1_ERROR: statement failed", {
      cause: new Error("UNIQUE constraint failed: other_table.entity_id"),
    }),
  ]) {
    const failing = {
      prepare(query) {
        const statement = db.prepare(query);
        if (query.startsWith("INSERT INTO task_operations("))
          statement.run = async () => {
            throw error;
          };
        return statement;
      },
    };
    await assert.rejects(
      queueTask({ ...env, DB: failing }, current, input),
      (caught) => caught === error,
    );
  }
  assert.equal(
    sql.prepare("SELECT count(*) n FROM task_operations").get().n,
    0,
  );
});
test("archived Notion page never confirms a write", async () => {
  await sync();
  const body = await operation({ completed: true });
  pages.get(pid).archived = true;
  await sync();
  assert.equal(queueRow(body.opId).status, "failed");
  assert.equal(queueRow(body.opId).next_attempt_at, null);
});
test("Notion rate limiting defers retries and does not confirm or repeat a write", async () => {
  await sync();
  const body = await operation({ completed: true });
  limited = true;
  limitedRoute = "pages/" + pid;
  await sync();
  const failed = queueRow(body.opId);
  assert.equal(failed.status, "failed");
  assert.ok(Date.parse(failed.next_attempt_at) > Date.now());
  assert.equal(patchCalls, 0);
  await retry({ opId: body.opId });
  await sync();
  assert.equal(patchCalls, 0);
  sql
    .prepare("UPDATE task_operations SET next_attempt_at=NULL WHERE op_id=?")
    .run(body.opId);
  sql
    .prepare(
      "UPDATE task_sync_state SET payload=json_remove(payload,'$.retryAt') WHERE id='sync'",
    )
    .run();
  await sync();
  assert.equal(queueRow(body.opId).status, "confirmed");
  assert.equal(patchCalls, 1);
});
test("same timestamp edits are detected by content hash", async () => {
  await sync();
  const t = (await legacyView()).tasks[0];
  pages.get(pid).properties["作业名称"].title = [
    { plain_text: "Phone edit in same minute" },
  ];
  sql.exec("DELETE FROM task_sync_state");
  await sync();
  const fresh = (await legacyView()).tasks[0];
  assert.equal(fresh.editedAt, t.editedAt);
  assert.notEqual(fresh.version, t.version);
  const opId = crypto.randomUUID();
  assert.equal(
    (
      await legacyQueue({
        opId,
        kind: "update",
        pageId: pid,
        baseVersion: t.version,
        patch: { title: "Web stale" },
      })
    ).outcome,
    "queued",
  );
  await sync();
  assert.equal(queueRow(opId).status, "conflict");
});
test("known older website version merges a different phone field after cache refresh", async () => {
  await sync();
  const t = (await legacyView()).tasks[0];
  pages.get(pid).properties["类型"].select.name = "考试";
  pages.get(pid).last_edited_time = tick();
  sql.exec("DELETE FROM task_sync_state");
  await sync();
  const opId = crypto.randomUUID();
  assert.equal(
    (
      await legacyQueue({
        opId,
        kind: "update",
        pageId: pid,
        baseVersion: t.version,
        patch: { title: "Web new title" },
      })
    ).outcome,
    "queued",
  );
  await sync();
  assert.equal(queueRow(opId).status, "confirmed");
  assert.equal(pages.get(pid).properties["类型"].select.name, "考试");
});
test("old publishing snapshot cannot replace newer task cache; incremental cursor bounds queries", async () => {
  await sync();
  pages.get(pid).properties["作业名称"].title = [
    { plain_text: "Fresh phone title" },
  ];
  pages.get(pid).last_edited_time = new Date(Date.now() + 1000).toISOString();
  await sync();
  sql
    .prepare("UPDATE workbench_snapshot SET payload=? WHERE id='personal'")
    .run(JSON.stringify(data));
  assert.equal((await legacyView()).tasks[0].title, "Fresh phone title");
  assert.ok(
    requests.some((r) => r.input?.filter?.timestamp === "last_edited_time"),
  );
});
test("archive/restore preserves formal review and mastery, is idempotent, and blocks stale updates", async () => {
  const updated = "2026-10-10T00:00:00Z";
  sql
    .prepare(
      "INSERT INTO cloud_sessions VALUES(?,'admin',?,?,'awaiting-review',?)",
    )
    .run(
      sid,
      updated,
      updated,
      JSON.stringify({
        label: "Synthetic round",
        mode: "mastery",
        items: [
          {
            id: "CALC-W03-RQ01",
            course: "CALC",
            week: "Week03",
            question: "Q",
            answer: "evidence",
            state: "answered",
          },
        ],
        index: 1,
      }),
    );
  sql
    .prepare(
      "INSERT INTO cloud_reviews(session_id,status,graded_at,imported_at,result) VALUES(?,'graded',?,?,?)",
    )
    .run(
      sid,
      updated,
      updated,
      JSON.stringify({
        items: [
          {
            id: "CALC-W03-RQ01",
            verdict: "正确",
            mastery: "掌握",
            streak: 1,
            last: "2026-10-10",
            next: "2026-10-17",
          },
        ],
      }),
    );
  const before = sql.prepare("SELECT * FROM cloud_reviews").get();
  const body = {
    id: sid,
    updatedAt: updated,
    opId: crypto.randomUUID(),
    archiveVersion: "",
    archived: true,
  };
  const a = await call("/api/local/history/archive", body);
  assert.equal(a.status, 200, JSON.stringify(a));
  assert.equal((await call("/api/local/history/archive", body)).status, 200);
  assert.equal((await call("/api/local/history")).body.total, 0);
  assert.equal((await call("/api/local/history?trash=1")).body.total, 1);
  assert.equal((await view()).sessions.length, 0);
  assert.equal((await view()).questions[0].mastery, "掌握");
  assert.deepEqual(sql.prepare("SELECT * FROM cloud_reviews").get(), before);
  assert.equal((await call("/api/local/sessions", { id: sid })).status, 400);
  const stale = { ...body, opId: crypto.randomUUID(), archived: false };
  assert.equal((await call("/api/local/history/archive", stale)).status, 400);
  assert.equal(
    (
      await call("/api/local/history/archive", {
        ...stale,
        archiveVersion: a.body.version,
      })
    ).status,
    200,
  );
  assert.equal((await call("/api/local/history")).body.total, 1);
  assert.equal((await call("/api/local/history?trash=1")).body.total, 0);
  assert.deepEqual(sql.prepare("SELECT * FROM cloud_reviews").get(), before);
});
test("nightly full reconciliation checks archived/missing query rows and releases only its own lease", async () => {
  await sync();
  pages.get(pid).archived = true;
  requests = [];
  const result = await syncTasks(env, structuredClone(data), true);
  assert.ok(result.lastReconciledAt);
  assert.ok(
    requests.some((r) => r.route.endsWith("/query") && !r.input.filter),
  );
  assert.ok(requests.some((r) => r.route === "pages/" + pid));
  assert.equal((await legacyView()).tasks.length, 0);
  assert.equal(
    sql.prepare("SELECT count(*) n FROM study_writer_lease").get().n,
    0,
  );
});
test("legacy unmigrated cache and archive tables retain their own read fallbacks", async () => {
  sql.exec("DROP TABLE task_cache;DROP TABLE practice_archives;");
  const d = await legacyView();
  assert.equal(d.taskSync.schemaReady, false);
  assert.equal(d.tasks[0].title, data.tasks[0].title);
  assert.equal((await call("/api/local/history")).status, 200);
  sql.exec(
    fs.readFileSync(
      path.join(
        app,
        "cloud/migrations/0001-task-sync-and-practice-archives.sql",
      ),
      "utf8",
    ),
  );
});

test("archive capability v1 checks the actual schema and is independent of task/Notion connection", async () => {
  const c = await call("/api/local/history/capabilities", undefined, "admin", {
    NOTION_TOKEN: undefined,
  });
  assert.equal(c.status, 200);
  assert.equal(c.body.version, 1);
  assert.equal(c.body.state, "ready");
  assert.ok(c.body.checkedAt);
  assert.equal(requests.length, 0);
  const p = await call("/api/local/history/capabilities", undefined, "preview");
  assert.equal(p.status, 403);
});
test("missing and incompatible archive schemas explicitly disable archive writes without touching records", async () => {
  try {
    sql.exec("DROP TABLE practice_archives");
    const missing = await call("/api/local/history/capabilities");
    assert.equal(missing.body.state, "migration-required");
    assert.equal(missing.body.reason, "missing-table");
    assert.equal((await call("/api/local/history/archive", {})).status, 409);
    sql.exec("CREATE TABLE practice_archives(session_id TEXT PRIMARY KEY)");
    const partial = await call("/api/local/history/capabilities");
    assert.equal(partial.body.state, "migration-required");
    assert.equal(partial.body.reason, "incompatible-schema");
    assert.equal((await call("/api/local/history/archive", {})).status, 409);
    assert.equal(
      sql.prepare("SELECT count(*) n FROM cloud_sessions").get().n,
      0,
    );
  } finally {
    sql.exec("DROP TABLE IF EXISTS practice_archives");
    sql.exec(
      fs.readFileSync(
        path.join(
          app,
          "cloud/migrations/0001-task-sync-and-practice-archives.sql",
        ),
        "utf8",
      ),
    );
  }
});
test("failed or malformed capability probes stay unknown, block writes, and recover without a sticky migration verdict", async () => {
  let calls = 0;
  const unavailable = {
    prepare(query) {
      if (query === "PRAGMA table_info(practice_archives)") {
        calls++;
        throw new Error("synthetic D1 transport unavailable");
      }
      return db.prepare(query);
    },
  };
  const status = await call(
    "/api/local/history/capabilities",
    undefined,
    "admin",
    { DB: unavailable },
  );
  assert.equal(status.status, 200);
  assert.equal(status.body.state, "unknown");
  assert.equal(status.body.reason, undefined);
  assert.equal(
    (await call("/api/local/history/archive", {}, "admin", { DB: unavailable }))
      .status,
    503,
  );
  assert.equal(calls, 2);
  for (const result of [
    {},
    { success: false, results: [] },
    { results: [] },
    {
      success: true,
      results: [{ name: "session_id", type: "TEXT", pk: "1", notnull: 1 }],
    },
  ])
    assert.equal(
      (
        await archiveCapability({
          prepare() {
            return { all: async () => result };
          },
        })
      ).state,
      "unknown",
    );
  assert.equal(
    (await call("/api/local/history/capabilities")).body.state,
    "ready",
  );
  assert.equal(
    sql.prepare("SELECT count(*) n FROM practice_archives").get().n,
    0,
  );
});
