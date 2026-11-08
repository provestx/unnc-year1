// Owner-scoped task body tests: synthetic accounts and local SQLite only.
// No Notion request, attachment fetch, model, credentials or production D1.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  legacyAdminExportSql,
  courseReferencesFromIndex,
} from "../scripts/account-task-export.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-task-details-"));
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
const { cloudRequest, sessionToken, digest } = await import(
  pathToFileURL(path.join(temp, "handler.mjs"))
);
const schema = [
  "cloud/schema.sql",
  "cloud/migrations/0002-isolated-account-preview.sql",
  "cloud/migrations/0003-owner-task-content.sql",
  "cloud/migrations/0004-student-email.sql",
]
  .map((file) => fs.readFileSync(path.join(app, file), "utf8"))
  .join("\n");
const origin = "https://workbench.invalid",
  password = "Synthetic task details password!";
const registrationPassword = "Synthetic-task-detail-beta-gate-only!";
const page = "a".repeat(32),
  otherPage = "b".repeat(32),
  localId = "T-042";
const snapshotAt = "2026-10-11T01:00:00.000Z",
  bodyAt = "2026-10-11T01:05:00.000Z",
  editedAt = "2026-10-11T00:55:00.000Z";
const markerA = "SYNTHETIC_A_BODY_ONLY",
  markerB = "SYNTHETIC_B_BODY_ONLY",
  markerAdmin = "SYNTHETIC_ADMIN_BODY_ONLY";
let sql,
  env,
  A,
  B,
  externalCalls,
  assetReads,
  ipCounter,
  writeCalls,
  bodyQueries;

