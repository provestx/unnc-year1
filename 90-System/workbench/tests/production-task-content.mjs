// Synthetic Notion GET responses and isolated SQLite. No credentials or remote D1.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { TASK_SOURCE } from "../lib/tasks.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-production-body-"));
const require = createRequire(path.join(app, "package.json"));
await createRequire(require.resolve("wrangler/package.json"))("esbuild").build({
  entryPoints: {
    tasks: path.join(app, "cloud/tasks.ts"),
    details: path.join(app, "cloud/task-details.ts"),
  },
  outdir: temp,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
});
const { ensureAdminTaskContent } = await import(
  pathToFileURL(path.join(temp, "tasks.mjs"))
);
const { readOwnTaskDetail } = await import(
  pathToFileURL(path.join(temp, "details.mjs"))
);
const schema = [
  "cloud/schema.sql",
  "cloud/migrations/0002-isolated-account-preview.sql",
  "cloud/migrations/0003-owner-task-content.sql",
]
  .map((file) => fs.readFileSync(path.join(app, file), "utf8"))
  .join("\n");
const pid = "a".repeat(32),
  other = "b".repeat(32),
  user = "11111111-1111-4111-8111-111111111111",
  editedAt = "2026-10-11T03:00:00.000Z";
const task = {
  id: "T-TEST",
  pageId: pid,
  notion: "https://app.notion.com/" + pid,
  title: "Synthetic task",
  type: "作业",
  completed: false,
  due: null,
  next: "",
  course: null,
  optional: false,
  verified: true,
  overdue: false,
  withinWeek: false,
  changed: false,
};
const blockId = (index) => index.toString(16).padStart(32, "0");
const block = (index, text = "synthetic text", extra = {}) => ({
  object: "block",
  id: blockId(index),
  parent: { type: "page_id", page_id: pid },
  type: "paragraph",
  has_children: false,
  paragraph: { rich_text: [{ plain_text: text }] },
  ...extra,
});
const list = (results, extra = {}) => ({
  object: "list",
  results,
  has_more: false,
  next_cursor: null,
  ...extra,
});
const page = (extra = {}) => ({
  object: "page",
  id: pid,
  url: task.notion,
  parent: { data_source_id: TASK_SOURCE },
  properties: {
    作业名称: { title: [{ plain_text: task.title }] },
    课程: { relation: [] },
  },
  last_edited_time: editedAt,
  ...extra,
});
const originalFetch = globalThis.fetch,
  originalTimer = globalThis.setTimeout;
let sql, env, routes, calls, writes, beforeWrite;
const key = (id, cursor) => {
  const query = new URLSearchParams({ page_size: "100" });
  if (cursor) query.set("start_cursor", cursor);
  return "blocks/" + id + "/children?" + query;
};
const row = () =>
  sql
    .prepare(
      "SELECT * FROM account_task_content WHERE owner_id='legacy:admin' AND task_key=?",
    )
    .get(pid);
const contents = () => (row() ? JSON.parse(row().payload) : null);
const unrelated = () =>
  Object.fromEntries(
    sql
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('study_writer_lease','account_task_content') ORDER BY name",
      )
      .all()
      .map(({ name }) => [
        name,
        sql.prepare("SELECT * FROM " + name + " ORDER BY rowid").all(),
      ]),
  );
