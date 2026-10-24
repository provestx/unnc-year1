// Disposable local databases, random UUIDs and synthetic text only. No remote
// binding, production account login, original content or PR179 command import.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { sqliteD1 } from "./stage2-intake-storage-helper.mjs";
const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-learning-erasure-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({
  stdin: {
    contents:
      [
        "cloud/learning/erasure.ts",
        "cloud/learning/erasure-schema.ts",
        "cloud/stage2-access-assembly.ts",
        "cloud/accounts.ts",
        "cloud/learning/repository.ts",
      ]
        .map((f) => `export * from ${JSON.stringify("./" + f)};`)
        .join("\n") +
      '\nexport {fixedErasureSetup,fixedErasureTombstoneGuards} from "./cloud/learning/fixed-erasure.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "harness.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
});
const api = await import(pathToFileURL(path.join(temp, "harness.mjs")));
const secret = "SYNTHETIC_PRIVATE_LEARNING_BODY";
const fixedManifest = JSON.parse(
  fs.readFileSync(
    path.join(app, "cloud/learning/fixed-erasure-manifest.json"),
    "utf8",
  ),
);
const schema = [
  fs.readFileSync(path.join(app, "cloud/schema.sql"), "utf8"),
  fs.readFileSync(
    path.join(app, "cloud/migrations/0002-isolated-account-preview.sql"),
    "utf8",
  ),
  fs.readFileSync(
    path.join(app, "cloud/migrations/0009-private-learning.sql"),
    "utf8",
  ),
  `CREATE TABLE account_profiles(user_id TEXT PRIMARY KEY,display_username TEXT);
   CREATE TABLE account_grant_state(user_id TEXT PRIMARY KEY,revision TEXT);
   CREATE TABLE account_capability_grants(user_id TEXT,capability TEXT,revision TEXT,revoked_at TEXT);
   CREATE TABLE platform_owner(singleton INTEGER PRIMARY KEY,user_id TEXT,revision TEXT);
   CREATE TABLE ai_daily_usage(id TEXT PRIMARY KEY,payload TEXT);
   CREATE TABLE retained_materials(id TEXT PRIMARY KEY,payload TEXT);`,
].join(";\n");

// Metadata-only compatibility fixture. IDs bind the already-reviewed scope,
// but every operation/attempt/revision below is fresh synthetic data. Never
// create old answers/reports or call a fixed erasure command/runner.
function seedFixedHeaders(db) {
  const owner = fixedManifest.ownerId,
    now = new Date().toISOString();
  const insert = (sql, ...values) => db.prepare(sql).run(...values);
  insert(
    "INSERT INTO auth_users VALUES(?,?,'synthetic','user',?)",
    owner,
    "fixed_history_fixture",
    Date.now(),
  );
  for (const s of fixedManifest.sessions) {
    const revision = crypto.randomUUID();
    insert(
      "INSERT INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)",
      owner,
      s.sessionId,
      revision,
      "archived",
      now,
      now,
      JSON.stringify({
        ownerId: owner,
        sessionId: s.sessionId,
        revision,
        state: "archived",
        createdAt: now,
        updatedAt: now,
        erased: true,
      }),
    );
    for (let i = 0; i < s.operationSnapshots; i++) {
      const op = crypto.randomUUID(),
        prior = crypto.randomUUID(),
        hash = "f".repeat(64);
      insert(
        "INSERT INTO private_learning_operations VALUES(?,?,?,?,?,?,?,?)",
        owner,
        "synthetic.header",
        op,
        hash,
        s.sessionId,
        prior,
        JSON.stringify({
          status: "saved",
          operationId: op,
          requestHash: hash,
          sessionId: s.sessionId,
          revision: prior,
        }),
        JSON.stringify({
          version: 1,
          session: {
            ownerId: owner,
            sessionId: s.sessionId,
            revision: prior,
            erased: true,
          },
        }),
      );
    }
    for (let i = 0; i < s.modelCalls; i++) {
      const attempt = crypto.randomUUID();
      insert(
        "INSERT INTO private_learning_model_calls VALUES(?,?,?,?,?)",
        attempt,
        owner,
        s.sessionId,
        i < s.unknownModelCalls ? "unknown" : "complete",
        JSON.stringify({
          version: 1,
          start: {
            attemptId: attempt,
            ownerId: owner,
            resource: { kind: "learning_session", id: s.sessionId },
          },
          syntheticCost: 123,
        }),
      );
    }
  }
  db.exec(api.fixedErasureSetup.join(";\n"));
  const sum = (key) => fixedManifest.sessions.reduce((n, s) => n + s[key], 0);
  const receipt = {
    version: 1,
    status: "erased",
    ownerId: owner,
    manifestSha256: fixedManifest.manifestSha256,
    sessions: fixedManifest.sessions.length,
    answers: sum("answers"),
    reports: sum("reports"),
    redactedEvidence: sum("operationSnapshots"),
    removedMasteryProjections: sum("masteryProjections"),
    preservedModelCalls: sum("modelCalls"),
    unknownModelCalls: sum("unknownModelCalls"),
    erasedAt: now,
    sourceSha: "d".repeat(40),
  };
  insert(
    "INSERT INTO private_learning_fixed_erasure VALUES(?,?,?,'approved',?,?,NULL,NULL)",
    fixedManifest.manifestSha256,
    owner,
    receipt.sourceSha,
    now,
    Date.now() + 120000,
  );
  insert(
    "UPDATE private_learning_fixed_erasure SET state='complete',completed_at=?,receipt=?",
    now,
    JSON.stringify(receipt),
  );
  db.exec(api.fixedErasureTombstoneGuards.join(";\n"));
}

function restoredFixture(t, original) {
  const copy = new DatabaseSync(":memory:");
  t.after(() => copy.close());
  const objects = original
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid",
    )
    .all();
  // Model an isolated database restore, then install the unchanged triggers.
  for (const { sql } of objects.filter(
    (o) => !o.sql.startsWith("CREATE TRIGGER"),
  ))
    copy.exec(sql);
  for (const { name } of original
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    )
    .all()) {
    for (const row of original.prepare(`SELECT * FROM ${name}`).all())
      copy
        .prepare(
          `INSERT INTO ${name}(${Object.keys(row).join(",")}) VALUES(${Object.keys(
            row,
          )
            .map(() => "?")
            .join(",")})`,
        )
        .run(...Object.values(row));
  }
  for (const { sql } of objects.filter((o) =>
    o.sql.startsWith("CREATE TRIGGER"),
  ))
    copy.exec(sql);
  return copy;
}
async function fixture(t, options = {}) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON");
  db.exec(schema);
  if (options.fixedHistory) seedFixedHeaders(db);
  db.exec(api.learningErasureSetup.join(";\n"));
  const owner = crypto.randomUUID(),
    other = crypto.randomUUID(),
    token = "v2." + crypto.randomUUID().replaceAll("-", "").repeat(2);
  const time = Date.now();
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  run(
    "INSERT INTO auth_users VALUES(?,?,'synthetic','user',?)",
    owner,
    "provest",
    time,
  );
  run(
    "INSERT INTO auth_users VALUES(?,?,'synthetic','user',?)",
    other,
    "fixture_other",
    time,
  );
  run(
    "INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)",
    await api.tokenHash(token),
    owner,
    time,
    time,
    time + 600000,
  );
  run("INSERT INTO platform_owner VALUES(1,?,'owner-synthetic')", owner);
  run(
    "INSERT INTO private_learning_erasure_access VALUES(?,?,?)",
    owner,
    crypto.randomUUID(),
    time + 600000,
  );
  run(
    "INSERT INTO retained_materials VALUES('course',?)",
    JSON.stringify({ text: secret }),
  );
  run(
    "INSERT INTO ai_daily_usage VALUES('bill',?)",
    JSON.stringify({ charged: 123, reservation: 456 }),
  );
  function addSession({
    mode = "recall",
    account = owner,
    state = "active",
    job = null,
    basis,
    report = true,
  } = {}) {
    const id = crypto.randomUUID(),
      revision = crypto.randomUUID(),
      answerId = crypto.randomUUID();
    const createdAt = new Date(time).toISOString();
    const payload = {
      ownerId: account,
      sessionId: id,
      revision,
      state,
      createdAt,
      updatedAt: createdAt,
      source: { text: secret },
      answers: [
        {
          answerId,
          text: secret,
          grade: report ? { report: { text: secret } } : null,
        },
      ],
      job,
      ...(mode !== null ? { mode } : {}),
      ...(basis ? { guided: { basis: { sessionId: basis } } } : {}),
    };
    run(
      "INSERT INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)",
      account,
      id,
      revision,
      state,
      createdAt,
      createdAt,
      JSON.stringify(payload),
    );
    const op = crypto.randomUUID();
    const receipt = {
      status: "saved",
      operationId: op,
      requestHash: "a".repeat(64),
      sessionId: id,
      revision,
    };
    run(
      "INSERT INTO private_learning_operations VALUES(?,?,?,?,?,?,?,?)",
      account,
      "answer",
      op,
      "a".repeat(64),
      id,
      revision,
      JSON.stringify(receipt),
      JSON.stringify({ version: 1, session: payload }),
    );
    const projection = crypto.randomUUID();
    run(
      "INSERT INTO private_learning_mastery VALUES(?,?,?,?,?)",
      account,
      projection,
      revision,
      id,
      JSON.stringify({
        ownerId: account,
        key: projection,
        revision,
        sessionId: id,
        text: secret,
      }),
    );
    const attempt = crypto.randomUUID();
    run(
      "INSERT INTO private_learning_model_calls VALUES(?,?,?,?,?)",
      attempt,
      account,
      id,
      "complete",
      JSON.stringify({
        version: 1,
        start: {
          attemptId: attempt,
          ownerId: account,
          resource: { kind: "learning_session", id },
        },
        historicalCost: 123,
      }),
    );
    return { id, revision, answerId, payload, op, account };
  }
  const target = addSession();
  const preserved = addSession({ account: other });
  let DB = sqliteD1(db);
  if (options.native) {
    const { Miniflare } = require("miniflare");
    const mf = new Miniflare({
      modules: true,
      script: 'export default {fetch(){return new Response("synthetic")}}',
      compatibilityDate: "2026-05-22",
      d1Databases: { DB: "erasure-synthetic" },
      d1Persist: false,
    });
    t.after(() => mf.dispose());
    DB = await mf.getD1Database("DB");
    const objects = db
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid",
      )
      .all();
    await DB.batch(
      objects
        .filter(({ sql }) => !sql.startsWith("CREATE TRIGGER"))
        .map(({ sql }) => DB.prepare(sql)),
    );
    for (const { name } of db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'",
      )
      .all()) {
      for (const row of db.prepare(`SELECT * FROM ${name}`).all())
        await DB.prepare(
          `INSERT INTO ${name}(${Object.keys(row).join(",")}) VALUES(${Object.keys(
            row,
          )
            .map(() => "?")
            .join(",")})`,
        )
          .bind(...Object.values(row))
          .run();
    }
    await DB.batch(
      objects
        .filter(({ sql }) => sql.startsWith("CREATE TRIGGER"))
        .map(({ sql }) => DB.prepare(sql)),
    );
  }
  const env = {
    DB,
    ACCOUNTS_ENABLED: "true",
    STAGE2_ACCESS_ENABLED: "true",
    LEARNING_ERASURE_ENABLED: options.enabled === false ? undefined : "true",
  };
  const assembly = api.createStage2AccessAssembly(env);
  const request = async (
    name,
    {
      method = "GET",
      body,
      csrf = true,
      origin = "https://synthetic.invalid",
      cookie = token,
      query = "",
    } = {},
  ) =>
    assembly.request(
      new Request(
        "https://synthetic.invalid/api/local/v2/learning-erasure/" +
          name +
          query,
        {
          method,
          headers: {
            Cookie: "__Host-workbench=" + cookie,
            Origin: origin,
            ...(csrf
              ? { "X-Workbench-CSRF": await api.tokenHash("csrf:" + cookie) }
              : {}),
            ...(body !== undefined
              ? { "Content-Type": "application/json" }
              : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        },
      ),
    );
  const principal = await assembly.identity.resolve(
    new Request(
      "https://synthetic.invalid/api/local/v2/learning-erasure/preview",
      { headers: { Cookie: "__Host-workbench=" + token } },
    ),
  );
  const service = api.createLearningErasure(DB, assembly.identity);
  const preview = (selected = ["recall"]) =>
    service.preview(principal, { ownerId: owner, categories: selected });
  const confirm = (plan) => ({
    ownerId: owner,
    planId: plan.planId,
    planHash: plan.planHash,
    confirmation: plan.confirmation,
  });
  const execute = (plan) => service.execute(principal, confirm(plan));
  const rows = (table) =>
    db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  const preservedTables = [
    "auth_users",
    "platform_owner",
    "ai_daily_usage",
    "retained_materials",
    "private_learning_model_calls",
  ];
  const before = Object.fromEntries(
    preservedTables.map((name) => [name, rows(name)]),
  );
  const unchanged = () => {
    for (const name of preservedTables)
      assert.deepEqual(rows(name), before[name], name);
  };
  return {
    db,
    DB,
    run,
    rows,
    owner,
    other,
    target,
    preserved,
    token,
    env,
    assembly,
    principal,
    service,
    addSession,
    request,
    preview,
    confirm,
    execute,
    unchanged,
  };
}
const rejects = (action, code) =>
  assert.rejects(action, (e) => e.code === code);

test("authorized native provest preview is exact, content-free, read-only for learning rows; modes never guessed", async (t) => {
  const f = await fixture(t);
  for (const mode of ["mastery", "drill", "understanding", null, "new-mode"])
    f.addSession({ mode, state: "archived" });
  const before = [
    f.rows("private_learning_sessions"),
    f.rows("private_learning_operations"),
    f.rows("private_learning_mastery"),
  ];
  const catalog = await f.service.accounts(f.principal);
  assert.deepEqual(catalog.accounts, [
    { ownerId: f.owner, username: "provest" },
  ]);
  assert.deepEqual(
    Object.fromEntries(catalog.categories.map((r) => [r.category, r.count])),
    { recall: 1, legacy_mastery: 1, drill: 1, understanding: 1, unknown: 2 },
  );
  const p = await f.preview();
  assert.equal(p.executable, true);
  assert.deepEqual(p.counts, {
    sessions: 1,
    answers: 1,
    reports: 1,
    evidenceSnapshots: 1,
    evidenceAnswerCopies: 1,
    evidenceReportCopies: 1,
    projections: 1,
    preservedModelCalls: 1,
    unknownModelCalls: 0,
    pendingModelCalls: 0,
    incomingLinks: 0,
    taskLinks: 0,
  });
  assert.deepEqual(
    [
      f.rows("private_learning_sessions"),
      f.rows("private_learning_operations"),
      f.rows("private_learning_mastery"),
    ],
    before,
  );
  assert.equal(JSON.stringify(p).includes(secret), false);
  assert.equal(
    JSON.stringify(f.rows("private_learning_erasure_plans")).includes(secret),
    false,
  );
  assert.match(p.warning, /备份/);
  const unknown = await f.preview(["unknown"]);
  assert.equal(unknown.counts.sessions, 2);
  assert.ok(unknown.sessions.every((s) => s.category === "unknown"));
});

test("permanent erase is atomic, retains billing/materials/other account, immutable audit and idempotent receipt", async (t) => {
  const f = await fixture(t);
  const p = await f.preview();
  const result = await f.execute(p);
  assert.equal(result.status, "erased");
  assert.deepEqual(await f.execute(p), result);
  assert.deepEqual(
    await f.service.receipt(f.principal, {
      ownerId: f.owner,
      planId: p.planId,
    }),
    result,
  );
  const current = f
    .rows("private_learning_sessions")
    .find((s) => s.session_id === f.target.id);
  assert.equal(JSON.parse(current.payload).erased, true);
  assert.equal(current.state, "archived");
  assert.equal(current.payload.includes(secret), false);
  assert.equal(
    f
      .rows("private_learning_operations")
      .find((s) => s.session_id === f.target.id)
      .evidence.includes(secret),
    false,
  );
  assert.deepEqual(
    f
      .rows("private_learning_sessions")
      .find((s) => s.session_id === f.preserved.id).payload,
    JSON.stringify(f.preserved.payload),
  );
  assert.equal(
    f.rows("private_learning_mastery").filter((s) => s.owner_id === f.owner)
      .length,
    0,
  );
  f.unchanged();
  assert.equal(f.rows("private_learning_erasure_plans").length, 1);
  for (const sql of [
    "UPDATE private_learning_erasure_plans SET receipt=NULL",
    "DELETE FROM private_learning_erasure_plans",
    "INSERT OR REPLACE INTO private_learning_erasure_plans SELECT * FROM private_learning_erasure_plans",
  ])
    assert.throws(() => f.db.exec(sql), /immutable/);
  assert.throws(
    () => f.run("UPDATE private_learning_operations SET evidence=evidence"),
    /immutable|erased/,
  );
});

test("default off, missing schema and missing/expired explicit per-account grant fail closed", async (t) => {
  const f = await fixture(t, { enabled: false });
  assert.equal((await f.request("accounts")).status, 503);
  f.run("DELETE FROM private_learning_erasure_access");
  await rejects(() => f.preview(), "FORBIDDEN");
  f.run(
    "INSERT INTO private_learning_erasure_access VALUES(?,?,?)",
    f.owner,
    crypto.randomUUID(),
    Date.now() - 1,
  );
  await rejects(() => f.preview(), "FORBIDDEN");
  f.db.exec("DROP TRIGGER learning_erasure_operations_insert");
  await rejects(() => f.preview(), "UNAVAILABLE");
  assert.equal(f.rows("private_learning_erasure_plans").length, 0);
});

test("owner cannot erase another account or use a copied client principal", async (t) => {
  const f = await fixture(t);
  await rejects(
    () =>
      f.service.preview(f.principal, {
        ownerId: f.other,
        categories: ["recall"],
      }),
    "FORBIDDEN",
  );
  await rejects(
    () =>
      f.service.preview(
        { ...f.principal },
        { ownerId: f.owner, categories: ["recall"] },
      ),
    "FORBIDDEN",
  );
  const p = await f.preview();
  await rejects(
    () => f.service.execute(f.principal, { ...f.confirm(p), ownerId: f.other }),
    "FORBIDDEN",
  );
  assert.equal(f.rows("private_learning_erasure_plans")[0].receipt, null);
});

test("ordinary synthetic account needs its own grant and has identical self-only erasure", async (t) => {
  const f = await fixture(t),
    cookie = "v2." + "d".repeat(64),
    time = Date.now();
  f.run(
    "INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)",
    await api.tokenHash(cookie),
    f.other,
    time,
    time,
    time + 600000,
  );
  const body = { ownerId: f.other, categories: ["recall"] };
  assert.equal(
    (await f.request("preview", { method: "POST", cookie, body })).status,
    403,
  );
  f.run(
    "INSERT INTO private_learning_erasure_access VALUES(?,?,?)",
    f.other,
    crypto.randomUUID(),
    time + 600000,
  );
  const response = await f.request("preview", { method: "POST", cookie, body });
  assert.equal(response.status, 200);
  const p = await response.json();
  assert.equal(p.sessions[0].sessionId, f.preserved.id);
  assert.equal(
    (
      await f.request("execute", {
        method: "POST",
        cookie,
        body: { ...f.confirm(p), ownerId: f.other },
      })
    ).status,
    200,
  );
  assert.equal(
    f
      .rows("private_learning_sessions")
      .find((s) => s.session_id === f.target.id).payload,
    JSON.stringify(f.target.payload),
  );
});

test("revocation after preview and fresh reauthorization do not revive the old plan", async (t) => {
  const f = await fixture(t),
    p = await f.preview();
  f.run(
    "DELETE FROM private_learning_erasure_access WHERE owner_id=?",
    f.owner,
  );
  await rejects(() => f.execute(p), "FORBIDDEN");
  assert.deepEqual(
    await f.service.receipt(f.principal, {
      ownerId: f.owner,
      planId: p.planId,
    }),
    { status: "not-executed", planId: p.planId },
  );
  f.run(
    "INSERT INTO private_learning_erasure_access VALUES(?,?,?)",
    f.owner,
    crypto.randomUUID(),
    Date.now() + 600000,
  );
  await rejects(() => f.execute(p), "FORBIDDEN");
  assert.equal((await f.execute(await f.preview())).status, "erased");
});

test("HTTP uses native authentication, exact methods/strict DTO, CSRF and Origin; no SQL/target widening", async (t) => {
  const f = await fixture(t);
  const body = { ownerId: f.owner, categories: ["recall"] };
  assert.equal(
    (await f.request("accounts", { cookie: "invalid" })).status,
    401,
  );
  for (const opts of [
    { csrf: false },
    { origin: "https://hostile.invalid" },
    { body: { ...body, sql: "DELETE FROM anything" } },
    { body: { ...body, categories: ["*"] } },
    { body: { ...body, categories: ["recall", "recall"] } },
  ]) {
    const response = await f.request("preview", {
      method: "POST",
      body,
      ...opts,
    });
    assert.ok([403, 422].includes(response.status), await response.text());
  }
  assert.equal((await f.request("execute")).status, 404);
  assert.equal(
    (
      await f.request("preview", {
        method: "POST",
        body,
        query: "?ownerId=ignored",
      })
    ).status,
    422,
  );
  const response = await f.request("preview", { method: "POST", body });
  assert.equal(response.status, 200, await response.clone().text());
  const p = await response.json();
  assert.match(response.headers.get("Cache-Control"), /no-store/);
  assert.equal(
    (await f.request("execute", { method: "POST", body: f.confirm(p) })).status,
    200,
  );
});

test("every execution needs exact per-plan irreversible confirmation; new browser session cannot reuse it", async (t) => {
  const f = await fixture(t),
    p = await f.preview();
  for (const value of [
    { confirmation: "yes" },
    { confirmation: "" },
    { planHash: "b".repeat(64) },
    { planId: crypto.randomUUID() },
  ])
    await assert.rejects(() =>
      f.service.execute(f.principal, { ...f.confirm(p), ...value }),
    );
  const newToken = "v2." + "e".repeat(64),
    time = Date.now();
  f.run(
    "INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)",
    await api.tokenHash(newToken),
    f.owner,
    time,
    time,
    time + 600000,
  );
  const response = await f.request("execute", {
    method: "POST",
    body: f.confirm(p),
    cookie: newToken,
  });
  assert.equal(response.status, 403);
  assert.equal(f.rows("private_learning_erasure_plans")[0].receipt, null);
});

for (const [name, change] of [
  [
    "target revision",
    (f) => {
      const r = crypto.randomUUID();
      f.run(
        "UPDATE private_learning_sessions SET revision=?,payload=json_set(payload,'$.revision',?) WHERE session_id=?",
        r,
        r,
        f.target.id,
      );
    },
  ],
  [
    "payload without revision",
    (f) =>
      f.run(
        "UPDATE private_learning_sessions SET payload=json_set(payload,'$.answers[0].text','changed') WHERE session_id=?",
        f.target.id,
      ),
  ],
  ["new target", (f) => f.addSession()],
  [
    "new external relation",
    (f) => f.addSession({ mode: "drill", basis: f.target.id }),
  ],
  [
    "new task relation",
    (f) =>
      f.run(
        "INSERT INTO workbench_snapshot VALUES(?,?)",
        "site-tasks:" + f.owner,
        JSON.stringify({ tasks: [{ id: "site_" + f.target.answerId }] }),
      ),
  ],
  [
    "projection changed",
    (f) =>
      f.run(
        "UPDATE private_learning_mastery SET payload=json_set(payload,'$.extra',1) WHERE owner_id=?",
        f.owner,
      ),
  ],
  [
    "billing changed",
    (f) =>
      f.run(
        "UPDATE private_learning_model_calls SET payload=json_set(payload,'$.historicalCost',321) WHERE owner_id=?",
        f.owner,
      ),
  ],
  [
    "access revision",
    (f) =>
      f.run(
        "UPDATE private_learning_erasure_access SET revision=?",
        crypto.randomUUID(),
      ),
  ],
  [
    "owner revision",
    (f) => f.run("UPDATE platform_owner SET revision='changed'"),
  ],
  ["revoked native session", (f) => f.run("DELETE FROM auth_sessions")],
])
  test(`stale plan rejects ${name}`, async (t) => {
    const f = await fixture(t),
      p = await f.preview();
    change(f);
    const before = f.rows("private_learning_sessions");
    await assert.rejects(() => f.execute(p));
    assert.deepEqual(f.rows("private_learning_sessions"), before);
    assert.equal(f.rows("private_learning_erasure_plans")[0].receipt, null);
  });

for (const [name, job, state] of [
  ["queued", { state: "queued" }, "complete"],
  ["running", { state: "running" }, "complete"],
  ["validated", { state: "validated" }, "complete"],
  ["unknown job", { state: "unknown" }, "complete"],
  ["unrecognized job", { state: "future" }, "complete"],
  [
    "cancelled possibly sent",
    { state: "cancelled", delivery: "possibly_sent" },
    "complete",
  ],
  ["pending ledger", null, "pending"],
  ["unknown ledger", null, "unknown"],
])
  test(`previews block unsettled background: ${name}`, async (t) => {
    const f = await fixture(t);
    f.run(
      "UPDATE private_learning_sessions SET payload=json_set(payload,'$.job',json(?)) WHERE session_id=?",
      JSON.stringify(job),
      f.target.id,
    );
    f.run(
      "UPDATE private_learning_model_calls SET state=? WHERE owner_id=?",
      state,
      f.owner,
    );
    const p = await f.preview();
    assert.equal(p.executable, false);
    assert.ok(p.blockers.some((s) => s.endsWith("UNSETTLED")));
    await rejects(() => f.execute(p), "REVISION_CONFLICT");
    assert.equal(f.rows("private_learning_erasure_plans")[0].receipt, null);
  });

test("linked drill/task blocks; selecting both parent and drill clears only selected records", async (t) => {
  const f = await fixture(t);
  f.addSession({ mode: "drill", basis: f.target.id });
  const p = await f.preview();
  assert.deepEqual(p.blockers, ["RELATED_RECORDS_OUTSIDE_PLAN"]);
  await rejects(() => f.execute(p), "REVISION_CONFLICT");
  const together = await f.preview(["drill", "recall"]);
  assert.equal(together.executable, true);
  assert.equal((await f.execute(together)).counts.sessions, 2);
});

test("foreign-account reference is counted without disclosing that account's metadata", async (t) => {
  const f = await fixture(t);
  f.addSession({ account: f.other, mode: "drill", basis: f.target.id });
  const p = await f.preview();
  assert.equal(p.counts.incomingLinks, 1);
  assert.equal(JSON.stringify(p).includes(f.other), false);
  await rejects(() => f.execute(p), "REVISION_CONFLICT");
});

test("in-transaction recheck catches change after server preflight", async (t) => {
  const f = await fixture(t),
    p = await f.preview();
  const original = f.DB.batch.bind(f.DB);
  let changed = false;
  f.DB.batch = async (statements) => {
    if (!changed && statements.some((s) => /DROP TRIGGER/.test(s.sql))) {
      changed = true;
      f.addSession({ mode: "drill", basis: f.target.id });
    }
    return original(statements);
  };
  await rejects(() => f.execute(p), "REVISION_CONFLICT");
  assert.equal(f.rows("private_learning_erasure_plans")[0].receipt, null);
  assert.ok(
    f
      .rows("private_learning_operations")
      .every((o) => o.evidence.includes(secret)),
  );
});

for (const stage of [
  "redact",
  "projection",
  "session",
  "receipt",
  "guard restore",
])
  test(`failure rolls back all bodies/receipt/guards at ${stage}`, async (t) => {
    const f = await fixture(t),
      p = await f.preview();
    const before = [
      f.rows("private_learning_sessions"),
      f.rows("private_learning_operations"),
      f.rows("private_learning_mastery"),
    ];
    const trigger =
      stage === "redact"
        ? "CREATE TRIGGER fail_write BEFORE UPDATE ON private_learning_operations BEGIN SELECT RAISE(ABORT,'synthetic-fault'); END"
        : stage === "projection"
          ? "CREATE TRIGGER fail_write BEFORE DELETE ON private_learning_mastery BEGIN SELECT RAISE(ABORT,'synthetic-fault'); END"
          : stage === "session"
            ? "CREATE TRIGGER fail_write BEFORE UPDATE ON private_learning_sessions BEGIN SELECT RAISE(IGNORE); END"
            : stage === "receipt"
              ? "CREATE TRIGGER fail_write BEFORE UPDATE ON private_learning_erasure_plans BEGIN SELECT RAISE(IGNORE); END"
              : null;
    if (trigger) f.db.exec(trigger);
    if (stage === "guard restore") {
      const batch = f.DB.batch.bind(f.DB);
      f.DB.batch = (statements) =>
        batch(
          statements.map((s) =>
            s.sql === api.operationUpdateGuard
              ? f.DB.prepare("SELECT json('synthetic-fault')")
              : s,
          ),
        );
    }
    await rejects(() => f.execute(p), "REVISION_CONFLICT");
    assert.deepEqual(
      [
        f.rows("private_learning_sessions"),
        f.rows("private_learning_operations"),
        f.rows("private_learning_mastery"),
      ],
      before,
    );
    assert.equal(f.rows("private_learning_erasure_plans")[0].receipt, null);
    assert.throws(
      () => f.run("UPDATE private_learning_operations SET evidence=evidence"),
      /immutable|synthetic-fault/,
    );
    f.unchanged();
  });

test("lost batch response reads stable receipt, never resends deletion or billing", async (t) => {
  const f = await fixture(t),
    p = await f.preview(),
    original = f.DB.batch.bind(f.DB);
  let batches = 0;
  f.DB.batch = async (statements) => {
    const r = await original(statements);
    if (statements.some((s) => /DROP TRIGGER/.test(s.sql))) {
      batches++;
      throw Error("synthetic lost response");
    }
    return r;
  };
  const r = await f.execute(p);
  assert.equal(r.status, "erased");
  assert.deepEqual(await f.execute(p), r);
  assert.equal(batches, 1);
  f.unchanged();
});

test("tombstones reject old-code restore/replace/delete and recreating operation/projection/model work", async (t) => {
  const f = await fixture(t),
    p = await f.preview();
  await f.execute(p);
  assert.throws(
    () =>
      f.run(
        "UPDATE private_learning_sessions SET payload=? WHERE session_id=?",
        JSON.stringify(f.target.payload),
        f.target.id,
      ),
    /erased/,
  );
  assert.throws(
    () =>
      f.run(
        "DELETE FROM private_learning_sessions WHERE session_id=?",
        f.target.id,
      ),
    /erased/,
  );
  const row = f
    .rows("private_learning_sessions")
    .find((s) => s.session_id === f.target.id);
  assert.throws(
    () =>
      f.run(
        "INSERT OR REPLACE INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)",
        ...Object.values(row),
      ),
    /erased/,
  );
  const old = f
    .rows("private_learning_operations")
    .find((s) => s.session_id === f.target.id);
  assert.throws(
    () =>
      f.run(
        "INSERT INTO private_learning_operations VALUES(?,?,?,?,?,?,?,?)",
        old.owner_id,
        "old-code",
        crypto.randomUUID(),
        old.request_hash,
        old.session_id,
        crypto.randomUUID(),
        old.receipt,
        JSON.stringify({ version: 1, session: f.target.payload }),
      ),
    /erased/,
  );
  const key = crypto.randomUUID();
  assert.throws(
    () =>
      f.run(
        "INSERT INTO private_learning_mastery VALUES(?,?,?,?,?)",
        f.owner,
        key,
        row.revision,
        f.target.id,
        JSON.stringify({
          ownerId: f.owner,
          key,
          revision: row.revision,
          sessionId: f.target.id,
        }),
      ),
    /erased/,
  );
  const attempt = crypto.randomUUID();
  assert.throws(
    () =>
      f.run(
        "INSERT INTO private_learning_model_calls VALUES(?,?,?,?,?)",
        attempt,
        f.owner,
        f.target.id,
        "pending",
        JSON.stringify({
          version: 1,
          start: {
            attemptId: attempt,
            ownerId: f.owner,
            resource: { kind: "learning_session", id: f.target.id },
          },
        }),
      ),
    /erased/,
  );
  const repo = new api.D1LearningRepository(f.DB);
  assert.equal(await repo.session(f.owner, f.target.id), null);
  await assert.rejects(
    () => repo.operation(f.owner, "answer", f.target.op),
    (e) => e.code === "NOT_FOUND",
  );
});

test("UPDATE OR REPLACE from a bare live session cannot collide with and restore a tombstone", async (t) => {
  const f = await fixture(t);
  await f.execute(await f.preview());
  const id = crypto.randomUUID(),
    revision = crypto.randomUUID();
  const value = { ...f.target.payload, sessionId: id, revision };
  f.run(
    "INSERT INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)",
    f.owner,
    id,
    revision,
    "active",
    value.createdAt,
    value.updatedAt,
    JSON.stringify(value),
  );
  assert.throws(
    () =>
      f.run(
        "UPDATE OR REPLACE private_learning_sessions SET session_id=?,payload=json_set(payload,'$.sessionId',?) WHERE session_id=?",
        f.target.id,
        f.target.id,
        id,
      ),
    /erased/,
  );
  const target = f
    .rows("private_learning_sessions")
    .find((s) => s.session_id === f.target.id);
  assert.equal(JSON.parse(target.payload).erased, true);
  assert.equal(target.payload.includes(secret), false);
  assert.equal(
    f.rows("private_learning_sessions").some((s) => s.session_id === id),
    true,
  );
});

test("Miniflare native D1 executes dynamic trigger DDL atomically and preserves immutable audit", async (t) => {
  const f = await fixture(t, { native: true });
  const p = await f.preview();
  assert.equal((await f.execute(p)).status, "erased");
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT json_extract(payload,'$.erased') AS erased FROM private_learning_sessions WHERE session_id=?",
      )
        .bind(f.target.id)
        .first()
    ).erased,
    1,
  );
  assert.equal((await f.execute(p)).status, "erased");
  await assert.rejects(
    () =>
      f.DB.prepare(
        "UPDATE private_learning_operations SET evidence=evidence",
      ).run(),
    /immutable|erased/,
  );
});

