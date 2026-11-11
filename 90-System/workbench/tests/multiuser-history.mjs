// Synthetic accounts and in-memory SQLite only. Never reads remote D1,
// credentials, course documents, models, Notion or production configuration.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { historyApi } from "../lib/history.mjs";
import { readLocation, locationHref } from "../lib/workbench-state.mjs";
import { resetAccessSchema } from "./stage2-access-reset-fixture.mjs";
import {
  disposableAccountPreviewSchemaSql,
  disposableAccountEmailSchemaSql,
} from "./fixtures/test-schema.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-multiuser-history-"));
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
const { cloudRequest, sessionToken, digest, loginDestination } = await import(
  pathToFileURL(path.join(temp, "handler.mjs"))
);
const schema = disposableAccountPreviewSchemaSql();
const origin = "https://workbench.invalid",
  password = "Synthetic history account password!";
const registrationPassword = "Synthetic-history-beta-gate-only!";
const question = "CALC-W03-RQ01",
  at = "2026-10-10T17:00:00.000Z";
const answerA = "SYNTHETIC_A_PRIVATE_ANSWER",
  answerB = "SYNTHETIC_B_PRIVATE_ANSWER",
  answerLegacy = "SYNTHETIC_LEGACY_PRIVATE_ANSWER";
const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
let sql, env, A, B, ipCounter, externalCalls, assetReads, queries, messages;