function d1() {
  return {
    prepare(query) {
      const statement = sql.prepare(query);
      let values = [];
      const api = {
        bind(...args) {
          values = args;
          return api;
        },
        async first() {
          return statement.get(...values) || null;
        },
        async all() {
          return { success: true, results: statement.all(...values) };
        },
        async run() {
          if (beforeWrite) beforeWrite(query);
          writes.push(query);
          const result = statement.run(...values);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      };
      return api;
    },
  };
}
function pagesOf(blocks, size = 100) {
  for (let start = 0; start < blocks.length; start += size) {
    const next = start + size < blocks.length ? String(start + size) : null;
    routes.set(
      key(pid, start ? String(start) : null),
      list(blocks.slice(start, start + size), {
        has_more: next !== null,
        next_cursor: next,
      }),
    );
  }
}
globalThis.setTimeout = (callback, delay, ...args) =>
  originalTimer(callback, delay <= 350 ? 0 : delay, ...args);
globalThis.fetch = async (url, options = {}) => {
  const parsed = new URL(url);
  assert.equal(parsed.origin, "https://api.notion.com");
  assert.equal(options.method, "GET");
  assert.equal(options.body, undefined);
  const route = parsed.pathname.replace(/^\/v1\//, "") + parsed.search;
  calls.push(route);
  if (!routes.has(route))
    throw new Error("Unexpected synthetic Notion path " + route);
  const saved = routes.get(route),
    response = typeof saved === "function" ? saved() : saved;
  if (response instanceof Error) throw response;
  return response instanceof Response ? response : Response.json(response);
};
beforeEach(() => {
  sql?.close();
  sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(schema);
  calls = [];
  writes = [];
  beforeWrite = null;
  env = {
    DB: d1(),
    NOTION_TOKEN: "synthetic-not-a-token",
    NOTION_TASK_SYNC_ENABLED: "true",
  };
  routes = new Map([
    ["pages/" + pid, page()],
    [key(pid), list([block(1)])],
  ]);
  sql
    .prepare("INSERT INTO auth_users VALUES(?,?,?,?,?)")
    .run(user, "synthetic_user", "synthetic-hash", "user", 1);
  sql
    .prepare("INSERT INTO user_workbench_snapshots VALUES(?,?)")
    .run(user, '{"courses":[]}');
  sql
    .prepare("INSERT INTO user_files VALUES(?,?,?,?)")
    .run(user, "same-file.pdf", "c3ludGhldGlj", "application/pdf");
  sql
    .prepare("INSERT INTO auth_sessions VALUES(?,?,?,?,?,?)")
    .run("synthetic-session-hash", user, "user", 1, 1, 9999999999999);
  sql
    .prepare("INSERT INTO cloud_sessions VALUES(?,?,?,?,?,?)")
    .run(
      "synthetic-practice",
      "personal",
      editedAt,
      editedAt,
      "draft",
      '{"answer":"preserve"}',
    );
  sql
    .prepare("INSERT INTO workbench_snapshot VALUES(?,?)")
    .run("personal", '{"tasks":[]}');
  sql
    .prepare("INSERT INTO task_checks VALUES(?,?,?,?,?,?)")
    .run(pid, "T-TEST", "preserve check", task.notion, editedAt, null);
  sql
    .prepare("INSERT INTO task_sync_state VALUES(?,?)")
    .run("sync", '{"cursor":"preserve-watermark"}');
  sql
    .prepare("INSERT INTO account_task_content VALUES(?,?,?,?,?)")
    .run(
      user,
      pid,
      editedAt,
      editedAt,
      '{"format":"markdown-v1","complete":true,"markdown":"private user body"}',
    );
});
after(() => {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalTimer;
  sql?.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

test("production body read preserves paginated nested blocks and fixed admin ownership without unrelated writes", async () => {
  const childCursor = "opaque/+ cursor?&",
    rootCursor = "root-next";
  routes.set(
    key(pid),
    list([block(1, "parent", { has_children: true })], {
      has_more: true,
      next_cursor: rootCursor,
    }),
  );
  routes.set(key(pid, rootCursor), list([block(4, "last top level")]));
  routes.set(
    key(blockId(1)),
    list(
      [
        block(2, "first child", {
          parent: { type: "block_id", block_id: blockId(1) },
        }),
      ],
      { has_more: true, next_cursor: childCursor },
    ),
  );
  routes.set(
    key(blockId(1), childCursor),
    list([
      block(3, "second child", {
        parent: { type: "block_id", block_id: blockId(1) },
      }),
    ]),
  );
  const before = unrelated(),
    foreign = sql
      .prepare("SELECT * FROM account_task_content WHERE owner_id=?")
      .get(user);
  assert.equal(
    await ensureAdminTaskContent(env, { ...task, owner: user, ownerId: user }),
    "stored",
  );
  const payload = contents();
  assert.equal(payload.format, "notion-blocks-v1");
  assert.equal(payload.complete, true);
  assert.equal(payload.completenessConfirmed, true);
  assert.deepEqual(
    payload.blocks.map((b) => b.id),
    [blockId(1), blockId(4)],
  );
  assert.deepEqual(
    payload.blocks[0].children.map((b) => b.id),
    [blockId(2), blockId(3)],
  );
  const detail = await readOwnTaskDetail(env.DB, "legacy:admin", task, null);
  assert.equal(detail.body.state, "complete");
  assert.equal(
    detail.body.blocks[0].children[1].richText[0].text,
    "second child",
  );
  assert.equal(row().edited_at, editedAt);
  assert.ok(Number.isFinite(Date.parse(row().read_at)));
  assert.deepEqual(unrelated(), before);
  assert.deepEqual(
    sql
      .prepare("SELECT * FROM account_task_content WHERE owner_id=?")
      .get(user),
    foreign,
  );
  assert.equal(
    sql.prepare("SELECT * FROM study_writer_lease").get(),
    undefined,
  );
  assert.ok(
    writes.every((query) =>
      /study_writer_lease|account_task_content/.test(query),
    ),
  );
  assert.equal(calls[0], "pages/" + pid);
  assert.equal(calls.at(-1), "pages/" + pid);
  assert.ok(calls.includes(key(blockId(1), childCursor)));
});

test("an existing admin cache is served without Notion configuration or lease writes and never uses another owner cache", async () => {
  sql
    .prepare("INSERT INTO account_task_content VALUES(?,?,?,?,?)")
    .run(
      "legacy:admin",
      pid,
      editedAt,
      editedAt,
      '{"format":"markdown-v1","complete":true,"markdown":"admin cached"}',
    );
  const before = row();
  assert.equal(
    await ensureAdminTaskContent(
      { ...env, NOTION_TOKEN: undefined, ACCOUNT_PREVIEW: "isolated-local" },
      task,
    ),
    "cached",
  );
  assert.deepEqual(row(), before);
  assert.deepEqual(calls, []);
  assert.deepEqual(writes, []);
  sql
    .prepare("DELETE FROM account_task_content WHERE owner_id='legacy:admin'")
    .run();
  assert.equal(
    await ensureAdminTaskContent({ ...env, NOTION_TOKEN: undefined }, task),
    "unavailable",
  );
  assert.equal(row(), undefined);
});

test("disabled connection, isolated mode, existing backoff and non-Notion stable keys never fetch or write", async () => {
  for (const config of [
    { NOTION_TOKEN: undefined },
    { NOTION_TASK_SYNC_ENABLED: "false" },
    { ACCOUNT_PREVIEW: "isolated-local" },
  ])
    assert.equal(
      await ensureAdminTaskContent({ ...env, ...config }, task),
      "unavailable",
    );
  assert.equal(
    await ensureAdminTaskContent(env, {
      ...task,
      pageId: undefined,
      notion: "",
      id: "T-TEST",
    }),
    "unavailable",
  );
  sql
    .prepare("UPDATE task_sync_state SET payload=?")
    .run(
      JSON.stringify({ retryAt: new Date(Date.now() + 60000).toISOString() }),
    );
  assert.equal(await ensureAdminTaskContent(env, task), "unavailable");
  assert.deepEqual(calls, []);
  assert.deepEqual(writes, []);
});

test("a wrong external page, another data source, archived or malformed edit version never caches blocks", async () => {
  for (const response of [
    page({ id: other }),
    page({ parent: { data_source_id: other } }),
    page({ archived: true }),
    page({ in_trash: true }),
    page({ last_edited_time: "unknown" }),
  ]) {
    routes.set("pages/" + pid, response);
    await assert.rejects(ensureAdminTaskContent(env, task));
    assert.equal(row(), undefined);
    assert.equal(
      sql.prepare("SELECT * FROM study_writer_lease").get(),
      undefined,
    );
  }
  assert.ok(calls.every((route) => route === "pages/" + pid));
});

test("missing, duplicate, contradictory or control-bearing pagination cursors fail without a partial cache", async () => {
  const invalid = [
    { has_more: true, next_cursor: null },
    { has_more: true, next_cursor: "" },
    { has_more: true, next_cursor: "\ninvalid" },
    { has_more: true, next_cursor: "x".repeat(2001) },
    { has_more: false, next_cursor: "unexpected" },
    { has_more: true, next_cursor: "repeat" },
  ];
  for (const pagination of invalid) {
    routes.set(key(pid), list([block(1)], pagination));
    routes.set(
      key(pid, "repeat"),
      list([block(2)], { has_more: true, next_cursor: "repeat" }),
    );
    await assert.rejects(ensureAdminTaskContent(env, task));
    assert.equal(row(), undefined);
  }
});

test("duplicate or cyclic block identities and incomplete or malformed Notion lists are rejected", async () => {
  const invalid = [
    list([block(1), block(1)]),
    list([block(1)], { request_status: { type: "incomplete" } }),
    { results: "invalid", has_more: false },
    list([block(1, { invalid: true })], {
      results: [
        {
          id: "../bad",
          type: "paragraph",
          has_children: false,
          paragraph: { rich_text: [] },
        },
      ],
    }),
  ];
  for (const response of invalid) {
    routes.set(key(pid), response);
    await assert.rejects(ensureAdminTaskContent(env, task));
    assert.equal(row(), undefined);
  }
  routes.set(key(pid), list([block(1, "parent", { has_children: true })]));
  routes.set(key(blockId(1)), list([block(1)]));
  await assert.rejects(ensureAdminTaskContent(env, task));
  assert.equal(row(), undefined);
});

test("unknown source completeness and unsupported blocks are explicitly partial", async () => {
  routes.set(key(pid), {
    results: [
      block(1, "ignored", {
        type: "image",
        image: {
          type: "external",
          external: { url: "https://external.invalid/private.png" },
        },
        has_children: true,
      }),
    ],
  });
  assert.equal(await ensureAdminTaskContent(env, task), "stored");
  assert.equal(contents().complete, false);
  assert.equal(contents().unknownBlockCount, 1);
  assert.equal(
    (await readOwnTaskDetail(env.DB, "legacy:admin", task, null)).body.state,
    "partial",
  );
  assert.deepEqual(calls, ["pages/" + pid, key(pid), "pages/" + pid]);
});

test("the 500-block bound preserves complete boundary data and marks a longer source partial", async () => {
  pagesOf(Array.from({ length: 500 }, (_, i) => block(i + 1, "x")));
  await ensureAdminTaskContent(env, task);
  assert.equal(contents().blocks.length, 500);
  assert.equal(contents().complete, true);
  sql
    .prepare("DELETE FROM account_task_content WHERE owner_id='legacy:admin'")
    .run();
  pagesOf(Array.from({ length: 501 }, (_, i) => block(i + 1, "x")));
  await ensureAdminTaskContent(env, task);
  assert.equal(contents().blocks.length, 500);
  assert.equal(contents().complete, false);
  assert.equal(contents().truncated, true);
});

test("nested content beyond renderer depth is partial and does not fetch the over-limit child", async () => {
  for (let depth = 0; depth < 10; depth++)
    routes.set(
      key(depth ? blockId(depth) : pid),
      list([
        block(depth + 1, "level " + depth, {
          has_children: depth < 9,
          parent: depth
            ? { type: "block_id", block_id: blockId(depth) }
            : { type: "page_id", page_id: pid },
        }),
      ]),
    );
  await ensureAdminTaskContent(env, task);
  let tree = contents().blocks,
    levels = 0;
  while (tree.length) {
    levels++;
    tree = tree[0].children;
  }
  assert.equal(levels, 9);
  assert.equal(contents().complete, false);
  assert.ok(!calls.includes(key(blockId(9))));
});

test("the shared character bound allows 256000 characters and marks 256001 partial without oversized text", async () => {
  const pieces = (count) =>
    Array.from({ length: Math.ceil(count / 20000) }, (_, i) => ({
      plain_text: "x".repeat(Math.min(20000, count - i * 20000)),
    }));
  routes.set(
    key(pid),
    list([block(1, "", { paragraph: { rich_text: pieces(256000) } })]),
  );
  await ensureAdminTaskContent(env, task);
  assert.equal(contents().complete, true);
  sql
    .prepare("DELETE FROM account_task_content WHERE owner_id='legacy:admin'")
    .run();
  routes.set(
    key(pid),
    list([block(1, "", { paragraph: { rich_text: pieces(256001) } })]),
  );
  await ensureAdminTaskContent(env, task);
  assert.equal(contents().complete, false);
  assert.equal(
    contents().blocks[0].paragraph.rich_text.reduce(
      (sum, p) => sum + p.plain_text.length,
      0,
    ),
    256000,
  );
});

test("UTF-8 cache size limits stop further pagination and store only explicit partial data", async () => {
  const href = "https://example.invalid/" + "x".repeat(2200),
    rich_text = Array.from({ length: 50 }, () => ({ plain_text: "中", href }));
  pagesOf(
    Array.from({ length: 50 }, (_, i) =>
      block(i + 1, "", { paragraph: { rich_text } }),
    ),
    10,
  );
  await ensureAdminTaskContent(env, task);
  assert.equal(contents().complete, false);
  assert.ok(Buffer.byteLength(row().payload) <= 2 * 1024 * 1024);
  assert.ok(contents().blocks.length < 50);
  assert.equal(
    (await readOwnTaskDetail(env.DB, "legacy:admin", task, null)).body.state,
    "partial",
  );
});

test("oversized raw responses, interrupted pages and page edits during traversal leave no cache", async () => {
  routes.set(
    key(pid),
    list([block(1)], { ignoredMetadata: "中".repeat(800000) }),
  );
  await assert.rejects(ensureAdminTaskContent(env, task), /过大/);
  assert.equal(row(), undefined);
  routes.set(
    key(pid),
    list([block(1)], { has_more: true, next_cursor: "next" }),
  );
  routes.set(key(pid, "next"), new Error("synthetic connection interrupted"));
  await assert.rejects(ensureAdminTaskContent(env, task), /interrupted/);
  assert.equal(row(), undefined);
  routes.set(key(pid), list([block(1)]));
  let pageReads = 0;
  routes.set("pages/" + pid, () =>
    page({
      last_edited_time:
        ++pageReads === 1 ? editedAt : "2026-10-11T03:01:00.000Z",
    }),
  );
  await assert.rejects(ensureAdminTaskContent(env, task), /发生修改/);
  assert.equal(row(), undefined);
});

test("a competing lease prevents external work and is never released by the body reader", async () => {
  sql
    .prepare("INSERT INTO study_writer_lease VALUES(?,?,?)")
    .run("study", "synthetic-other-owner", Date.now() + 60000);
  assert.equal(await ensureAdminTaskContent(env, task), "busy");
  assert.deepEqual(calls, []);
  assert.equal(row(), undefined);
  assert.equal(
    sql.prepare("SELECT owner FROM study_writer_lease").get().owner,
    "synthetic-other-owner",
  );
});

test("lease loss during fetch or immediately before the final INSERT cannot create a cache or release another owner", async () => {
  const loseLease = () =>
    sql
      .prepare(
        "UPDATE study_writer_lease SET owner='synthetic-other-owner',expires_at=?",
      )
      .run(Date.now() + 60000);
  routes.set(key(pid), () => {
    loseLease();
    return list([block(1)]);
  });
  await assert.rejects(ensureAdminTaskContent(env, task), /租约/);
  assert.equal(row(), undefined);
  assert.equal(
    sql.prepare("SELECT owner FROM study_writer_lease").get().owner,
    "synthetic-other-owner",
  );
  sql.prepare("DELETE FROM study_writer_lease").run();
  routes.set(key(pid), list([block(1)]));
  beforeWrite = (query) => {
    if (query.startsWith("INSERT INTO account_task_content")) {
      beforeWrite = null;
      loseLease();
    }
  };
  await assert.rejects(ensureAdminTaskContent(env, task), /缓存未写入/);
  assert.equal(row(), undefined);
  assert.equal(
    sql.prepare("SELECT owner FROM study_writer_lease").get().owner,
    "synthetic-other-owner",
  );
});

test("blocks cannot name another page, a foreign ancestor or the task page itself", async () => {
  for (const malformed of [
    block(1, "foreign", { parent: { type: "page_id", page_id: other } }),
    block(1, "self", { id: pid }),
  ]) {
    routes.set(key(pid), list([malformed]));
    await assert.rejects(ensureAdminTaskContent(env, task));
    assert.equal(row(), undefined);
  }
  routes.set(key(pid), list([block(1, "parent", { has_children: true })]));
  routes.set(
    key(blockId(1)),
    list([
      block(2, "foreign child", {
        parent: { type: "block_id", block_id: other },
      }),
    ]),
  );
  await assert.rejects(ensureAdminTaskContent(env, task), /父块/);
  assert.equal(row(), undefined);
  routes.set(
    key(pid),
    list([block(1, "unknown parent", { parent: undefined })]),
  );
  await ensureAdminTaskContent(env, task);
  assert.equal(contents().complete, false);
});

test("missing rich text or unreadable text is rejected while source truncation and valid fallback stay honest", async () => {
  for (const paragraph of [
    {},
    { rich_text: [{ annotations: { bold: true } }] },
  ]) {
    routes.set(key(pid), list([block(1, "", { paragraph })]));
    await assert.rejects(ensureAdminTaskContent(env, task), /文字/);
    assert.equal(row(), undefined);
  }
  routes.set(
    key(pid),
    list([
      block(1, "", {
        paragraph: {
          rich_text: [{ plain_text: "", text: { content: "fallback text" } }],
        },
        truncated: true,
      }),
    ]),
  );
  await ensureAdminTaskContent(env, task);
  assert.equal(contents().complete, false);
  assert.equal(
    contents().blocks[0].paragraph.rich_text[0].plain_text,
    "fallback text",
  );
});

test("a newer trusted task edit refreshes only admin content and stale remote versions cannot replace newer cached content", async () => {
  await ensureAdminTaskContent(env, task);
  const first = row(),
    foreign = sql
      .prepare("SELECT * FROM account_task_content WHERE owner_id=?")
      .get(user),
    newEdit = "2026-10-11T03:02:00.000Z";
  routes.set("pages/" + pid, page({ last_edited_time: newEdit }));
  routes.set(key(pid), list([block(1, "updated body")]));
  assert.equal(
    await ensureAdminTaskContent(env, { ...task, editedAt: newEdit }),
    "stored",
  );
  assert.equal(row().edited_at, newEdit);
  assert.notEqual(row().payload, first.payload);
  assert.equal(
    contents().blocks[0].paragraph.rich_text[0].plain_text,
    "updated body",
  );
  assert.deepEqual(
    sql
      .prepare("SELECT * FROM account_task_content WHERE owner_id=?")
      .get(user),
    foreign,
  );
  const newer = row();
  routes.set("pages/" + pid, page());
  await assert.rejects(
    ensureAdminTaskContent(env, {
      ...task,
      editedAt: "2026-10-11T03:03:00.000Z",
    }),
    /早于/,
  );
  assert.deepEqual(row(), newer);
  routes.set(
    "pages/" + pid,
    page({ last_edited_time: "2026-10-11T03:03:00.000Z" }),
  );
  beforeWrite = (query) => {
    if (query.startsWith("INSERT INTO account_task_content")) {
      beforeWrite = null;
      sql
        .prepare(
          "UPDATE account_task_content SET edited_at=?,payload=? WHERE owner_id='legacy:admin'",
        )
        .run(
          "2026-10-11T03:04:00.000Z",
          '{"format":"markdown-v1","complete":true,"markdown":"newer cache wins"}',
        );
    }
  };
  await assert.rejects(
    ensureAdminTaskContent(env, {
      ...task,
      editedAt: "2026-10-11T03:03:00.000Z",
    }),
    /缓存未写入/,
  );
  assert.equal(row().edited_at, "2026-10-11T03:04:00.000Z");
  assert.equal(contents().markdown, "newer cache wins");
  const retained = row();
  assert.equal(
    await ensureAdminTaskContent(
      { ...env, NOTION_TOKEN: undefined },
      { ...task, editedAt: "2026-10-11T03:05:00.000Z" },
    ),
    "unavailable",
  );
  assert.deepEqual(row(), retained);
});

test("a lease cleanup failure cannot mask the original source-read error", async () => {
  routes.set(key(pid), new Error("original synthetic source failure"));
  beforeWrite = (query) => {
    if (query.startsWith("DELETE FROM study_writer_lease"))
      throw new Error("synthetic release failure");
  };
  await assert.rejects(
    ensureAdminTaskContent(env, task),
    /original synthetic source failure/,
  );
  assert.equal(row(), undefined);
});