test("expired plan, shared writer lease and maintenance all refuse execution", async (t) => {
  const f = await fixture(t),
    p = await f.preview();
  f.run(
    "INSERT INTO study_writer_lease VALUES('study','synthetic-release',?)",
    Date.now() + 60000,
  );
  await rejects(() => f.execute(p), "REVISION_CONFLICT");
  f.run("DELETE FROM study_writer_lease");
  f.run(
    "INSERT INTO task_sync_state VALUES('site:maintenance',?)",
    JSON.stringify({ enabled: true }),
  );
  await rejects(() => f.execute(p), "REVISION_CONFLICT");
  f.run("DELETE FROM task_sync_state");
  // SQL time controls expiry; a short-lived fixture access grant bounds the
  // plan deadline so no two-minute test sleep or production clock is needed.
  f.run(
    "UPDATE private_learning_erasure_access SET expires_ms=?",
    Date.now() + 150,
  );
  const expiring = await f.preview();
  await new Promise((resolve) => setTimeout(resolve, 180));
  await rejects(() => f.execute(expiring), "FORBIDDEN");
  assert.ok(
    f.rows("private_learning_erasure_plans").every((r) => r.receipt === null),
  );
});

test("fresh preview supersedes unexecuted plan; parallel retries yield one immutable receipt", async (t) => {
  const f = await fixture(t),
    p = await f.preview(),
    second = await f.preview();
  await rejects(() => f.execute(p), "FORBIDDEN");
  const [left, right] = await Promise.all([
    f.execute(second),
    f.execute(second),
  ]);
  assert.deepEqual(left, right);
  assert.equal(
    f.rows("private_learning_erasure_plans").filter((r) => r.receipt !== null)
      .length,
    1,
  );
  f.unchanged();
});

