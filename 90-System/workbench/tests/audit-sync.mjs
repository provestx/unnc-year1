// Isolated SQLite and synthetic Notion responses. No real account, token,
// learning evidence, or network endpoint is accessed by these regressions.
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
  notionId,
  taskView,
  incrementalAfter,
} from "../lib/tasks.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-audit-sync-")),
  require = createRequire(path.join(app, "package.json"));
await createRequire(require.resolve("wrangler/package.json"))("esbuild").build({
  entryPoints: [path.join(app, "cloud/tasks.ts")],
  outfile: path.join(temp, "tasks.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  pullTasks,
  syncTasks,
  nightlyTasks,
  queueTask,
  retryTask,
  overlayTasks,
  taskStatus,
  taskBody,
} = await import(pathToFileURL(path.join(temp, "tasks.mjs")));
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
        return { meta: { changes: Number(st.run(...args).changes) } };
      },
    };
    return api;
  },
};
const pid = "a".repeat(32),
  cid = "b".repeat(32),
  courses = [{ id: "CALC", notion: "https://app.notion.com/" + cid }],
  env = {
    DB: db,
    NOTION_TOKEN: "synthetic-not-a-token",
    NOTION_TASK_SYNC_ENABLED: "true",
  };
const base = {
  today: "2026-10-10",
  courses,
  tasks: [
    {
      id: "T-001",
      notion: "https://app.notion.com/" + pid,
      title: "Snapshot title",
      type: "作业",
      completed: false,
      due: "2026-10-12",
      next: "",
      course: null,
      optional: false,
    },
  ],
  sync: {
    notionReadAt: null,
    notionTotal: 99,
    notionComplete: false,
    differences: 99,
  },
};
let pages, blocks, requests, limiter, throwPage, incomplete, newId, remoteTime;
const remoteStamp = () => remoteTime;
const makePage = (id, title = "Remote A", stamp = remoteStamp()) => ({
  id,
  url: "https://app.notion.com/" + id,
  parent: { type: "data_source_id", data_source_id: TASK_SOURCE },
  last_edited_time: stamp,
  properties: {
    作业名称: { type: "title", title: [{ plain_text: title }] },
    截止日期: { type: "date", date: { start: "2026-10-12" } },
    开始日期: { type: "date", date: null },
    课程: { type: "relation", relation: [{ id: cid }] },
    已完成: { type: "checkbox", checkbox: false },
    类型: { type: "select", select: { name: "作业" } },
    参加要求: { type: "select", select: { name: "必须" } },
  },
});
const originalFetch = globalThis.fetch,
  originalTimer = globalThis.setTimeout;
// Request pacing remains tested in production code; synthetic responses need
// no real pacing and may finish without accumulating dozens of timed waits.
globalThis.setTimeout = (callback, delay, ...args) =>
  originalTimer(callback, delay <= 350 ? 0 : delay, ...args);
globalThis.fetch = async (url, options = {}) => {
  const u = new URL(url),
    route = u.pathname.replace("/v1/", ""),
    input = options.body ? JSON.parse(options.body) : null,
    method = options.method || "GET";
  assert.equal(
    u.host,
    "api.notion.com",
    "the fixture never calls any model or external host",
  );
  requests.push({ route, input, method });
  if (limiter && route === limiter) {
    limiter = null;
    return new Response("{}", {
      status: 429,
      headers: { "Retry-After": "20" },
    });
  }
  if (throwPage && route === throwPage) {
    throwPage = null;
    throw new Error("synthetic transport failure");
  }
  if (route === "data_sources/" + TASK_SOURCE)
    return Response.json({ properties: makePage(pid).properties });
  if (route.endsWith("/query")) {
    let found = [...pages.values()].filter((p) => !p.archived);
    if (input.filter?.property)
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
    return Response.json({
      results: found,
      has_more: false,
      ...(incomplete ? { request_status: { type: "incomplete" } } : {}),
    });
  }
  if (route === "pages" && method === "POST") {
    const id = (++newId).toString(16).padStart(32, "0"),
      p = makePage(id);
    p.properties = { ...p.properties, ...input.properties };
    pages.set(id, p);
    blocks.set(id, input.children);
    return Response.json(p);
  }
  if (route.startsWith("pages/")) {
    const p = pages.get(notionId(route));
    if (!p) return new Response("{}", { status: 404 });
    if (method === "PATCH")
      p.properties = { ...p.properties, ...input.properties };
    return Response.json(p);
  }
  if (route.startsWith("blocks/"))
    return Response.json({
      results: blocks.get(notionId(route)) || [],
      has_more: false,
    });
  throw new Error("Unexpected synthetic route " + route);
};
const view = async () => {
  const d = structuredClone(base);
  await overlayTasks(env, d);
  return d;
};
const row = (id) =>
  sql.prepare("SELECT * FROM task_operations WHERE op_id=?").get(id);
