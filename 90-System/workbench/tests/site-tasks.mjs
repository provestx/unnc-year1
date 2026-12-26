// Synthetic website-task persistence checks: local SQLite only, no real accounts,
// remote D1, Notion, model, email, or routine writes.
import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-site-tasks-"));
const require = createRequire(path.join(app, "package.json"));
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
      setup(builder) {
        builder.onResolve({ filter: /^cloudflare:workers$/ }, () => ({
          path: "worker-base",
          namespace: "mock",
        }));
        builder.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
          contents: "export class DurableObject {}",
        }));
      },
    },
  ],
});
const { cloudRequest, sessionToken, digest } = await import(
  pathToFileURL(path.join(temp, "handler.mjs"))
);
await build({
  entryPoints: [path.join(app, "cloud/site-tasks.ts")],
  outfile: path.join(temp, "site-tasks.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  overlaySiteTasks,
  saveSiteTask,
  readReviewTaskReceipt,
  SiteTaskInputError,
  SiteTaskUnavailable,
} = await import(pathToFileURL(path.join(temp, "site-tasks.mjs")));

const origin = "https://website-tasks.synthetic.invalid";
const legacyId = "a".repeat(32);
const courseId = "b".repeat(32);
const completedId = "c".repeat(32);
const sourceUrl = "https://app.notion.com/" + legacyId;
const aliceId = "11111111-1111-4111-8111-111111111111";
const bobId = "22222222-2222-4222-8222-222222222222";
const siteId = "site-tasks:legacy:admin";
const operationPrefix = "site-task-op:legacy:admin:";
const snapshot = {
  today: "2026-10-12",
  project: "SYNTHETIC_ADMIN_ONLY",
  courses: [
    {
      id: "CALC",
      name: "Synthetic calculus",
      notion: "https://app.notion.com/" + courseId,
      files: [],
      questions: 0,
      due: 0,
      mastery: {},
    },
  ],
  questions: [],
  tasks: [
    {
      id: "T-LEGACY",
      title: "Synthetic old task without a Notion version",
      type: "作业",
      due: "2026-10-15 23:59",
      next: "Read the synthetic original source",
      notion: sourceUrl,
      course: "CALC",
      optional: false,
      completed: false,
      verified: true,
      overdue: false,
      withinWeek: true,
    },
    {
      id: "T-COMPLETE",
      title: "Synthetic completed source task",
      type: "事务",
      due: "2026-10-14",
      notion: "https://app.notion.com/" + completedId,
      course: null,
      next: "Preserve original completion",
      optional: false,
      completed: true,
    },
  ],
  sessions: [],
  feedback: [],
  sync: {
    notionReadAt: null,
    notionComplete: false,
    notionTotal: 2,
    liveConfigured: false,
  },
  fileAssets: {},
  previewAssets: {},
};
const snapshotBytes = JSON.stringify(snapshot, null, 2) + "\n";
const schema = [
  "cloud/schema.sql",
  "cloud/migrations/0002-isolated-account-preview.sql",
  "cloud/migrations/0003-owner-task-content.sql",
  "cloud/migrations/0004-student-email.sql",
  "cloud/migrations/0006-stage2-identity-audit.sql",
  "cloud/migrations/0007-stage2-materials.sql",
  "cloud/migrations/0008-stage2-intake-sharing.sql",
  "cloud/migrations/0015-task-manual-material.sql",
]
  .map((file) => fs.readFileSync(path.join(app, file), "utf8"))
  .join("\n");
const lifecycleTable = stage3SchemaPlan(
  "0010-owner-material-lifecycle.sql",
).statements.find((statement) =>
  /^CREATE TABLE IF NOT EXISTS material_lifecycle\s*\(/.test(statement),
);
assert.ok(lifecycleTable, "the real lifecycle table schema is available");
let sql, env, cookies, externalCalls, failure, barrier;

// This D1 adapter executes the application's real SQL, including UNIQUE/CAS
// constraints, and makes every batch atomic even when a later statement fails.
function d1(database) {
  return {
    prepare(query) {
      const statement = database.prepare(query);
      let values = [];
      const api = {
        query,
        bind(...args) {
          values = args;
          return api;
        },
        async first(column) {
          if (failure?.kind === "read-throw" && values.includes(siteId)) {
            failure = null;
            throw new Error("synthetic website state read failure");
          }
          const row = statement.get(...values);
          return row ? (column ? row[column] : row) : null;
        },
        async all() {
          return { success: true, results: statement.all(...values) };
        },
        async run() {
          return api._run();
        },
        _run() {
          if (
            failure?.kind === "run-throw" &&
            isSiteWrite(query, values) &&
            --failure.remaining === 0
          ) {
            failure = null;
            throw new Error("synthetic D1 statement run failure");
          }
          if (statement.columns().length) {
            const results = statement.all(...values);
            return {
              success: true,
              results,
              meta: {
                changes: Number(database.prepare("SELECT changes() n").get().n),
              },
            };
          }
          const result = statement.run(...values);
          return {
            success: true,
            meta: {
              changes: Number(result.changes),
              last_row_id: Number(result.lastInsertRowid),
            },
          };
        },
      };
      return api;
    },
    async batch(statements) {
      if (barrier) {
        const gate = barrier;
        gate.arrived++;
        if (gate.arrived === gate.parties) {
          barrier = null;
          gate.release();
        }
        await gate.promise;
      }
      const injected = failure;
      if (injected && injected.kind !== "run-throw") failure = null;
      database.exec("BEGIN");
      try {
        const results = [];
        for (const [index, statement] of statements.entries()) {
          if (
            injected &&
            injected.kind !== "run-throw" &&
            index === injected.at
          ) {
            if (injected.kind === "batch-false") {
              database.exec("ROLLBACK");
              return statements.map(() => ({
                success: false,
                error: "synthetic failed batch",
                meta: { changes: 0 },
              }));
            }
            throw new Error("synthetic D1 batch failure after prior writes");
          }
          results.push(statement._run());
        }
        database.exec("COMMIT");
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
    async exec(query) {
      database.exec(query);
      return { count: 1, duration: 0 };
    },
  };
}
function isSiteWrite(query, values) {
  return (
    /^(?:INSERT|UPDATE|DELETE)\b/i.test(query.trim()) &&
    /workbench_snapshot/i.test(query) &&
    values.some((value) => /^(?:site-tasks:|site-task-op:)/.test(String(value)))
  );
}
function raceNextBatches(parties = 2) {
  let release;
  const promise = new Promise((resolve) => (release = resolve));
  barrier = { parties, arrived: 0, promise, release };
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
  externalCalls++;
  throw new Error("Website task persistence must not call an external service");
};
beforeEach(async () => {
  sql?.close();
  sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(schema + "\n" + lifecycleTable + ";");
  sql
    .prepare("INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)")
    .run("personal", snapshotBytes);
  sql
    .prepare("INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)")
    .run("unrelated-synthetic", '{"preserve":"byte-for-byte"}\n');
  sql
    .prepare(
      "INSERT INTO account_task_content(owner_id,task_key,read_at,payload) VALUES(?,?,?,?)",
    )
    .run(
      "legacy:admin",
      legacyId,
      "2026-10-12T00:00:00.000Z",
      JSON.stringify({
        format: "markdown-v1",
        markdown: "Synthetic original task body, kept with its source URL.",
        complete: true,
      }),
    );
  const at = "2026-10-11T00:00:00.000Z";
  sql
    .prepare(
      "INSERT INTO task_checks(page_id,task_id,title,notion,checked_at) VALUES(?,?,?,?,?)",
    )
    .run(legacyId, "T-LEGACY", "old pending check", sourceUrl, at);
  sql
    .prepare(
      "INSERT INTO task_operations(op_id,entity_id,kind,base_version,base,patch,request_hash,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
    )
    .run(
      "old-synthetic-operation",
      completedId,
      "update",
      "old-notion-version",
      "{}",
      '{"completed":false}',
      "unused-synthetic-hash",
      "pending",
      at,
      at,
    );
  sql
    .prepare("INSERT INTO task_sync_state(id,payload) VALUES(?,?)")
    .run("synthetic-status", '{"pending":1,"error":"unused"}');
  failure = null;
  barrier = null;
  externalCalls = 0;
  env = {
    DB: d1(sql),
    ACCOUNTS_ENABLED: "true",
    SESSION_SECRET: "synthetic-site-tasks-only",
    LOGIN_PASSWORD_HASH: await digest("synthetic-admin-password"),
    PREVIEW_PASSWORD_HASH: await digest("synthetic-preview-password"),
    // Deliberately configured: website task saves still must never invoke Notion.
    NOTION_TOKEN: "synthetic-unused-token",
    NOTION_TASK_SYNC_ENABLED: "true",
    ASSETS: { fetch: async () => new Response("synthetic fixture") },
    ROUTINE_FIRE: {
      idFromName() {
        externalCalls++;
        throw new Error("Website tasks must not fire a sync routine");
      },
    },
  };
  cookies = {
    admin:
      "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "admin")),
    preview:
      "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "preview")),
  };
});
after(() => {
  globalThis.fetch = originalFetch;
  sql?.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

async function call(
  route,
  {
    role = "admin",
    cookie = cookies[role],
    method = "GET",
    body,
    headers = {},
  } = {},
) {
  const response = await cloudRequest(
    new Request(origin + route, {
      method,
      headers: {
        Origin: origin,
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    env,
  );
  assert.ok(response instanceof Response, `${method} ${route} must be handled`);
  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return {
    status: response.status,
    headers: response.headers,
    body: parsed,
    text,
  };
}
function newOperation(overrides = {}) {
  return {
    opId: crypto.randomUUID(),
    kind: "create",
    patch: {
      title: "Synthetic website task",
      type: "作业",
      due: "2026-10-16 18:00",
      start: "2026-10-14",
      courseIds: ["CALC"],
      optional: false,
      completed: false,
    },
    ...overrides,
  };
}
const save = (operation, options = {}) =>
  call("/api/local/tasks/save", {
    method: "POST",
    body: operation,
    ...options,
  });
async function readTask(key, route = "/api/local/tasks/data") {
  const result = await call(route);
  assert.equal(result.status, 200, result.text);
  const task = result.body.tasks.find(
    (task) =>
      task.pageId === key || task.id === key || task.notion?.endsWith(key),
  );
  assert.ok(task, `saved task ${key} must survive a fresh GET`);
  return task;
}
function updateOperation(task, patch, overrides = {}) {
  return {
    opId: crypto.randomUUID(),
    kind: "update",
    pageId: task.pageId || task.id,
    baseVersion: task.version,
    patch,
    ...overrides,
  };
}
function existingRows() {
  const tables = sql
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all()
    .map(({ name }) => name);
  return Object.fromEntries(
    tables.map((table) => [
      table,
      sql
        .prepare(`SELECT * FROM "${table}" ORDER BY rowid`)
        .all()
        .filter(
          (row) =>
            table !== "workbench_snapshot" ||
            (!row.id.startsWith("site-tasks:") &&
              !row.id.startsWith("site-task-op:")),
        ),
    ]),
  );
}
function siteRows() {
  return sql
    .prepare(
      "SELECT id,payload FROM workbench_snapshot WHERE id LIKE 'site-tasks:%' OR id LIKE 'site-task-op:%' ORDER BY id",
    )
    .all();
}
function assertSaved(result, operation) {
  assert.equal(result.status, 200, result.text);
  assert.equal(
    result.body.saved,
    true,
    "success requires persisted confirmation",
  );
  assert.equal(result.body.operationId, operation.opId);
  assert.ok(result.body.task.version, "saved task must carry a usable version");
}

test("website create and edit survive fresh task and homepage reads without touching source data", async () => {
  const before = existingRows();
  const operation = newOperation();
  const created = await save(operation);
  assertSaved(created, operation);
  const key = created.body.task.pageId || created.body.task.id;
  let fresh = await readTask(key);
  assert.equal(fresh.title, operation.patch.title);
  assert.equal(fresh.course, "CALC");
  assert.equal(fresh.completed, false);
  const edit = updateOperation(fresh, {
    title: "Edited synthetic task",
    due: "2026-10-18 20:00",
  });
  assertSaved(await save(edit), edit);
  fresh = await readTask(key, "/api/local/data");
  assert.equal(fresh.title, edit.patch.title);
  assert.equal(fresh.due, edit.patch.due);
  assert.deepEqual(
    existingRows(),
    before,
    "all pre-existing tables stay unchanged",
  );
  assert.equal(
    sql
      .prepare("SELECT payload FROM workbench_snapshot WHERE id='personal'")
      .get().payload,
    snapshotBytes,
  );
  assert.equal(externalCalls, 0);
});

test("pending legacy checks and operations cannot define website completion or save confirmation", async () => {
  const result = await call("/api/local/tasks/data");
  assert.equal(result.status, 200, result.text);
  const old = result.body.tasks.find((task) => task.id === "T-LEGACY");
  const completed = result.body.tasks.find((task) => task.id === "T-COMPLETE");
  assert.equal(old.completed, false);
  assert.equal(completed.completed, true);
  assert.ok(
    !old.webChecked,
    "pending Notion check is not a website confirmation",
  );
  assert.ok(!old.operationId, "pending Notion operation is not a website save");
  assert.equal(result.body.taskSync.authority, "website");
  assert.equal(result.body.taskSync.pending, 0);
  assert.equal(result.body.taskSync.queueRemaining, 0);
  assert.equal(externalCalls, 0);
});

test("old task without a Notion version remains editable and keeps its source URL and cached body", async () => {
  const before = existingRows();
  const old = await readTask(legacyId);
  assert.ok(old.version, "website read supplies a version for the legacy task");
  const operation = updateOperation(
    old,
    { due: "2026-10-19 23:59" },
    { pageId: legacyId },
  );
  const saved = await save(operation);
  assertSaved(saved, operation);
  const reread = await readTask(legacyId, "/api/local/data");
  assert.equal(reread.due, operation.patch.due);
  assert.equal(reread.notion, sourceUrl);
  assert.equal(reread.next, snapshot.tasks[0].next);
  const detail = await call("/api/local/tasks/detail?id=" + legacyId);
  assert.equal(detail.status, 200, detail.text);
  assert.equal(detail.body.source.url, sourceUrl);
  assert.equal(
    detail.body.body.markdown,
    "Synthetic original task body, kept with its source URL.",
  );
  assert.equal(detail.body.task.due, operation.patch.due);
  assert.deepEqual(existingRows(), before);
  assert.equal(externalCalls, 0);
});

test("complete and reopen persist; replaying an old completion cannot overwrite the reopened task", async () => {
  const old = await readTask(legacyId);
  const complete = updateOperation(
    old,
    { completed: true },
    { pageId: legacyId },
  );
  const completed = await save(complete);
  assertSaved(completed, complete);
  assert.equal((await readTask(legacyId)).completed, true);
  const reopen = updateOperation(
    completed.body.task,
    { completed: false },
    { pageId: legacyId },
  );
  assertSaved(await save(reopen), reopen);
  assert.equal((await readTask(legacyId, "/api/local/data")).completed, false);
  const replay = await save(complete);
  assertSaved(replay, complete);
  assert.equal(
    replay.body.task.completed,
    false,
    "replay response must reflect latest persisted state",
  );
  assert.equal(replay.body.committedTask.completed, true);
  assert.equal((await readTask(legacyId)).completed, false);
  assert.equal(externalCalls, 0);
});

test("replaying a saved date proves the original write while preserving later completion or archive", async () => {
  for (const state of [{ completed: true }, { archived: true }]) {
    const old = await readTask(legacyId);
    const original = updateOperation(
      old,
      { due: "2026-11-01" },
      { pageId: legacyId },
    );
    const saved = await save(original);
    assertSaved(saved, original);
    const later = updateOperation(
      saved.body.task,
      { ...state, due: "2026-11-05" },
      { pageId: legacyId },
    );
    const changed = await save(later);
    assertSaved(changed, later);
    const replay = await save(original);
    assertSaved(replay, original);
    assert.equal(replay.body.committedTask.due, "2026-11-01");
    assert.equal(replay.body.task.due, "2026-11-05");
    assert.equal(replay.body.task[Object.keys(state)[0]], true);
    assert.equal((await readTask(legacyId))[Object.keys(state)[0]], true);
    const reset = updateOperation(
      replay.body.task,
      { completed: false, archived: false },
      { pageId: legacyId },
    );
    assertSaved(await save(reset), reset);
  }
});

test("the same operation UUID retries one create and rejects changed contents", async () => {
  const operation = newOperation();
  const created = await save(operation);
  assertSaved(created, operation);
  const rows = siteRows();
  const replay = await save(operation);
  assertSaved(replay, operation);
  assert.deepEqual(replay.body.task, created.body.task);
  assert.deepEqual(siteRows(), rows, "replay adds no writes or second task");
  const mismatch = await save({
    ...operation,
    patch: { ...operation.patch, title: "Different body with same UUID" },
  });
  assert.equal(mismatch.status, 409, mismatch.text);
  assert.notEqual(mismatch.body.saved, true);
  assert.deepEqual(siteRows(), rows);
  assert.equal(
    rows.filter((row) => row.id === operationPrefix + operation.opId).length,
    1,
  );
  assert.equal(externalCalls, 0);
});

test("concurrent identical submissions save one task and replay one durable operation", async () => {
  const operation = newOperation();
  raceNextBatches();
  const responses = await Promise.all([save(operation), save(operation)]);
  for (const response of responses) assertSaved(response, operation);
  assert.deepEqual(responses[0].body.task, responses[1].body.task);
  const data = await call("/api/local/tasks/data");
  assert.equal(data.status, 200, data.text);
  assert.equal(
    data.body.tasks.filter((task) => task.title === operation.patch.title)
      .length,
    1,
  );
  assert.equal(
    siteRows().filter((row) => row.id === operationPrefix + operation.opId)
      .length,
    1,
  );
  assert.equal(externalCalls, 0);
});

test("two edits from the same version cannot silently overwrite each other", async () => {
  const old = await readTask(legacyId);
  const first = updateOperation(
    old,
    { title: "Concurrent edit A" },
    { pageId: legacyId },
  );
  const second = updateOperation(
    old,
    { title: "Concurrent edit B" },
    { pageId: legacyId },
  );
  raceNextBatches();
  const responses = await Promise.all([save(first), save(second)]);
  assert.deepEqual(
    responses.map((response) => response.status).sort(),
    [200, 409],
  );
  const saved = responses.find((response) => response.status === 200);
  const failed = responses.find((response) => response.status === 409);
  assert.equal(saved.body.saved, true);
  assert.notEqual(failed.body.saved, true);
  assert.equal((await readTask(legacyId)).title, saved.body.task.title);
  assert.equal(
    siteRows().filter((row) => row.id.startsWith(operationPrefix)).length,
    1,
  );
  assert.equal(externalCalls, 0);
});

for (const kind of ["batch-throw", "batch-false", "run-throw"]) {
  test(`${kind} rolls back all earlier writes and never returns a fake saved result`, async () => {
    const before = existingRows();
    const old = await readTask(legacyId);
    const initial = siteRows();
    failure = { kind, at: 1, remaining: 2 };
    const operation = updateOperation(
      old,
      { completed: true },
      { pageId: legacyId },
    );
    const failed = await save(operation);
    assert.equal(failed.status, 503, failed.text);
    assert.notEqual(failed.body.saved, true);
    assert.ok(failed.body.error);
    assert.deepEqual(
      siteRows(),
      initial,
      "failed atomic batch leaves no operation or task state",
    );
    assert.equal((await readTask(legacyId)).completed, false);
    assert.deepEqual(existingRows(), before);
    assertSaved(await save(operation), operation);
    assert.equal((await readTask(legacyId)).completed, true);
    assert.equal(externalCalls, 0);
  });
}

test("invalid input and stale versions fail honestly without changing persisted task state", async () => {
  const operation = newOperation();
  const saved = await save(operation);
  assertSaved(saved, operation);
  const rows = siteRows();
  for (const patch of [
    { title: "" },
    { due: "2026-02-30" },
    { completed: "true" },
    { owner: "legacy:admin" },
    { courseIds: ["d".repeat(32)] },
  ]) {
    const invalid = await save(updateOperation(saved.body.task, patch));
    assert.equal(invalid.status, 400, invalid.text);
    assert.notEqual(invalid.body.saved, true);
    assert.deepEqual(siteRows(), rows);
  }
  const stale = await save(
    updateOperation(
      saved.body.task,
      { title: "stale" },
      { baseVersion: "stale-version" },
    ),
  );
  assert.equal(stale.status, 409, stale.text);
  assert.notEqual(stale.body.saved, true);
  assert.deepEqual(siteRows(), rows);
  assert.equal(externalCalls, 0);
});

test("concurrent reuse of one UUID with different contents never creates a second task", async () => {
  const operation = newOperation();
  const changed = {
    ...operation,
    patch: { ...operation.patch, title: "Changed concurrent request" },
  };
  raceNextBatches();
  const responses = await Promise.all([save(operation), save(changed)]);
  assert.deepEqual(
    responses.map((response) => response.status).sort(),
    [200, 409],
  );
  const confirmed = responses.find((response) => response.status === 200);
  const rejected = responses.find((response) => response.status === 409);
  assert.equal(confirmed.body.saved, true);
  assert.notEqual(rejected.body.saved, true);
  const reread = await call("/api/local/tasks/data");
  assert.equal(reread.status, 200, reread.text);
  assert.equal(reread.body.tasks.length, snapshot.tasks.length + 1);
  assert.equal(
    reread.body.tasks.filter((task) => task.title === confirmed.body.task.title)
      .length,
    1,
  );
  assert.equal(
    siteRows().filter((row) => row.id.startsWith(operationPrefix)).length,
    1,
  );
  assert.equal(externalCalls, 0);
});

test("unavailable website state reads fail rather than report source state as saved", async () => {
  const operation = newOperation();
  assertSaved(await save(operation), operation);
  const rows = siteRows();
  const before = existingRows();
  for (const route of ["/api/local/tasks/data", "/api/local/data"]) {
    failure = { kind: "read-throw" };
    const result = await call(route);
    assert.equal(result.status, 503, result.text);
    assert.ok(result.body.error);
    assert.equal(result.body.tasks, undefined);
  }
  const old = await readTask(legacyId);
  failure = { kind: "read-throw" };
  const failed = await save(
    updateOperation(old, { completed: true }, { pageId: legacyId }),
  );
  assert.equal(failed.status, 503, failed.text);
  assert.notEqual(failed.body.saved, true);
  assert.equal((await readTask(legacyId)).completed, false);
  assert.deepEqual(siteRows(), rows);
  assert.deepEqual(existingRows(), before);
  assert.equal(externalCalls, 0);
});

test("malformed saved website state is preserved and never silently replaced by legacy tasks", async () => {
  const malformed = '{"version":1,"ownerId":"legacy:admin","tasks":[]}';
  sql
    .prepare("INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)")
    .run(siteId, malformed);
  const rows = siteRows();
  for (const route of ["/api/local/tasks/data", "/api/local/data"]) {
    const result = await call(route);
    assert.equal(result.status, 503, result.text);
    assert.ok(result.body.error);
    assert.equal(result.body.tasks, undefined);
  }
  const failed = await save(newOperation());
  assert.equal(failed.status, 503, failed.text);
  assert.notEqual(failed.body.saved, true);
  assert.deepEqual(siteRows(), rows);
  assert.equal(externalCalls, 0);
});

test("a legacy pending create stays unconfirmed until a website save preserves it", async () => {
  const legacyOp = "33333333-3333-4333-8333-333333333333";
  const at = "2026-10-10T00:00:00.000Z";
  sql
    .prepare(
      "INSERT INTO task_operations(op_id,entity_id,kind,base,patch,request_hash,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
    )
    .run(
      legacyOp,
      "new:" + legacyOp,
      "create",
      "{}",
      JSON.stringify({
        title: "Preserved legacy draft",
        due: "2026-10-21",
        completed: true,
      }),
      "synthetic-legacy-draft-only",
      "pending",
      at,
      at,
    );
  const before = existingRows();
  const id = "legacy_draft_" + legacyOp;
  const draft = await readTask(id);
  assert.equal(draft.title, "Preserved legacy draft");
  assert.equal(
    draft.completed,
    false,
    "old queued completion is not confirmed",
  );
  assert.equal(draft.syncStatus, "legacy-draft");
  assert.equal(draft.savedAt, undefined);
  assert.deepEqual(
    siteRows(),
    [],
    "GET does not migrate or persist legacy drafts",
  );
  const operation = updateOperation(draft, {
    title: draft.title,
    completed: false,
  });
  assertSaved(await save(operation), operation);
  const fresh = await readTask(id, "/api/local/data");
  assert.equal(fresh.title, draft.title);
  assert.equal(fresh.due, "2026-10-21");
  assert.equal(fresh.completed, false);
  assert.equal(fresh.syncStatus, "saved");
  assert.deepEqual(existingRows(), before);
  assert.equal(externalCalls, 0);
});

test("a persisted website task keeps its state when old Notion tables later become unavailable", async () => {
  const operation = newOperation();
  const created = await save(operation);
  assertSaved(created, operation);
  const key = created.body.task.pageId || created.body.task.id;
  sql.exec("DROP TABLE task_cache");
  sql.exec("DROP TABLE task_operations");
  sql.exec("DROP TABLE task_checks");
  const fresh = await readTask(key);
  assert.equal(fresh.title, operation.patch.title);
  assert.equal(fresh.completed, false);
  const complete = updateOperation(fresh, { completed: true });
  assertSaved(await save(complete), complete);
  assert.equal((await readTask(key, "/api/local/data")).completed, true);
  assert.equal(externalCalls, 0);
});

test("preview and unauthenticated requests cannot persist website tasks", async () => {
  const before = existingRows();
  const operation = newOperation();
  const preview = await save(
    { ...operation, owner: "legacy:admin", role: "admin" },
    { role: "preview" },
  );
  assert.equal(preview.status, 403, preview.text);
  assert.notEqual(preview.body.saved, true);
  const anonymous = await save(operation, { cookie: "" });
  assert.equal(anonymous.status, 401, anonymous.text);
  assert.deepEqual(siteRows(), []);
  assert.deepEqual(existingRows(), before);
  assert.equal(externalCalls, 0);
});

async function seedUser(id, username, digit) {
  const token = "v2." + digit.repeat(64);
  const now = Date.now();
  sql
    .prepare(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,?,?,?,?)",
    )
    .run(id, username, "synthetic-unused-password-hash", "user", now);
  sql
    .prepare(
      "INSERT INTO auth_sessions(token_hash,user_id,role,created_at,last_seen_at,expires_at) VALUES(?,?,?,?,?,?)",
    )
    .run(await digest(token), id, "user", now, now, now + 3600000);
  const own = {
    ...snapshot,
    project: "SYNTHETIC_" + username,
    courses: [],
    tasks: [
      {
        id: "T-" + username,
        title: "Only visible to " + username,
        type: "事务",
        due: "2026-10-20",
        notion: "",
        completed: false,
        next: "Own task only",
        course: null,
        optional: false,
      },
    ],
  };
  sql
    .prepare(
      "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?)",
    )
    .run(id, JSON.stringify(own));
  return "__Host-workbench=" + token;
}

test("two signed ordinary accounts read only their own tasks and cannot forge admin saves", async () => {
  env.ACCOUNTS_ENABLED = "true";
  const alice = await seedUser(aliceId, "alice_synthetic", "1");
  const bob = await seedUser(bobId, "bob_synthetic", "2");
  const operation = newOperation();
  assertSaved(await save(operation), operation);
  const before = existingRows();
  const siteBefore = siteRows();
  for (const [cookie, ownName, otherName, owner] of [
    [alice, "alice_synthetic", "bob_synthetic", bobId],
    [bob, "bob_synthetic", "alice_synthetic", aliceId],
  ]) {
    const data = await call("/api/local/data?owner=legacy:admin&role=admin", {
      cookie,
    });
    assert.equal(data.status, 200, data.text);
    assert.equal(data.body.userRole, "user");
    assert.deepEqual(
      data.body.tasks.map((task) => task.id),
      ["T-" + ownName],
    );
    assert.ok(!data.text.includes("SYNTHETIC_ADMIN_ONLY"));
    assert.ok(!data.text.includes("Only visible to " + otherName));
    const otherDetail = await call(
      "/api/local/tasks/detail?id=T-" + otherName + "&owner=" + owner,
      { cookie },
    );
    assert.equal(otherDetail.status, 404, otherDetail.text);
    const adminDetail = await call(
      "/api/local/tasks/detail?id=" + legacyId + "&owner=legacy:admin",
      { cookie },
    );
    assert.equal(adminDetail.status, 404, adminDetail.text);
    const forged = await save(
      {
        ...newOperation(),
        owner: "legacy:admin",
        userId: "legacy:admin",
        role: "admin",
        canSync: true,
      },
      { cookie },
    );
    assert.equal(forged.status, 403, forged.text);
    assert.notEqual(forged.body.saved, true);
  }
  assert.deepEqual(siteRows(), siteBefore);
  assert.deepEqual(
    existingRows(),
    before,
    "synthetic users, sessions and snapshots remain untouched",
  );
  assert.equal(externalCalls, 0);
});

test("provided owner scopes isolate task state and same-UUID receipts without reading admin legacy tables", async () => {
  const before = existingRows();
  const prepareQueries = [];
  const scopedEnv = {
    DB: {
      ...env.DB,
      prepare(query) {
        prepareQueries.push(query);
        assert.doesNotMatch(
          query,
          /\b(?:task_cache|task_operations|task_checks|task_versions|task_sync_state|user_workbench_snapshots)\b/i,
          "provided scopes must use only their caller-provided owner snapshot",
        );
        return env.DB.prepare(query);
      },
    },
  };
  const scopedData = (name) => ({
    ...structuredClone(snapshot),
    courses: [
      {
        id: name + "_COURSE",
        name: "Only " + name + " course",
        files: [],
        questions: 0,
        due: 0,
        mastery: {},
      },
    ],
    tasks: [
      {
        ...snapshot.tasks[0],
        id: name + "_SEED",
        title: "Only " + name + " seed",
        notion: "",
        course: name + "_COURSE",
      },
    ],
  });
  const aliceScope = { ownerId: aliceId, source: "provided" };
  const bobScope = { ownerId: bobId, source: "provided" };
  const aliceData = scopedData("ALICE");
  const bobData = scopedData("BOB");
  await overlaySiteTasks(scopedEnv, aliceData, aliceScope);
  await overlaySiteTasks(scopedEnv, bobData, bobScope);
  assert.deepEqual(
    aliceData.tasks.map((task) => task.id),
    ["ALICE_SEED"],
  );
  assert.deepEqual(
    bobData.tasks.map((task) => task.id),
    ["BOB_SEED"],
  );
  assert.equal(aliceData.taskSync.legacyPending, 0);
  assert.equal(bobData.taskSync.legacyPending, 0);
  assert.deepEqual(
    siteRows(),
    [],
    "reading provided data does not write a migration",
  );

  const sharedId = crypto.randomUUID();
  const aliceCreate = newOperation({
    opId: sharedId,
    patch: {
      title: "Only ALICE new task",
      due: "2026-10-22",
      courseIds: ["ALICE_COURSE"],
    },
  });
  const bobCreate = newOperation({
    opId: sharedId,
    patch: {
      title: "Only BOB new task",
      due: "2026-10-23",
      courseIds: ["BOB_COURSE"],
    },
  });
  const aliceSaved = await saveSiteTask(
    scopedEnv,
    aliceData,
    aliceCreate,
    aliceScope,
  );
  const bobSaved = await saveSiteTask(scopedEnv, bobData, bobCreate, bobScope);
  assert.equal(aliceSaved.saved, true);
  assert.equal(bobSaved.saved, true);
  assert.equal(aliceSaved.operationId, sharedId);
  assert.equal(bobSaved.operationId, sharedId);
  assert.equal(aliceSaved.task.title, "Only ALICE new task");
  assert.equal(bobSaved.task.title, "Only BOB new task");
  const savedRows = siteRows();
  const receiptA = savedRows.find(
    (row) => row.id === "site-task-op:" + aliceId + ":" + sharedId,
  );
  const receiptB = savedRows.find(
    (row) => row.id === "site-task-op:" + bobId + ":" + sharedId,
  );
  assert.ok(receiptA);
  assert.ok(receiptB);
  assert.equal(JSON.parse(receiptA.payload).ownerId, aliceId);
  assert.equal(JSON.parse(receiptB.payload).ownerId, bobId);
  assert.notEqual(receiptA.payload, receiptB.payload);
  assert.deepEqual(
    await saveSiteTask(scopedEnv, aliceData, aliceCreate, aliceScope),
    aliceSaved,
  );
  assert.deepEqual(
    await saveSiteTask(scopedEnv, bobData, bobCreate, bobScope),
    bobSaved,
  );

  await assert.rejects(
    saveSiteTask(
      scopedEnv,
      bobData,
      updateOperation(aliceData.tasks[0], { completed: true }),
      bobScope,
    ),
    SiteTaskInputError,
    "BOB cannot update ALICE's seeded task by supplying its identifier and version",
  );
  await assert.rejects(
    saveSiteTask(
      scopedEnv,
      aliceData,
      updateOperation(bobData.tasks[0], { completed: true }),
      aliceScope,
    ),
    SiteTaskInputError,
    "ALICE cannot update BOB's task",
  );
  const aliceRefresh = scopedData("ALICE");
  const bobRefresh = scopedData("BOB");
  await overlaySiteTasks(scopedEnv, aliceRefresh, aliceScope);
  await overlaySiteTasks(scopedEnv, bobRefresh, bobScope);
  assert.deepEqual(
    aliceRefresh.tasks.map((task) => task.title),
    ["Only ALICE seed", "Only ALICE new task"],
  );
  assert.deepEqual(
    bobRefresh.tasks.map((task) => task.title),
    ["Only BOB seed", "Only BOB new task"],
  );
  assert.deepEqual(
    siteRows(),
    savedRows,
    "cross-owner rejects add no saves or receipts",
  );
  assert.deepEqual(
    existingRows(),
    before,
    "admin source and all unrelated tables remain unchanged",
  );
  assert.ok(prepareQueries.length > 0);
  assert.equal(externalCalls, 0);
});

test("provided owner scopes fail closed when missing, invalid, or backed by another owner's saved state", async () => {
  const own = structuredClone(snapshot);
  own.tasks = [{ ...snapshot.tasks[0], id: "OWN_SEED", notion: "" }];
  for (const scope of [
    undefined,
    { ownerId: "legacy:admin", source: "provided" },
    { ownerId: aliceId, source: "legacy-admin" },
    { ownerId: "unknown", source: "provided" },
  ]) {
    let queries = 0;
    const rejectingEnv = {
      DB: {
        prepare() {
          queries++;
          throw new Error("synthetic invalid-scope database access");
        },
      },
    };
    await assert.rejects(
      overlaySiteTasks(rejectingEnv, structuredClone(own), scope),
      SiteTaskUnavailable,
    );
    await assert.rejects(
      saveSiteTask(rejectingEnv, structuredClone(own), newOperation(), scope),
      SiteTaskUnavailable,
    );
    assert.equal(
      queries,
      0,
      "invalid scope is rejected before any database query",
    );
  }
  const aliceScope = { ownerId: aliceId, source: "provided" };
  const bobScope = { ownerId: bobId, source: "provided" };
  await saveSiteTask(
    env,
    own,
    newOperation({
      patch: { title: "ALICE persisted task", due: "2026-10-24" },
    }),
    aliceScope,
  );
  const aliceState = sql
    .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
    .get("site-tasks:" + aliceId).payload;
  sql
    .prepare("INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)")
    .run("site-tasks:" + bobId, aliceState);
  const rows = siteRows();
  await assert.rejects(
    overlaySiteTasks(env, structuredClone(own), bobScope),
    SiteTaskUnavailable,
  );
  await assert.rejects(
    saveSiteTask(env, structuredClone(own), newOperation(), bobScope),
    SiteTaskUnavailable,
  );
  assert.deepEqual(
    siteRows(),
    rows,
    "wrong-owner state is preserved and never accepted or overwritten",
  );
  assert.equal(externalCalls, 0);
});

test("review task links commit with receipts, survive edits and cannot be forged in task patches", async () => {
  const scope = { ownerId: aliceId, source: "provided" };
  const data = structuredClone(snapshot);
  data.tasks = [];
  const link = {
    version: 1,
    materialVersionId: crypto.randomUUID(),
    setId: crypto.randomUUID(),
    setRevision: "v1",
    questionId: "Q1",
    sessionId: crypto.randomUUID(),
    answerId: crypto.randomUUID(),
  };
  const checks = [{ sql: "SELECT 1", bindings: [] }];
  const operation = newOperation({
    patch: { title: "Review", due: "2026-10-16", courseIds: [] },
  });
  const preChecks = [
    {
      sql: "SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?) THEN 1 ELSE 0 END",
      bindings: ["site-tasks:" + aliceId],
    },
  ];
  const created = await saveSiteTask(env, data, operation, scope, {
    reviewLink: link,
    checks,
    preChecks,
  });
  assert.deepEqual(created.task.reviewLink, link);
  assert.deepEqual(
    await saveSiteTask(env, data, operation, scope, {
      reviewLink: link,
      checks,
    }),
    created,
  );
  await assert.rejects(
    saveSiteTask(env, data, operation, scope, {
      reviewLink: { ...link, questionId: "Q2" },
      checks,
    }),
  );
  await assert.rejects(
    saveSiteTask(
      env,
      data,
      newOperation({ patch: { ...operation.patch, reviewLink: link } }),
      scope,
    ),
  );
  const update = {
    opId: crypto.randomUUID(),
    kind: "update",
    pageId: created.task.pageId,
    baseVersion: created.task.version,
    patch: { due: "2026-11-01", completed: true },
  };
  const changed = await saveSiteTask(env, data, update, scope);
  assert.deepEqual(changed.task.reviewLink, link);
  assert.equal(changed.task.due, "2026-11-01");
  assert.equal(changed.task.completed, true);
  const recovery = {
    operationId: operation.opId,
    sessionId: link.sessionId,
    answerId: link.answerId,
    date: operation.patch.due.slice(0, 10),
  };
  // Also exercise a separately linked task after a later edit.
  const dateOnlyLink = { ...link, answerId: crypto.randomUUID() };
  const dateOp = newOperation({
    patch: { ...operation.patch, due: "2026-11-02" },
  });
  const dateTask = await saveSiteTask(env, data, dateOp, scope, {
    reviewLink: dateOnlyLink,
    checks,
  });
  const dateRecovery = {
    operationId: dateOp.opId,
    sessionId: dateOnlyLink.sessionId,
    answerId: dateOnlyLink.answerId,
    date: "2026-11-02",
  };
  assert.deepEqual(
    await readReviewTaskReceipt(env, scope, dateRecovery),
    dateTask,
  );
  const modified = await saveSiteTask(
    env,
    data,
    {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: dateTask.task.pageId,
      baseVersion: dateTask.task.version,
      patch: { due: "2026-11-03", archived: true },
    },
    scope,
  );
  assert.deepEqual(
    (await readReviewTaskReceipt(env, scope, dateRecovery)).task,
    modified.task,
  );
  assert.equal(
    await readReviewTaskReceipt(
      env,
      { ownerId: bobId, source: "provided" },
      dateRecovery,
    ),
    null,
  );
  await assert.rejects(
    readReviewTaskReceipt(env, scope, {
      ...dateRecovery,
      answerId: crypto.randomUUID(),
    }),
  );
  await assert.rejects(
    readReviewTaskReceipt(env, scope, { ...dateRecovery, date: "2026-11-03" }),
  );
  assert.equal(
    (await readReviewTaskReceipt(env, scope, recovery)).task.due,
    "2026-11-01",
  );
  await assert.rejects(
    saveSiteTask(
      env,
      data,
      newOperation({
        patch: { title: "Review", due: "2026-10-16", courseIds: [] },
      }),
      scope,
      {
        reviewLink: link,
        checks,
      },
    ),
  );
});

test("review task guard failure rolls back both state and receipt; concurrent same cycle yields at most one", async () => {
  const scope = { ownerId: aliceId, source: "provided" };
  const data = structuredClone(snapshot);
  data.tasks = [];
  const link = {
    version: 1,
    materialVersionId: crypto.randomUUID(),
    setId: crypto.randomUUID(),
    setRevision: "v1",
    questionId: "Q1",
    sessionId: crypto.randomUUID(),
    answerId: crypto.randomUUID(),
  };
  const failing = newOperation({
    patch: { title: "Review", due: "2026-10-16", courseIds: [] },
  });
  await assert.rejects(
    saveSiteTask(env, data, failing, scope, {
      reviewLink: link,
      checks: [{ sql: "SELECT 0", bindings: [] }],
    }),
  );
  assert.equal(
    sql
      .prepare("SELECT 1 FROM workbench_snapshot WHERE id=?")
      .get("site-tasks:" + aliceId),
    undefined,
  );
  assert.equal(
    sql
      .prepare("SELECT 1 FROM workbench_snapshot WHERE id=?")
      .get("site-task-op:" + aliceId + ":" + failing.opId),
    undefined,
  );
  const checks = [{ sql: "SELECT 1", bindings: [] }];
  raceNextBatches();
  const results = await Promise.allSettled([
    saveSiteTask(
      env,
      data,
      newOperation({
        patch: { title: "Review", due: "2026-10-16", courseIds: [] },
      }),
      scope,
      {
        reviewLink: link,
        checks,
      },
    ),
    saveSiteTask(
      env,
      data,
      newOperation({
        patch: { title: "Review", due: "2026-10-16", courseIds: [] },
      }),
      scope,
      {
        reviewLink: link,
        checks,
      },
    ),
  ]);
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const persisted = JSON.parse(
    sql
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .get("site-tasks:" + aliceId).payload,
  );
  assert.equal(persisted.tasks.length, 1);
  assert.deepEqual(persisted.tasks[0].reviewLink, link);
});

test("untrusted imported snapshot metadata cannot invent a review link", async () => {
  const scope = { ownerId: aliceId, source: "provided" };
  const data = structuredClone(snapshot);
  data.tasks = [
    {
      ...data.tasks[0],
      reviewLink: {
        version: 1,
        materialVersionId: crypto.randomUUID(),
        setId: crypto.randomUUID(),
        setRevision: "v1",
        questionId: "Q1",
        sessionId: crypto.randomUUID(),
        answerId: crypto.randomUUID(),
      },
    },
  ];
  await overlaySiteTasks(env, data, scope);
  assert.equal(data.tasks[0].reviewLink, undefined);
});

test("owner tasks stay readable when manual material links are not migrated", async () => {
  sql.exec("DROP TABLE IF EXISTS task_manual_material_unlinks");
  sql.exec("DROP TABLE task_manual_material_links");
  const scope = { ownerId: aliceId, source: "provided" };
  const data = structuredClone(snapshot);
  data.storageMode = "cloud";
  data.tasks = [
    {
      ...snapshot.tasks[0],
      id: "ALICE_READY",
      notion: "",
      course: "CALC",
    },
  ];
  await overlaySiteTasks(env, data, scope);
  assert.equal(data.taskSync.authority, "website");
  assert.equal(data.taskSync.schemaReady, true);
  assert.equal(data.tasks[0].id, "ALICE_READY");
  const saved = await saveSiteTask(
    env,
    data,
    {
      opId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      kind: "create",
      patch: {
        title: "Synthetic task without the link table",
        type: "事务",
        due: "2026-10-20",
        courseIds: [],
        optional: false,
        completed: false,
      },
    },
    scope,
  );
  assert.equal(saved.saved, true);
});