test("repeated and different-browser previews retain one pending plan without removing completed receipts", async (t) => {
  const f = await fixture(t),
    original = await f.preview();
  for (let i = 0; i < 20; i++) await f.preview();
  assert.equal(f.rows("private_learning_erasure_plans").length, 1);
  await rejects(() => f.execute(original), "FORBIDDEN");
  const pending = await f.preview(),
    cookie = "v2." + "f".repeat(64),
    time = Date.now();
  f.run(
    "INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)",
    await api.tokenHash(cookie),
    f.owner,
    time,
    time,
    time + 600000,
  );
  const response = await f.request("preview", {
    method: "POST",
    cookie,
    body: { ownerId: f.owner, categories: ["recall"] },
  });
  assert.equal(response.status, 200);
  const newest = await response.json();
  await rejects(() => f.execute(pending), "FORBIDDEN");
  assert.equal(
    (
      await f.request("execute", {
        method: "POST",
        cookie,
        body: f.confirm(newest),
      })
    ).status,
    200,
  );
  const receipt = f.rows("private_learning_erasure_plans")[0].receipt;
  await f.preview(["unknown"]);
  assert.equal(
    f.rows("private_learning_erasure_plans").filter((r) => r.receipt === null)
      .length,
    1,
  );
  assert.equal(
    f
      .rows("private_learning_erasure_plans")
      .find((r) => r.plan_id === newest.planId).receipt,
    receipt,
  );
});

