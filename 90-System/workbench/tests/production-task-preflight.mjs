// Synthetic Cloudflare responses and the actual task service in memory only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import {
  readProductionTaskState,
  assertProductionTaskStateUnchanged,
  createProductionTaskReadOnlyDatabase,
} from "../scripts/production-task-preflight.mjs";

const token = "synthetic-production-task-token-never-log",
  privateText = "SYNTHETIC_PRIVATE_TASK_BODY_NEVER_LOG",
  taskId = "a".repeat(32),
  opId = "22222222-2222-4222-8222-222222222222",
  courseRelation = "b".repeat(32),
  queryUrl =
    "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query";
const actualService = await build({
  entryPoints: [new URL("../cloud/site-tasks.ts", import.meta.url).pathname],
  bundle: true,
  format: "esm",
  platform: "browser",
  write: false,
  logLevel: "silent",
});
const { saveSiteTask, overlaySiteTasks } = await import(
  "data:text/javascript;base64," +
    Buffer.from(actualService.outputFiles[0].contents).toString("base64")
);
function oldTask() {
  return {
    id: "T-SYNTHETIC",
    pageId: taskId,
    title: privateText,
    completed: false,
    courseIds: [courseRelation],
    notion: "https://app.notion.com/" + taskId,
    type: "作业",
    due: "2026-10-18",
    next: privateText,
    optional: false,
  };
}
function fixture() {
  const data = {
    tasks: [oldTask()],
    courses: [
      { id: "CALC", notion: "https://app.notion.com/" + courseRelation },
    ],
    fileAssets: { synthetic: { url: "/__private/" + privateText } },
  };
  const rows = {
    personal: [{ id: "personal", payload: JSON.stringify(data) }],
    task_cache: [{ page_id: taskId, payload: JSON.stringify(oldTask()) }],
    task_operations: [
      {
        op_id: opId,
        entity_id: taskId,
        kind: "update",
        base: JSON.stringify(oldTask()),
        patch: JSON.stringify({ completed: true }),
        result_page_id: null,
        status: "pending",
      },
    ],
    task_checks: [{ page_id: taskId, synced_at: null }],
    account_task_content: [
      {
        owner_id: "legacy:admin",
        task_key: taskId,
        payload: JSON.stringify({
          format: "markdown-v1",
          markdown: privateText,
        }),
      },
    ],
    task_sync_state: [{ id: "tasks", payload: privateText }],
    task_versions: [{ page_id: taskId, version: "old", payload: privateText }],
    site_tasks: [],
    site_task_receipts: [],
  };
  const calls = [],
    failures = {};
  const fetchImpl = async (url, init) => {
    assert.equal(url, queryUrl);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.Authorization, "Bearer " + token);
    assert.ok(init.signal instanceof AbortSignal);
    const query = JSON.parse(init.body);
    assert.deepEqual(Object.keys(query).sort(), ["params", "sql"]);
    assert.match(query.sql, /^SELECT /);
    const name =
      query.sql === "SELECT id,payload FROM workbench_snapshot WHERE id=?" &&
      query.params[0] === "personal"
        ? "personal"
        : query.sql ===
            "SELECT id,payload FROM workbench_snapshot WHERE id LIKE ?"
          ? query.params[0] === "site-tasks:%"
            ? "site_tasks"
            : query.params[0] === "site-task-op:%"
              ? "site_task_receipts"
              : null
          : query.sql.match(/^SELECT [a-z_,]+ FROM ([a-z_]+)$/)?.[1];
    assert.ok(Object.hasOwn(rows, name), "only fixed task SELECTs are allowed");
    if (!["personal", "site_tasks", "site_task_receipts"].includes(name))
      assert.deepEqual(query.params, []);
    calls.push({ name, query, signal: init.signal });
    if (failures[name]) return failures[name](init);
    return Response.json({
      success: true,
      result: [{ success: true, results: structuredClone(rows[name]) }],
    });
  };
  return {
    data,
    rows,
    calls,
    failures,
    fetchImpl,
    env: { CLOUDFLARE_API_TOKEN: token },
  };
}
const read = (f) =>
  readProductionTaskState({ env: f.env, fetchImpl: f.fetchImpl });
function sanitized(error) {
  assert.ok(error instanceof Error);
  assert.match(error.message, /^Production task check stopped:/);
  assert.equal(error.cause, undefined);
  for (const secret of [token, privateText, taskId, courseRelation]) {
    assert.equal(error.message.includes(secret), false);
    assert.equal(error.stack.includes(secret), false);
  }
  return true;
}

