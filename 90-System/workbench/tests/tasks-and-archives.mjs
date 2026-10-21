// Disposable SQLite only. Retired routes cannot mutate historical data or
// call external services; live website tasks and practice archives stay intact.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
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
  entryPoints: [path.join(app, "cloud/archives.ts")],
  outfile: path.join(temp, "archives.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { archiveCapability } = await import(
  pathToFileURL(path.join(temp, "archives.mjs"))
);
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
const originalFetch = globalThis.fetch;
let requests = [];
globalThis.fetch = async (...args) => {
  requests.push(args);
  throw new Error("Unexpected external request");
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
const view = async () => (await call("/api/local/data")).body;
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
  requests = [];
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

test("retired Notion and manual sync routes preserve historical rows without external calls", async () => {
  sql
    .prepare(
      "INSERT INTO task_checks(page_id,title,notion,checked_at) VALUES(?,?,?,?)",
    )
    .run(
      pid,
      "old pending",
      "https://app.notion.com/" + pid,
      "2026-10-10T00:00:00Z",
    );
  sql.exec(`
    INSERT INTO task_cache VALUES('historical','v1','2026-10-10','hash','{}');
    INSERT INTO task_versions VALUES('historical','v1','{}');
    INSERT INTO task_sync_state VALUES('sync','{"cursor":"retained"}');
    INSERT INTO task_operations(op_id,entity_id,kind,base,patch,request_hash,status,created_at,updated_at)
      VALUES('historical-op','historical','update','{}','{}','hash','uncertain','2026-10-10','2026-10-10');
    INSERT INTO cloud_sync VALUES('routine','2026-10-10',NULL,NULL);
  `);
  const retainedTables = [
    "task_checks",
    "task_cache",
    "task_versions",
    "task_sync_state",
    "task_operations",
    "cloud_sync",
  ];
  const rows = () =>
    retainedTables.map((table) => sql.prepare("SELECT * FROM " + table).all());
  const before = rows();
  const routes = [
    "/api/local/tasks/pull",
    "/api/local/tasks/body",
    "/api/local/tasks/operations",
    "/api/local/tasks/retry",
    "/api/local/tasks/sync",
    "/api/local/tasks/check",
    "/api/local/notion-refresh",
    "/api/local/sync",
    "/api/local/sessions/import",
  ];
  for (const route of routes) {
    assert.equal((await call(route, {})).status, 410, route);
    assert.equal((await call(route, {}, "preview")).status, 403, route);
  }
  assert.equal((await call("/api/local/tasks/body?id=" + pid)).status, 410);
  assert.deepEqual(rows(), before);
  assert.equal(requests.length, 0);
});
test("website status remains independent of retired Notion configuration and queue", async () => {
  const status = await call("/api/local/tasks/status");
  assert.equal(status.status, 200);
  assert.equal(status.body.authority, "website");
  assert.equal(status.body.pending, 0);
  assert.equal(
    (await call("/api/local/tasks/status", undefined, "preview")).status,
    403,
  );
  assert.equal(
    (await call("/api/local/data", undefined, "preview")).body.taskSync,
    undefined,
  );
  assert.equal(requests.length, 0);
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
test("archive capability v1 checks the actual schema and is independent of task/Notion connection", async () => {
  const c = await call("/api/local/history/capabilities", undefined, "admin");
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