for (const first of ["preview", "execute"])
  test(`preview/execute race: ${first} commits first without widening a plan`, async (t) => {
    const f = await fixture(t),
      p = await f.preview(),
      original = f.DB.batch.bind(f.DB);
    let raced = false;
    if (first === "preview") {
      f.DB.batch = async (statements) => {
        if (!raced && statements.some((s) => /DROP TRIGGER/.test(s.sql))) {
          raced = true;
          await f.preview();
        }
        return original(statements);
      };
      await rejects(() => f.execute(p), "REVISION_CONFLICT");
      assert.equal(
        f
          .rows("private_learning_sessions")
          .find((s) => s.session_id === f.target.id).payload,
        JSON.stringify(f.target.payload),
      );
      assert.equal(f.rows("private_learning_erasure_plans").length, 1);
      assert.equal(f.rows("private_learning_erasure_plans")[0].receipt, null);
    } else {
      f.DB.batch = async (statements) => {
        if (
          !raced &&
          statements.some((s) =>
            /DELETE FROM private_learning_erasure_plans/.test(s.sql),
          )
        ) {
          raced = true;
          await f.execute(p);
        }
        return original(statements);
      };
      await assert.rejects(() => f.preview());
      assert.equal(f.rows("private_learning_erasure_plans").length, 1);
      assert.equal(
        JSON.parse(f.rows("private_learning_erasure_plans")[0].receipt).status,
        "erased",
      );
    }
    f.unchanged();
  });