const queue = async (patch) => {
  const d = await view(),
    opId = crypto.randomUUID();
  await queueTask(env, d, {
    opId,
    kind: "update",
    pageId: pid,
    baseVersion: d.tasks[0].version,
    patch,
  });
  return opId;
};
const conflict = (id) => JSON.parse(row(id).conflict);
const writes = () =>
  requests.filter(
    (r) => r.method === "PATCH" || (r.route === "pages" && r.method === "POST"),
  );
const releaseBackoff = () => {
  sql.exec(
    "UPDATE task_operations SET next_attempt_at='1970-01-01T00:00:00.000Z' WHERE next_attempt_at IS NOT NULL;UPDATE task_sync_state SET payload=json_remove(payload,'$.retryAt')",
  );
};
beforeEach(() => {
  for (const name of [
    "task_versions",
    "task_operations",
    "task_cache",
    "task_sync_state",
    "task_checks",
    "study_writer_lease",
  ])
    sql.exec("DELETE FROM " + name);
  remoteTime = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString();
  pages = new Map([[pid, makePage(pid)]]);
  blocks = new Map();
  requests = [];
  limiter = throwPage = null;
  incomplete = false;
  newId = 100;
});
after(() => {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalTimer;
  sql.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

test("pull-only refresh leaves queued creates/updates untouched; explicit sync writes and rereads", async () => {
  await pullTasks(env, base);
  const id = await queue({ completed: true }),
    createId = crypto.randomUUID();
  await queueTask(env, await view(), {
    opId: createId,
    kind: "create",
    patch: { title: "Synthetic new", due: null },
  });
  requests = [];
  await pullTasks(env, base);
  await pullTasks(env, base, false, true);
  assert.equal(writes().length, 0);
  assert.equal(row(id).status, "pending");
  assert.equal(row(createId).status, "pending");
  assert.equal((await taskStatus(env)).queueRemaining, 2);
  await syncTasks(env, base);
  assert.equal(writes().length, 2);
  assert.equal(row(id).status, "confirmed");
  assert.equal(row(createId).status, "confirmed");
  assert.equal((await taskStatus(env)).pending, 0);
});
test("choosing one conflict field retains other original baselines after a background phone edit", async () => {
  await pullTasks(env, base);
  const id = await queue({ title: "Web B", due: "2026-10-13" });
  pages.get(pid).properties["截止日期"].date.start = "2026-10-14";
  await syncTasks(env, base);
  const displayed = conflict(id);
  assert.deepEqual(Object.keys(displayed.fields), ["due"]);
  pages.get(pid).properties["作业名称"].title = [{ plain_text: "Phone C" }];
  await pullTasks(env, base);
  await retryTask(env, {
    opId: id,
    conflictVersion: displayed.version,
    choices: { due: "remote" },
  });
  assert.equal(JSON.parse(row(id).base).title, "Remote A");
  await syncTasks(env, base);
  assert.equal(row(id).status, "conflict");
  assert.equal(conflict(id).fields.title.remote, "Phone C");
  assert.equal(writes().length, 0);
});
test("same-field phone edit after display reopens conflict instead of accepting stale local choice", async () => {
  await pullTasks(env, base);
  const id = await queue({ due: "2026-10-13" });
  pages.get(pid).properties["截止日期"].date.start = "2026-10-14";
  await syncTasks(env, base);
  const first = conflict(id);
  pages.get(pid).properties["截止日期"].date.start = "2026-10-15";
  await pullTasks(env, base);
  await retryTask(env, {
    opId: id,
    conflictVersion: first.version,
    choices: { due: "local" },
  });
  await syncTasks(env, base);
  assert.equal(row(id).status, "conflict");
  assert.equal(conflict(id).fields.due.remote, "2026-10-15");
  assert.notEqual(conflict(id).version, first.version);
  assert.equal(writes().length, 0);
  await assert.rejects(
    retryTask(env, {
      opId: id,
      conflictVersion: first.version,
      choices: { due: "local" },
    }),
    /版本/,
  );
  await assert.rejects(
    retryTask(env, {
      opId: id,
      conflictVersion: conflict(id).version,
      choices: { due: "local", title: "remote" },
    }),
    /每个/,
  );
});
test("choosing remote does not authorize overwriting its subsequent edit and does not resurrect removed patch", async () => {
  await pullTasks(env, base);
  const id = await queue({ due: "2026-10-13", title: "Web B" });
  pages.get(pid).properties["截止日期"].date.start = "2026-10-14";
  await syncTasks(env, base);
  const shown = conflict(id);
  await retryTask(env, {
    opId: id,
    conflictVersion: shown.version,
    choices: { due: "remote" },
  });
  pages.get(pid).properties["截止日期"].date.start = "2026-10-15";
  await syncTasks(env, base);
  assert.equal(row(id).status, "confirmed");
  assert.equal(pages.get(pid).properties["截止日期"].date.start, "2026-10-15");
  assert.equal(
    pages.get(pid).properties["作业名称"].title[0].text.content,
    "Web B",
  );
});
test("two consecutive minute-precision increments detect same-minute and delayed propagation edits", async () => {
  await pullTasks(env, base);
  const before = (await view()).tasks[0].version;
  pages.get(pid).properties["作业名称"].title = [
    { plain_text: "Second within minute" },
  ];
  const delayedId = "c".repeat(32),
    delayedTime = new Date(Date.parse(remoteStamp()) - 4 * 60000).toISOString();
  pages.set(delayedId, makePage(delayedId, "Delayed visibility", delayedTime));
  await pullTasks(env, base);
  const d = await view();
  assert.notEqual(d.tasks.find((t) => t.pageId === pid).version, before);
  assert.equal(
    d.tasks.find((t) => t.pageId === delayedId).title,
    "Delayed visibility",
  );
  assert.equal(d.taskSync.cursor, remoteStamp());
  assert.equal(
    requests.at(-1).input.filter.last_edited_time.on_or_after,
    incrementalAfter(remoteStamp()),
  );
});
test("legacy Worker-clock cursors reset through one full read before remote watermark use", async () => {
  sql
    .prepare("INSERT INTO task_sync_state VALUES('sync',?)")
    .run(JSON.stringify({ cursor: "2099-01-01T00:00:00Z" }));
  await pullTasks(env, base);
  assert.equal(
    requests.find((r) => r.route.endsWith("/query")).input.filter,
    undefined,
  );
  assert.equal((await taskStatus(env)).cursor, remoteStamp());
  await pullTasks(env, base);
  assert.ok(requests.at(-1).input.filter);
});
test("incomplete query preserves successful read time/watermark and reports a retry rather than empty success", async () => {
  await pullTasks(env, base);
  const before = await taskStatus(env);
  pages.get(pid).last_edited_time = new Date(
    Date.parse(remoteStamp()) + 60000,
  ).toISOString();
  incomplete = true;
  await assert.rejects(pullTasks(env, base), /不完整/);
  const after = await taskStatus(env);
  assert.equal(after.cursor, before.cursor);
  assert.equal(after.readAt, before.readAt);
  assert.match(after.lastError, /不完整/);
  assert.ok(after.retryAt);
  assert.equal(
    sql.prepare("SELECT count(*) n FROM study_writer_lease").get().n,
    0,
  );
});
test("nightly continuation drains nine queued operations even when full reconciliation already completed", async () => {
  await pullTasks(env, base, true);
  for (let i = 0; i < 9; i++)
    await queueTask(env, await view(), {
      opId: crypto.randomUUID(),
      kind: "create",
      patch: { title: "Synthetic batch " + i, due: null },
    });
  requests = [];
  const state = await nightlyTasks(env, base, Date.now() - 86400000);
  assert.equal(state.queueRemaining, 0);
  assert.ok(state.lastQueueDrainedAt);
  assert.equal(writes().length, 9);
  assert.equal(
    requests.filter((r) => r.route.endsWith("/query") && !r.input.filter)
      .length,
    0,
    "follow-ups reuse completed full read",
  );
});
test("nightly follow-up resumes one deferred network failure instead of skipping on lastReconciledAt", async () => {
  await pullTasks(env, base);
  const id = await queue({ completed: true });
  throwPage = "pages/" + pid;
  await syncTasks(env, base, true);
  const after = await taskStatus(env);
  assert.ok(after.lastReconciledAt);
  assert.equal(row(id).status, "failed");
  assert.ok(row(id).next_attempt_at);
  releaseBackoff();
  await nightlyTasks(env, base, Date.now() - 86400000);
  assert.equal(row(id).status, "confirmed");
  assert.equal((await taskStatus(env)).queueRemaining, 0);
});
test("429 stops the entire batch and shares Retry-After with pull, manual sync, and body reads", async () => {
  await pullTasks(env, base);
  const id = await queue({ completed: true }),
    anotherId = crypto.randomUUID();
  sql
    .prepare("UPDATE task_operations SET created_at=? WHERE op_id=?")
    .run(new Date(Date.now() - 1000).toISOString(), id);
  await queueTask(env, await view(), {
    opId: anotherId,
    kind: "create",
    patch: { title: "Do not send during backoff", due: null },
  });
  limiter = "pages/" + pid;
  await syncTasks(env, base);
  const state = await taskStatus(env);
  assert.ok(Date.parse(state.retryAt) >= Date.now() + 19000);
  assert.equal(row(id).status, "failed");
  assert.equal(row(anotherId).status, "pending");
  assert.equal(writes().length, 0);
  const count = requests.length;
  assert.equal((await pullTasks(env, base)).backoff, true);
  assert.equal((await syncTasks(env, base)).backoff, true);
  await assert.rejects(taskBody(env, pid), /退避/);
  assert.equal(requests.length, count);
  releaseBackoff();
  await syncTasks(env, base);
  assert.equal(row(id).status, "confirmed");
  assert.equal(row(anotherId).status, "confirmed");
  assert.ok((await taskStatus(env)).metrics.cumulative.retries > 0);
});
test("lightweight status and full overlay share task counts, differences, read point, and measured zero model calls", async () => {
  await pullTasks(env, base);
  await queue({ due: "2026-10-13", completed: true });
  await pullTasks(env, base);
  const s = await taskStatus(env),
    d = await view();
  assert.equal(s.notionTotal, 1);
  assert.equal(s.differences, 2);
  assert.equal(s.pending, 1);
  assert.ok(s.oldestPendingAt);
  assert.equal(d.sync.notionReadAt, s.readAt);
  assert.equal(d.sync.notionTotal, s.notionTotal);
  assert.equal(d.sync.differences, s.differences);
  assert.equal(d.sync.notionComplete, true);
  assert.equal(s.metrics.lastRun.cacheHits, 1);
  assert.equal(s.metrics.lastRun.cacheWrites, 0);
  assert.equal(s.metrics.cumulative.modelCalls, 0);
  assert.equal(s.metrics.cumulative.httpRequests, requests.length);
});
test("cache remains authoritative over a later published snapshot and history is not returned by lightweight status", async () => {
  await pullTasks(env, base);
  const d = structuredClone(base);
  d.tasks[0].version = "2099-01-01";
  d.tasks[0].editedAt = "2099-01-01";
  d.tasks[0].title = "Future snapshot";
  await overlayTasks(env, d);
  assert.equal(d.tasks[0].title, "Remote A");
  const status = await taskStatus(env);
  assert.equal(status.tasks, undefined);
  assert.equal(status.sessions, undefined);
});
test("legacy confirmed operations do not hide a newer legacy check; reopening rejects unresolved legacy completion", async () => {
  await pullTasks(env, base);
  const id = await queue({ title: "Web title" });
  await syncTasks(env, base);
  const d = await view();
  assert.equal(
    taskView({ ...d.tasks[0], webChecked: true }, row(id), courses, base.today)
      .syncStatus,
    "pending",
  );
  sql
    .prepare(
      "INSERT INTO task_checks(page_id,title,notion,checked_at) VALUES(?,?,?,?)",
    )
    .run(pid, "old", "https://app.notion.com/" + pid, new Date().toISOString());
  await assert.rejects(queue({ completed: false }), /旧版完成/);
  assert.equal(writes().length, 1);
});
test("disabled integration and shared lease contention make no Notion calls and never clear another owner", async () => {
  await assert.rejects(
    pullTasks({ ...env, NOTION_TASK_SYNC_ENABLED: "false" }, base),
    /尚未授权/,
  );
  sql
    .prepare(
      "INSERT INTO study_writer_lease VALUES('study','synthetic-other',?)",
    )
    .run(Date.now() + 10000);
  assert.equal((await pullTasks(env, base)).busy, true);
  assert.equal(requests.length, 0);
  assert.equal(
    sql.prepare("SELECT owner FROM study_writer_lease").get().owner,
    "synthetic-other",
  );
});
test("unversioned v0.3.15 conflicts require fresh explicit verification and never recreate an existing page", async () => {
  await pullTasks(env, base);
  const id = await queue({ title: "Web B" });
  pages.get(pid).properties["作业名称"].title = [{ plain_text: "Phone C" }];
  await syncTasks(env, base);
  const oldFields = conflict(id).fields;
  sql
    .prepare(
      "UPDATE task_operations SET kind='create',base='{}',result_page_id=?,conflict=? WHERE op_id=?",
    )
    .run(pid, JSON.stringify(oldFields), id);
  assert.equal((await taskStatus(env)).retryable, 1);
  await assert.rejects(
    retryTask(env, { opId: id, choices: { title: "local" } }),
    /版本/,
  );
  await pullTasks(env, base);
  assert.equal(JSON.parse(row(id).conflict).version, undefined);
  await syncTasks(env, base);
  assert.equal(row(id).status, "conflict");
  assert.ok(conflict(id).version);
  assert.equal(conflict(id).fields.title.remote, "Phone C");
  assert.equal(writes().length, 0);
});
test("legacy conflict refresh keeps explicit acknowledgment required even when remote now matches local", async () => {
  await pullTasks(env, base);
  const id = await queue({ title: "Web B" });
  pages.get(pid).properties["作业名称"].title = [{ plain_text: "Phone C" }];
  await syncTasks(env, base);
  sql
    .prepare("UPDATE task_operations SET conflict=? WHERE op_id=?")
    .run(JSON.stringify(conflict(id).fields), id);
  const baseline = row(id).base,
    patch = row(id).patch;
  pages.get(pid).properties["作业名称"].title = [{ plain_text: "Web B" }];
  await syncTasks(env, base);
  assert.equal(row(id).status, "conflict");
  assert.equal(row(id).base, baseline);
  assert.equal(row(id).patch, patch);
  assert.equal(conflict(id).fields.title.remote, "Web B");
  assert.equal(writes().length, 0);
});
test("a complete empty live read retires publication-only rows while pending drafts stay out of Notion totals", async () => {
  pages.clear();
  await pullTasks(env, base);
  assert.equal((await view()).tasks.length, 0);
  assert.equal((await taskStatus(env)).notionTotal, 0);
  await queueTask(env, await view(), {
    opId: crypto.randomUUID(),
    kind: "create",
    patch: { title: "Only a pending draft", due: null },
  });
  const d = await view();
  assert.equal(d.tasks.length, 1);
  assert.equal(d.sync.notionTotal, 0);
  assert.equal(d.taskSync.pending, 1);
});
test("legacy create-conflict read failure preserves acknowledgment and its known page on retry", async () => {
  await pullTasks(env, base);
  const id = await queue({ title: "Web B" });
  pages.get(pid).properties["作业名称"].title = [{ plain_text: "Phone C" }];
  await syncTasks(env, base);
  sql
    .prepare(
      "UPDATE task_operations SET kind='create',base='{}',result_page_id=?,conflict=? WHERE op_id=?",
    )
    .run(pid, JSON.stringify(conflict(id).fields), id);
  throwPage = "pages/" + pid;
  await syncTasks(env, base);
  assert.equal(row(id).status, "failed");
  assert.ok(row(id).conflict);
  pages.get(pid).properties["作业名称"].title = [{ plain_text: "Web B" }];
  releaseBackoff();
  await syncTasks(env, base);
  assert.equal(row(id).status, "conflict");
  assert.equal(row(id).result_page_id, pid);
  assert.ok(conflict(id).version);
  assert.equal(writes().length, 0);
});
test("known created-page recovery never recreates or confirms an archived page", async () => {
  await pullTasks(env, base);
  const id = await queue({ title: "Remote A" });
  sql
    .prepare(
      "UPDATE task_operations SET kind='create',result_page_id=?,status='uncertain' WHERE op_id=?",
    )
    .run(pid, id);
  pages.get(pid).archived = true;
  await syncTasks(env, base);
  assert.equal(row(id).status, "failed");
  assert.match(row(id).error, /归档/);
  assert.equal(writes().length, 0);
});