function d1(database) {
  return {
    prepare(query) {
      if (/account_task_content/.test(query)) bodyQueries.push(query);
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
          writeCalls++;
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
          const r = statement.run(...values);
          return {
            success: true,
            meta: {
              changes: Number(r.changes),
              last_row_id: Number(r.lastInsertRowid),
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
async function call(
  route = "/api/local/tasks/detail?id=" + page,
  {
    cookie = A?.cookie,
    method = "GET",
    body,
    headers = {},
    testEnv = env,
  } = {},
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
      typeof body === "string" ||
      body instanceof ReadableStream ||
      body instanceof URLSearchParams
        ? body
        : JSON.stringify(body);
  if (body instanceof ReadableStream) init.duplex = "half";
  const response = await cloudRequest(
    new Request(origin + route, init),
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
function csrf(html) {
  return html.match(/name="csrfToken" value="([a-f0-9]{64})"/)?.[1] || "";
}
async function authenticate(route, username, secret = password) {
  const form = await call(route, { cookie: "" });
  assert.equal(form.status, 200, form.text);
  const response = await call(route, {
    cookie: cookieFor(form, "__Host-workbench-csrf"),
    method: "POST",
    body: new URLSearchParams({
      username,
      password: secret,
      confirmPassword: secret,
      ...(route === "/auth/register"
        ? {
            registrationPassword,
            studentEmail: "synthetic-student@example.invalid",
          }
        : {}),
      csrfToken: csrf(form.text),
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
  return { cookie, ...me.body.account, csrfToken: me.body.csrfToken };
}
function task(
  tenant,
  {
    key = page,
    id = localId,
    notion = "https://app.notion.com/" + key,
    ...extra
  } = {},
) {
  return {
    id,
    pageId: key,
    title: tenant + " synthetic task",
    type: "作业",
    due: "2026-10-12 23:59",
    next: tenant + " SUMMARY_ONLY",
    notion,
    course: "CALC",
    optional: false,
    completed: false,
    verified: true,
    overdue: false,
    withinWeek: true,
    changed: false,
    editedAt,
    ...extra,
  };
}
function setTasks(owner, tasks) {
  const table =
      owner === "legacy:admin"
        ? "workbench_snapshot"
        : "user_workbench_snapshots",
    column = owner === "legacy:admin" ? "id" : "user_id",
    value = owner === "legacy:admin" ? "personal" : owner;
  const row = sql
      .prepare(`SELECT payload FROM ${table} WHERE ${column}=?`)
      .get(value),
    snapshot = JSON.parse(row.payload);
  snapshot.tasks = tasks;
  snapshot.readAt = snapshotAt;
  snapshot.importedAt = snapshotAt;
  snapshot.sync.notionReadAt = snapshotAt;
  sql
    .prepare(`UPDATE ${table} SET payload=? WHERE ${column}=?`)
    .run(JSON.stringify(snapshot), value);
}
function cache(
  owner,
  key,
  payload,
  { readAt = bodyAt, edited = editedAt, raw = false } = {},
) {
  sql
    .prepare(
      "INSERT INTO account_task_content(owner_id,task_key,read_at,edited_at,payload) VALUES(?,?,?,?,?) ON CONFLICT(owner_id,task_key) DO UPDATE SET read_at=excluded.read_at,edited_at=excluded.edited_at,payload=excluded.payload",
    )
    .run(owner, key, readAt, edited, raw ? payload : JSON.stringify(payload));
}
const rich = (content, { href, annotations = {} } = {}) => ({
  type: "text",
  plain_text: content,
  text: { content, ...(href ? { link: { url: href } } : {}) },
  ...(href ? { href } : {}),
  annotations,
});
const block = (type, content = "", props = {}) => ({
  object: "block",
  id: crypto.randomUUID(),
  type,
  has_children: false,
  [type]: { ...(content ? { rich_text: [rich(content)] } : {}), ...props },
});
const native = (content, extra = {}) => ({
  format: "notion-blocks-v1",
  complete: true,
  blocks: [block("paragraph", content)],
  ...extra,
});
const markdown = (content, extra = {}) => ({
  format: "markdown-v1",
  complete: true,
  markdown: content,
  ...extra,
});
const flatten = (blocks) =>
  blocks.flatMap((b) => [b, ...flatten(b.children || [])]);
function persisted() {
  return Object.fromEntries(
    sql
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((r) => [r.name, sql.prepare("SELECT * FROM " + r.name).all()]),
  );
}
function assertNoWork() {
  assert.equal(externalCalls, 0);
  assert.equal(assetReads, 0);
  assert.equal(writeCalls, 0);
}
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
  externalCalls++;
  throw new Error("Task detail must never fetch Notion, images or attachments");
};
beforeEach(async () => {
  sql?.close();
  sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(schema);
  externalCalls = 0;
  assetReads = 0;
  writeCalls = 0;
  bodyQueries = [];
  ipCounter = 0;
  env = {
    DB: d1(sql),
    ACCOUNTS_ENABLED: "true",
    REGISTRATION_PASSWORD_HASH: await digest(registrationPassword),
    SESSION_SECRET: "synthetic-task-details-key",
    LOGIN_PASSWORD_HASH: await digest("synthetic-admin-password"),
    PREVIEW_PASSWORD_HASH: await digest("synthetic-preview-password"),
    ASSETS: {
      fetch() {
        assetReads++;
        throw new Error("No asset fetch");
      },
    },
  };
  const empty = {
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
    .run("personal", JSON.stringify(empty));
  const makeAccount = async (id, username, digit) => {
    const token = `v2.${digit.repeat(64)}`;
    const now = Date.now();
    sql
      .prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,'SYNTHETIC_ONLY','user',?,?)",
      )
      .run(id, username, now, `${username}@example.invalid`);
    sql
      .prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)")
      .run(await digest(token), id, now, now, now + 3600000);
    sql
      .prepare(
        "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?)",
      )
      .run(id, JSON.stringify(empty));
    return {
      id,
      cookie: `__Host-workbench=${token}`,
      csrfToken: await digest(`csrf:${token}`),
    };
  };
  A = await makeAccount(
    "11111111-1111-4111-8111-111111111111",
    "task_details_a",
    "1",
  );
  B = await makeAccount(
    "22222222-2222-4222-8222-222222222222",
    "task_details_b",
    "2",
  );
  setTasks(A.id, [task("A")]);
  setTasks(B.id, [task("B")]);
  setTasks("legacy:admin", [task("Admin")]);
  writeCalls = 0;
  bodyQueries = [];
});
after(() => {
  globalThis.fetch = originalFetch;
  sql?.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

test("same task ID/key serves A, B and legacy admin only their own cached bodies and source timestamps", async () => {
  cache(A.id, page, native(markerA));
  cache(B.id, page, native(markerB));
  cache("legacy:admin", page, native(markerAdmin));
  const before = persisted();
  const admin =
    "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "personal"));
  for (const [cookie, expected, foreign, title, owner] of [
    [A.cookie, markerA, [markerB, markerAdmin], "A synthetic task", A.id],
    [B.cookie, markerB, [markerA, markerAdmin], "B synthetic task", B.id],
    [
      admin,
      markerAdmin,
      [markerA, markerB],
      "Admin synthetic task",
      "legacy:admin",
    ],
  ]) {
    const response = await call(undefined, { cookie });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.ownerId, owner);
    assert.equal(response.body.readOnly, true);
    assert.equal(response.body.task.title, title);
    assert.equal(response.body.body.state, "complete");
    assert.deepEqual(response.body.body.warnings, []);
    assert.ok(response.text.includes(expected));
    for (const secret of foreign) assert.ok(!response.text.includes(secret));
    assert.deepEqual(response.body.source, {
      materials: [],
      state: "ready",
      url: "https://app.notion.com/" + page,
      snapshotReadAt: snapshotAt,
      bodyReadAt: bodyAt,
      editedAt,
    });
    assert.match(response.headers.get("Cache-Control") || "", /no-store/);
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  }
  assert.deepEqual(persisted(), before);
  assertNoWork();
});

test("client owner/user/role claims cannot choose another cache; a cache row never authorizes an unknown task", async () => {
  cache(A.id, page, native(markerA));
  cache(B.id, page, native(markerB));
  cache("legacy:admin", page, native(markerAdmin));
  cache(A.id, otherPage, native("UNKNOWN_CACHE_ONLY"));
  cache(B.id, otherPage, native(markerB));
  const spoof = await call(
    "/api/local/tasks/detail?id=" +
      page +
      "&owner_id=" +
      B.id +
      "&owner=legacy%3Aadmin&userId=" +
      B.id +
      "&role=admin",
    {
      headers: {
        "X-User-Id": B.id,
        "X-Owner": "legacy:admin",
        "X-Role": "admin",
      },
    },
  );
  assert.equal(spoof.status, 200);
  assert.equal(spoof.body.ownerId, A.id);
  assert.ok(spoof.text.includes(markerA));
  assert.ok(!spoof.text.includes(markerB) && !spoof.text.includes(markerAdmin));
  bodyQueries = [];
  const noCacheRead = {
    ...env,
    DB: {
      ...env.DB,
      prepare(query) {
        if (/account_task_content/.test(query))
          throw new Error(
            "cache lookup occurred before known-task authorization",
          );
        return env.DB.prepare(query);
      },
    },
  };
  const unknown = await call("/api/local/tasks/detail?id=" + otherPage, {
    testEnv: noCacheRead,
  });
  assert.equal(unknown.status, 404, unknown.text);
  assert.deepEqual(bodyQueries, []);
  assert.ok(!unknown.text.includes("UNKNOWN_CACHE_ONLY"));
  assertNoWork();
});

test("task id, pageId and notionPageId aliases resolve a single own stable key without guessing title/course", async () => {
  cache(A.id, page, native(markerA));
  for (const key of [localId, page, page.toUpperCase()]) {
    const response = await call("/api/local/tasks/detail?id=" + key);
    assert.equal(response.status, 200, response.text);
    assert.ok(response.text.includes(markerA));
  }
  const aliasTask = task("A");
  delete aliasTask.pageId;
  aliasTask.notion = "";
  aliasTask.notionPageId = page;
  setTasks(A.id, [aliasTask]);
  const notionAlias = await call("/api/local/tasks/detail?id=" + page);
  assert.equal(notionAlias.status, 200, notionAlias.text);
  assert.ok(notionAlias.text.includes(markerA));
  const titled = await call("/api/local/tasks/detail?id=CALC");
  assert.equal(titled.status, 404);
  assertNoWork();
});

test("page aliases require exact canonical IDs or source pathname; query lookalikes and ambiguous tasks never read cache", async () => {
  cache(A.id, page, native(markerA));
  cache(A.id, localId, native("SYNTHETIC_LOCAL_ID_BODY"));
  const uuid = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  assert.equal(
    (await call("/api/local/tasks/detail?id=" + uuid.toUpperCase())).status,
    200,
  );
  setTasks(A.id, [
    task("A", {
      key: "prefix-" + page,
      notion: "https://app.notion.com/cache?target=" + page,
    }),
  ]);
  bodyQueries = [];
  const queryAlias = await call("/api/local/tasks/detail?id=" + page);
  assert.equal(queryAlias.status, 404);
  assert.deepEqual(bodyQueries, []);
  const local = await call("/api/local/tasks/detail?id=" + localId);
  assert.equal(local.status, 200);
  assert.ok(local.text.includes("SYNTHETIC_LOCAL_ID_BODY"));
  assert.ok(!local.text.includes(markerA));
  setTasks(A.id, [
    task("A", {
      key: "invalid-page-field",
      notion: "https://app.notion.com/Task-" + page,
    }),
  ]);
  assert.ok((await call()).text.includes(markerA));
  setTasks(A.id, [
    task("A", {
      key: "invalid-page-field",
      notion: "https://app.notion.com/" + uuid,
    }),
  ]);
  assert.ok((await call()).text.includes(markerA));
  setTasks(A.id, [
    task("A first", { id: "T-ONE" }),
    task("A second", { id: "T-TWO" }),
  ]);
  bodyQueries = [];
  const ambiguous = await call();
  assert.equal(ambiguous.status, 404);
  assert.deepEqual(bodyQueries, []);
  assertNoWork();
});

test("missing own content is explicitly unavailable and never substitutes the task summary or another owner body", async () => {
  cache(B.id, page, native(markerB));
  cache("legacy:admin", page, native(markerAdmin));
  const response = await call();
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.body.state, "unavailable");
  assert.deepEqual(response.body.body.blocks, []);
  assert.ok(!("markdown" in response.body.body));
  assert.ok(response.body.body.warnings.length > 0);
  assert.equal(response.body.task.next, "A SUMMARY_ONLY");
  assert.ok(!JSON.stringify(response.body.body).includes("SUMMARY_ONLY"));
  assert.ok(
    !response.text.includes(markerB) && !response.text.includes(markerAdmin),
  );
  assert.equal(response.body.source.bodyReadAt, null);
  assert.equal(response.body.source.snapshotReadAt, snapshotAt);
  assert.equal(response.body.readOnly, true);
  assertNoWork();
});

test("native common blocks preserve heading/list/todo/code and recursive children with rich text annotations", async () => {
  const parent = block("paragraph", "Parent paragraph"),
    child = block("bulleted_list_item", "Child bullet"),
    grandchild = block("quote", "Grandchild quote");
  parent.has_children = true;
  parent.children = [child];
  child.has_children = true;
  child.bulleted_list_item.children = [grandchild];
  const blocks = [
    parent,
    block("heading_1", "First heading"),
    block("heading_2", "Second heading"),
    block("heading_3", "Third heading"),
    block("numbered_list_item", "Numbered item"),
    block("to_do", "Completed item", { checked: true }),
    block("callout", "Callout text"),
    block("code", 'console.log("synthetic");', { language: "javascript" }),
    block("divider"),
  ];
  blocks[1].heading_1.rich_text = [
    rich("Styled heading", {
      href: "https://example.invalid/reference",
      annotations: {
        bold: true,
        italic: true,
        underline: true,
        strikethrough: true,
        code: true,
      },
    }),
  ];
  cache(A.id, page, { format: "notion-blocks-v1", complete: true, blocks });
  const response = await call();
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.body.state, "complete");
  const all = flatten(response.body.body.blocks);
  assert.equal(all.length, 11);
  assert.deepEqual(all.find((b) => b.type === "heading_1").richText[0], {
    text: "Styled heading",
    href: "https://example.invalid/reference",
    bold: true,
    italic: true,
    code: true,
    underline: true,
    strike: true,
  });
  assert.equal(all.find((b) => b.type === "to_do").checked, true);
  assert.equal(all.find((b) => b.type === "code").language, "javascript");
  assert.equal(
    response.body.body.blocks[0].children[0].children[0].richText[0].text,
    "Grandchild quote",
  );
  assertNoWork();
});

test("native links accept only safe HTTPS; unsafe source URLs disappear while raw HTML remains inert text", async () => {
  const rawHTML =
    '<img src="https://attachment.invalid/synthetic.png" onerror="alert(1)">';
  const bad = [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "http://unsafe.invalid",
    "//unsafe.invalid",
    "https://name:SYNTHETIC_URL_PASSWORD@unsafe.invalid",
    "https://safe.invalid/\ncontrol",
  ];
  const paragraph = block("paragraph");
  paragraph.paragraph.rich_text = [
    rich(rawHTML),
    rich("safe", { href: "https://safe.invalid/reference" }),
    ...bad.map((href) => rich("unsafe link label", { href })),
  ];
  cache(A.id, page, {
    format: "notion-blocks-v1",
    complete: true,
    blocks: [paragraph],
  });
  const response = await call();
  assert.equal(response.status, 200);
  const pieces = response.body.body.blocks[0].richText;
  assert.equal(pieces[0].text, rawHTML);
  assert.equal(pieces[1].href, "https://safe.invalid/reference");
  assert.ok(pieces.slice(2).every((p) => !p.href));
  assert.ok(!response.text.includes("SYNTHETIC_URL_PASSWORD"));
  assert.equal(response.headers.get("Content-Type"), "application/json");
  assert.ok(response.body.body.warnings.length > 0);
  assert.ok(
    flatten(response.body.body.blocks).every(
      (b) => !("html" in b) && !("dangerouslySetInnerHTML" in b),
    ),
  );
  for (const notion of bad) {
    setTasks(A.id, [task("A", { notion })]);
    const source = await call();
    assert.equal(source.status, 200);
    assert.equal(source.body.source.url, null);
    assert.equal(source.body.task.notion, "");
  }
  assertNoWork();
});

test("unsupported image/file/embed blocks produce partial placeholders without fetching or exposing signed attachment URLs", async () => {
  const url =
    "https://attachment.invalid/synthetic.pdf?X-Amz-Signature=SYNTHETIC_SIGNED_URL_ONLY";
  cache(A.id, page, {
    format: "notion-blocks-v1",
    complete: true,
    blocks: [
      block("paragraph", markerA),
      { type: "image", image: { type: "external", external: { url } } },
      {
        type: "file",
        file: { type: "file", file: { url, expiry_time: bodyAt } },
      },
      { type: "embed", embed: { url } },
    ],
  });
  const response = await call();
  assert.equal(response.status, 200);
  assert.equal(response.body.body.state, "partial");
  assert.ok(response.body.body.warnings.length > 0);
  assert.equal(
    response.body.body.blocks.filter((b) => b.type === "unsupported").length,
    3,
  );
  assert.ok(response.text.includes(markerA));
  assert.ok(
    !response.text.includes(url) &&
      !response.text.includes("SYNTHETIC_SIGNED_URL_ONLY"),
  );
  assertNoWork();
});

test("Markdown body is separate from summaries, HTML is text, and explicit incomplete flags never claim complete", async () => {
  const content = "# Cached task body\n\n- First item\n\n> A quote";
  cache(A.id, page, markdown(content));
  const complete = await call();
  assert.equal(complete.status, 200);
  assert.equal(complete.body.body.state, "complete");
  assert.equal(complete.body.body.markdown, content);
  assert.deepEqual(complete.body.body.blocks, []);
  for (const flags of [
    { complete: false },
    { completenessConfirmed: false },
    { hasMore: true },
    { has_more: true },
    { truncated: true },
    { unknownBlockCount: 2 },
    { unknown_block_count: 2 },
  ]) {
    cache(A.id, page, markdown(content, flags));
    const partial = await call();
    assert.equal(partial.status, 200);
    assert.equal(partial.body.body.state, "partial", JSON.stringify(flags));
    assert.ok(partial.body.body.warnings.length > 0);
    assert.equal(partial.body.body.markdown, content);
  }
  for (const image of [
    "![Synthetic image](https://attachment.invalid/synthetic.png)",
    "![Synthetic reference image][synthetic-image]\n\n[synthetic-image]: https://attachment.invalid/synthetic.png",
  ]) {
    cache(A.id, page, markdown(image));
    const placeholder = await call();
    assert.equal(placeholder.status, 200);
    assert.equal(
      placeholder.body.body.state,
      "partial",
      "Markdown image placeholders must not claim complete rendering",
    );
    assert.ok(placeholder.body.body.warnings.length > 0);
    assert.equal(placeholder.body.body.markdown, image);
    assert.deepEqual(placeholder.body.body.blocks, []);
  }
  const html = '<script>alert("synthetic")</script>\n\nNormal text';
  cache(A.id, page, markdown(html));
  const raw = await call();
  assert.equal(raw.status, 200);
  assert.equal(raw.body.body.markdown, html);
  assert.equal(raw.body.body.state, "partial");
  assert.equal(raw.headers.get("Content-Type"), "application/json");
  assertNoWork();
});

test("omitted children, unconfirmed read times and invalid completeness metadata produce explicit partial warnings", async () => {
  const missing = block("paragraph", "Parent missing children");
  missing.has_children = true;
  const fixtures = [
    {
      payload: {
        format: "notion-blocks-v1",
        complete: true,
        blocks: [missing],
      },
    },
    ...[
      { complete: "yes" },
      { complete: null },
      { completenessConfirmed: false },
      { hasMore: "true" },
      { has_more: [] },
      { truncated: "yes" },
      { truncated: null },
      { unknownBlockCount: "1" },
      { unknownBlockCount: -1 },
      { unknown_block_count: 1.5 },
    ].map((flags) => ({ payload: native(markerA, flags) })),
    { payload: native(markerA), readAt: "invalid synthetic timestamp" },
  ];
  for (const fixture of fixtures) {
    cache(A.id, page, fixture.payload, { readAt: fixture.readAt || bodyAt });
    const response = await call();
    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.body.state, "partial", JSON.stringify(fixture));
    assert.ok(response.body.body.warnings.length > 0);
  }
  assertNoWork();
});

test("long paragraphs, block counts and deep nested children are bounded and explicitly partial", async () => {
  cache(A.id, page, native("L".repeat(20001)));
  const paragraph = await call();
  assert.equal(paragraph.status, 200);
  assert.equal(paragraph.body.body.state, "partial");
  assert.equal(paragraph.body.body.blocks[0].richText[0].text.length, 20000);
  assert.ok(paragraph.body.body.warnings.length > 0);
  cache(A.id, page, {
    format: "notion-blocks-v1",
    complete: true,
    blocks: Array.from({ length: 501 }, (_, i) =>
      block("paragraph", "SYNTHETIC_BLOCK_" + i),
    ),
  });
  const many = await call();
  assert.equal(many.status, 200);
  assert.equal(many.body.body.state, "partial");
  assert.equal(many.body.body.blocks.length, 500);
  assert.ok(!many.text.includes("SYNTHETIC_BLOCK_500"));
  assert.ok(many.body.body.warnings.length > 0);
  const nested = block("paragraph", "SYNTHETIC_DEPTH_0");
  let current = nested;
  for (let i = 1; i <= 10; i++) {
    current.has_children = true;
    current.children = [block("paragraph", "SYNTHETIC_DEPTH_" + i)];
    current = current.children[0];
  }
  cache(A.id, page, {
    format: "notion-blocks-v1",
    complete: true,
    blocks: [nested],
  });
  const deep = await call();
  assert.equal(deep.status, 200);
  assert.equal(deep.body.body.state, "partial");
  assert.equal(flatten(deep.body.body.blocks).length, 9);
  assert.ok(
    !deep.text.includes("SYNTHETIC_DEPTH_9") &&
      !deep.text.includes("SYNTHETIC_DEPTH_10"),
  );
  assert.ok(deep.body.body.warnings.length > 0);
  assertNoWork();
});

test("invalid cached envelopes and block schemas fail closed with 503 without fallback to summaries or foreign bodies", async () => {
  cache(B.id, page, native(markerB));
  const bad = [
    null,
    [],
    { format: "unknown", complete: true },
    { format: "notion-blocks-v1", complete: true, blocks: "not an array" },
    { format: "notion-blocks-v1", complete: true, blocks: [42] },
    {
      format: "notion-blocks-v1",
      complete: true,
      blocks: [{ type: "paragraph", paragraph: { rich_text: "not an array" } }],
    },
    {
      format: "notion-blocks-v1",
      complete: true,
      blocks: [
        {
          type: "paragraph",
          children: "invalid",
          paragraph: { rich_text: [] },
        },
      ],
    },
    { format: "markdown-v1", complete: true, markdown: 42 },
  ];
  for (const payload of bad) {
    cache(A.id, page, payload);
    const response = await call();
    assert.equal(response.status, 503, response.text);
    assert.ok(
      !response.text.includes(markerB) &&
        !response.text.includes("SUMMARY_ONLY"),
    );
  }
  sql.exec("PRAGMA ignore_check_constraints=ON");
  cache(A.id, page, "{broken", { raw: true });
  sql.exec("PRAGMA ignore_check_constraints=OFF");
  assert.equal((await call()).status, 503);
  assertNoWork();
});

test("cache envelopes exceeding 2 MiB are rejected in bytes, including multibyte native text", async () => {
  for (const content of [
    "X".repeat(2 * 1024 * 1024 + 1),
    "中".repeat(800000),
  ]) {
    const payload = native(content);
    assert.ok(Buffer.byteLength(JSON.stringify(payload)) > 2 * 1024 * 1024);
    cache(A.id, page, payload);
    const response = await call();
    assert.equal(
      response.status,
      503,
      "oversized cache must not be normalized into apparent success",
    );
    assert.ok(!response.text.includes("SUMMARY_ONLY"));
  }
  assertNoWork();
});

test("unknown tasks return 404 before cache access; bad IDs return 400 and missing snapshot/cache schema/read errors are 503", async () => {
  cache(A.id, page, native(markerA));
  for (const value of [
    "",
    "../secret",
    "https://source.invalid/private",
    "X".repeat(121),
    "<script>",
  ]) {
    const response = await call(
      "/api/local/tasks/detail?id=" + encodeURIComponent(value),
    );
    assert.equal(response.status, 400, response.text);
    assert.ok(!response.text.includes(markerA));
  }
  const brokenRead = {
    ...env,
    DB: {
      ...env.DB,
      prepare(query) {
        if (/account_task_content/.test(query))
          throw new Error("synthetic cache unavailable");
        return env.DB.prepare(query);
      },
    },
  };
  assert.equal((await call(undefined, { testEnv: brokenRead })).status, 503);
  sql.exec("DROP TABLE account_task_content");
  assert.equal((await call()).status, 503);
  assert.equal(
    (await call("/api/local/tasks/detail?id=UNKNOWN_TASK")).status,
    404,
  );
  sql.prepare("DELETE FROM user_workbench_snapshots WHERE user_id=?").run(A.id);
  assert.equal((await call()).status, 503);
  assertNoWork();
});

test("admin reads only known snapshot/overlay tasks with the legacy admin cache key and never the UUID-owner body", async () => {
  cache(A.id, page, native(markerA));
  cache(B.id, page, native(markerB));
  cache("legacy:admin", page, native(markerAdmin));
  const admin =
    "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "admin"));
  cache("legacy:admin", otherPage, native("ADMIN_UNKNOWN_CACHE_ONLY"));
  assert.equal(
    (await call("/api/local/tasks/detail?id=" + otherPage, { cookie: admin }))
      .status,
    404,
  );
  const overlay = task("Admin overlay", { key: otherPage, id: null });
  overlay.version = editedAt;
  sql
    .prepare(
      "INSERT INTO task_cache(page_id,version,observed_at,content_hash,payload) VALUES(?,?,?,?,?)",
    )
    .run(
      otherPage,
      editedAt,
      bodyAt,
      "synthetic-content-hash",
      JSON.stringify(overlay),
    );
  const known = await call("/api/local/tasks/detail?id=" + otherPage, {
    cookie: admin,
  });
  assert.equal(known.status, 200, known.text);
  assert.equal(known.body.task.title, "Admin overlay synthetic task");
  assert.ok(known.text.includes("ADMIN_UNKNOWN_CACHE_ONLY"));
  const root = await call(undefined, { cookie: admin });
  assert.equal(root.status, 200);
  assert.ok(
    root.text.includes(markerAdmin) &&
      !root.text.includes(markerA) &&
      !root.text.includes(markerB),
  );
  assertNoWork();
});

test("admin snapshot, overlay and body-cache read failures are service-unavailable 503 rather than successful fallback", async () => {
  cache("legacy:admin", page, native(markerAdmin));
  const admin =
    "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "admin"));
  for (const pattern of [
    /workbench_snapshot/,
    /FROM task_cache/,
    /account_task_content/,
  ]) {
    const unavailable = {
      ...env,
      DB: {
        ...env.DB,
        prepare(query) {
          if (pattern.test(query))
            throw new Error("synthetic admin detail read unavailable");
          return env.DB.prepare(query);
        },
      },
    };
    const response = await call(undefined, {
      cookie: admin,
      testEnv: unavailable,
    });
    assert.equal(response.status, 503, response.text);
    assert.ok(!response.text.includes(markerAdmin));
    assert.ok(
      !response.text.includes("synthetic admin detail read unavailable"),
    );
  }
  cache("legacy:admin", page, { format: "invalid" });
  assert.equal((await call(undefined, { cookie: admin })).status, 503);
  sql
    .prepare("UPDATE workbench_snapshot SET payload=? WHERE id=?")
    .run("{}", "personal");
  assert.equal((await call(undefined, { cookie: admin })).status, 503);
  assertNoWork();
});

test("synthetic private export SQL imports only legacy-admin metadata/body and leaves all user data and credentials intact", async () => {
  cache(A.id, page, native(markerA));
  cache(B.id, page, native(markerB));
  cache("legacy:admin", otherPage, native("SYNTHETIC_EXISTING_ADMIN_BODY"));
  sql
    .prepare(
      "INSERT INTO user_files(user_id,path,content_base64,content_type) VALUES(?,?,?,?)",
    )
    .run(
      A.id,
      "synthetic-private.md",
      Buffer.from("SYNTHETIC_A_FILE").toString("base64"),
      "text/markdown",
    );
  const before = persisted(),
    credentials = {
      SESSION_SECRET: env.SESSION_SECRET,
      LOGIN_PASSWORD_HASH: env.LOGIN_PASSWORD_HASH,
      PREVIEW_PASSWORD_HASH: env.PREVIEW_PASSWORD_HASH,
    };
  const text =
    markerAdmin +
    "\n'); DELETE FROM auth_users; --\nLiteral quoted SQL-looking body";
  const snapshot = {
    readAt: snapshotAt,
    complete: true,
    tasks: [
      {
        url: "https://app.notion.com/" + page,
        title: "Synthetic imported admin task",
        type: "作业",
        due: "2026-10-12",
        requirement: "必须",
      },
    ],
  };
  const exported = {
    owner: A.id,
    user_id: B.id,
    pages: [
      {
        page_id: page,
        url: "https://app.notion.com/" + page,
        read_at: bodyAt,
        page_last_edited_at: editedAt,
        localTaskId: localId,
        markdown: text,
        owner_id: A.id,
        userId: B.id,
        role: "user",
      },
    ],
  };
  const generated = legacyAdminExportSql(exported, snapshot);
  assert.equal(generated.count, 1);
  assert.deepEqual(
    persisted(),
    before,
    "pure helper must not execute any writes",
  );
  sql.exec("BEGIN");
  try {
    sql.exec(generated.sql);
    sql.exec("COMMIT");
  } catch (error) {
    sql.exec("ROLLBACK");
    throw error;
  }
  const after = persisted();
  for (const table of Object.keys(before).filter(
    (t) => !["account_task_content", "workbench_snapshot"].includes(t),
  ))
    assert.deepEqual(after[table], before[table], table);
  assert.deepEqual(
    after.account_task_content.filter((row) => row.owner_id !== "legacy:admin"),
    before.account_task_content.filter(
      (row) => row.owner_id !== "legacy:admin",
    ),
  );
  assert.deepEqual(
    after.account_task_content.find((row) => row.task_key === otherPage),
    before.account_task_content.find((row) => row.task_key === otherPage),
  );
  assert.equal(
    after.account_task_content.filter(
      (row) => row.task_key === page && row.owner_id === "legacy:admin",
    ).length,
    1,
  );
  assert.deepEqual(
    {
      SESSION_SECRET: env.SESSION_SECRET,
      LOGIN_PASSWORD_HASH: env.LOGIN_PASSWORD_HASH,
      PREVIEW_PASSWORD_HASH: env.PREVIEW_PASSWORD_HASH,
    },
    credentials,
  );
  const admin =
    "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "admin"));
  const response = await call(undefined, { cookie: admin });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.task.title, "Synthetic imported admin task");
  assert.equal(response.body.body.markdown, text);
  assert.equal(
    response.body.body.state,
    "partial",
    "export without pagination completeness confirmation must remain partial",
  );
  assert.ok(response.body.body.warnings.length > 0);
  assert.equal(response.body.source.bodyReadAt, bodyAt);
  assert.equal(response.body.source.editedAt, editedAt);
  const confirmed = legacyAdminExportSql(
    {
      pages: [
        {
          pageId: "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA",
          sourceUrl: "https://app.notion.com/" + page,
          fetchedAt: bodyAt,
          pageLastEditedAt: editedAt,
          nativeBlocks: [
            block("paragraph", "SYNTHETIC_CONFIRMED_NATIVE_ADMIN_BODY"),
          ],
          truncationMetadataReported: true,
        },
      ],
    },
    snapshot,
  );
  sql.exec(confirmed.sql);
  const nativeImported = await call(undefined, { cookie: admin });
  assert.equal(nativeImported.status, 200);
  assert.equal(nativeImported.body.body.state, "complete");
  assert.ok(
    nativeImported.text.includes("SYNTHETIC_CONFIRMED_NATIVE_ADMIN_BODY"),
  );
  assert.ok(!("markdown" in nativeImported.body.body));
  const final = persisted();
  for (const table of Object.keys(before).filter(
    (t) => !["account_task_content", "workbench_snapshot"].includes(t),
  ))
    assert.deepEqual(final[table], before[table], table);
  assert.deepEqual(
    final.account_task_content.filter((row) => row.owner_id !== "legacy:admin"),
    before.account_task_content.filter(
      (row) => row.owner_id !== "legacy:admin",
    ),
  );
  const own = await call();
  assert.equal(own.status, 200);
  assert.ok(own.text.includes(markerA) && !own.text.includes(markerAdmin));
  assertNoWork();
});

test("private importer rejects unknown/duplicate tasks, invalid timestamps, mismatched source IDs and oversized synthetic exports without writes", async () => {
  const snapshot = {
    readAt: snapshotAt,
    complete: true,
    tasks: [
      {
        url: "https://app.notion.com/" + page,
        title: "Synthetic known admin task",
      },
    ],
  };
  const one = {
    page_id: page,
    url: "https://app.notion.com/" + page,
    read_at: bodyAt,
    page_last_edited_at: editedAt,
    markdown: "SYNTHETIC_ONLY_BODY",
  };
  const before = persisted();
  const badPages = [
    { ...one, page_id: otherPage },
    { ...one, page_id: "prefix-" + page },
    { ...one, url: "https://app.notion.com/" + otherPage },
    { ...one, url: "https://app.notion.com/cache?target=" + page },
    { ...one, url: "http://app.notion.com/" + page },
    { ...one, url: "https://synthetic:password@app.notion.com/" + page },
    { ...one, read_at: "not-a-timestamp" },
    { ...one, page_last_edited_at: "invalid edit time" },
    { ...one, markdown: undefined },
    { ...one, markdown: "中".repeat(800000) },
  ];
  for (const bad of badPages) {
    assert.throws(() => legacyAdminExportSql({ pages: [bad] }, snapshot));
    assert.deepEqual(persisted(), before);
  }
  assert.throws(
    () =>
      legacyAdminExportSql(
        {
          pages: [
            one,
            { ...one, page_id: "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA" },
          ],
        },
        snapshot,
      ),
    "duplicates must reject after UUID normalization",
  );
  for (const pages of [[], Array.from({ length: 501 }, () => one)])
    assert.throws(() => legacyAdminExportSql({ pages }, snapshot));
  assert.throws(() =>
    legacyAdminExportSql(
      { pages: [one] },
      { ...snapshot, readAt: "invalid snapshot read" },
    ),
  );
  assert.deepEqual(persisted(), before);
  assertNoWork();
});

test("confirmed private exports preserve pagination and unknown-block markers as partial and reject malformed marker types", async () => {
  const snapshot = {
    readAt: snapshotAt,
    complete: true,
    tasks: [
      {
        url: "https://app.notion.com/" + page,
        title: "Synthetic confirmed admin metadata",
      },
    ],
  };
  const one = {
    page_id: page,
    url: "https://app.notion.com/" + page,
    read_at: bodyAt,
    page_last_edited_at: editedAt,
    markdown: "SYNTHETIC_CONFIRMED_WITH_INCOMPLETE_MARKERS",
    completenessConfirmed: true,
  };
  const admin =
    "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "admin"));
  const cases = [
    { flags: { has_more: true }, hasMore: true },
    { flags: { hasMore: true }, hasMore: true },
    { flags: { unknown_block_ids: ["synthetic-unknown-id"] }, count: 1 },
    { flags: { unknownBlockIds: ["synthetic-unknown-id"] }, count: 1 },
    { flags: { unknown_block_count: 3 }, count: 3 },
    { flags: { unknownBlockCount: 2 }, count: 2 },
    { flags: { unknown_block_count: 0, unknownBlockCount: 3 }, count: 3 },
    {
      flags: {
        unknownBlockIds: [],
        unknown_block_ids: ["synthetic-1", "synthetic-2"],
      },
      count: 2,
    },
    {
      flags: { unsupportedBlocks: ["synthetic-image", "synthetic-file"] },
      count: 2,
    },
    {
      flags: {
        unknownBlockCount: 1,
        unknownBlockIds: ["synthetic-1", "synthetic-2", "synthetic-3"],
        unsupportedBlocks: ["synthetic-image", "synthetic-file"],
      },
      count: 3,
    },
    { flags: { complete: false }, complete: false },
    { flags: { truncated: true }, complete: false },
  ];
  for (const fixture of cases) {
    const result = legacyAdminExportSql(
      { pages: [{ ...one, ...fixture.flags }] },
      snapshot,
    );
    sql.exec(result.sql);
    const row = sql
        .prepare(
          "SELECT payload FROM account_task_content WHERE owner_id=? AND task_key=?",
        )
        .get("legacy:admin", page),
      payload = JSON.parse(row.payload);
    assert.equal(payload.completenessConfirmed, true);
    if (fixture.hasMore) assert.equal(payload.hasMore, true);
    if (fixture.count) assert.equal(payload.unknownBlockCount, fixture.count);
    if (fixture.complete === false) assert.equal(payload.complete, false);
    const response = await call(undefined, { cookie: admin });
    assert.equal(response.status, 200, response.text);
    assert.equal(
      response.body.body.state,
      "partial",
      JSON.stringify(fixture.flags),
    );
    assert.ok(response.body.body.warnings.length > 0);
  }
  const before = persisted(),
    bad = [];
  for (const name of [
    "complete",
    "truncated",
    "truncationMetadataReported",
    "completenessConfirmed",
    "hasMore",
    "has_more",
  ])
    for (const value of ["true", null, []]) bad.push({ [name]: value });
  for (const name of ["unknownBlockCount", "unknown_block_count"])
    for (const value of ["1", -1, 1.5]) bad.push({ [name]: value });
  for (const name of ["unknownBlockIds", "unknown_block_ids"])
    bad.push({ [name]: "synthetic-not-an-array" });
  bad.push(
    { unknown_block_count: 0, unknownBlockCount: "synthetic-not-a-count" },
    { unknownBlockIds: [], unknown_block_ids: "synthetic-not-an-array" },
  );
  bad.push({ unsupportedBlocks: "synthetic-not-an-array" });
  for (const flags of bad) {
    assert.throws(
      () => legacyAdminExportSql({ pages: [{ ...one, ...flags }] }, snapshot),
      JSON.stringify(flags),
    );
    assert.deepEqual(persisted(), before);
  }
  assertNoWork();
});

test("selected synthetic exports map flattened attributes and exact course relations without importing other pages or guessing course titles", async () => {
  const courseCalc = "c".repeat(32),
    unmappedCourse = "e".repeat(32),
    missingPage = "f".repeat(32);
  const courseIndex = [
    "Synthetic course index",
    "| 简称 | 课程名称 | Notion 课程页 |",
    "| --- | --- | --- |",
    "| CALC | Synthetic shared title | https://app.notion.com/" +
      courseCalc +
      " |",
    "| PHYS | Synthetic shared title | https://app.notion.com/dddddddd-dddd-dddd-dddd-dddddddddddd |",
    "| lowercase | Synthetic shared title | https://app.notion.com/" +
      unmappedCourse +
      " |",
    "| LOOKALIKE | Synthetic shared title | https://app.notion.com/course?target=" +
      unmappedCourse +
      " |",
    "| HTTP | Synthetic shared title | http://app.notion.com/" +
      unmappedCourse +
      " |",
  ].join("\n");
  const references = courseReferencesFromIndex(courseIndex);
  assert.deepEqual(references, [
    { id: "CALC", notion: "https://app.notion.com/" + courseCalc },
    {
      id: "PHYS",
      notion: "https://app.notion.com/dddddddd-dddd-dddd-dddd-dddddddddddd",
    },
  ]);
  const snapshot = {
    readAt: snapshotAt,
    complete: true,
    courses: references,
    tasks: [
      {
        url: "https://app.notion.com/" + page,
        title: "Old synthetic A metadata",
        type: "事务",
        due: "2020-01-01",
        start: "2020-01-01",
        completed: "__NO__",
        requirement: "必须",
      },
      {
        url: "https://app.notion.com/" + otherPage,
        title: "Old synthetic B metadata",
        type: "事务",
        completed: "__YES__",
        requirement: "按需",
      },
      {
        url: "https://app.notion.com/" + missingPage,
        title: "Synthetic missing selected body",
      },
    ],
  };
  const selectedA = {
    page_id: page,
    url: "https://app.notion.com/" + page,
    title: "Synthetic A flattened task",
    read_at: bodyAt,
    page_last_edited_at: editedAt,
    markdown: "SYNTHETIC_SELECTED_A_BODY",
    completenessConfirmed: true,
    properties: {
      "date:截止日期:start": "2026-10-12",
      "date:截止日期:is_datetime": 0,
      "date:开始日期:start": "2026-10-11T01:30:00+08:00",
      "date:开始日期:is_datetime": 1,
      类型: "考试",
      已完成: "__YES__",
      参加要求: "按需",
      课程: [
        "https://app.notion.com/" + courseCalc,
        "CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC",
      ],
    },
  };
  const selectedB = {
    page_id: "https://app.notion.com/" + otherPage,
    url: "https://app.notion.com/" + otherPage,
    title: "CALC Synthetic shared title",
    read_at: bodyAt,
    page_last_edited_at: editedAt,
    markdown: "SYNTHETIC_SELECTED_B_BODY",
    completenessConfirmed: true,
    properties: {
      "date:截止日期:start": "2026-10-11T00:00:00.000Z",
      "date:截止日期:is_datetime": 1,
      "date:开始日期:start": "2026-10-10",
      "date:开始日期:is_datetime": 0,
      类型: "活动",
      已完成: "__NO__",
      参加要求: "必须",
      课程: [unmappedCourse],
    },
  };
  const excluded = {
    page_id: unmappedCourse,
    read_at: "invalid excluded page time",
    markdown: "SYNTHETIC_UNSELECTED_BODY",
  };
  cache(A.id, page, native(markerA));
  cache(B.id, page, native(markerB));
  cache(
    "legacy:admin",
    otherPage,
    native("SYNTHETIC_EXISTING_UNSELECTED_ADMIN_BODY"),
  );
  const before = persisted(),
    exported = { pages: [selectedA, selectedB, excluded] };
  const generated = legacyAdminExportSql(
    { ...exported, incompleteTaskPageIds: ["https://app.notion.com/" + page] },
    snapshot,
  );
  assert.equal(generated.count, 1);
  assert.match(generated.sql, /privateAdminTaskExport/);
  assert.deepEqual(persisted(), before);
  sql.exec(generated.sql);
  const readAdmin = () =>
    JSON.parse(
      sql
        .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
        .get("personal").payload,
    );
  let admin = readAdmin();
  assert.equal(admin.privateAdminTaskExport, true);
  assert.equal(admin.tasks.length, 1);
  let imported = admin.tasks[0];
  assert.equal(imported.pageId, page);
  assert.equal(imported.title, "Synthetic A flattened task");
  assert.equal(imported.due, "2026-10-12");
  assert.equal(imported.start, "2026-10-11 01:30");
  assert.equal(imported.type, "考试");
  assert.equal(imported.completed, true);
  assert.equal(imported.optional, true);
  assert.equal(imported.attributesReadAt, bodyAt);
  assert.equal(imported.course, "CALC");
  assert.deepEqual(imported.courses, ["CALC"]);
  assert.deepEqual(imported.courseIds, [courseCalc]);
  assert.ok(!("courseMapping" in imported));
  assert.deepEqual(
    admin.courses.map((course) => course.id),
    ["CALC"],
    "only the selected explicit relation may add an admin course index entry",
  );
  assert.equal(admin.courses[0].notion, "https://app.notion.com/" + courseCalc);
  assert.deepEqual(admin.courses[0].files, []);
  const adminCookie =
    "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "admin"));
  const selectedApi = await call("/api/local/tasks/detail?id=" + page, {
    cookie: adminCookie,
  });
  assert.equal(selectedApi.status, 200, selectedApi.text);
  assert.equal(selectedApi.body.task.course, "CALC");
  assert.deepEqual(selectedApi.body.task.courses, ["CALC"]);
  assert.equal(selectedApi.body.task.courseMapping, "website");
  assert.equal(selectedApi.body.task.attributesReadAt, bodyAt);
  const adminData = await call("/api/local/data", { cookie: adminCookie });
  assert.equal(adminData.status, 200, adminData.text);
  assert.equal(
    adminData.body.courses.find((course) => course.id === "CALC").notion,
    "https://app.notion.com/" + courseCalc,
  );
  assert.deepEqual(
    adminData.body.courses.find((course) => course.id === "CALC").files,
    [],
  );
  sql.exec(generated.sql);
  assert.equal(
    readAdmin().courses.filter((course) => course.id === "CALC").length,
    1,
    "repeated imports must not duplicate course entries",
  );
  admin = readAdmin();
  const existingCourse = {
    ...admin.courses[0],
    name: "SYNTHETIC_EXISTING_ADMIN_COURSE",
    code: "KEEP-101",
    dir: "synthetic-admin-directory",
    files: [
      {
        path: "synthetic-existing-admin.md",
        name: "Synthetic existing admin file",
        type: "md",
        size: 21,
      },
    ],
    mastery: { synthetic: 0.75 },
  };
  admin.courses = [existingCourse];
  sql
    .prepare("UPDATE workbench_snapshot SET payload=? WHERE id=?")
    .run(JSON.stringify(admin), "personal");
  sql.exec(generated.sql);
  sql.exec(generated.sql);
  assert.deepEqual(
    readAdmin().courses,
    [existingCourse],
    "an existing same-id course must retain every field and file",
  );
  const repeatedApi = await call("/api/local/tasks/detail?id=" + page, {
    cookie: adminCookie,
  });
  assert.equal(repeatedApi.status, 200, repeatedApi.text);
  assert.equal(repeatedApi.body.task.course, "CALC");
  assert.deepEqual(repeatedApi.body.task.courses, ["CALC"]);
  assert.equal(
    sql
      .prepare(
        "SELECT payload FROM account_task_content WHERE owner_id=? AND task_key=?",
      )
      .get("legacy:admin", otherPage).payload,
    before.account_task_content.find(
      (row) => row.owner_id === "legacy:admin" && row.task_key === otherPage,
    ).payload,
  );
  assert.equal(
    sql
      .prepare(
        "SELECT COUNT(*) AS total FROM account_task_content WHERE task_key=?",
      )
      .get(unmappedCourse).total,
    0,
  );
  const bOnly = legacyAdminExportSql(
    { ...exported, incompleteTaskPageIds: [otherPage] },
    snapshot,
  );
  assert.equal(bOnly.count, 1);
  sql.exec(bOnly.sql);
  admin = readAdmin();
  assert.equal(admin.tasks.length, 1);
  imported = admin.tasks[0];
  assert.equal(imported.pageId, otherPage);
  assert.equal(imported.due, "2026-10-11 08:00");
  assert.equal(imported.start, "2026-10-10");
  assert.equal(imported.type, "活动");
  assert.equal(imported.completed, false);
  assert.equal(imported.optional, false);
  assert.equal(imported.attributesReadAt, bodyAt);
  assert.equal(imported.course, null);
  assert.deepEqual(imported.courses, []);
  assert.deepEqual(imported.courseIds, [unmappedCourse]);
  assert.equal(imported.courseMapping, "unresolved");
  const unknownApi = await call("/api/local/tasks/detail?id=" + otherPage, {
    cookie: adminCookie,
  });
  assert.equal(unknownApi.status, 200, unknownApi.text);
  assert.equal(unknownApi.body.task.course, null);
  assert.deepEqual(unknownApi.body.task.courses, []);
  assert.deepEqual(unknownApi.body.task.courseIds, [unmappedCourse]);
  assert.equal(unknownApi.body.task.courseMapping, "unmapped");
  assert.deepEqual(
    readAdmin().courses,
    [existingCourse],
    "unknown relations must not add guessed course index entries",
  );
  const both = legacyAdminExportSql(
    {
      ...exported,
      incompleteTaskPageIds: [page, "https://app.notion.com/" + otherPage],
    },
    snapshot,
  );
  assert.equal(both.count, 2);
  sql.exec(both.sql);
  assert.deepEqual(
    readAdmin().tasks.map((t) => t.pageId),
    [page, otherPage],
  );
  const after = persisted();
  for (const table of Object.keys(before).filter(
    (t) => !["account_task_content", "workbench_snapshot"].includes(t),
  ))
    assert.deepEqual(after[table], before[table], table);
  assert.deepEqual(
    after.account_task_content.filter((row) => row.owner_id !== "legacy:admin"),
    before.account_task_content.filter(
      (row) => row.owner_id !== "legacy:admin",
    ),
  );
  for (const selection of [
    [],
    null,
    "synthetic-not-an-array",
    [page, "https://app.notion.com/" + page],
    [page, "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA"],
    [missingPage],
    [unmappedCourse],
    ["http://app.notion.com/" + page],
    ["https://app.notion.com/task?target=" + page],
  ])
    assert.throws(
      () =>
        legacyAdminExportSql(
          { ...exported, incompleteTaskPageIds: selection },
          snapshot,
        ),
      JSON.stringify(selection),
    );
  assert.throws(() =>
    legacyAdminExportSql(
      { pages: [selectedA], incompleteTaskPageIds: [otherPage] },
      snapshot,
    ),
  );
  assert.throws(() =>
    legacyAdminExportSql(
      { pages: [selectedA, selectedA], incompleteTaskPageIds: [page] },
      snapshot,
    ),
  );
  assert.deepEqual(persisted(), after);
  assertNoWork();
});

test("user HEAD/mutations, legacy preview and old body requests are refused before body parsing or private cache reads", async () => {
  cache(A.id, page, native(markerA));
  const before = persisted();
  for (const method of ["HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
    let pulled = false;
    const body =
      method === "HEAD"
        ? undefined
        : new ReadableStream(
            {
              pull(c) {
                pulled = true;
                c.enqueue(new TextEncoder().encode("synthetic mutation"));
                c.close();
              },
            },
            { highWaterMark: 0 },
          );
    const response = await call(undefined, {
      method,
      body,
      headers: {
        "Content-Type": "application/json",
        "X-Workbench-CSRF": A.csrfToken,
      },
    });
    assert.equal(response.status, 403, method);
    assert.equal(pulled, false);
  }
  const form = await call("/auth/login", { cookie: "" });
  const previewLogin = await call("/auth/login", {
    cookie: cookieFor(form, "__Host-workbench-csrf"),
    method: "POST",
    body: new URLSearchParams({
      username: "preview",
      password: "synthetic-preview-password",
      csrfToken: csrf(form.text),
    }).toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });
  assert.equal(previewLogin.status, 401);
  writeCalls = 0;
  const guarded = {
    ...env,
    DB: {
      ...env.DB,
      prepare(query) {
        if (
          /account_task_content|workbench_snapshot|user_workbench_snapshots|task_cache/.test(
            query,
          )
        )
          throw new Error("denied role read private task data");
        return env.DB.prepare(query);
      },
    },
  };
  const legacyPreviewCookie =
    "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "preview"));
  assert.equal(
    (await call(undefined, { cookie: legacyPreviewCookie, testEnv: guarded }))
      .status,
    403,
  );
  assert.equal((await call("/api/local/tasks/body?id=" + page)).status, 403);
  assert.equal((await call(undefined, { cookie: "" })).status, 401);
  const after = persisted();
  for (const table of Object.keys(before).filter((t) => !t.startsWith("auth_")))
    assert.deepEqual(after[table], before[table], table);
  assertNoWork();
});

test("task source links use only the current owner's committed upload receipts and retain recorded positions", async () => {
  sql.exec(`CREATE TABLE material_task_links(owner_id TEXT,task_id TEXT,material_version_id TEXT,evidence_json TEXT);
    CREATE TABLE task_manual_material_links(owner_id TEXT,task_id TEXT,material_version_id TEXT);
    CREATE TABLE material_lifecycle(owner_id TEXT,version_id TEXT,state TEXT);
    CREATE TABLE material_upload_receipts(owner_id TEXT,version_id TEXT,intake_id TEXT,original_id TEXT,committed_at TEXT,revoked_at TEXT,receipt_id TEXT);
    CREATE TABLE material_intakes(owner_id TEXT,intake_id TEXT,state TEXT,payload TEXT);
    CREATE TABLE material_originals(owner_id TEXT,intake_id TEXT,original_id TEXT);
    CREATE TABLE material_versions(version_id TEXT,payload TEXT);`);
  const version = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    foreign = "ffffffff-ffff-4fff-8fff-ffffffffffff",
    course = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  for (const [owner, id, name] of [
    [A.id, version, "owned.pdf"],
    [B.id, foreign, "FOREIGN_SOURCE_SECRET.pdf"],
  ]) {
    sql
      .prepare("INSERT INTO material_task_links VALUES(?,?,?,?)")
      .run(
        owner,
        page,
        id,
        JSON.stringify({ sources: [{ page: 2 }, { page: 4 }, { page: 2 }] }),
      );
    sql
      .prepare(
        "INSERT INTO material_upload_receipts VALUES(?,?,?,?,'2026-10-12',NULL,?)",
      )
      .run(owner, id, id, id, id);
    sql
      .prepare("INSERT INTO material_originals VALUES(?,?,?)")
      .run(owner, id, id);
    sql
      .prepare("INSERT INTO material_intakes VALUES(?,?,'committed',?)")
      .run(owner, id, JSON.stringify({ filename: name }));
    sql
      .prepare("INSERT INTO material_versions VALUES(?,?)")
      .run(id, JSON.stringify({ version: { courseId: course } }));
  }
  // A forged cross-owner task link cannot select B's receipt or filename.
  sql
    .prepare("INSERT INTO material_task_links VALUES(?,?,?,?)")
    .run(A.id, page, foreign, JSON.stringify({ sources: [{ page: 99 }] }));
  const read = await call(undefined, { cookie: A.cookie });
  assert.equal(read.status, 200);
  assert.deepEqual(read.body.source.materials, [
    {
      materialVersionId: version,
      courseId: course,
      filename: "owned.pdf",
      originalId: version,
      pages: [2, 4],
      unavailable: false,
    },
  ]);
  assert.equal(read.text.includes("FOREIGN_SOURCE_SECRET"), false);
  sql
    .prepare(
      "UPDATE material_upload_receipts SET revoked_at='2026-10-13' WHERE owner_id=?",
    )
    .run(A.id);
  assert.deepEqual(
    (await call(undefined, { cookie: A.cookie })).body.source.materials,
    [],
  );
  sql
    .prepare("INSERT INTO task_manual_material_links VALUES(?,?,?)")
    .run(A.id, page, version);
  assert.deepEqual(
    (await call(undefined, { cookie: A.cookie })).body.source.materials,
    [],
  );
  sql
    .prepare(
      "UPDATE material_upload_receipts SET revoked_at=NULL WHERE owner_id=?",
    )
    .run(A.id);
  sql
    .prepare("INSERT INTO material_lifecycle VALUES(?,?,?)")
    .run(A.id, version, "withdrawn");
  assert.deepEqual(
    (await call(undefined, { cookie: A.cookie })).body.source.materials,
    [],
  );
  sql
    .prepare(
      "UPDATE material_lifecycle SET state='active' WHERE owner_id=? AND version_id=?",
    )
    .run(A.id, version);
  const restored = (await call(undefined, { cookie: A.cookie })).body.source
    .materials;
  assert.equal(restored.length, 2);
  assert.ok(
    restored.some(
      (item) => item.origin === "selected" && item.originalId === version,
    ),
  );
  // Multiple committed receipts for one version are real and must not use
  // the source limit before a different version can be displayed.
  for (let i = 0; i < 20; i++) {
    const extraId = crypto.randomUUID();
    sql
      .prepare(
        "INSERT INTO material_upload_receipts VALUES(?,?,?,?,'2026-10-13',NULL,?)",
      )
      .run(A.id, version, extraId, extraId, extraId);
    sql
      .prepare("INSERT INTO material_intakes VALUES(?,?,'committed',?)")
      .run(A.id, extraId, JSON.stringify({ filename: `duplicate-${i}.pdf` }));
    sql
      .prepare("INSERT INTO material_originals VALUES(?,?,?)")
      .run(A.id, extraId, extraId);
  }
  const secondVersion = "ffffffff-ffff-4fff-8fff-fffffffffff0";
  sql
    .prepare("INSERT INTO material_task_links VALUES(?,?,?,?)")
    .run(A.id, page, secondVersion, JSON.stringify({ sources: [{ page: 8 }] }));
  sql
    .prepare(
      "INSERT INTO material_upload_receipts VALUES(?,?,?,?,'2026-10-14',NULL,?)",
    )
    .run(A.id, secondVersion, secondVersion, secondVersion, secondVersion);
  sql
    .prepare("INSERT INTO material_intakes VALUES(?,?,'committed',?)")
    .run(A.id, secondVersion, JSON.stringify({ filename: "second.pdf" }));
  sql
    .prepare("INSERT INTO material_originals VALUES(?,?,?)")
    .run(A.id, secondVersion, secondVersion);
  sql
    .prepare("INSERT INTO material_versions VALUES(?,?)")
    .run(secondVersion, JSON.stringify({ version: { courseId: course } }));
  const bounded = (await call(undefined, { cookie: A.cookie })).body.source;
  assert.ok(
    bounded.materials.some((item) => item.materialVersionId === secondVersion),
  );
  assert.equal(bounded.materialsLimited, undefined);
  sql.exec("DROP TABLE material_originals");
  assert.equal(
    (await call(undefined, { cookie: A.cookie })).body.source.state,
    "unavailable",
    "missing dependent material data is not reported as no source",
  );
  sql.exec("DROP TABLE material_task_links");
  sql.exec("CREATE TABLE material_task_links(owner_id TEXT)");
  assert.equal(
    (await call(undefined, { cookie: A.cookie })).body.source.state,
    "unavailable",
    "query/schema failures are distinct from no linked source",
  );
});

test("undated task stays unknown when same-owner original evidence is changed", async () => {
  sql.exec(
    `CREATE TABLE material_task_links(owner_id TEXT,task_id TEXT,material_version_id TEXT,draft_task_id TEXT,evidence_json TEXT);`,
  );
  const operation = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const draft = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const material = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const id = `site_${operation}_${draft}`;
  const imported = task("A", {
    id,
    key: id,
    notion: "",
    due: null,
    version: `site:${operation}`,
  });
  setTasks(A.id, [imported]);
  const evidence = (basis) =>
    JSON.stringify({ deadline: { basis, value: null }, sources: [] });
  sql
    .prepare("INSERT INTO material_task_links VALUES(?,?,?,?,?)")
    .run(A.id, id, material, draft, evidence("needs_confirmation"));
  const receiptId = `site-task-confirm-op:${A.id}:${operation}`;
  const receipt = JSON.stringify({
    version: 1,
    ownerId: A.id,
    operationId: operation,
    taskIds: [id],
    evidenceVersionId: material,
    intentHash: "a".repeat(64),
  });
  sql
    .prepare("INSERT INTO workbench_snapshot VALUES(?,?)")
    .run(receiptId, receipt);
  const route = `/api/local/tasks/detail?id=${encodeURIComponent(id)}`;
  const before = await call(route, { cookie: A.cookie });
  assert.equal(before.status, 200);
  assert.equal(before.body.task.due, null);
  assert.equal(Object.hasOwn(before.body, "undatedDeadlineBasis"), false);
  sql
    .prepare(
      "UPDATE material_task_links SET evidence_json=? WHERE owner_id=? AND task_id=?",
    )
    .run(evidence("none"), A.id, id);
  assert.equal(
    sql
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .get(receiptId).payload,
    receipt,
  );
  const after = await call(route, { cookie: A.cookie });
  assert.equal(after.status, 200);
  assert.equal(after.body.task.due, null);
  assert.equal(Object.hasOwn(after.body, "undatedDeadlineBasis"), false);
  assertNoWork();
});