test("historical erased-session billing can reconcile without enabling new calls or reparenting", async (t) => {
  const f = await fixture(t);
  // Model the pre-existing fixed-erasure state using only a random fixture
  // session and synthetic financial metadata; never execute its old command.
  f.run(
    "UPDATE private_learning_sessions SET payload=json_set(payload,'$.erased',json('true')) WHERE session_id=?",
    f.target.id,
  );
  const call = f
    .rows("private_learning_model_calls")
    .find((r) => r.session_id === f.target.id);
  f.run(
    "UPDATE private_learning_model_calls SET state='unknown' WHERE attempt_id=?",
    call.attempt_id,
  );
  f.run(
    "UPDATE private_learning_model_calls SET state='complete',payload=json_set(payload,'$.historicalCost',321) WHERE attempt_id=?",
    call.attempt_id,
  );
  assert.equal(
    JSON.parse(
      f
        .rows("private_learning_model_calls")
        .find((r) => r.attempt_id === call.attempt_id).payload,
    ).historicalCost,
    321,
  );
  assert.throws(
    () =>
      f.run(
        "INSERT OR REPLACE INTO private_learning_model_calls VALUES(?,?,?,?,?)",
        call.attempt_id,
        f.other,
        f.preserved.id,
        "complete",
        JSON.stringify({
          version: 1,
          start: {
            attemptId: call.attempt_id,
            ownerId: f.other,
            resource: { kind: "learning_session", id: f.preserved.id },
          },
        }),
      ),
    /erased/,
  );
  for (const [sql, value] of [
    ["attempt_id", crypto.randomUUID()],
    ["session_id", f.preserved.id],
    ["owner_id", f.other],
  ])
    assert.throws(
      () =>
        f.run(
          `UPDATE private_learning_model_calls SET ${sql}=? WHERE attempt_id=?`,
          value,
          call.attempt_id,
        ),
      /erased/,
    );
  const next = crypto.randomUUID();
  const liveCall = f
    .rows("private_learning_model_calls")
    .find((r) => r.session_id === f.preserved.id);
  assert.throws(
    () =>
      f.run(
        "UPDATE OR REPLACE private_learning_model_calls SET attempt_id=?,payload=json_set(payload,'$.start.attemptId',?) WHERE attempt_id=?",
        call.attempt_id,
        call.attempt_id,
        liveCall.attempt_id,
      ),
    /erased/,
  );
  assert.throws(
    () =>
      f.run(
        "INSERT INTO private_learning_model_calls VALUES(?,?,?,?,?)",
        next,
        f.owner,
        f.target.id,
        "pending",
        JSON.stringify({
          version: 1,
          start: {
            attemptId: next,
            ownerId: f.owner,
            resource: { kind: "learning_session", id: f.target.id },
          },
        }),
      ),
    /erased/,
  );
});

