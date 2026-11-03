// Audit regressions use in-memory SQLite, synthetic assets/passwords and a model
// stub only. No remote D1/Notion, real answers, credentials or study writes.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { answerLedger, reviewMayOverlay } from "../lib/review-ledger.mjs";
import { collectPreviewMaterials } from "../build/preview-materials.mjs";
import { snapshotSeed } from "../build/snapshot-seed.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-audit-backend-"));
const require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
await build({
  stdin: {
    contents:
      'export * from "./cloud/handler.ts"; export {bindSyntheticModelCompletion} from "./cloud/model-egress.ts";',
    resolveDir: app,
    sourcefile: "synthetic-grader-entry.ts",
    loader: "ts",
  },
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
const {
  cloudRequest,
  sessionToken,
  digest,
  loginDestination,
  bindSyntheticModelCompletion,
} = await import(pathToFileURL(path.join(temp, "handler.mjs")));
const sql = new DatabaseSync(":memory:");
sql.exec(fs.readFileSync(path.join(app, "cloud/schema.sql"), "utf8"));
sql.exec(
  fs.readFileSync(
    path.join(app, "cloud/migrations/0012-ai-daily-usage.sql"),
    "utf8",
  ),
);
let queries = [],
  failure = "",
  modelInputs = [],
  assetReads = [];
const db = {
  prepare(query) {
    queries.push(query);
    if (failure && query.includes(failure))
      throw new Error("SYNTHETIC_DATABASE_FAILURE_PRIVATE");
    const statement = sql.prepare(query);
    let values = [];
    const api = {
      bind(...v) {
        values = v;
        return api;
      },
      async first() {
        return statement.get(...values) || null;
      },
      async all() {
        return { success: true, results: statement.all(...values) };
      },
      async run() {
        return {
          success: true,
          meta: { changes: Number(statement.run(...values).changes) },
        };
      },
      rows: () => statement.all(...values),
    };
    return api;
  },
  // The daily usage ledger requires D1's all-or-nothing batch.
  async batch(statements) {
    sql.exec("BEGIN IMMEDIATE");
    try {
      const results = statements.map((s) => ({
        success: true,
        results: s.rows(),
      }));
      sql.exec("COMMIT");
      return results;
    } catch (error) {
      sql.exec("ROLLBACK");
      throw error;
    }
  },
};
const origin = "https://workbench.invalid",
  qid = "CALC-W03-RQ01",
  pid = "a".repeat(32),
  revision = "synthetic/Week03/revision.md";
const privateMarker = "SYNTHETIC_PRIVATE_REVISION_DIAGNOSIS",
  answerMarker = "SYNTHETIC_PRIVATE_ANSWER";
const snapshot = {
  importedAt: "2099-01-01T00:00:00Z",
  courses: [
    {
      id: "CALC",
      name: "Synthetic maths",
      dir: "synthetic",
      mastery: {},
      files: [
        { path: revision, name: "revision.md", week: "Week03", size: 100 },
        {
          path: "synthetic/Week03/week03-lecture-new.md",
          name: "week03-lecture-new.md",
          week: "Week03",
          size: 100,
        },
      ],
      due: 1,
      questions: 1,
    },
  ],
  questions: [
    {
      id: qid,
      course: "CALC",
      week: "Week03",
      question: "Explain concept.",
      originalQuestion: "Explain concept.",
      hasReliableOriginal: true,
      mastery: "未作答",
      streak: 0,
      last: "",
      next: "2026-10-10",
      active: true,
    },
  ],
  tasks: [
    {
      id: "T-TEST",
      title: "Synthetic task",
      notion: "https://notion.invalid/" + pid,
      pageId: pid,
      completed: false,
      due: "2026-10-12",
      optional: false,
    },
  ],
  feedback: [],
  sessions: [],
  sync: {
    notionReadAt: null,
    notionTotal: 1,
    notionComplete: true,
    differences: 0,
    liveConfigured: false,
  },
  fileAssets: {
    [revision]: { url: "/__private/original.md", type: "text/plain" },
    "synthetic/Week03/week03-lecture-new.md": {
      url: "/__private/new.md",
      type: "text/plain",
    },
  },
  previewAssets: {
    [revision]: {
      url: "/__private/preview/knowledge.md",
      type: "text/plain",
      version: "reviewed",
    },
  },
};
const env = {
  DB: db,
  SESSION_SECRET: "synthetic-test-only",
  LOGIN_PASSWORD_HASH: await digest("synthetic-admin"),
  PREVIEW_PASSWORD_HASH: await digest("synthetic-preview"),
  GRADER_API_KEY: "synthetic-model-only",
  GRADER_BASE_URL: "https://model.invalid",
  ASSETS: {
    fetch: async (r) => {
      const u = new URL(r.url);
      assetReads.push(u.pathname);
      return new Response(
        u.pathname.includes("/preview/")
          ? "# Approved knowledge\nConcept explanation."
          : privateMarker,
      );
    },
  },
};
const cookies = Object.fromEntries(
  await Promise.all(
    ["admin", "preview"].map(async (role) => [
      role,
      "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, role)),
    ]),
  ),
);
const originalFetch = globalThis.fetch;
globalThis.fetch = async (u, options) => {
  assert.equal(new URL(u).host, "synthetic-model.invalid");
  modelInputs.push(options.body);
  return Response.json({
    model: "deepseek-flash",
    choices: [
      {
        finish_reason: "stop",
        message: {
          content: JSON.stringify({
            verdict: "正确",
            core_error: false,
            substantive: false,
            gaps: "",
            misconceptions: "",
            key_points: ["Synthetic concept"],
            knowledge_point: "Synthetic concept",
            basis: "Approved knowledge",
            uncertain: "",
            next_stem: "Explain another example.",
            next_questions: [],
          }),
        },
      },
    ],
  });
};
bindSyntheticModelCompletion(env, async (body, signal) =>
  globalThis.fetch("https://synthetic-model.invalid/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer synthetic-test-only",
    },
    body: JSON.stringify(body),
    signal,
  }),
);
const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const item = (course = "CALC", state = "answered", answer = answerMarker) => ({
  id: qid,
  course,
  week: "Week03",
  question: "Explain concept.",
  answer,
  state,
});
function insert(
  n,
  {
    items = [item()],
    status = "awaiting-review",
    time = "2026-10-10T01:00:00Z",
  } = {},
) {
  sql.prepare("INSERT INTO cloud_sessions VALUES(?,'admin',?,?,?,?)").run(
    id(n),
    time,
    time,
    status,
    JSON.stringify({
      label: "Synthetic round " + n,
      mode: "recall",
      items,
      index: items.length,
    }),
  );
  return id(n);
}
function review(
  n,
  {
    gradedAt = "2026-10-10T02:00:00Z",
    importedAt = null,
    items = [
      {
        id: qid,
        verdict: "正确",
        mastery: "掌握",
        streak: 1,
        last: "2026-10-10",
        next: "2026-10-17",
        nextStem: "New stem.",
        gaps: privateMarker,
        basis: privateMarker,
      },
    ],
  } = {},
) {
  sql
    .prepare(
      "INSERT INTO cloud_reviews(session_id,status,graded_at,imported_at,result) VALUES(?,'graded',?,?,?)",
    )
    .run(id(n), gradedAt, importedAt, JSON.stringify({ items }));
}
async function call(route, body, role = "admin", headers = {}) {
  const response = await cloudRequest(
    new Request(origin + route, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Origin: origin,
        ...(role ? { Cookie: cookies[role] } : {}),
        ...headers,
      },
      ...(body === undefined
        ? {}
        : {
            body:
              body instanceof URLSearchParams
                ? body.toString()
                : JSON.stringify(body),
          }),
    }),
    env,
  );
  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return {
    status: response.status,
    headers: response.headers,
    text,
    body: parsed,
  };
}
const login = (username, password, ip = "198.51.100.10", returnTo = "/") =>
  call(
    "/auth/login",
    new URLSearchParams({ username, password, returnTo }),
    null,
    {
      "Content-Type": "application/x-www-form-urlencoded",
      "CF-Connecting-IP": ip,
    },
  );