test("real task projection accepts historical rows without persisting, confirming pending intents or exposing content", async () => {
  const f = fixture(),
    before = structuredClone(f.rows),
    proof = await read(f);
  assert.deepEqual(f.rows, before);
  assert.deepEqual(proof.view, {
    tasks: 1,
    completed: 0,
    saved: 0,
    legacyPending: 2,
    mapped: 1,
    unmapped: 0,
  });
  assert.equal(f.calls.length, 9);
  assert.equal(proof.tables.account_task_content.count, 1);
  assert.equal(proof.tables.site_tasks.count, 0);
  assert.equal(proof.tables.site_task_receipts.count, 0);
  for (const table of Object.values(proof.tables))
    assert.match(table.sha256, /^[a-f0-9]{64}$/);
  for (const secret of [token, privateText, taskId, courseRelation])
    assert.equal(JSON.stringify(proof).includes(secret), false);
  assert.equal(assertProductionTaskStateUnchanged(proof, await read(f)), true);
});

test("fingerprints ignore row and object-key order while detecting every protected source change", async () => {
  const f = fixture();
  f.rows.task_versions.push({
    page_id: "c".repeat(32),
    version: "old",
    payload: privateText,
  });
  const before = await read(f);
  for (const [name, rows] of Object.entries(f.rows))
    f.rows[name] = rows
      .reverse()
      .map((row) => Object.fromEntries(Object.entries(row).reverse()));
  assert.equal(assertProductionTaskStateUnchanged(before, await read(f)), true);
  for (const name of [
    "personal",
    "task_cache",
    "task_operations",
    "task_checks",
    "account_task_content",
    "task_sync_state",
    "task_versions",
    "site_task_receipts",
  ]) {
    const original = structuredClone(f.rows[name]);
    if (name === "site_task_receipts")
      f.rows[name].push({
        id: "site-task-op:legacy:admin:" + opId,
        payload: privateText,
      });
    else f.rows[name][0].syntheticChange = privateText;
    const after = await read(f);
    assert.throws(
      () => assertProductionTaskStateUnchanged(before, after),
      sanitized,
    );
    f.rows[name] = original;
  }
});

test("existing durable site state takes priority and unresolvable old course relations remain explicit", async () => {
  const f = fixture(),
    task = {
      ...oldTask(),
      completed: true,
      version: "site:" + opId,
      savedAt: "2026-10-12T10:00:00.000Z",
      syncStatus: "saved",
      courseIds: ["d".repeat(32)],
    };
  f.rows.site_tasks.push({
    id: "site-tasks:legacy:admin",
    payload: JSON.stringify({
      version: 1,
      ownerId: "legacy:admin",
      tasks: [task],
      legacyPending: 2,
      updatedAt: task.savedAt,
    }),
  });
  const proof = await read(f);
  assert.deepEqual(proof.view, {
    tasks: 1,
    completed: 1,
    saved: 1,
    legacyPending: 2,
    mapped: 0,
    unmapped: 1,
  });
  const before = structuredClone(proof);
  f.rows.site_tasks[0].payload = f.rows.site_tasks[0].payload.replace(
    '"completed":true',
    '"completed":false',
  );
  const after = await read(f);
  assert.throws(
    () => assertProductionTaskStateUnchanged(before, after),
    sanitized,
  );
});

test("read-only adapter rejects nonallowlisted reads and every writer including the actual save service", async () => {
  const f = fixture(),
    before = structuredClone(f.rows),
    db = createProductionTaskReadOnlyDatabase(f.rows);
  for (const query of [
    "DELETE FROM workbench_snapshot",
    "SELECT * FROM users",
    "SELECT payload FROM task_cache; DELETE FROM task_cache",
  ])
    assert.throws(() => db.prepare(query), sanitized);
  const statement = db.prepare("SELECT payload FROM task_cache");
  for (const write of [
    () => statement.run(),
    () => db.batch([]),
    () => db.exec("DELETE FROM task_cache"),
    () => statement.bind(privateText),
  ])
    assert.throws(write, sanitized);
  const data = structuredClone(f.data);
  await overlaySiteTasks({ DB: db }, data, {
    ownerId: "legacy:admin",
    source: "legacy-admin",
  });
  await assert.rejects(
    saveSiteTask(
      { DB: db },
      data,
      {
        opId,
        kind: "update",
        pageId: taskId,
        baseVersion: data.tasks[0].version,
        patch: { completed: true },
      },
      { ownerId: "legacy:admin", source: "legacy-admin" },
    ),
    /网站任务暂时无法读取或保存/,
  );
  assert.deepEqual(f.rows, before);
});

for (const table of [
  "task_cache",
  "task_operations",
  "task_checks",
  "account_task_content",
  "task_sync_state",
  "task_versions",
])
  test(`only a precise optional missing-table error permits ${table} to be absent`, async () => {
    const f = fixture();
    f.failures[table] = async () =>
      Response.json(
        {
          success: false,
          errors: [{ message: "no such table: " + table + ": SQLITE_ERROR" }],
        },
        { status: 400 },
      );
    const proof = await read(f);
    assert.equal(proof.tables[table].present, false);
    assert.equal(proof.tables[table].count, 0);
    assert.equal(assertProductionTaskStateUnchanged(proof, proof), true);
    f.failures[table] = async () =>
      Response.json(
        {
          success: false,
          errors: [
            {
              message: "no such table: unrelated: SQLITE_ERROR " + privateText,
            },
          ],
        },
        { status: 400 },
      );
    await assert.rejects(read(f), sanitized);
  });