test("plan deadline expiring after preflight rolls back despite still-valid account/session grants", async (t) => {
  const f = await fixture(t);
  const prepare = f.DB.prepare.bind(f.DB);
  // Move only the fixture preview's creation clock near the end of its two
  // minutes. Execution and the atomic SQL gate use the real database clock.
  f.DB.prepare = (sql) => {
    const wrap = (s) => ({
      ...s,
      bind(...args) {
        return wrap(s.bind(...args));
      },
      async first() {
        const row = await s.first();
        if (sql.includes("AS now_ms FROM private_learning_erasure_access"))
          row.now_ms = Date.now() - 119500;
        return row;
      },
    });
    return wrap(prepare(sql));
  };
  const p = await f.preview();
  f.DB.prepare = prepare;
  const batch = f.DB.batch.bind(f.DB);
  f.DB.batch = async (statements) => {
    if (statements.some((s) => /DROP TRIGGER/.test(s.sql)))
      await new Promise((resolve) =>
        setTimeout(
          resolve,
          Math.max(0, Date.parse(p.expiresAt) - Date.now() + 50),
        ),
      );
    return batch(statements);
  };
  await rejects(() => f.execute(p), "REVISION_CONFLICT");
  assert.ok(
    f.rows("private_learning_erasure_access")[0].expires_ms > Date.now(),
  );
  assert.equal(f.rows("private_learning_erasure_plans")[0].receipt, null);
  assert.equal(
    f
      .rows("private_learning_sessions")
      .find((s) => s.session_id === f.target.id).payload,
    JSON.stringify(f.target.payload),
  );
});

