import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { historyApi } from "../lib/history.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-history-tests-"));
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
const { cloudRequest, sessionToken } = await import(
  pathToFileURL(path.join(temp, "handler.mjs"))
);
const sql = new DatabaseSync(":memory:");
sql.exec(fs.readFileSync(path.join(app, "cloud/schema.sql"), "utf8"));
sql.exec(
  "CREATE TABLE sessions (id TEXT PRIMARY KEY,created_at TEXT,updated_at TEXT,status TEXT,payload TEXT)",
);
const db = {
  all: async (q, v) => sql.prepare(q).all(...v),
  first: async (q, v) => sql.prepare(q).get(...v) || null,
};
const d1 = {
  prepare(q) {
    const s = sql.prepare(q);
    let v = [];
    const api = {
      bind(...values) {
        v = values;
        return api;
      },
      async all() {
        return { success: true, results: s.all(...v) };
      },
      async first() {
        return s.get(...v) || null;
      },
      async run() {
        return { meta: { changes: Number(s.run(...v).changes) } };
      },
    };
    return api;
  },
};
const origin = "https://workbench.invalid";
const url = (suffix = "", query = "") =>
  new URL("/api/local/history" + suffix + (query ? "?" + query : ""), origin);
const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const item = (
  course = "CALC",
  week = "Week03",
  qid = course + "-W03-RQ01",
) => ({
  id: qid,
  course,
  week,
  question: "解释瞬时变化率与条件。",
  answer: "ORIGINAL-ANSWER-PRIVATE",
  state: "answered",
});
function insert(
  n,
  items = [item()],
  {
    time = "2026-10-09T12:00:00.000Z",
    mode = "recall",
    status = "awaiting-review",
    owner = "admin",
  } = {},
) {
  const payload = JSON.stringify({
    label: "保留原标签",
    mode,
    items,
    index: items.length,
  });
  sql
    .prepare("INSERT INTO cloud_sessions VALUES(?,?,?,?,?,?)")
    .run(id(n), owner, time, time, status, payload);
  if (owner === "admin")
    sql
      .prepare("INSERT INTO sessions VALUES(?,?,?,?,?)")
      .run(id(n), time, time, status, payload);
  return payload;
}
beforeEach(() => {
  sql.exec(
    "DELETE FROM cloud_sessions;DELETE FROM cloud_reviews;DELETE FROM sessions;",
  );
  for (let n = 0; n < 137; n++)
    insert(n, [item(n % 3 === 0 ? "ECON" : "CALC")], {
      mode: n % 5 === 0 ? undefined : n % 4 === 0 ? "drill" : "recall",
      status: n === 1 ? "draft" : "awaiting-review",
    });
});
after(() => {
  sql.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

test("137 rounds paginate completely with identical timestamps; summaries omit answers and cursors cannot inject SQL", async () => {
  for (const cloud of [true, false]) {
    const seen = [];
    let cursor = "";
    do {
      const result = await historyApi(
        db,
        url("", new URLSearchParams({ cursor }).toString()),
        cloud,
      );
      assert.equal(result.total, 137);
      assert.ok(result.records.length <= 12);
      assert.ok(!JSON.stringify(result).includes("ORIGINAL-ANSWER-PRIVATE"));
      seen.push(...result.records.map((r) => r.id));
      cursor = result.nextCursor || "";
    } while (cursor);
    assert.equal(seen.length, 137);
    assert.equal(new Set(seen).size, 137);
    assert.equal(seen[0], id(136));
    assert.equal(seen.at(-1), id(0));
  }
  const result = await historyApi(
    db,
    url(
      "",
      new URLSearchParams({
        cursor: btoa(JSON.stringify({ at: "' OR 1=1 --", id: "'" })),
      }).toString(),
    ),
    true,
  );
  assert.ok(result.records.length <= 12);
  assert.equal(
    sql.prepare("SELECT COUNT(*) n FROM cloud_sessions").get().n,
    137,
  );
});
test("cross-course filters and search must match the same item; drill subitems count one parent", async () => {
  insert(200, [
    item("CALC", "Week03"),
    item("ECON", "Week04", "ECON-W04-RQ02"),
  ]);
  const a = await historyApi(db, url("", "course=CALC&week=Week04"), true);
  assert.equal(a.total, 0);
  const b = await historyApi(db, url("", "course=CALC&q=ECON-W04-RQ02"), true);
  assert.equal(b.total, 0);
  const c = await historyApi(db, url("", "course=ECON&week=Week04"), true);
  assert.equal(c.total, 1);
  assert.equal(c.records[0].questionCount, 1);
  assert.equal(c.records[0].itemCount, 1);
  assert.equal(c.records[0].totalItemCount, 2);
  assert.equal(c.records[0].totalQuestionCount, 2);
  assert.deepEqual(c.records[0].courses, ["CALC", "ECON"]);
  assert.equal(c.records[0].totalQuestionCount, 2);
  assert.deepEqual(c.records[0].courses, ["CALC", "ECON"]);
  insert(
    201,
    [
      { ...item(), subIndex: 1, subTotal: 2 },
      { ...item(), subIndex: 2, subTotal: 2 },
    ],
    { mode: "drill" },
  );
  const drill = (
    await historyApi(db, url("", "mode=drill"), true)
  ).records.find((r) => r.id === id(201));
  assert.equal(drill.questionCount, 1);
  assert.equal(drill.itemCount, 2);
  const facetQueries = [];
  const facetDb = {
    all: (sql, values) => db.all(sql, values),
    first: (sql, values) => {
      facetQueries.push(sql);
      return db.first(sql, values);
    },
  };
  const meta = await historyApi(facetDb, url("/meta"), true);
  assert.equal(
    facetQueries.filter((sql) => sql.includes("matched AS MATERIALIZED"))
      .length,
    1,
  );
  assert.ok(meta.courses.find((c) => c.course === "CALC").count > 1);
  assert.equal(
    meta.weeks.filter((w) => w.course === "ECON" && w.week === "Week04").length,
    1,
  );
});
test("knowledge point search uses the matching parent; literal wildcard and quotes do not match everything", async () => {
  insert(200, [item(), item("ECON", "Week04", "ECON-W04-RQ02")]);
  const review = {
    items: [
      {
        id: "ECON-W04-RQ02",
        knowledgePoint: "独有经济学知识点",
        answer: "PRIVATE-REVIEW-ANSWER",
        verdict: "正确",
      },
    ],
  };
  sql
    .prepare(
      "INSERT INTO cloud_reviews(session_id,status,result) VALUES(?,'graded',?)",
    )
    .run(id(200), JSON.stringify(review));
  assert.equal(
    (
      await historyApi(
        db,
        url("", "course=CALC&q=" + encodeURIComponent("独有经济学知识点")),
        true,
      )
    ).total,
    0,
  );
  assert.equal(
    (
      await historyApi(
        db,
        url("", "course=ECON&q=" + encodeURIComponent("独有经济学知识点")),
        true,
      )
    ).total,
    1,
  );
  for (const q of ["%", "' OR 1=1 --", "_"])
    assert.equal(
      (await historyApi(db, url("", "q=" + encodeURIComponent(q)), true)).total,
      0,
    );
});
test("Beijing date boundaries, rejected invalid dates and state filters reflect actual saved time/review", async () => {
  insert(200, [item()], { time: "2026-10-09T15:30:00.000Z" });
  insert(201, [item()], { time: "2026-10-09T16:30:00.000Z" });
  assert.equal(
    (await historyApi(db, url("", "from=2026-10-10&to=2026-10-10"), true))
      .total,
    1,
  );
  for (const q of [
    "from=2026-10-11&to=2026-10-10",
    "from=2026-02-30",
    "to=2026-99-01",
    "mode=admin",
    "status=secret",
    "cursor=bad",
  ])
    await assert.rejects(() => historyApi(db, url("", q), true));
  sql
    .prepare(
      "INSERT INTO cloud_reviews(session_id,status,result,imported_at) VALUES(?,'graded','{}','2026-10-09T20:00:00Z')",
    )
    .run(id(200));
  assert.equal(
    (await historyApi(db, url("", "status=imported"), true)).total,
    1,
  );
  assert.equal((await historyApi(db, url("", "status=draft"), true)).total, 1);
});
test("legacy metadata stays unknown, malformed records are reported and detail retains raw original data", async () => {
  const original = insert(
    200,
    [
      {
        id: "OLD-RQ",
        question: "旧版题干",
        answer: "原始回答\n保持换行",
        state: "answered",
      },
    ],
    { mode: "legacy" },
  );
  sql
    .prepare(
      "INSERT INTO cloud_sessions VALUES(?,'admin','x','x','draft','{broken')",
    )
    .run(id(201));
  sql
    .prepare("INSERT INTO cloud_sessions VALUES(?,'admin','x','x','draft',?)")
    .run(id(202), JSON.stringify({ items: ["bad scalar"] }));
  const meta = await historyApi(db, url("/meta"), true);
  assert.equal(meta.unreadable, 2);
  assert.equal(meta.courses.find((c) => c.course === "未标注").count, 1);
  const result = await historyApi(
    db,
    url("", "course=" + encodeURIComponent("未标注")),
    true,
  );
  assert.equal(result.total, 1);
  assert.equal(result.records[0].mode, "legacy");
  const full = await historyApi(db, url("/session", "id=" + id(200)), true);
  assert.equal(full.session.items[0].answer, "原始回答\n保持换行");
  assert.equal(full.session.items[0].course, "未标注");
  assert.equal(
    sql.prepare("SELECT payload FROM cloud_sessions WHERE id=?").get(id(200))
      .payload,
    original,
  );
  await assert.rejects(() =>
    historyApi(db, url("/session", "id=" + id(201)), true),
  );
});
test("question aggregation/timeline deduplicate parent IDs, page all attempts and exclude sibling answers", async () => {
  insert(
    200,
    [
      { ...item(), subIndex: 1, subTotal: 2 },
      { ...item(), subIndex: 2, subTotal: 2 },
      item("ECON", "Week04", "ECON-W04-RQ02"),
    ],
    { mode: "drill" },
  );
  const grouped = await historyApi(db, url("", "kind=questions"), true);
  const calc = grouped.questions.find((q) => q.id === "CALC-W03-RQ01");
  assert.equal(calc.attempts, 92);
  const queries = [];
  const countedDb = {
    all: async (sql, values) => {
      queries.push(sql);
      return db.all(sql, values);
    },
    first: async (sql, values) => {
      queries.push(sql);
      return db.first(sql, values);
    },
  };
  const first = await historyApi(
    countedDb,
    url("/question", "question=CALC-W03-RQ01"),
    true,
  );
  assert.equal(
    queries.filter((sql) => /WHERE s\.id IN \(/.test(sql)).length,
    1,
  );
  assert.equal(queries.filter((sql) => /WHERE s\.id=\?/.test(sql)).length, 0);
  assert.equal(first.total, 92);
  assert.equal(first.attempts[0].items.length, 2);
  assert.ok(
    first.attempts.every((s) => s.items.every((i) => i.course === "CALC")),
  );
  let cursor = first.nextCursor,
    seen = first.attempts.map((s) => s.id);
  while (cursor) {
    const r = await historyApi(
      db,
      url(
        "/question",
        new URLSearchParams({ question: "CALC-W03-RQ01", cursor }).toString(),
      ),
      true,
    );
    seen.push(...r.attempts.map((s) => s.id));
    cursor = r.nextCursor;
  }
  assert.equal(new Set(seen).size, 92);
});
test("question cursors support legacy Unicode IDs and retain verified personal-owner history", async () => {
  for (let n = 0; n < 15; n++)
    insert(
      200 + n,
      [item("CALC", "Week03", "历史题号-" + String(n).padStart(2, "0"))],
      { owner: n === 0 ? "personal" : "admin" },
    );
  const seen = [];
  let cursor = "";
  do {
    const r = await historyApi(
      db,
      url("", new URLSearchParams({ kind: "questions", cursor }).toString()),
      true,
    );
    assert.equal(r.total, 17);
    seen.push(...r.questions.map((q) => q.id));
    cursor = r.nextCursor || "";
  } while (cursor);
  assert.equal(new Set(seen).size, 17);
  assert.ok(seen.includes("历史题号-00"));
  const lastPage = await historyApi(
    db,
    url("", "kind=questions&pageNumber=99"),
    true,
  );
  assert.equal(lastPage.total, 17);
  assert.equal(lastPage.pageNumber, 2);
  assert.equal(lastPage.questions.length, 5);
  assert.ok(lastPage.questions.every((q) => !("total" in q)));
  assert.equal(
    (await historyApi(db, url("/session", "id=" + id(200)), true)).session.id,
    id(200),
  );
});
test("new history routes deny preview and unsigned/forged sessions before any database read", async () => {
  const secret = "synthetic-secret",
    env = {
      SESSION_SECRET: secret,
      LOGIN_PASSWORD_HASH: "synthetic-hash",
      DB: {
        prepare() {
          throw new Error("DB must not be read");
        },
      },
    };
  for (const route of [
    "/api/local/history",
    "/api/local/history/meta",
    "/api/local/history/session?id=" + id(1),
    "/api/local/history/question?question=CALC-W03-RQ01",
  ]) {
    for (const [role, status] of [
      ["preview", 403],
      ["unknown", 401],
    ]) {
      const cookie = "__Host-workbench=" + (await sessionToken(secret, role));
      const r = await cloudRequest(
        new Request(origin + route, { headers: { Cookie: cookie } }),
        env,
      );
      assert.equal(r.status, status, route);
    }
    const r = await cloudRequest(new Request(origin + route), env);
    assert.equal(r.status, 401);
  }
});
test("admin HTTP API reads full history; foreign owners are absent from search, metadata, detail and timeline", async () => {
  insert(200, [item("FOREIGN", "Week99", "FOREIGN-W99-RQ01")], {
    owner: "preview",
  });
  const env = {
      DB: d1,
      SESSION_SECRET: "synthetic-secret",
      LOGIN_PASSWORD_HASH: "synthetic-hash",
    },
    Cookie =
      "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "admin"));
  const call = async (u) => {
    const r = await cloudRequest(new Request(u, { headers: { Cookie } }), env);
    return { status: r.status, body: await r.json() };
  };
  const r = await call(url());
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 137);
  assert.equal((await call(url("", "q=FOREIGN"))).body.total, 0);
  assert.ok(
    !(await call(url("/meta"))).body.courses.some(
      (c) => c.course === "FOREIGN",
    ),
  );
  assert.equal((await call(url("/session", "id=" + id(200)))).status, 404);
  assert.equal(
    (await call(url("/question", "question=FOREIGN-W99-RQ01"))).body.total,
    0,
  );
});