function d1(database) {
  return {
    prepare(query) {
      queries.push(query);
      const statement = database.prepare(query);
      let values = [];
      const api = {
        bind(...v) {
          values = v;
          return api;
        },
        async first(column) {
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
      database.exec("BEGIN");
      try {
        const result = statements.map((s) => s._run());
        database.exec("COMMIT");
        return result;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
const sqliteReader = () => ({
  all: async (query, values) => sql.prepare(query).all(...values),
  first: async (query, values) => sql.prepare(query).get(...values) || null,
});
const url = (suffix = "", params = {}) =>
  new URL(
    "/api/local/history" + suffix + "?" + new URLSearchParams(params),
    origin,
  );
async function call(
  route,
  { cookie, method = "GET", body, headers = {}, testEnv = env } = {},
) {
  const init = {
    method,
    headers: {
      Origin: origin,
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
  };
  if (body !== undefined)
    init.body =
      typeof body === "string" || body instanceof ReadableStream
        ? body
        : JSON.stringify(body);
  if (body instanceof ReadableStream) init.duplex = "half";
  const response = await cloudRequest(
    new Request(new URL(route, origin), init),
    testEnv,
  );
  assert.ok(
    response instanceof Response,
    method + " " + route + " must be handled",
  );
  const text = await response.text();
  let parsed = null;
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
function cookieFor(response, name) {
  return (
    (
      response.headers.getSetCookie?.() || [
        response.headers.get("Set-Cookie") || "",
      ]
    )
      .flatMap((s) => s.split(/,(?=\s*__Host-)/))
      .map((s) => s.trim().split(";")[0])
      .find((s) => s.startsWith(name + "=")) || ""
  );
}
function hidden(html, name) {
  const input = [...html.matchAll(/<input\b[^>]*>/g)].find((m) =>
    m[0].includes('name="' + name + '"'),
  );
  return (input?.[0].match(/value="([^"]*)"/)?.[1] || "")
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}
async function form(route) {
  const response = await call(route);
  assert.equal(response.status, 200, response.text);
  return {
    csrf: hidden(response.text, "csrfToken"),
    cookie: cookieFor(response, "__Host-workbench-csrf"),
    returnTo: hidden(response.text, "returnTo"),
  };
}
async function login(username, secret, returnTo = "/") {
  const f = await form("/auth/login?returnTo=" + encodeURIComponent(returnTo));
  const account = sql
    .prepare(
      "SELECT COALESCE(v.email,u.student_email) AS email FROM auth_users u LEFT JOIN verified_account_emails v ON v.user_id=u.id WHERE u.username=? COLLATE NOCASE",
    )
    .get(username);
  return call("/auth/login", {
    method: "POST",
    cookie: f.cookie,
    body: new URLSearchParams({
      username,
      loginEmail: account?.email ?? username,
      password: secret,
      csrfToken: f.csrf,
      returnTo: f.returnTo,
    }).toString(),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "CF-Connecting-IP": "198.51.100." + ++ipCounter,
    },
  });
}
async function register(username) {
  const email = username + "@nottingham.edu.cn";
  const initial = await form("/auth/register");
  const requestCode = await call("/auth/registration-verification", {
    method: "POST",
    cookie: initial.cookie,
    body: new URLSearchParams({
      csrfToken: initial.csrf,
      action: "issue",
      email,
    }).toString(),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "CF-Connecting-IP": "198.51.100." + ++ipCounter,
    },
  });
  assert.match(requestCode.text, /请求已提交/);
  const code = messages
    .findLast((message) => message.to === email)
    ?.text.match(/\b\d{6}\b/)?.[0];
  assert.ok(code);
  const verified = await call("/auth/registration-verification", {
    method: "POST",
    cookie: cookieFor(requestCode, "__Host-workbench-csrf"),
    body: new URLSearchParams({
      csrfToken: hidden(requestCode.text, "csrfToken"),
      action: "verify",
      email,
      code,
    }).toString(),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "CF-Connecting-IP": "198.51.100." + ++ipCounter,
    },
  });
  const f = {
    csrf: hidden(verified.text, "csrfToken"),
    cookie: cookieFor(verified, "__Host-workbench-csrf"),
    proof: hidden(verified.text, "ordinaryProof"),
  };
  assert.match(f.proof, /^[a-f0-9]{64}$/);
  const response = await call("/auth/register", {
    method: "POST",
    cookie: f.cookie,
    body: new URLSearchParams({
      username,
      password,
      confirmPassword: password,
      registrationPassword,
      studentEmail: email,
      ordinaryProof: f.proof,
      csrfToken: f.csrf,
    }).toString(),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "CF-Connecting-IP": "198.51.100." + ++ipCounter,
    },
  });
  assert.equal(response.status, 303, response.text);
  const cookie = cookieFor(response, "__Host-workbench"),
    me = await call("/auth/me", { cookie });
  assert.equal(me.status, 200);
  assert.equal(me.body.account.role, "user");
  return { cookie, ...me.body.account, csrf: me.body.csrfToken };
}
const item = (
  tenant,
  { course = "CALC", week = "Week03", qid = question, subIndex } = {},
) => ({
  id: qid,
  course,
  week,
  question: tenant + " concept derivative",
  originalQuestion: tenant + " original derivative",
  answer: tenant === "A" ? answerA : tenant === "B" ? answerB : answerLegacy,
  state: "answered",
  ...(subIndex ? { subIndex, subTotal: 2 } : {}),
});
function insert(
  owner,
  n,
  {
    tenant = owner === A.id ? "A" : owner === B.id ? "B" : "Legacy",
    items = [item(tenant)],
    time = at,
    mode = "recall",
    status = "awaiting-review",
    review = "graded",
    imported = false,
    archived = false,
  } = {},
) {
  const payload = JSON.stringify({
    label: tenant + " synthetic round " + n,
    mode,
    index: items.length,
    items,
  });
  sql
    .prepare(
      "INSERT INTO cloud_sessions(id,owner,created_at,updated_at,status,payload) VALUES(?,?,?,?,?,?)",
    )
    .run(id(n), owner, time, time, status, payload);
  if (review)
    sql
      .prepare(
        "INSERT INTO cloud_reviews(session_id,status,graded_at,imported_at,result) VALUES(?,?,?,?,?)",
      )
      .run(
        id(n),
        review,
        time,
        imported ? time : null,
        JSON.stringify({
          items: items.map((i) => ({
            ...i,
            knowledgePoint: "Knowledge " + tenant + " only",
            basis: i.answer + " basis",
            gaps: i.answer + " gap",
            verdict: "正确",
          })),
        }),
      );
  if (archived)
    sql
      .prepare(
        "INSERT INTO practice_archives(session_id,archived_at,restored_at,version,op_id) VALUES(?,?,NULL,?,?)",
      )
      .run(id(n), time, "synthetic-archive-" + n, "synthetic-op-" + n);
  return id(n);
}
function historyState() {
  return Object.fromEntries(
    [
      "cloud_sessions",
      "cloud_reviews",
      "practice_archives",
      "workbench_snapshot",
      "task_checks",
      "cloud_sync",
    ].map((table) => [table, sql.prepare("SELECT * FROM " + table).all()]),
  );
}
function noForeign(response, foreign = "B") {
  assert.ok(!response.text.includes(foreign + " concept derivative"));
  assert.ok(!response.text.includes("Knowledge " + foreign + " only"));
  assert.ok(
    !response.text.includes(
      foreign === "A" ? answerA : foreign === "B" ? answerB : answerLegacy,
    ),
  );
}
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
  externalCalls++;
  throw new Error("No external service is permitted in history tests");
};
beforeEach(async () => {
  sql?.close();
  sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(schema);
  const hasProfiles = sql
    .prepare(
      "SELECT 1 AS n FROM sqlite_master WHERE type='table' AND name='account_profiles'",
    )
    .get();
  const hasLifecycle = sql
    .prepare(
      "SELECT 1 AS n FROM sqlite_master WHERE type='table' AND name='account_lifecycle'",
    )
    .get();
  if (!hasProfiles) sql.exec(resetAccessSchema);
  else if (!hasLifecycle)
    sql.exec(
      resetAccessSchema.match(
        /CREATE TABLE account_lifecycle \([\s\S]*?\);/,
      )[0],
    );
  sql.exec(disposableAccountEmailSchemaSql());
  queries = [];
  externalCalls = 0;
  assetReads = 0;
  ipCounter = 0;
  messages = [];
  env = {
    DB: d1(sql),
    ACCOUNTS_ENABLED: "true",
    REGISTRATION_PASSWORD_HASH: await digest(registrationPassword),
    SESSION_SECRET: "synthetic-history-key",
    EMAIL_VERIFICATION_ENABLED: "true",
    EMAIL_CODE_SECRET: "unit-test-only-history-key-never-deployed-12345",
    EMAIL_FROM: "noreply@unncstudy.online",
    EMAIL: {
      async send(message) {
        messages.push(message);
      },
    },
    LOGIN_PASSWORD_HASH: await digest("synthetic-admin-password"),
    PREVIEW_PASSWORD_HASH: await digest("synthetic-preview-password"),
    ASSETS: {
      fetch() {
        assetReads++;
        throw new Error("History must not fetch assets");
      },
    },
    ROUTINE_FIRE: {
      idFromName() {
        externalCalls++;
        throw new Error("No routine calls");
      },
      get() {
        externalCalls++;
        throw new Error("No routine calls");
      },
    },
  };
  A = await register("history_a");
  B = await register("history_b");
  const snapshot = {
    today: "2026-10-11",
    courses: [],
    questions: [],
    tasks: [],
    sessions: [],
    feedback: [],
    sync: {
      notionReadAt: null,
      notionComplete: true,
      notionTotal: 0,
      localAlignedAt: null,
      recordingsCheckedAt: null,
      liveConfigured: false,
      differences: 0,
    },
    fileAssets: {},
    previewAssets: {},
  };
  sql
    .prepare("INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)")
    .run("personal", JSON.stringify(snapshot));
  insert("admin", 9000);
  insert("personal", 9001);
  insert("preview", 9002, { tenant: "Foreign preview" });
});
after(() => {
  globalThis.fetch = originalFetch;
  sql?.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

test("fresh accounts have empty owned history and data snapshots never absorb any history or legacy answer", async () => {
  const before = historyState();
  for (const account of [A, B]) {
    const history = await call(url(), { cookie: account.cookie });
    assert.equal(history.status, 200, history.text);
    assert.equal(history.body.total, 0);
    assert.deepEqual(history.body.records, []);
    assert.ok(!history.text.includes(answerLegacy));
    const meta = await call(url("/meta"), { cookie: account.cookie });
    assert.deepEqual(meta.body.courses, []);
    assert.deepEqual(meta.body.weeks, []);
  }
  insert(A.id, 1);
  insert(B.id, 2);
  const data = await call("/api/local/data", { cookie: A.cookie });
  assert.equal(data.status, 200);
  assert.deepEqual(data.body.sessions, []);
  assert.ok(
    !data.text.includes(answerA) &&
      !data.text.includes(answerB) &&
      !data.text.includes(answerLegacy),
  );
  assert.equal((await call(url(), { cookie: A.cookie })).body.total, 1);
  assert.equal(externalCalls, 0);
  assert.equal(assetReads, 0);
  assert.deepEqual(
    sql.prepare("SELECT * FROM workbench_snapshot").all(),
    before.workbench_snapshot,
  );
});

test("A and B with identical course/question IDs paginate only their own rounds and ignore ownership claims", async () => {
  const ownedA = [],
    ownedB = [];
  for (let n = 0; n < 25; n++) ownedA.push(insert(A.id, 100 + n));
  for (let n = 0; n < 19; n++) ownedB.push(insert(B.id, 200 + n));
  const before = historyState();
  for (const [account, owned, foreign] of [
    [A, ownedA, "B"],
    [B, ownedB, "A"],
  ]) {
    let cursor = "",
      seen = [];
    do {
      const r = await call(
        url("", {
          course: "CALC",
          cursor,
          userId: account === A ? B.id : A.id,
          owner: "personal",
          role: "admin",
        }),
        {
          cookie: account.cookie,
          headers: {
            "X-User-Id": account === A ? B.id : A.id,
            "X-Role": "admin",
          },
        },
      );
      assert.equal(r.status, 200, r.text);
      assert.equal(r.body.total, owned.length);
      assert.ok(r.body.records.length <= 12);
      assert.ok(
        !r.text.includes(answerA) &&
          !r.text.includes(answerB) &&
          !r.text.includes(answerLegacy),
      );
      noForeign(r, foreign);
      assert.match(r.headers.get("Cache-Control") || "", /no-store/);
      assert.equal(r.headers.get("Vary"), "Cookie");
      seen.push(...r.body.records.map((s) => s.id));
      cursor = r.body.nextCursor || "";
    } while (cursor);
    assert.deepEqual(new Set(seen), new Set(owned));
    assert.equal(seen.length, owned.length);
    const last = await call(url("", { pageNumber: "9999" }), {
      cookie: account.cookie,
    });
    assert.equal(last.body.pageNumber, last.body.pageCount);
    assert.ok(last.body.records.every((r) => owned.includes(r.id)));
  }
  const cursor = (await call(url(), { cookie: B.cookie })).body.nextCursor;
  const replay = await call(url("", { cursor }), { cookie: A.cookie });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.total, 25);
  assert.ok(replay.body.records.every((r) => ownedA.includes(r.id)));
  noForeign(replay);
  const injection = btoa(JSON.stringify({ at: "' OR 1=1 --", id: "'" }));
  const safe = await call(url("", { cursor: injection }), { cookie: A.cookie });
  assert.equal(safe.status, 200);
  assert.ok(safe.body.records.every((r) => ownedA.includes(r.id)));
  assert.deepEqual(historyState(), before);
  assert.equal(externalCalls, 0);
});

test("session detail returns own original answers/review, rejects B/admin IDs, and does not trust query/header owner", async () => {
  const a = insert(A.id, 1),
    b = insert(B.id, 2),
    before = historyState();
  const own = await call(
    url("/session", { id: a, owner: B.id, userId: B.id, role: "admin" }),
    { cookie: A.cookie, headers: { "X-User-Id": B.id, "X-Role": "admin" } },
  );
  assert.equal(own.status, 200, own.text);
  assert.equal(own.body.session.items[0].answer, answerA);
  assert.equal(own.body.session.review.items[0].basis, answerA + " basis");
  noForeign(own);
  for (const target of [b, id(9000), id(9001)]) {
    const foreign = await call(
      url("/session", { id: target, owner: B.id, role: "admin", trash: "1" }),
      { cookie: A.cookie },
    );
    assert.equal(foreign.status, 404, foreign.text);
    assert.equal(foreign.body.notFound, true);
    assert.ok(
      !foreign.text.includes(answerB) && !foreign.text.includes(answerLegacy),
    );
  }
  const bOwn = await call(url("/session", { id: b }), { cookie: B.cookie });
  assert.equal(bOwn.body.session.items[0].answer, answerB);
  noForeign(bOwn, "A");
  assert.deepEqual(historyState(), before);
});

test("question grouping and all timeline pages keep the trusted owner during recursive detail loading", async () => {
  const sibling = "ECON-W04-RQ02",
    siblingAnswer = "SYNTHETIC_A_SIBLING_ANSWER";
  for (let n = 0; n < 17; n++)
    insert(A.id, 100 + n, {
      items:
        n === 0
          ? [
              item("A", { subIndex: 1 }),
              item("A", { subIndex: 2 }),
              {
                ...item("A", { course: "ECON", week: "Week04", qid: sibling }),
                answer: siblingAnswer,
              },
            ]
          : [item("A")],
    });
  for (let n = 0; n < 14; n++) insert(B.id, 200 + n);
  const grouped = await call(url("", { kind: "questions" }), {
    cookie: A.cookie,
  });
  assert.equal(grouped.status, 200);
  assert.equal(grouped.body.total, 2);
  assert.equal(
    grouped.body.questions.find((q) => q.id === question).attempts,
    17,
  );
  noForeign(grouped);
  let cursor = "",
    seen = [];
  do {
    const r = await call(
      url("/question", { question, cursor, userId: B.id, owner: B.id }),
      { cookie: A.cookie },
    );
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.total, 17);
    noForeign(r);
    assert.ok(!r.text.includes(siblingAnswer));
    for (const attempt of r.body.attempts) {
      assert.ok(attempt.items.every((i) => i.id === question));
      assert.ok(attempt.review.items.every((i) => i.id === question));
      assert.ok(attempt.items.every((i) => i.answer === answerA));
      seen.push(attempt.id);
    }
    cursor = r.body.nextCursor || "";
  } while (cursor);
  assert.equal(seen.length, 17);
  assert.equal(new Set(seen).size, 17);
  const b = await call(url("/question", { question }), { cookie: B.cookie });
  assert.equal(b.body.total, 14);
  noForeign(b, "A");
  assert.equal(
    (
      await call(url("/question", { question: "ONLY-B-QUESTION" }), {
        cookie: A.cookie,
      })
    ).body.total,
    0,
  );
});

test("metadata facets ignore selected course but preserve other filters and count cross-course/subquestion rounds distinctly", async () => {
  insert(A.id, 1, {
    items: [
      item("A", { subIndex: 1 }),
      item("A", { subIndex: 2 }),
      item("A", { course: "ECON", week: "Week04", qid: "ECON-W04-RQ01" }),
    ],
  });
  insert(A.id, 2, {
    items: [item("A", { week: "Week04", qid: "CALC-W04-RQ02" })],
    mode: "drill",
    status: "draft",
    review: null,
  });
  insert(A.id, 3, {
    items: [
      item("A", { course: "ECON", week: "Week04", qid: "ECON-W04-RQ03" }),
    ],
    imported: true,
  });
  insert(B.id, 4, {
    items: [
      item("B", { course: "FOREIGN", week: "Week99", qid: "FOREIGN-W99-RQ01" }),
    ],
  });
  const meta = await call(
    url("/meta", {
      course: "CALC",
      mode: "recall",
      cursor: "bad",
      pageNumber: "not-a-page",
    }),
    { cookie: A.cookie },
  );
  assert.equal(meta.status, 200, meta.text);
  assert.deepEqual(meta.body.courses, [
    { course: "CALC", count: 1 },
    { course: "ECON", count: 2 },
  ]);
  assert.deepEqual(meta.body.weeks, [
    { course: "CALC", week: "Week03" },
    { course: "ECON", week: "Week04" },
  ]);
  assert.ok(!meta.text.includes("FOREIGN"));
  const narrowed = await call(
    url("/meta", {
      course: "CALC",
      mode: "recall",
      week: "Week04",
      status: "unimported",
      q: "ECON-W04-RQ01",
      from: "2026-10-11",
      to: "2026-10-11",
    }),
    { cookie: A.cookie },
  );
  assert.equal(narrowed.status, 200, narrowed.text);
  assert.deepEqual(narrowed.body.courses, [{ course: "ECON", count: 1 }]);
  assert.equal(
    (
      await call(url("", { course: "CALC", week: "Week04", mode: "recall" }), {
        cookie: A.cookie,
      })
    ).body.total,
    0,
    "course/week must match the same item",
  );
  const draft = await call(url("/meta", { status: "draft", mode: "drill" }), {
    cookie: A.cookie,
  });
  assert.deepEqual(draft.body.courses, [{ course: "CALC", count: 1 }]);
});

test("search in question stems and review knowledge cannot discover other users, siblings or SQL wildcard matches", async () => {
  insert(A.id, 1, {
    items: [
      item("A"),
      item("A", { course: "ECON", week: "Week04", qid: "ECON-W04-RQ01" }),
    ],
  });
  insert(B.id, 2);
  for (const [account, own, foreign] of [
    [A, "A", "B"],
    [B, "B", "A"],
  ]) {
    const match = await call(url("", { q: "Knowledge " + own + " only" }), {
      cookie: account.cookie,
    });
    assert.equal(match.body.total, 1);
    noForeign(match, foreign);
    for (const q of [
      "Knowledge " + foreign + " only",
      foreign + " concept derivative",
      "%",
      "' OR 1=1 --",
      "_",
    ]) {
      const r = await call(url("", { q }), { cookie: account.cookie });
      assert.equal(r.status, 200);
      assert.equal(r.body.total, 0, q);
      noForeign(r, foreign);
    }
  }
  const aMeta = await call(url("/meta", { q: "Knowledge B only" }), {
    cookie: A.cookie,
  });
  assert.deepEqual(aMeta.body.courses, []);
  assert.deepEqual(aMeta.body.weeks, []);
  const wrongCourse = await call(
    url("", { course: "CALC", q: "ECON-W04-RQ01" }),
    { cookie: A.cookie },
  );
  assert.equal(wrongCourse.body.total, 0);
});

test("trash, archived detail and archive capability are owner-isolated; archive/restore remain disabled before body reads", async () => {
  const a = insert(A.id, 1, { archived: true }),
    b = insert(B.id, 2, { archived: true });
  insert(A.id, 3);
  insert(B.id, 4);
  const before = historyState();
  for (const [account, archivedId, foreign] of [
    [A, a, "B"],
    [B, b, "A"],
  ]) {
    const normal = await call(url(), { cookie: account.cookie });
    assert.equal(normal.body.total, 1);
    assert.ok(!normal.body.records.some((s) => s.id === archivedId));
    const trash = await call(url("", { trash: "1" }), {
      cookie: account.cookie,
    });
    assert.equal(trash.body.total, 1);
    assert.deepEqual(
      trash.body.records.map((s) => s.id),
      [archivedId],
    );
    noForeign(trash, foreign);
    const meta = await call(url("/meta", { trash: "1" }), {
      cookie: account.cookie,
    });
    assert.deepEqual(meta.body.courses, [{ course: "CALC", count: 1 }]);
    const detail = await call(url("/session", { id: archivedId }), {
      cookie: account.cookie,
    });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.session.archivedAt, at);
    assert.ok(
      detail.body.session.archiveVersion.startsWith("synthetic-archive-"),
    );
    const capabilities = await call(url("/capabilities"), {
      cookie: account.cookie,
    });
    assert.equal(capabilities.status, 200);
    assert.equal(capabilities.body.state, "ready");
    assert.equal(capabilities.body.version, 1);
    assert.ok(!capabilities.text.includes(archivedId));
    let pulled = false;
    const stream = new ReadableStream(
      {
        pull(c) {
          pulled = true;
          c.enqueue(
            new TextEncoder().encode(
              JSON.stringify({
                id: archivedId,
                archived: false,
                owner: account.id,
                opId: crypto.randomUUID(),
              }),
            ),
          );
          c.close();
        },
      },
      { highWaterMark: 0 },
    );
    const denied = await call("/api/local/history/archive", {
      cookie: account.cookie,
      method: "POST",
      body: stream,
      headers: {
        "Content-Type": "application/json",
        "X-Workbench-CSRF": account.csrf,
      },
    });
    assert.equal(denied.status, 403);
    assert.equal(pulled, false);
  }
  assert.equal(
    (await call(url("/session", { id: b, trash: "1" }), { cookie: A.cookie }))
      .status,
    404,
  );
  assert.deepEqual(historyState(), before);
  assert.equal(externalCalls, 0);
});

test("malformed owned sessions report only their own unreadable count and detail fails closed without legacy fallback", async () => {
  insert(A.id, 1);
  insert(B.id, 2);
  sql
    .prepare("INSERT INTO cloud_sessions VALUES(?,?,?,?,?,?)")
    .run(id(3), A.id, at, at, "draft", "{broken");
  for (let n = 0; n < 4; n++)
    sql
      .prepare("INSERT INTO cloud_sessions VALUES(?,?,?,?,?,?)")
      .run(id(200 + n), B.id, at, at, "draft", "{broken");
  const before = historyState(),
    meta = await call(url("/meta"), { cookie: A.cookie });
  assert.equal(meta.status, 200, meta.text);
  assert.equal(meta.body.unreadable, 1);
  const b = await call(url("/meta"), { cookie: B.cookie });
  assert.equal(b.body.unreadable, 4);
  const list = await call(url(), { cookie: A.cookie });
  assert.equal(list.body.total, 1);
  noForeign(list);
  const broken = await call(url("/session", { id: id(3) }), {
    cookie: A.cookie,
  });
  assert.equal(broken.status, 503, broken.text);
  assert.ok(
    !broken.text.includes(answerLegacy) && !broken.text.includes(answerB),
  );
  assert.equal(
    (await call(url("/session", { id: id(200) }), { cookie: A.cookie })).status,
    404,
  );
  assert.deepEqual(historyState(), before);
});

test("missing, partial or unreadable archive schemas never fall back to unfiltered user history", async () => {
  insert(A.id, 1);
  insert(B.id, 2);
  for (const setup of [
    () => sql.exec("DROP TABLE practice_archives"),
    () =>
      sql.exec("CREATE TABLE practice_archives(session_id TEXT PRIMARY KEY)"),
  ]) {
    setup();
    const capabilities = await call(url("/capabilities"), { cookie: A.cookie });
    assert.equal(capabilities.status, 200);
    assert.equal(capabilities.body.state, "migration-required");
    for (const route of [
      url(),
      url("/meta"),
      url("/session", { id: id(1) }),
      url("/question", { question }),
      url("", { trash: "1" }),
    ]) {
      const response = await call(route, { cookie: A.cookie });
      assert.equal(response.status, 503, response.text);
      assert.ok(
        !response.text.includes(answerB) &&
          !response.text.includes(answerLegacy),
      );
    }
  }
  const unavailable = {
    ...env,
    DB: {
      ...env.DB,
      prepare(query) {
        if (/PRAGMA table_info\(practice_archives\)/.test(query))
          throw new Error("synthetic probe unavailable");
        return env.DB.prepare(query);
      },
    },
  };
  const unknown = await call(url("/capabilities"), {
    cookie: A.cookie,
    testEnv: unavailable,
  });
  assert.equal(unknown.body.state, "unknown");
  assert.equal(
    (await call(url(), { cookie: A.cookie, testEnv: unavailable })).status,
    503,
  );
  assert.equal(externalCalls, 0);
});

test("history table/read failures are 503; unsuccessful D1 result objects are never accepted as empty success", async () => {
  insert(A.id, 1);
  for (const badResult of [
    {},
    { success: false, results: [] },
    { results: [] },
  ]) {
    const failed = {
      ...env,
      DB: {
        ...env.DB,
        prepare(query) {
          if (/cloud_sessions/.test(query))
            return {
              bind() {
                return this;
              },
              all: async () => badResult,
              first: async () => {
                throw new Error("synthetic failed read");
              },
            };
          return env.DB.prepare(query);
        },
      },
    };
    const response = await call(url(), { cookie: A.cookie, testEnv: failed });
    assert.equal(response.status, 503, response.text);
  }
  sql.exec("DROP TABLE cloud_reviews");
  assert.equal((await call(url(), { cookie: A.cookie })).status, 503);
  sql.exec(fs.readFileSync(path.join(app, "cloud/schema.sql"), "utf8"));
  sql.exec("DROP TABLE cloud_sessions");
  assert.equal((await call(url("/meta"), { cookie: A.cookie })).status, 503);
  assert.equal(externalCalls, 0);
  assert.equal(assetReads, 0);
});

test("invalid user history dates, filters, cursors and IDs return safe 400 errors instead of leaking detail or hiding service failures", async () => {
  insert(A.id, 1);
  insert(B.id, 2);
  const before = historyState();
  const invalid = [
    url("", { from: "2026-02-30" }),
    url("", { from: "2026-10-12", to: "2026-10-11" }),
    url("", { mode: "admin" }),
    url("", { status: "secret" }),
    url("", { cursor: "bad" }),
    url("", { pageNumber: "0" }),
    url("", { pageNumber: "9007199254740992" }),
    url("", { course: "X".repeat(81) }),
    url("", { q: "X".repeat(161) }),
    url("/meta", { mode: "admin" }),
    url("/session", { id: "" }),
    url("/session", { id: "X".repeat(121) }),
    url("/question", { question: "" }),
    url("/question", { question: "X".repeat(101) }),
  ];
  for (const route of invalid) {
    const response = await call(route, { cookie: A.cookie });
    assert.equal(response.status, 400, route + " " + response.text);
    assert.equal(typeof response.body.error, "string");
    assert.ok(
      response.body.error.length > 0 && response.body.error.length < 100,
    );
    for (const marker of [
      answerA,
      answerB,
      answerLegacy,
      "A concept derivative",
      "B concept derivative",
      "cloud_sessions",
      "SELECT",
      "synthetic-history-key",
    ])
      assert.ok(
        !response.text.includes(marker),
        marker + " must not appear in an input error",
      );
    assert.match(response.headers.get("Cache-Control") || "", /no-store/);
  }
  assert.deepEqual(historyState(), before);
  assert.equal(externalCalls, 0);
});

test("HEAD, mutations and preview history are denied before parsing bodies or reading private history tables", async () => {
  insert(A.id, 1);
  insert(B.id, 2);
  const before = historyState();
  const routes = [
    url(),
    url("/meta"),
    url("/session", { id: id(1) }),
    url("/question", { question }),
    url("/capabilities"),
  ];
  for (const route of routes)
    for (const method of ["HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
      let pulled = false;
      const body =
        method === "HEAD"
          ? undefined
          : new ReadableStream(
              {
                pull(c) {
                  pulled = true;
                  c.enqueue(
                    new TextEncoder().encode("synthetic private mutation"),
                  );
                  c.close();
                },
              },
              { highWaterMark: 0 },
            );
      const response = await call(route, {
        cookie: A.cookie,
        method,
        body,
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": A.csrf,
        },
      });
      assert.equal(response.status, 403, method + " " + route);
      assert.equal(pulled, false);
    }
  const previewLogin = await login("preview", "synthetic-preview-password");
  assert.equal(previewLogin.status, 303);
  const guarded = {
    ...env,
    DB: {
      ...env.DB,
      prepare(query) {
        if (/cloud_sessions|cloud_reviews|practice_archives/.test(query))
          throw new Error("private history must not be read");
        return env.DB.prepare(query);
      },
    },
  };
  for (const cookie of [
    "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "preview")),
    cookieFor(previewLogin, "__Host-workbench"),
  ])
    for (const route of routes)
      assert.equal(
        (await call(route, { cookie, testEnv: guarded })).status,
        403,
      );
  for (const route of routes) assert.equal((await call(route)).status, 401);
  assert.equal(
    (await call("/api/local/history/recent?course=CALC", { cookie: A.cookie }))
      .status,
    403,
  );
  assert.deepEqual(historyState(), before);
  assert.equal(externalCalls, 0);
});

test("explicit history scopes bind a lowercase UUID; invalid scopes throw before any read and never use admin fallback", async () => {
  insert(A.id, 1);
  insert(B.id, 2);
  const direct = sqliteReader();
  const own = await historyApi(direct, url(), true, null, { owner: A.id });
  assert.equal(own.total, 1);
  assert.deepEqual(
    own.records.map((r) => r.id),
    [id(1)],
  );
  const legacy = await historyApi(direct, url(), true);
  assert.equal(legacy.total, 2);
  assert.deepEqual(
    new Set(legacy.records.map((r) => r.id)),
    new Set([id(9000), id(9001)]),
  );
  const scopes = [
    null,
    {},
    [],
    A.id,
    { owner: "" },
    { owner: "admin" },
    { owner: "personal" },
    { owner: "not-a-uuid" },
    { owner: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA" },
    { owner: "' OR 1=1 --" },
    { owner: A.id, role: "admin" },
  ];
  let reads = 0;
  const noReads = {
    all() {
      reads++;
      throw new Error("invalid scope queried DB");
    },
    first() {
      reads++;
      throw new Error("invalid scope queried DB");
    },
  };
  for (const scope of scopes)
    for (const route of [
      url(),
      url("/meta"),
      url("/session", { id: id(9000) }),
      url("/question", { question }),
      url("", { trash: "1" }),
    ])
      await assert.rejects(
        () => historyApi(noReads, route, true, null, scope),
        /历史归属无效/,
      );
  await assert.rejects(
    () => historyApi(noReads, url(), false, null, { owner: A.id }),
    /历史归属无效/,
  );
  assert.equal(reads, 0);
  const empty = await historyApi(direct, url(), true, null, {
    owner: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  });
  assert.equal(empty.total, 0);
});

test("legacy admin/personal readers retain their own history and cannot search, count, read or timeline UUID owners", async () => {
  const a = insert(A.id, 1),
    b = insert(B.id, 2),
    before = historyState();
  for (const role of ["admin", "personal"]) {
    const cookie =
      "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, role));
    const list = await call(url(), { cookie });
    assert.equal(list.status, 200);
    assert.equal(list.body.total, 2);
    assert.ok(
      list.body.records.every((s) => [id(9000), id(9001)].includes(s.id)),
    );
    const meta = await call(url("/meta"), { cookie });
    assert.deepEqual(meta.body.courses, [{ course: "CALC", count: 2 }]);
    assert.equal(
      (await call(url("", { q: "Knowledge A only" }), { cookie })).body.total,
      0,
    );
    assert.equal(
      (await call(url("/question", { question }), { cookie })).body.total,
      2,
    );
    for (const uuidId of [a, b])
      assert.equal(
        (await call(url("/session", { id: uuidId }), { cookie })).status,
        404,
      );
    const detail = await call(url("/session", { id: id(9001) }), { cookie });
    assert.equal(detail.body.session.items[0].answer, answerLegacy);
    assert.ok(!detail.text.includes(answerA) && !detail.text.includes(answerB));
  }
  assert.deepEqual(historyState(), before);
});

test("direct course-history routes retain safe deep links through login and all opaque session IDs still require ownership", async () => {
  const own = insert(A.id, 1),
    foreign = insert(B.id, 2),
    target = "/history/course/CALC?hpage=2&hsid=" + own;
  const state = readLocation(
    new URL(target, origin).search,
    new URL(target, origin).pathname,
  );
  assert.equal(state.view, "history");
  assert.equal(state.hroute, "CALC");
  assert.equal(state.hcourse, "CALC");
  assert.equal(state.hpage, 2);
  assert.equal(state.hsid, own);
  assert.equal(locationHref(state), target);
  assert.equal(
    loginDestination(
      target + "&owner=personal&role=admin&password=not-retained",
      origin,
    ),
    target,
  );
  for (const invalid of [
    "//attacker.invalid/history/course/CALC",
    "https://attacker.invalid/history/course/CALC",
    "/history/course/CALC/extra",
    "/history/course/admin",
  ])
    assert.equal(loginDestination(invalid, origin), "/");
  const unauthenticated = await call(target);
  assert.equal(unauthenticated.status, 303);
  const redirect = new URL(unauthenticated.headers.get("Location"), origin);
  assert.equal(redirect.pathname, "/auth/login");
  assert.equal(redirect.searchParams.get("returnTo"), target);
  const response = await login("history_a", password, target);
  assert.equal(response.status, 303, response.text);
  assert.equal(response.headers.get("Location"), target);
  const cookie = cookieFor(response, "__Host-workbench");
  const shell = await cloudRequest(
    new Request(origin + target, { headers: { Cookie: cookie } }),
    env,
  );
  assert.equal(
    shell,
    null,
    "authenticated deep route passes only to the app shell",
  );
  const ownDetail = await call(url("/session", { id: own }), { cookie });
  assert.equal(ownDetail.status, 200);
  assert.equal(ownDetail.body.session.items[0].answer, answerA);
  assert.equal(
    (await call(url("/session", { id: foreign }), { cookie })).status,
    404,
  );
  assert.equal(
    (await call("/history/course/CALC/extra", { cookie })).status,
    403,
  );
  assert.equal(externalCalls, 0);
});