test("schema mutation after preflight aborts before guard replacement", async (t) => {
  const f = await fixture(t),
    p = await f.preview(),
    original = f.DB.batch.bind(f.DB);
  f.DB.batch = (statements) => {
    if (statements.some((s) => /DROP TRIGGER/.test(s.sql)))
      f.db.exec("DROP TRIGGER learning_erasure_session_replace");
    return original(statements);
  };
  await rejects(() => f.execute(p), "REVISION_CONFLICT");
  assert.equal(f.rows("private_learning_erasure_plans")[0].receipt, null);
  assert.equal(
    f
      .rows("private_learning_sessions")
      .find((s) => s.session_id === f.target.id).payload,
    JSON.stringify(f.target.payload),
  );
});

test("new historical snapshot is detected even with unchanged session revision", async (t) => {
  const f = await fixture(t),
    p = await f.preview();
  const op = crypto.randomUUID(),
    revision = crypto.randomUUID();
  f.run(
    "INSERT INTO private_learning_operations VALUES(?,?,?,?,?,?,?,?)",
    f.owner,
    "prior-version",
    op,
    "c".repeat(64),
    f.target.id,
    revision,
    JSON.stringify({
      status: "saved",
      operationId: op,
      requestHash: "c".repeat(64),
      sessionId: f.target.id,
      revision,
    }),
    JSON.stringify({ version: 1, session: { ...f.target.payload, revision } }),
  );
  await rejects(() => f.execute(p), "REVISION_CONFLICT");
  const updated = await f.preview();
  assert.equal(updated.counts.evidenceSnapshots, 2);
  assert.equal(updated.counts.evidenceAnswerCopies, 2);
  await f.execute(updated);
  assert.ok(
    f
      .rows("private_learning_operations")
      .filter((r) => r.owner_id === f.owner)
      .every((r) => !r.evidence.includes(secret)),
  );
});

test("oversized and empty selection never silently truncate into executable plans", async (t) => {
  const f = await fixture(t);
  const empty = await f.preview(["understanding"]);
  assert.deepEqual(empty.blockers, ["EMPTY_SELECTION"]);
  await rejects(() => f.execute(empty), "REVISION_CONFLICT");
  for (let i = 0; i < 100; i++) f.addSession();
  await rejects(() => f.preview(), "INVALID_INPUT");
  assert.equal(f.rows("private_learning_erasure_plans").length, 1);
});

test("restoring an older database fails externally retained erasure verification; current tombstones pass", async (t) => {
  const f = await fixture(t, { fixedHistory: true }),
    p = await f.preview();
  // A complete isolated pre-erasure copy includes its otherwise valid schema.
  const older = restoredFixture(t, f.db);
  await f.execute(p);
  const retained = await api.captureLearningErasureRetention(f.DB);
  assert.equal(retained.length, 2);
  assert.equal(JSON.stringify(retained).includes(secret), false);
  await api.verifyLearningErasureRetention(f.DB, retained);
  await rejects(
    () => api.verifyLearningErasureRetention(sqliteD1(older), retained),
    "UNAVAILABLE",
  );
  f.db.exec("DROP TRIGGER learning_erasure_session_update");
  await rejects(
    () => api.verifyLearningErasureRetention(f.DB, retained),
    "UNAVAILABLE",
  );
});