beforeEach(() => {
  failure = "";
  queries = [];
  modelInputs = [];
  assetReads = [];
  for (const table of [
    "cloud_sessions",
    "cloud_reviews",
    "login_attempts",
    "task_checks",
    "practice_archives",
    "task_cache",
    "task_versions",
    "task_operations",
    "task_sync_state",
    "cloud_sync",
    "recall_followups",
    "ai_daily_usage",
  ])
    sql.exec("DELETE FROM " + table);
  sql
    .prepare(
      "INSERT INTO workbench_snapshot VALUES('personal',?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
    )
    .run(JSON.stringify(snapshot));
  // Explicit empty synthetic legacy budget; production missing state remains closed.
  sql
    .prepare(
      "INSERT INTO workbench_snapshot VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
    )
    .run(
      "stage2-budget:platform-ai-budget",
      JSON.stringify({
        schemaVersion: "platform-ai-budget-v2",
        policyHash: "a".repeat(64),
        revision: 0,
        reservations: [],
      }),
    );
});
after(() => {
  globalThis.fetch = originalFetch;
  sql.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

test("actual answer ledger covers only recorded question IDs and retains unknown legacy events", () => {
  const text = `## 2026-10-10 10:00 网页作答（练习 ID ${id(1)}）\n### CALC-W03-RQ01\n原答\n## 2026-10-10 12:00 回忆复习\n### CALC-W03-RQ02\n原答`;
  const ledger = answerLedger(
    text +
      `\n## 2026-10-10 13:00 网页作答·引导补练（练习 ID：${id(2)}）\n### CALC-W03-RQ01（补练）\n诊断`,
  );
  assert.equal(ledger.events[qid], "2026-10-10T02:00:00.000Z");
  assert.ok(ledger.coverage[id(2)]);
  assert.deepEqual(ledger.coverage[id(1)].questionIds, [qid]);
  assert.equal(ledger.events["CALC-W03-RQ02"], "2026-10-10T04:00:00.000Z");
  const row = {
      session_id: id(1),
      graded_at: "2026-10-10T02:30:00Z",
      imported_at: null,
    },
    i = { id: qid, verdict: "正确", last: "2026-10-10" },
    q = { last: "" };
  assert.equal(
    reviewMayOverlay({ reviewCoverage: ledger.coverage }, row, i, q),
    false,
  );
  assert.equal(
    reviewMayOverlay({}, { ...row, imported_at: "2026-10-10T03:00:00Z" }, i, q),
    true,
    "remote imported flag is not snapshot coverage",
  );
  assert.equal(
    reviewMayOverlay(
      { formalEvents: { [qid]: "2026-10-10T04:00:00Z" } },
      row,
      i,
      q,
    ),
    false,
  );
  assert.equal(
    reviewMayOverlay(
      { formalEvents: { [qid]: "2026-10-10T02:30:00.000Z" } },
      row,
      i,
      q,
    ),
    false,
    "equivalent timestamp formatting does not reorder events",
  );
});

test("unimported grades survive a newer publication; covered/older events do not regress formal state", async () => {
  insert(1);
  review(1);
  let d = (await call("/api/local/data")).body;
  assert.equal(d.questions[0].question, "New stem.");
  const covered = {
    ...snapshot,
    questions: [
      {
        ...snapshot.questions[0],
        mastery: "模糊",
        last: "2026-10-10",
        next: "2026-10-13",
      },
    ],
    reviewCoverage: {
      [id(1)]: { questionIds: [qid], recordedAt: "2026-10-10T03:00:00Z" },
    },
  };
  sql
    .prepare("UPDATE workbench_snapshot SET payload=?")
    .run(JSON.stringify(covered));
  d = (await call("/api/local/data")).body;
  const later = {
    ...covered,
    reviewCoverage: {},
    formalEvents: { [qid]: "2026-10-10T04:00:00Z" },
  };
  sql
    .prepare("UPDATE workbench_snapshot SET payload=?")
    .run(JSON.stringify(later));
});

test("preview reads approved knowledge while retired grading cannot send or expose private content", async () => {
  const before = sql.prepare("SELECT COUNT(*) n FROM cloud_sessions").get().n;
  const data = await call("/api/local/data", undefined, "preview");
  assert.deepEqual(
    data.body.courses[0].files.map((f) => f.path),
    [revision],
  );
  assert.ok(!data.text.includes(privateMarker));
  const read = await call(
    "/api/local/file?path=" + encodeURIComponent(revision),
    undefined,
    "preview",
    { Range: "bytes=0-100" },
  );
  assert.equal(read.status, 200);
  assert.ok(
    read.text.includes("Approved knowledge") &&
      !read.text.includes(privateMarker),
  );
  assert.equal(
    (
      await call(
        "/api/local/file?path=synthetic%2FWeek03%2Fweek03-lecture-new.md",
        undefined,
        "preview",
      )
    ).status,
    403,
  );
  assert.equal(
    (await call("/__private/preview/knowledge.md", undefined, "preview"))
      .status,
    404,
  );
  const assetReadsBeforeGrade = [...assetReads];
  const result = await call(
    "/api/local/preview/grade",
    { mode: "recall", items: [item()], index: 1 },
    "preview",
  );
  assert.equal(result.status, 410, result.text);
  assert.equal(result.body.code, "LEGACY_FEATURE_RETIRED");
  assert.equal(modelInputs.length, 0);
  assert.deepEqual(assetReads, assetReadsBeforeGrade);
  assert.equal(
    sql.prepare("SELECT COUNT(*) n FROM cloud_sessions").get().n,
    before,
  );
  assert.ok(
    (
      await call("/api/local/file?path=" + encodeURIComponent(revision))
    ).text.includes(privateMarker),
  );
});

test("new filenames and changed source hashes cannot automatically acquire preview access", () => {
  const files = [
      { path: "synthetic/lecture-new.md" },
      { path: "synthetic/revision.md" },
    ],
    contents = {
      "/a": Buffer.from("new material"),
      "/b": Buffer.from("changed private revision"),
    },
    fileAssets = {
      "synthetic/lecture-new.md": { url: "/a" },
      "synthetic/revision.md": { url: "/b" },
    };
  const manifest = {
    version: 1,
    materials: [
      {
        path: "synthetic/revision.md",
        sourceSha256: crypto
          .createHash("sha256")
          .update("previous knowledge")
          .digest("hex"),
      },
    ],
  };
  assert.deepEqual(
    collectPreviewMaterials({
      app: temp,
      files,
      fileAssets,
      contents,
      manifest,
    }),
    {},
  );
});

test("preview login success preserves admin failures and shared IP budget; parallel requests cannot exceed five", async () => {
  for (let n = 0; n < 3; n++)
    assert.equal((await login("admin", "wrong")).status, 401);
  assert.equal((await login("preview", "synthetic-preview")).status, 303);
  const aid = await digest("account:198.51.100.10:admin:" + env.SESSION_SECRET),
    ipId = await digest("198.51.100.10" + env.SESSION_SECRET);
  assert.equal(
    sql.prepare("SELECT attempts FROM login_attempts WHERE id=?").get(aid)
      .attempts,
    3,
  );
  assert.equal(
    sql.prepare("SELECT attempts FROM login_attempts WHERE id=?").get(ipId)
      .attempts,
    3,
  );
  for (let n = 0; n < 2; n++)
    assert.equal((await login("admin", "wrong")).status, 401);
  assert.equal((await login("admin", "synthetic-admin")).status, 429);
  const burst = await Promise.all(
    Array.from({ length: 15 }, () => login("admin", "wrong", "198.51.100.11")),
  );
  assert.equal(burst.filter((r) => r.status === 401).length, 5);
  assert.equal(burst.filter((r) => r.status === 429).length, 10);
});

test("partial archive schema degrades ordinary reads, rejects retired writes and recovers after repair", async () => {
  insert(1);
  sql.exec(
    "DROP TABLE practice_archives;CREATE TABLE practice_archives(session_id TEXT PRIMARY KEY)",
  );
  try {
    const data = await call("/api/local/data");
    assert.equal(data.status, 200, data.text);
    assert.equal(data.body.sessions.length, 1);
    assert.ok(data.body.readWarnings.length);
    const history = await call("/api/local/history");
    assert.equal(history.status, 200);
    assert.equal(history.body.total, 1);
    assert.equal(history.body.archiveCapability.reason, "incompatible-schema");
    assert.deepEqual(
      (await call("/api/local/history/meta?trash=1")).body.courses,
      [],
    );
    const beforeWrite = sql
      .prepare("SELECT * FROM cloud_sessions WHERE id=?")
      .get(id(1));
    const archive = await call("/api/local/history/archive", {
      id: id(1),
      archived: true,
      opId: crypto.randomUUID(),
    });
    assert.equal(archive.status, 410);
    assert.equal(archive.body.code, "LEGACY_FEATURE_RETIRED");
    const save = await call("/api/local/sessions", { id: id(1) });
    assert.equal(save.status, 410);
    assert.equal(save.body.code, "LEGACY_FEATURE_RETIRED");
    assert.deepEqual(
      sql.prepare("SELECT * FROM cloud_sessions WHERE id=?").get(id(1)),
      beforeWrite,
    );
  } finally {
    sql.exec(
      "DROP TABLE practice_archives;CREATE TABLE practice_archives(session_id TEXT PRIMARY KEY,archived_at TEXT NOT NULL,restored_at TEXT,version TEXT NOT NULL,op_id TEXT NOT NULL)",
    );
  }
  assert.equal(
    (await call("/api/local/history/capabilities")).body.state,
    "ready",
  );
});

test("retired archive and restore requests cannot change a historical record or its evidence", async () => {
  insert(1);
  review(1);
  const original = sql.prepare("SELECT * FROM cloud_reviews").get();
  const full = (await call("/api/local/history/session?id=" + id(1))).body
    .session;
  const beforeSession = sql
    .prepare("SELECT * FROM cloud_sessions WHERE id=?")
    .get(id(1));
  const beforeArchives = sql.prepare("SELECT * FROM practice_archives").all();
  const a = await call("/api/local/history/archive", {
    id: id(1),
    updatedAt: full.updatedAt,
    archiveVersion: full.archiveVersion,
    opId: crypto.randomUUID(),
    archived: true,
  });
  assert.equal(a.status, 410, a.text);
  assert.equal(a.body.code, "LEGACY_FEATURE_RETIRED");
  const restore = await call("/api/local/history/archive", {
    id: id(1),
    updatedAt: full.updatedAt,
    archiveVersion: full.archiveVersion,
    opId: crypto.randomUUID(),
    archived: false,
  });
  assert.equal(restore.status, 410);
  assert.equal(restore.body.code, "LEGACY_FEATURE_RETIRED");
  const summary = (await call("/api/local/data")).body.sessions[0];
  assert.equal(summary.archiveVersion, full.archiveVersion);
  assert.ok(!JSON.stringify(summary).includes(answerMarker));
  const again = await call("/api/local/history/archive", {
    id: id(1),
    updatedAt: summary.updatedAt,
    archiveVersion: summary.archiveVersion,
    opId: crypto.randomUUID(),
    archived: true,
  });
  assert.equal(again.status, 410, again.text);
  assert.equal(again.body.code, "LEGACY_FEATURE_RETIRED");
  assert.deepEqual(
    sql.prepare("SELECT * FROM cloud_sessions WHERE id=?").get(id(1)),
    beforeSession,
  );
  assert.deepEqual(
    sql.prepare("SELECT * FROM practice_archives").all(),
    beforeArchives,
  );
  assert.deepEqual(sql.prepare("SELECT * FROM cloud_reviews").get(), original);
});

test("archive and course filters run before LIMIT; summaries omit answers and full reviews", async () => {
  for (let n = 0; n < 150; n++) {
    insert(n, {
      items: [item(n === 0 ? "ECON" : "CALC")],
      time: new Date(
        Date.parse("2026-10-01T00:00:00Z") + n * 1000,
      ).toISOString(),
    });
    if (n >= 30)
      sql
        .prepare("INSERT INTO practice_archives VALUES(?,?,?,?,?)")
        .run(id(n), "2026-10-10", null, "v" + n, "op" + n);
  }
  review(1);
  const d = await call("/api/local/data");
  assert.equal(d.body.sessions.length, 30);
  assert.equal(d.body.sessions[0].id, id(29));
  assert.ok(!d.text.includes(answerMarker));
  const recent = await call("/api/local/history/recent?course=ECON");
  assert.equal(recent.body.sessions.length, 1);
  assert.equal(recent.body.sessions[0].id, id(0));
  const meta = (await call("/api/local/history/meta?trash=1")).body;
  assert.equal(meta.courses[0].count, 120);
});

test("all skipped/pending rounds have no-answer semantics and cannot wake import routine", async () => {
  insert(1, {
    items: [item("CALC", "skipped", ""), item("CALC", "pending", "")],
  });
  review(1, { items: [{ id: qid, verdict: null, state: "skipped" }] });
  const d = (await call("/api/local/data")).body.sessions[0];
  assert.equal(d.historyStatus, "no-answer");
  assert.equal(d.answeredCount, 0);
  assert.equal(
    (await call("/api/local/history?status=no-answer")).body.records[0].status,
    "no-answer",
  );
  const full = (await call("/api/local/history/session?id=" + id(1))).body
    .session;
  assert.equal(full.historyStatus, "no-answer");
  assert.equal(full.review.items[0].verdict, null);
  assert.equal(
    (await call("/api/local/sessions/import", { id: id(1) })).status,
    410,
  );
});

test("page numbers clamp after removals for rounds, questions and per-question timeline", async () => {
  for (let n = 0; n < 25; n++)
    insert(n, {
      items: [{ ...item(), id: "CALC-W03-RQ" + String(n).padStart(2, "0") }],
    });
  const last = (await call("/api/local/history?pageNumber=99")).body;
  assert.equal(last.pageNumber, 3);
  assert.equal(last.records.length, 1);
  assert.equal(
    (await call("/api/local/history?kind=questions&pageNumber=99")).body
      .pageNumber,
    3,
  );
  const timeline = (
    await call(
      "/api/local/history/question?question=CALC-W03-RQ00&pageNumber=99",
    )
  ).body;
  assert.equal(timeline.pageNumber, 1);
  assert.equal(timeline.attempts.length, 1);
  sql
    .prepare("INSERT INTO practice_archives VALUES(?,?,?,?,?)")
    .run(last.records[0].id, "2026-10-10", null, "v", "op");
  const clipped = (await call("/api/local/history?pageNumber=3")).body;
  assert.equal(clipped.pageNumber, 2);
  assert.equal(clipped.records.length, 12);
  for (const value of ["0", "-1", "1.5", "100001", "bad"])
    assert.equal(
      (await call("/api/local/history?pageNumber=" + value)).status,
      400,
    );
});

test("database read failures return explicit unavailable state, never fake empty arrays or private errors", async () => {
  insert(1);
  review(1);
  for (const marker of ["SELECT r.*", "SELECT page_id FROM task_checks"]) {
    failure = marker;
    const r = await call("/api/local/data");
    assert.equal(r.status, 503, r.text);
    assert.ok(r.body.error.includes("暂时无法读取"));
    assert.ok(!r.text.includes("SYNTHETIC_DATABASE_FAILURE_PRIVATE"));
    assert.equal(r.body.sessions, undefined);
  }
  failure = "";
  assert.equal((await call("/api/local/data")).body.sessions.length, 1);
});

test("lightweight task data does not query practice/reviews and remains role sanitized", async () => {
  queries = [];
  const r = await call("/api/local/tasks/data");
  assert.equal(r.status, 200);
  assert.equal(r.body.tasks.length, 1);
  assert.ok(
    !queries.some(
      (q) => q.includes("cloud_sessions") || q.includes("cloud_reviews"),
    ),
  );
  const p = await call("/api/local/tasks/data", undefined, "preview");
  assert.equal(p.status, 200);
  assert.equal(p.body.taskSync, undefined);
  assert.equal(p.body.sync.liveConfigured, false);
  assert.ok(
    !p.text.includes("fileAssets") && !p.text.includes("previewAssets"),
  );
});

test("snapshot chunk failures retain the old complete row and Unicode publishes atomically", () => {
  const isolated = new DatabaseSync(":memory:");
  isolated.exec(
    "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL);INSERT INTO workbench_snapshot VALUES('personal','{\"old\":true}')",
  );
  const payload = JSON.stringify({
    knowledge: "a".repeat(11990) + "😀汉字".repeat(9000),
    reviewCoverage: {
      [id(1)]: { questionIds: [qid], recordedAt: "2026-10-10" },
    },
  });
  const statements = snapshotSeed(payload).trim().split(";\n").filter(Boolean);
  let changed = false;
  for (const statement of statements) {
    isolated.exec(statement);
    const live = isolated
      .prepare("SELECT payload FROM workbench_snapshot WHERE id='personal'")
      .get().payload;
    if (
      statement.startsWith("INSERT INTO workbench_snapshot(id,payload) SELECT")
    )
      changed = true;
    assert.equal(live, changed ? payload : '{"old":true}');
  }
  assert.equal(
    isolated.prepare("SELECT count(*) n FROM workbench_snapshot").get().n,
    1,
  );
  isolated.close();
});

test("login preserves safe direct links, strips unknown fields and refuses external redirects", async () => {
  const link =
    "/history?hcourse=CALC&hpage=2&hsid=" +
    id(1) +
    "&answer=PRIVATE&token=PRIVATE";
  const redirect = await call(link, undefined, null),
    loginUrl = new URL(redirect.headers.get("Location"), origin);
  assert.equal(redirect.status, 303);
  assert.equal(loginUrl.pathname, "/auth/login");
  assert.ok(!loginUrl.search.includes("PRIVATE"));
  const destination = loginUrl.searchParams.get("returnTo");
  const page = await call(
    "/auth/login?returnTo=" + encodeURIComponent(destination),
    undefined,
    null,
  );
  assert.ok(page.text.includes('name="returnTo"'));
  const logged = await login(
    "admin",
    "synthetic-admin",
    "198.51.100.22",
    destination,
  );
  assert.equal(logged.status, 303);
  assert.equal(logged.headers.get("Location"), destination);
  for (const bad of [
    "https://evil.invalid",
    "//evil.invalid",
    "/\\evil.invalid",
    "/auth/login?returnTo=evil",
    "/api/local/data",
    "/history\nLocation: evil",
  ])
    assert.equal(loginDestination(bad, origin), "/");
});