for (const status of [401, 403, 429, 500])
  test(`HTTP ${status} fails immediately without retries or private errors`, async () => {
    const f = fixture();
    f.failures.personal = async () =>
      Response.json(
        { success: false, errors: [{ message: privateText + token }] },
        { status },
      );
    await assert.rejects(read(f), sanitized);
    assert.equal(f.calls.length, 1);
  });

test("a missing-column or security failure cannot be mistaken for an optional absent table", async () => {
  for (const [status, message] of [
    [400, "no such column: payload: SQLITE_ERROR " + privateText],
    [403, "no such table: task_cache: SQLITE_ERROR"],
  ]) {
    const f = fixture();
    f.failures.task_cache = async () =>
      Response.json({ success: false, errors: [{ message }] }, { status });
    await assert.rejects(read(f), sanitized);
    assert.equal(f.calls.length, 2);
    assert.match(f.calls[1].query.sql, /,payload FROM task_cache$/);
  }
});

test("a precise missing optional table in the D1 result envelope is handled without retry", async () => {
  const f = fixture();
  f.failures.task_versions = async () =>
    Response.json({
      success: true,
      result: [
        {
          success: false,
          error: "D1_ERROR: no such table: task_versions: SQLITE_ERROR",
        },
      ],
    });
  const proof = await read(f);
  assert.equal(proof.tables.task_versions.present, false);
  assert.equal(
    f.calls.filter((call) => call.name === "task_versions").length,
    1,
  );
});

test("network and invalid JSON responses fail without retries or leaking their text", async () => {
  for (const fail of [
    async () => {
      throw new Error(token + privateText);
    },
    async () => new Response(privateText, { status: 200 }),
    async () =>
      Response.json({
        success: true,
        result: [{ success: false, error: privateText }],
      }),
    async () =>
      Response.json({
        success: true,
        result: [{ success: true, results: [privateText] }],
      }),
  ]) {
    const f = fixture();
    f.failures.personal = fail;
    await assert.rejects(read(f), sanitized);
    assert.equal(f.calls.length, 1);
  }
});

test("the complete D1 response has a fixed 15-second deadline even if a transport ignores cancellation", async () => {
  const originalTimeout = globalThis.setTimeout,
    originalClear = globalThis.clearTimeout;
  try {
    for (const phase of ["fetch", "body"]) {
      const f = fixture();
      let expire, duration;
      globalThis.setTimeout = (callback, ms) => {
        expire = callback;
        duration = ms;
        return 1;
      };
      globalThis.clearTimeout = () => {};
      f.failures.personal = async () =>
        phase === "fetch"
          ? new Promise(() => {})
          : { ok: true, status: 200, json: () => new Promise(() => {}) };
      const pending = read(f);
      assert.equal(duration, 15000);
      expire();
      await assert.rejects(pending, sanitized);
      assert.equal(f.calls.length, 1);
      assert.equal(f.calls[0].signal.aborted, true);
    }
  } finally {
    globalThis.setTimeout = originalTimeout;
    globalThis.clearTimeout = originalClear;
  }
});

test("malformed real source or site state fails compatibility without altering rows or printing payloads", async () => {
  for (const breakRows of [
    (f) => {
      f.rows.personal = [];
    },
    (f) => {
      f.rows.personal[0].payload = privateText;
    },
    (f) => {
      f.rows.personal[0].payload = JSON.stringify({
        tasks: [],
        courses: null,
        privateText,
      });
    },
    (f) => {
      f.rows.task_cache[0].payload = privateText;
    },
    (f) => {
      f.rows.task_cache[0].payload = JSON.stringify({
        pageId: taskId,
        title: privateText,
        completed: privateText,
      });
    },
    (f) => {
      f.rows.site_tasks.push({
        id: "site-tasks:legacy:admin",
        payload: JSON.stringify({
          version: 1,
          ownerId: "wrong",
          tasks: [oldTask()],
          legacyPending: 0,
        }),
      });
    },
  ]) {
    const f = fixture();
    breakRows(f);
    const before = structuredClone(f.rows);
    await assert.rejects(read(f), sanitized);
    assert.deepEqual(f.rows, before);
  }
});

test("missing, forged or unsanitized saved proofs are refused before comparisons", async () => {
  const proof = await read(fixture());
  for (const bad of [
    undefined,
    {},
    { ...proof, privateText },
    {
      ...proof,
      tables: { ...proof.tables, extra: { count: 0, sha256: privateText } },
    },
    {
      ...proof,
      tables: {
        ...proof.tables,
        task_checks: { ...proof.tables.task_checks, count: -1 },
      },
    },
    { ...proof, view: { ...proof.view, tasks: 0 } },
  ])
    assert.throws(
      () => assertProductionTaskStateUnchanged(bad, proof),
      sanitized,
    );
  let called = false;
  await assert.rejects(
    readProductionTaskState({
      env: {},
      fetchImpl: async () => {
        called = true;
      },
    }),
    sanitized,
  );
  assert.equal(called, false);
});