test("native D1 late receipt failure rolls back tombstones, evidence, projections and DDL", async (t) => {
  const f = await fixture(t, { native: true }),
    p = await f.preview();
  await f.DB.prepare(
    "CREATE TRIGGER synthetic_fail_receipt BEFORE UPDATE ON private_learning_erasure_plans BEGIN SELECT RAISE(IGNORE); END",
  ).run();
  await rejects(() => f.execute(p), "REVISION_CONFLICT");
  const row = await f.DB.prepare(
    "SELECT payload FROM private_learning_sessions WHERE session_id=?",
  )
    .bind(f.target.id)
    .first();
  assert.equal(row.payload, JSON.stringify(f.target.payload));
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT receipt FROM private_learning_erasure_plans",
      ).first()
    ).receipt,
    null,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM private_learning_mastery WHERE owner_id=?",
      )
        .bind(f.owner)
        .first()
    ).n,
    1,
  );
  await assert.rejects(
    () =>
      f.DB.prepare(
        "UPDATE private_learning_operations SET evidence=evidence",
      ).run(),
    /immutable/,
  );
});

test("recovery requires fixed completion and exact proof set, including new and fixed erasures", async (t) => {
  const missing = await fixture(t);
  await rejects(
    () => api.captureLearningErasureRetention(missing.DB),
    "UNAVAILABLE",
  );
  await rejects(
    () => api.verifyLearningErasureRetention(missing.DB, []),
    "UNAVAILABLE",
  );
  const f = await fixture(t, { fixedHistory: true });
  const fixedOnly = await api.captureLearningErasureRetention(f.DB);
  assert.equal(fixedOnly.length, 1);
  assert.equal(fixedOnly[0].kind, "fixed");
  await api.verifyLearningErasureRetention(f.DB, fixedOnly);
  await rejects(
    () => api.verifyLearningErasureRetention(f.DB, []),
    "UNAVAILABLE",
  );
  await rejects(
    () =>
      api.verifyLearningErasureRetention(f.DB, [...fixedOnly, ...fixedOnly]),
    "UNAVAILABLE",
  );
  await f.execute(await f.preview());
  const both = await api.captureLearningErasureRetention(f.DB);
  assert.equal(both.length, 2);
  await api.verifyLearningErasureRetention(f.DB, [...both].reverse());
  await rejects(
    () => api.verifyLearningErasureRetention(f.DB, fixedOnly),
    "UNAVAILABLE",
  );
  await rejects(
    () =>
      api.verifyLearningErasureRetention(
        f.DB,
        both.filter((p) => p.kind === "reusable"),
      ),
    "UNAVAILABLE",
  );
  const before = f.rows("private_learning_fixed_erasure");
  await api.captureLearningErasureRetention(f.DB);
  assert.deepEqual(f.rows("private_learning_fixed_erasure"), before);
});

for (const damage of [
  "fixed table",
  "fixed command",
  "approved command",
  "fixed tombstone",
  "fixed evidence",
  "fixed billing",
  "fixed guard",
])
  test(`restored copy rejects missing or stale ${damage} without rewriting completed state`, async (t) => {
    const f = await fixture(t, { fixedHistory: true });
    const proof = await api.captureLearningErasureRetention(f.DB);
    const copy = restoredFixture(t, f.db),
      DB = sqliteD1(copy);
    const guards = copy
      .prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger'")
      .all();
    const id = fixedManifest.sessions[0].sessionId;
    if (damage === "fixed table")
      copy.exec("DROP TABLE private_learning_fixed_erasure");
    if (damage === "fixed command") {
      copy.exec("DROP TRIGGER private_learning_fixed_erasure_no_delete");
      copy.exec("DELETE FROM private_learning_fixed_erasure");
    }
    if (damage === "approved command") {
      copy.exec("DROP TRIGGER private_learning_fixed_erasure_complete_only");
      copy.exec(
        "UPDATE private_learning_fixed_erasure SET state='approved',completed_at=NULL,receipt=NULL",
      );
    }
    if (damage === "fixed tombstone") {
      copy.exec(
        "DROP TRIGGER private_learning_erased_no_update; DROP TRIGGER learning_erasure_session_update",
      );
      copy
        .prepare(
          "UPDATE private_learning_sessions SET payload=json_set(payload,'$.synthetic_restore','STALE_SYNTHETIC_BODY') WHERE session_id=?",
        )
        .run(id);
    }
    if (damage === "fixed evidence") {
      copy.exec("DROP TRIGGER private_learning_operations_immutable_delete");
      copy
        .prepare("DELETE FROM private_learning_operations WHERE owner_id=?")
        .run(fixedManifest.ownerId);
    }
    if (damage === "fixed billing")
      copy
        .prepare("DELETE FROM private_learning_model_calls WHERE owner_id=?")
        .run(fixedManifest.ownerId);
    if (damage === "fixed guard")
      copy.exec("DROP TRIGGER private_learning_erased_no_replace");
    // Keep data-fault cases independent from the separate missing-guard case.
    if (damage !== "fixed guard" && damage !== "fixed table") {
      for (const guard of guards)
        if (
          !copy
            .prepare(
              "SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?",
            )
            .get(guard.name)
        )
          copy.exec(guard.sql);
    }
    await rejects(() => api.captureLearningErasureRetention(DB), "UNAVAILABLE");
    await rejects(
      () => api.verifyLearningErasureRetention(DB, proof),
      "UNAVAILABLE",
    );
  });

test("fixed billing reconciliation changes the captured proof without changing the completed receipt", async (t) => {
  const f = await fixture(t, { fixedHistory: true });
  const before = await api.captureLearningErasureRetention(f.DB),
    command = f.rows("private_learning_fixed_erasure");
  f.run(
    "UPDATE private_learning_model_calls SET state='complete',payload=json_set(payload,'$.syntheticCost',456) WHERE owner_id=? AND state='unknown'",
    fixedManifest.ownerId,
  );
  await rejects(
    () => api.verifyLearningErasureRetention(f.DB, before),
    "UNAVAILABLE",
  );
  const after = await api.captureLearningErasureRetention(f.DB);
  assert.notEqual(after[0].callsHash, before[0].callsHash);
  await api.verifyLearningErasureRetention(f.DB, after);
  assert.deepEqual(f.rows("private_learning_fixed_erasure"), command);
});

test("native Miniflare D1 verifies metadata-only fixed and reusable recovery evidence together", async (t) => {
  const f = await fixture(t, { fixedHistory: true, native: true });
  await f.execute(await f.preview());
  const proof = await api.captureLearningErasureRetention(f.DB);
  assert.equal(proof.length, 2);
  await api.verifyLearningErasureRetention(f.DB, proof);
  await rejects(
    () => api.verifyLearningErasureRetention(f.DB, []),
    "UNAVAILABLE",
  );
});
