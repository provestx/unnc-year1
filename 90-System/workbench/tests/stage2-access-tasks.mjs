// Synthetic accounts and isolated databases only. The same transaction checks
// execute real SQL in SQLite and local Miniflare D1; no production Worker,
// migration, credential, external service or learning material is read.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage2-task-port-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: `export {createTaskConfirmationPort,TASK_CONFIRMATION_GATE_ROUTE} from './cloud/access/task-confirmation.ts';
      export {createIdentityPort,accessErrorResponse} from './cloud/access/identity.ts';
      export {tokenHash} from './cloud/account-crypto.mjs';`,
    resolveDir: app,
    sourcefile: "synthetic-task-port.mjs",
  },
  outfile: path.join(temp, "port.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const {
  createTaskConfirmationPort,
  createIdentityPort,
  accessErrorResponse,
  tokenHash,
  TASK_CONFIRMATION_GATE_ROUTE,
} = await import(pathToFileURL(path.join(temp, "port.mjs")));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

// These are test-owned DDL, not proposed production migrations. Constraints
// deliberately enforce owner-scoped uniqueness and transaction assertions.
const schema = `
CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE COLLATE NOCASE,password_hash TEXT NOT NULL,role TEXT NOT NULL CHECK(role='user'),created_at INTEGER NOT NULL);
CREATE TABLE auth_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT,role TEXT NOT NULL,created_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL,expires_at INTEGER NOT NULL);
CREATE TABLE account_profiles(user_id TEXT PRIMARY KEY,display_username TEXT NOT NULL);
CREATE TABLE account_grant_state(user_id TEXT PRIMARY KEY,revision TEXT NOT NULL);
CREATE TABLE account_capability_grants(user_id TEXT NOT NULL,capability TEXT NOT NULL,revision TEXT NOT NULL,revoked_at TEXT,PRIMARY KEY(user_id,capability));
CREATE TABLE platform_owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1),user_id TEXT NOT NULL UNIQUE,revision TEXT NOT NULL);
CREATE TABLE user_workbench_snapshots(user_id TEXT PRIMARY KEY,payload TEXT NOT NULL CHECK(json_valid(payload)));
CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
CREATE TABLE account_access_operations(actor_id TEXT NOT NULL,route TEXT NOT NULL,operation_id TEXT NOT NULL,request_hash TEXT NOT NULL,receipt TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(actor_id,route,operation_id));
CREATE TABLE account_task_content(owner_id TEXT NOT NULL,task_key TEXT NOT NULL,read_at TEXT NOT NULL,edited_at TEXT,payload TEXT NOT NULL CHECK(json_valid(payload)),PRIMARY KEY(owner_id,task_key));
CREATE TABLE material_task_links(owner_id TEXT NOT NULL,task_id TEXT NOT NULL,material_version_id TEXT NOT NULL,draft_task_id TEXT NOT NULL,evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),PRIMARY KEY(owner_id,task_id,material_version_id));
CREATE TABLE synthetic_intakes(owner_id TEXT NOT NULL,intake_id TEXT NOT NULL,revision TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(owner_id,intake_id));
CREATE TABLE synthetic_confirmed_materials(owner_id TEXT NOT NULL,operation_id TEXT NOT NULL,version_id TEXT NOT NULL,PRIMARY KEY(owner_id,operation_id));
`;
const accounts = [
  { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", username: "alice_synth" },
  { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", username: "bob_synth" },
];
const course = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const draftId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const version = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const operation = "11111111-1111-4111-8111-111111111111";
const operation2 = "22222222-2222-4222-8222-222222222222";
const intake = "33333333-3333-4333-8333-333333333333";
const requestHash = "7".repeat(64);
const stateId = (owner) => "site-tasks:" + owner;
const receiptId = (owner, op = operation) =>
  "site-task-confirm-op:" + owner + ":" + op;
const draft = () => ({
  draftTaskId: draftId,
  title: "Synthetic worksheet",
  kind: "assignment",
  deadline: { value: "2026-10-20T12:00:00Z", basis: "source" },
  body: "Read the synthetic worksheet and complete the practice independently.",
  evidence: [{ page: 1, excerpt: "Complete the worksheet by 20 October." }],
});
const hasCode = (code) => (error) => error?.code === code;

function sqliteDriver(sql) {
  return {
    prepare(query) {
      const statement = sql.prepare(query);
      let bindings = [];
      const prepared = {
        bind(...values) {
          bindings = values;
          return prepared;
        },
        async first(column) {
          const row = statement.get(...bindings);
          return row ? (column ? row[column] : row) : null;
        },
        async all() {
          return { success: true, results: statement.all(...bindings) };
        },
        async run() {
          return prepared.execute();
        },
        execute() {
          const result = statement.run(...bindings);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      };
      return prepared;
    },
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.execute());
        sql.exec("COMMIT");
        return results;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
const tables = [
  "auth_users",
  "auth_sessions",
  "account_profiles",
  "account_grant_state",
  "account_capability_grants",
  "platform_owner",
  "user_workbench_snapshots",
  "workbench_snapshot",
  "account_access_operations",
  "account_task_content",
  "material_task_links",
  "synthetic_intakes",
  "synthetic_confirmed_materials",
];
async function rows(DB, table) {
  const result = await DB.prepare("SELECT * FROM " + table).all();
  assert.equal(result.success, true);
  return result.results;
}
async function durable(DB) {
  return Object.fromEntries(
    await Promise.all(
      tables.map(async (table) => [
        table,
        (await rows(DB, table)).sort((a, b) =>
          JSON.stringify(a).localeCompare(JSON.stringify(b)),
        ),
      ]),
    ),
  );
}
function observeWrites(DB) {
  const calls = { batches: 0, runs: 0 };
  const prepare = DB.prepare.bind(DB);
  const batch = DB.batch.bind(DB);
  const observed = new WeakSet();
  const observe = (statement) => {
    if (observed.has(statement)) return statement;
    observed.add(statement);
    const bind = statement.bind.bind(statement);
    const run = statement.run.bind(statement);
    statement.bind = (...values) => observe(bind(...values));
    statement.run = (...arguments_) => {
      calls.runs++;
      return run(...arguments_);
    };
    return statement;
  };
  // The factory still receives the actual Miniflare D1 object. These counters
  // preserve its native statements/batch; they only observe execution calls.
  DB.prepare = (query) => observe(prepare(query));
  DB.batch = (...arguments_) => {
    calls.batches++;
    return batch(...arguments_);
  };
  return calls;
}
function observeReads(DB) {
  const calls = [];
  // Native D1 statements expose methods through their proxy; observe calls
  // without replacing those methods or substituting any SQL/results.
  const observe = (statement, query) =>
    new Proxy(statement, {
      get(target, key) {
        if (key === "bind")
          return (...values) => observe(target.bind(...values), query);
        if (key === "first" || key === "all")
          return (...values) => {
            calls.push({ query, method: key });
            return target[key](...values);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return {
    calls,
    DB: new Proxy(DB, {
      get(target, key) {
        if (key === "prepare")
          return (query) => observe(target.prepare(query), query);
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };
}
async function fixture(t, runtime, options = {}) {
  let DB;
  if (runtime === "SQLite") {
    const sql = new DatabaseSync(":memory:");
    sql.exec("PRAGMA foreign_keys=ON");
    t.after(() => sql.close());
    DB = sqliteDriver(sql);
  } else {
    const mf = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('synthetic only')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      d1Databases: { DB: "synthetic-task-port-only" },
      d1Persist: false,
      outboundService: () => {
        throw new Error("External requests are forbidden in synthetic tests");
      },
    });
    t.after(() => mf.dispose());
    DB = await mf.getD1Database("DB");
  }
  // This immediate FK exists only in the joint-ordering fixture. It tests the
  // version-before-link integration rule, not the integrator's final migration.
  const fixtureSchema = options.withForeignKey
    ? schema
        .replace(
          "CREATE TABLE material_task_links(",
          "CREATE TABLE synthetic_material_versions(version_id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,operation_id TEXT NOT NULL);\nCREATE TABLE material_task_links(",
        )
        .replace(
          "material_version_id TEXT NOT NULL,draft_task_id",
          "material_version_id TEXT NOT NULL REFERENCES synthetic_material_versions(version_id) NOT DEFERRABLE INITIALLY IMMEDIATE,draft_task_id",
        )
    : schema;
  const ddl = fixtureSchema
    .split(";")
    .map((query) => query.trim())
    .filter(Boolean);
  assert.ok(
    (await DB.batch(ddl.map((query) => DB.prepare(query)))).every(
      (result) => result.success === true,
    ),
  );
  if (options.withForeignKey) {
    assert.equal(
      (await DB.prepare("PRAGMA foreign_keys").first()).foreign_keys,
      1,
    );
    const constraints = await DB.prepare(
      "PRAGMA foreign_key_list(material_task_links)",
    ).all();
    assert.equal(constraints.results.length, 1);
    assert.equal(constraints.results[0].table, "synthetic_material_versions");
    assert.equal(constraints.results[0].from, "material_version_id");
  }
  const writeCalls = observeWrites(DB);
  const now = Date.now();
  const env = { DB, STAGE2_ACCESS_ENABLED: "true" };
  const identity = createIdentityPort(env);
  const principals = [];
  for (const [index, account] of accounts.entries()) {
    const token = "v2." + (index === 0 ? "a" : "b").repeat(64);
    await DB.batch([
      DB.prepare("INSERT INTO auth_users VALUES(?,?,?,'user',?)").bind(
        account.id,
        account.username,
        "synthetic-not-a-password-hash",
        now,
      ),
      DB.prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)").bind(
        await tokenHash(token),
        account.id,
        now,
        now,
        now + 3600000,
      ),
      DB.prepare("INSERT INTO account_profiles VALUES(?,?)").bind(
        account.id,
        index === 0 ? "Alice_Synth" : "Bob_Synth",
      ),
      DB.prepare("INSERT INTO user_workbench_snapshots VALUES(?,?)").bind(
        account.id,
        JSON.stringify({
          tasks: [],
          courses: [{ id: course, name: "Synthetic course" }],
        }),
      ),
      DB.prepare(
        "INSERT INTO synthetic_intakes VALUES(?,?,?,'awaiting_confirmation')",
      ).bind(account.id, intake, "synthetic-revision-1"),
    ]);
    const principal = await identity.resolve(
      new Request("https://synthetic.invalid/api/local/v2/intake/confirm", {
        headers: { Cookie: "__Host-workbench=" + token },
      }),
    );
    assert.equal(principal?.accountId, account.id);
    principals.push(principal);
  }
  const port = createTaskConfirmationPort(env, identity, {
    now: () => new Date("2026-10-12T12:00:00Z"),
  });
  const prepare = (
    principal = principals[0],
    op = operation,
    tasks = [draft()],
  ) => port.prepare(principal, op, requestHash, tasks, course, version);
  const statements = (plan, options = {}) => {
    const prerequisite = {
      sql: "EXISTS(SELECT 1 FROM synthetic_intakes WHERE owner_id=? AND intake_id=? AND revision=? AND status='awaiting_confirmation')",
      bindings: [
        plan.ownerId,
        intake,
        options.prerequisiteRevision ?? "synthetic-revision-1",
      ],
    };
    const committed = port.committedCondition(plan);
    const formal = [
      {
        sql: `UPDATE synthetic_intakes SET status='confirmed',revision='synthetic-revision-2' WHERE owner_id=? AND intake_id=? AND status='awaiting_confirmation' AND (${committed.sql})`,
        bindings: [plan.ownerId, intake, ...committed.bindings],
      },
      {
        sql: `INSERT INTO synthetic_confirmed_materials(owner_id,operation_id,version_id) SELECT ?,?,? WHERE (${committed.sql}) ON CONFLICT(owner_id,operation_id) DO NOTHING`,
        bindings: [
          plan.ownerId,
          plan.operationId,
          version,
          ...committed.bindings,
        ],
      },
    ];
    if (options.failAfterWrites)
      formal.push({
        sql: `INSERT INTO synthetic_confirmed_materials(owner_id,operation_id,version_id) SELECT ?,?,NULL WHERE (${committed.sql})`,
        bindings: [plan.ownerId, operation2, ...committed.bindings],
      });
    return [port.gate(plan, prerequisite), ...plan.statements, ...formal].map(
      (statement) => DB.prepare(statement.sql).bind(...statement.bindings),
    );
  };
  return {
    DB,
    env,
    identity,
    principals,
    port,
    prepare,
    statements,
    writeCalls,
  };
}

function jointForeignKeyStatements(fixture_, plan, options = {}) {
  const original = fixture_.statements(plan, options);
  const gate = original[0];
  const taskPlan = original.slice(1, 1 + plan.statements.length);
  const finalize = original.slice(1 + plan.statements.length);
  const winning = fixture_.port.winningGate(plan);
  const insertVersion = fixture_.DB.prepare(
    `INSERT INTO synthetic_material_versions(version_id,owner_id,operation_id) SELECT ?,?,? WHERE (${winning.sql}) ON CONFLICT(version_id) DO NOTHING`,
  ).bind(version, plan.ownerId, plan.operationId, ...winning.bindings);
  // B creates the parent version from A's winning gate, then consumes the task
  // plan; B's final material/intake writes retain committedCondition guards.
  return options.taskPlanBeforeVersion
    ? [gate, ...taskPlan, insertVersion, ...finalize]
    : [gate, insertVersion, ...taskPlan, ...finalize];
}

async function jointForeignKeySnapshot(DB) {
  return {
    ...(await durable(DB)),
    synthetic_material_versions: await rows(DB, "synthetic_material_versions"),
  };
}

async function assertSafeErrorEnvelope(
  response,
  status,
  code,
  retryable = false,
) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(response.headers.get("Vary"), "Cookie");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  const serialized = await response.text();
  const envelope = JSON.parse(serialized);
  assert.deepEqual(Object.keys(envelope).sort(), ["contractVersion", "error"]);
  assert.equal(envelope.contractVersion, "unnc-stage2-v1");
  assert.deepEqual(Object.keys(envelope.error).sort(), [
    "code",
    "requestId",
    "retryable",
  ]);
  assert.equal(envelope.error.code, code);
  assert.equal(envelope.error.retryable, retryable);
  assert.match(
    envelope.error.requestId,
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i,
  );
  for (const privateValue of [
    ...accounts.map((account) => account.id),
    draft().title,
    draft().body,
    "synthetic raw driver failure",
    "SELECT payload",
  ])
    assert.equal(serialized.includes(privateValue), false, privateValue);
}

async function assertMappedFailure(action, status, code, retryable = false) {
  let failure;
  await assert.rejects(action, (error) => {
    failure = error;
    return true;
  });
  await assertSafeErrorEnvelope(
    accessErrorResponse(failure),
    status,
    code,
    retryable,
  );
}

for (const runtime of ["SQLite", "Miniflare D1"]) {
  test(`${runtime}: prepare and SQL-plan helpers have no writes; immutable plan binds owner and revisions`, async (t) => {
    const f = await fixture(t, runtime);
    const before = await durable(f.DB);
    const beforeCalls = { ...f.writeCalls };
    const plan = await f.prepare();
    const gate = f.port.gate(plan, { sql: "1=1", bindings: [] });
    f.port.committedCondition(plan);
    assert.deepEqual(await durable(f.DB), before);
    assert.deepEqual(f.writeCalls, beforeCalls);
    assert.equal(plan.ownerId, accounts[0].id);
    assert.equal(plan.operationId, operation);
    assert.equal(plan.requestHash, requestHash);
    assert.match(plan.expectedStateRevision, /^[a-f0-9]{64}$/);
    assert.notEqual(plan.expectedStateRevision, plan.nextStateRevision);
    assert.equal(plan.taskIds.length, 1);
    assert.ok(Object.isFrozen(plan));
    assert.ok(Object.isFrozen(plan.taskIds));
    assert.ok(Object.isFrozen(plan.statements));
    assert.ok(
      plan.statements.every(
        (statement) =>
          Object.isFrozen(statement) && Object.isFrozen(statement.bindings),
      ),
    );
    assert.throws(() => {
      plan.ownerId = accounts[1].id;
    }, TypeError);
    const copied = structuredClone(plan);
    assert.throws(
      () => f.port.gate(copied, { sql: "1=1", bindings: [] }),
      hasCode("INVALID_INPUT"),
    );
    assert.throws(
      () => f.port.committedCondition(copied),
      hasCode("INVALID_INPUT"),
    );
    await assert.rejects(f.port.verify(copied), hasCode("INVALID_INPUT"));
    assert.throws(
      () =>
        f.port.gate(plan, { sql: "1=1; DELETE FROM auth_users", bindings: [] }),
      hasCode("INVALID_INPUT"),
    );
    assert.equal(gate.bindings[1], TASK_CONFIRMATION_GATE_ROUTE);
  });

  test(`${runtime}: legacy, preview and copied/owner-forged principals are rejected before writes`, async (t) => {
    const f = await fixture(t, runtime);
    const now = Date.now();
    const old = [];
    for (const [role, hex] of [
      ["admin", "c"],
      ["preview", "d"],
    ]) {
      const token = "v2." + hex.repeat(64);
      await f.DB.prepare("INSERT INTO auth_sessions VALUES(?,NULL,?,?,?,?)")
        .bind(await tokenHash(token), role, now, now, now + 3600000)
        .run();
      old.push(
        await f.identity.resolve(
          new Request("https://synthetic.invalid/api/local/v2/intake/confirm", {
            headers: { Cookie: "__Host-workbench=" + token },
          }),
        ),
      );
    }
    assert.equal(old[0].kind, "legacy_admin");
    assert.equal(old[1].kind, "preview");
    const before = await durable(f.DB);
    for (const principal of [
      ...old,
      { ...f.principals[0] },
      { ...f.principals[0], dataOwner: accounts[1].id },
      { ...f.principals[0], role: "platform_owner", accountId: accounts[1].id },
    ]) {
      await assert.rejects(f.prepare(principal), hasCode("FORBIDDEN"));
      await assert.rejects(f.port.save(principal, {}), hasCode("FORBIDDEN"));
    }
    assert.deepEqual(await durable(f.DB), before);
  });

  test(`${runtime}: strict task, evidence, deadlines and identifiers reject invalid confirmed drafts`, async (t) => {
    const f = await fixture(t, runtime);
    const before = await durable(f.DB);
    const invalid = [
      { ...draft(), ownerId: accounts[1].id },
      { ...draft(), taskId: "client-chosen-task" },
      { ...draft(), title: "" },
      { ...draft(), body: "x".repeat(4001) },
      { ...draft(), kind: "invented-kind" },
      { ...draft(), evidence: [] },
      { ...draft(), evidence: [{ page: 0, excerpt: "bad page" }] },
      { ...draft(), evidence: [{ page: 2001, excerpt: "bad page" }] },
      {
        ...draft(),
        evidence: Array.from({ length: 11 }, () => ({
          page: 1,
          excerpt: "Too many excerpts.",
        })),
      },
      {
        ...draft(),
        evidence: [{ page: 1, excerpt: "", ownerId: accounts[1].id }],
      },
      { ...draft(), deadline: { value: null, basis: "source" } },
      {
        ...draft(),
        deadline: { value: "2026-10-20T12:00:00Z", basis: "none" },
      },
      {
        ...draft(),
        deadline: {
          value: "2026-10-20T12:00:00Z",
          basis: "needs_confirmation",
        },
      },
      { ...draft(), deadline: { value: "2026-02-30", basis: "source" } },
      {
        ...draft(),
        deadline: { value: "2026-02-30T12:00:00Z", basis: "source" },
      },
      { ...draft(), deadline: { ...draft().deadline, confirmedBy: "client" } },
    ];
    for (const task of invalid)
      await assert.rejects(
        f.prepare(f.principals[0], operation, [task]),
        hasCode("INVALID_INPUT"),
      );
    await assert.rejects(
      f.prepare(f.principals[0], operation, [draft(), draft()]),
      hasCode("INVALID_INPUT"),
    );
    await assert.rejects(
      f.prepare(f.principals[0], operation, [
        draft(),
        { ...draft(), draftTaskId: draftId.toUpperCase() },
      ]),
      hasCode("INVALID_INPUT"),
    );
    await assert.rejects(
      f.prepare(f.principals[0], operation, Array.from({ length: 31 }, draft)),
      hasCode("INVALID_INPUT"),
    );
    for (const arguments_ of [
      ["not-uuid", requestHash, course, version],
      [operation, "f".repeat(63), course, version],
      [operation, requestHash, "unknown-course", version],
      [operation, requestHash, course, "unknown-version"],
    ])
      await assert.rejects(
        f.port.prepare(
          f.principals[0],
          arguments_[0],
          arguments_[1],
          [draft()],
          arguments_[2],
          arguments_[3],
        ),
        hasCode("INVALID_INPUT"),
      );
    assert.deepEqual(await durable(f.DB), before);
  });

  test(`${runtime}: gate plus plans and guarded material writes commit atomically with bound immutable receipts`, async (t) => {
    const f = await fixture(t, runtime);
    const plan = await f.prepare();
    const result = await f.DB.batch(f.statements(plan));
    assert.ok(result.every((row) => row.success === true));
    await f.port.verify(plan);
    const state = JSON.parse(
      (
        await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .bind(stateId(accounts[0].id))
          .first()
      ).payload,
    );
    assert.equal(state.ownerId, accounts[0].id);
    assert.equal(state.tasks.length, 1);
    assert.equal(state.tasks[0].title, draft().title);
    assert.equal(state.tasks[0].due, draft().deadline.value);
    assert.deepEqual(state.tasks[0].courseIds, [course]);
    assert.equal(state.tasks[0].completed, false);
    const body = (await rows(f.DB, "account_task_content"))[0];
    assert.equal(body.owner_id, accounts[0].id);
    assert.equal(body.task_key, plan.taskIds[0]);
    assert.equal(JSON.parse(body.payload).markdown, draft().body);
    const link = (await rows(f.DB, "material_task_links"))[0];
    assert.equal(link.material_version_id, version);
    assert.equal(link.draft_task_id, draftId);
    assert.deepEqual(JSON.parse(link.evidence_json), {
      version: 1,
      sources: draft().evidence,
      deadline: draft().deadline,
      kind: draft().kind,
    });
    const gate = (await rows(f.DB, "account_access_operations"))[0];
    assert.equal(gate.actor_id, accounts[0].id);
    assert.equal(gate.route, TASK_CONFIRMATION_GATE_ROUTE);
    assert.equal(gate.operation_id, operation);
    assert.equal(gate.request_hash, requestHash);
    const gateReceipt = JSON.parse(gate.receipt);
    assert.equal(gateReceipt.ownerId, accounts[0].id);
    assert.equal(gateReceipt.courseId, course);
    assert.equal(gateReceipt.evidenceVersionId, version);
    assert.equal(gateReceipt.expectedStateRevision, plan.expectedStateRevision);
    assert.equal(gateReceipt.nextStateRevision, plan.nextStateRevision);
    const receipt = JSON.parse(
      (
        await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .bind(receiptId(accounts[0].id))
          .first()
      ).payload,
    );
    assert.deepEqual(receipt.taskIds, plan.taskIds);
    assert.equal(receipt.intentHash, gateReceipt.intentHash);
    assert.equal(receipt.requestHash, requestHash);
    assert.equal((await rows(f.DB, "synthetic_confirmed_materials")).length, 1);
    assert.equal(
      (await rows(f.DB, "synthetic_intakes"))[0].status,
      "confirmed",
    );
    assert.equal(
      (await rows(f.DB, "synthetic_intakes"))[1].status,
      "awaiting_confirmation",
    );
  });

  test(`${runtime}: identical operation UUIDs are scoped to two accounts`, async (t) => {
    const f = await fixture(t, runtime);
    const plans = await Promise.all(
      f.principals.map((principal) => f.prepare(principal)),
    );
    const results = await Promise.all(
      plans.map((plan) => f.DB.batch(f.statements(plan))),
    );
    assert.ok(results.flat().every((result) => result.success));
    await Promise.all(plans.map((plan) => f.port.verify(plan)));
    assert.equal(plans[0].taskIds[0], plans[1].taskIds[0]);
    for (const table of [
      "account_access_operations",
      "account_task_content",
      "material_task_links",
      "synthetic_confirmed_materials",
    ])
      assert.equal((await rows(f.DB, table)).length, 2, table);
    const snapshots = await rows(f.DB, "workbench_snapshot");
    assert.equal(snapshots.length, 4);
    for (const account of accounts) {
      const state = JSON.parse(
        snapshots.find((row) => row.id === stateId(account.id)).payload,
      );
      assert.equal(state.ownerId, account.id);
      assert.equal(state.tasks.length, 1);
    }
  });

  test(`${runtime}: prerequisite zero rows leave tasks, gates and all guarded formal writes unchanged`, async (t) => {
    const f = await fixture(t, runtime);
    const plan = await f.prepare();
    const before = await durable(f.DB);
    const results = await f.DB.batch(
      f.statements(plan, { prerequisiteRevision: "stale-intake-revision" }),
    );
    assert.ok(results.every((result) => result.meta.changes === 0));
    await assert.rejects(f.port.verify(plan), hasCode("REVISION_CONFLICT"));
    assert.deepEqual(await durable(f.DB), before);
  });

  test(`${runtime}: changed content under the same operation cannot replace the winning intent`, async (t) => {
    const f = await fixture(t, runtime);
    const plans = await Promise.all([
      f.prepare(),
      f.prepare(f.principals[0], operation, [
        { ...draft(), body: "A conflicting synthetic body." },
      ]),
    ]);
    await f.DB.batch(f.statements(plans[0]));
    const before = await durable(f.DB);
    const results = await f.DB.batch(f.statements(plans[1]));
    assert.ok(results.every((result) => result.meta.changes === 0));
    await f.port.verify(plans[0]);
    await assert.rejects(f.port.verify(plans[1]), hasCode("REVISION_CONFLICT"));
    assert.deepEqual(await durable(f.DB), before);
  });

  test(`${runtime}: a late failed material write rolls back gate, task state, body, links and receipt`, async (t) => {
    const f = await fixture(t, runtime);
    const plan = await f.prepare();
    const before = await durable(f.DB);
    await assert.rejects(
      f.DB.batch(f.statements(plan, { failAfterWrites: true })),
      /NOT NULL constraint failed/,
    );
    assert.deepEqual(await durable(f.DB), before);
    await assert.rejects(f.port.verify(plan), hasCode("REVISION_CONFLICT"));
  });

  test(`${runtime}: ignored zero-row state CAS triggers an assertion and full rollback`, async (t) => {
    const f = await fixture(t, runtime);
    const plan = await f.prepare();
    await f.DB.prepare(
      `CREATE TRIGGER synthetic_ignore_state BEFORE INSERT ON workbench_snapshot WHEN NEW.id='${stateId(accounts[0].id)}' BEGIN SELECT RAISE(IGNORE); END`,
    ).run();
    const before = await durable(f.DB);
    await assert.rejects(
      f.DB.batch(f.statements(plan)),
      /NOT NULL constraint failed/,
    );
    assert.deepEqual(await durable(f.DB), before);
  });

  for (const target of ["body", "link", "receipt"]) {
    test(`${runtime}: ignored ${target} insert aborts the whole confirmation transaction`, async (t) => {
      const f = await fixture(t, runtime);
      const plan = await f.prepare();
      const trigger = {
        body: `CREATE TRIGGER synthetic_ignore_body BEFORE INSERT ON account_task_content BEGIN SELECT RAISE(IGNORE); END`,
        link: `CREATE TRIGGER synthetic_ignore_link BEFORE INSERT ON material_task_links BEGIN SELECT RAISE(IGNORE); END`,
        receipt: `CREATE TRIGGER synthetic_ignore_receipt BEFORE INSERT ON workbench_snapshot WHEN NEW.id='${receiptId(accounts[0].id)}' BEGIN SELECT RAISE(IGNORE); END`,
      }[target];
      await f.DB.prepare(trigger).run();
      const before = await durable(f.DB);
      await assert.rejects(
        f.DB.batch(f.statements(plan)),
        /NOT NULL constraint failed/,
      );
      assert.deepEqual(await durable(f.DB), before);
      await assert.rejects(f.port.verify(plan), hasCode("REVISION_CONFLICT"));
    });
  }

  test(`${runtime}: different concurrent operations competing for an existing state allow only one saved plan`, async (t) => {
    const f = await fixture(t, runtime);
    await f.DB.prepare("INSERT INTO workbench_snapshot VALUES(?,?)")
      .bind(
        stateId(accounts[0].id),
        JSON.stringify({
          version: 1,
          ownerId: accounts[0].id,
          tasks: [],
          legacyPending: 0,
          updatedAt: "2026-10-11T12:00:00Z",
        }),
      )
      .run();
    const plans = await Promise.all([
      f.prepare(f.principals[0], operation),
      f.prepare(f.principals[0], operation2),
    ]);
    assert.equal(
      plans[0].expectedStateRevision,
      plans[1].expectedStateRevision,
    );
    const results = await Promise.all(
      plans.map((plan) => f.DB.batch(f.statements(plan))),
    );
    assert.ok(results.flat().every((result) => result.success));
    const verified = await Promise.allSettled(
      plans.map((plan) => f.port.verify(plan)),
    );
    assert.equal(
      verified.filter((result) => result.status === "fulfilled").length,
      1,
    );
    assert.equal(
      verified.filter(
        (result) =>
          result.status === "rejected" &&
          result.reason.code === "REVISION_CONFLICT",
      ).length,
      1,
    );
    for (const table of [
      "account_access_operations",
      "account_task_content",
      "material_task_links",
      "synthetic_confirmed_materials",
    ])
      assert.equal((await rows(f.DB, table)).length, 1, table);
    const state = JSON.parse(
      (
        await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .bind(stateId(accounts[0].id))
          .first()
      ).payload,
    );
    assert.equal(state.tasks.length, 1);
  });

  test(`${runtime}: concurrent same-plan replay creates one body, link and immutable receipt`, async (t) => {
    const f = await fixture(t, runtime);
    const plan = await f.prepare();
    const batches = [f.statements(plan), f.statements(plan)];
    const results = await Promise.all(
      batches.map((batch) => f.DB.batch(batch)),
    );
    assert.ok(results.flat().every((result) => result.success));
    await f.port.verify(plan);
    for (const table of [
      "account_access_operations",
      "account_task_content",
      "material_task_links",
      "synthetic_confirmed_materials",
    ])
      assert.equal((await rows(f.DB, table)).length, 1, table);
    assert.equal((await rows(f.DB, "workbench_snapshot")).length, 2);
    const before = await durable(f.DB);
    const retry = await f.DB.batch(f.statements(plan));
    assert.ok(retry.every((result) => result.meta.changes === 0));
    assert.deepEqual(await durable(f.DB), before);
    await f.port.verify(plan);
    await assert.rejects(f.prepare(), hasCode("IDEMPOTENCY_CONFLICT"));
  });

  test(`${runtime}: no selected tasks still permits an atomic material confirmation`, async (t) => {
    const f = await fixture(t, runtime);
    const plan = await f.prepare(f.principals[0], operation, []);
    assert.equal(plan.taskIds.length, 0);
    await f.DB.batch(f.statements(plan));
    await f.port.verify(plan);
    assert.equal((await rows(f.DB, "account_task_content")).length, 0);
    assert.equal((await rows(f.DB, "material_task_links")).length, 0);
    assert.equal((await rows(f.DB, "synthetic_confirmed_materials")).length, 1);
    // A material-only confirmation still needs its replay receipt. It must
    // leave the task state absent instead of creating an empty task ledger.
    const snapshots = await rows(f.DB, "workbench_snapshot");
    assert.deepEqual(
      snapshots.map((row) => row.id),
      [receiptId(accounts[0].id)],
    );
    const confirmed = await durable(f.DB);
    await f.DB.batch(f.statements(plan));
    await f.port.verify(plan);
    assert.deepEqual(await durable(f.DB), confirmed);
  });

  test(`${runtime}: thirty unique drafts and explicitly confirmed proposed/no-deadline values are accepted`, async (t) => {
    const f = await fixture(t, runtime);
    const tasks = Array.from({ length: 30 }, (_, index) => ({
      ...draft(),
      draftTaskId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      title: "Synthetic task " + index,
      deadline:
        index === 0
          ? { value: null, basis: "none" }
          : index === 1
            ? { value: "2026-10-21T12:00:00+08:00", basis: "proposed" }
            : draft().deadline,
    }));
    const plan = await f.prepare(f.principals[0], operation, tasks);
    t.diagnostic(
      `30-draft task plan: ${plan.statements.length} statements, maximum ${Math.max(...plan.statements.map((statement) => statement.bindings.length))} SQL bindings`,
    );
    await f.DB.batch(f.statements(plan));
    const observed = observeReads(f.DB);
    f.env.DB = observed.DB;
    await f.port.verify(plan);
    const contentReads = observed.calls.filter(({ query }) =>
      /material_task_links|account_task_content/.test(query),
    );
    assert.equal(contentReads.length, 1);
    assert.equal(contentReads[0].method, "all");
    assert.match(contentReads[0].query, /JOIN account_task_content/);
    assert.equal(
      observed.calls.filter(({ query }) =>
        /SELECT payload FROM workbench_snapshot/.test(query),
      ).length,
      2,
    );
    t.diagnostic(
      "30-draft verification: 1 owner/version-bounded link/body JOIN; 2 immutable receipt/state reads (was 60 link/body reads)",
    );
    assert.equal(plan.taskIds.length, 30);
    assert.equal((await rows(f.DB, "account_task_content")).length, 30);
    const links = await rows(f.DB, "material_task_links");
    assert.equal(links.length, 30);
    for (const [index, task] of tasks.entries()) {
      const link = links.find((row) => row.task_id === plan.taskIds[index]);
      assert.deepEqual(JSON.parse(link.evidence_json).deadline, task.deadline);
    }
  });

  test(`${runtime}: verify rejects modified receipts and a missing task link`, async (t) => {
    const f = await fixture(t, runtime);
    const plan = await f.prepare();
    await f.DB.batch(f.statements(plan));
    const saved = await f.DB.prepare(
      "SELECT payload FROM workbench_snapshot WHERE id=?",
    )
      .bind(receiptId(accounts[0].id))
      .first();
    const tampered = { ...JSON.parse(saved.payload), ownerId: accounts[1].id };
    await f.DB.prepare("UPDATE workbench_snapshot SET payload=? WHERE id=?")
      .bind(JSON.stringify(tampered), receiptId(accounts[0].id))
      .run();
    await assert.rejects(f.port.verify(plan), hasCode("REVISION_CONFLICT"));
    await f.DB.prepare("UPDATE workbench_snapshot SET payload=? WHERE id=?")
      .bind(saved.payload, receiptId(accounts[0].id))
      .run();
    await f.DB.prepare("DELETE FROM material_task_links WHERE owner_id=?")
      .bind(accounts[0].id)
      .run();
    await assert.rejects(f.port.verify(plan), hasCode("UNAVAILABLE"));
  });

  test(`${runtime}: verify rejects a modified task-to-source association`, async (t) => {
    const f = await fixture(t, runtime);
    const plan = await f.prepare();
    await f.DB.batch(f.statements(plan));
    await f.DB.prepare(
      "UPDATE material_task_links SET draft_task_id=? WHERE owner_id=?",
    )
      .bind(operation2, accounts[0].id)
      .run();
    await assert.rejects(f.port.verify(plan), hasCode("UNAVAILABLE"));
  });

  test(`${runtime}: readback cannot substitute another owner or material version with identical content`, async (t) => {
    const f = await fixture(t, runtime);
    const plan = await f.prepare();
    await f.DB.batch(f.statements(plan));
    const link = (await rows(f.DB, "material_task_links"))[0];
    const body = (await rows(f.DB, "account_task_content"))[0];
    for (const [column, replacement] of [
      ["owner_id", accounts[1].id],
      ["material_version_id", operation2],
    ]) {
      await f.DB.prepare(`UPDATE material_task_links SET ${column}=?`)
        .bind(replacement)
        .run();
      await assert.rejects(f.port.verify(plan), hasCode("UNAVAILABLE"));
      await f.DB.prepare(`UPDATE material_task_links SET ${column}=?`)
        .bind(link[column])
        .run();
      await f.port.verify(plan);
    }
    await f.DB.prepare("UPDATE account_task_content SET owner_id=?")
      .bind(accounts[1].id)
      .run();
    await assert.rejects(f.port.verify(plan), hasCode("UNAVAILABLE"));
    await f.DB.prepare("UPDATE account_task_content SET owner_id=?")
      .bind(body.owner_id)
      .run();
    await f.port.verify(plan);
  });

  test(`${runtime}: verify rejects modified evidence or body without changing the receipt`, async (t) => {
    const f = await fixture(t, runtime);
    const plan = await f.prepare();
    await f.DB.batch(f.statements(plan));
    const link = (await rows(f.DB, "material_task_links"))[0];
    const body = (await rows(f.DB, "account_task_content"))[0];
    const snapshots = await rows(f.DB, "workbench_snapshot");
    await f.DB.prepare(
      "UPDATE material_task_links SET evidence_json=? WHERE owner_id=?",
    )
      .bind(
        JSON.stringify({
          version: 1,
          sources: [{ page: 2, excerpt: "Forged source" }],
          deadline: draft().deadline,
          kind: draft().kind,
        }),
        accounts[0].id,
      )
      .run();
    await assert.rejects(f.port.verify(plan), hasCode("UNAVAILABLE"));
    await f.DB.prepare(
      "UPDATE material_task_links SET evidence_json=? WHERE owner_id=?",
    )
      .bind(link.evidence_json, accounts[0].id)
      .run();
    await f.DB.prepare(
      "UPDATE account_task_content SET payload=? WHERE owner_id=?",
    )
      .bind(
        JSON.stringify({
          format: "markdown-v1",
          markdown: "Forged body",
          complete: true,
        }),
        accounts[0].id,
      )
      .run();
    await assert.rejects(f.port.verify(plan), hasCode("UNAVAILABLE"));
    await f.DB.prepare(
      "UPDATE account_task_content SET payload=? WHERE owner_id=?",
    )
      .bind(body.payload, accounts[0].id)
      .run();
    await f.port.verify(plan);
    assert.deepEqual(await rows(f.DB, "workbench_snapshot"), snapshots);
  });

  test(`${runtime}: verify rechecks an authenticated session rather than trusting a previously prepared principal`, async (t) => {
    const f = await fixture(t, runtime);
    const plan = await f.prepare();
    await f.DB.batch(f.statements(plan));
    await f.DB.prepare("DELETE FROM auth_sessions WHERE user_id=?")
      .bind(accounts[0].id)
      .run();
    await assert.rejects(f.port.verify(plan), hasCode("AUTH_REQUIRED"));
    await assert.rejects(f.prepare(), hasCode("AUTH_REQUIRED"));
  });

  test(`${runtime}: reversible task removal preserves bodies, materials, owner isolation and atomic receipts`, async (t) => {
    const f = await fixture(t, runtime);
    const plan = await f.prepare();
    await f.DB.batch(f.statements(plan));
    const stored = JSON.parse(
      (
        await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .bind(stateId(accounts[0].id))
          .first()
      ).payload,
    ).tasks[0];
    const before = await durable(f.DB);
    const request = {
      opId: operation2,
      kind: "update",
      pageId: stored.id,
      baseVersion: stored.version,
      patch: { archived: true },
    };
    for (const value of [null, "true", 1]) {
      await assert.rejects(
        f.port.save(f.principals[0], {
          ...request,
          patch: { archived: value },
        }),
        hasCode("INVALID_INPUT"),
      );
    }
    await assert.rejects(
      f.port.save(f.principals[0], {
        opId: operation2,
        kind: "create",
        patch: { title: "Cannot start deleted", due: null, archived: true },
      }),
      hasCode("INVALID_INPUT"),
    );
    await assert.rejects(
      f.port.save(f.principals[1], request),
      hasCode("INVALID_INPUT"),
    );
    assert.deepEqual(await durable(f.DB), before);
    const removed = await f.port.save(f.principals[0], request);
    assert.equal(removed.task.archived, true);
    assert.equal(
      (await f.port.save(f.principals[0], request)).task.version,
      removed.task.version,
    );
    await assert.rejects(
      f.port.save(f.principals[0], {
        ...request,
        opId: intake,
        patch: { archived: false },
      }),
      hasCode("REVISION_CONFLICT"),
    );
    const restored = await f.port.save(f.principals[0], {
      ...request,
      opId: intake,
      baseVersion: removed.task.version,
      patch: { archived: false },
    });
    assert.equal(restored.task.archived, false);
    const contentKeys = Object.keys(stored).filter(
      (key) =>
        ![
          "archived",
          "version",
          "savedAt",
          "syncStatus",
          "operationId",
        ].includes(key),
    );
    const content = (task) =>
      Object.fromEntries(contentKeys.map((key) => [key, task[key]]));
    assert.deepEqual(content(restored.task), content(stored));
    assert.equal(
      (await f.port.save(f.principals[0], request)).task.archived,
      false,
      "old deletion receipt cannot undo a later restore",
    );
    const after = await durable(f.DB);
    delete before.workbench_snapshot;
    delete after.workbench_snapshot;
    assert.deepEqual(
      after,
      before,
      "task removal never changes source bodies, material links, intake or other owner data",
    );
  });

  test(`${runtime}: task notes save with CAS and keep original body, summary and material data intact`, async (t) => {
    const f = await fixture(t, runtime),
      plan = await f.prepare();
    await f.DB.batch(f.statements(plan));
    const stored = JSON.parse(
      (
        await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .bind(stateId(accounts[0].id))
          .first()
      ).payload,
    ).tasks[0];
    const before = await durable(f.DB);
    const request = {
      opId: operation2,
      kind: "update",
      pageId: stored.id,
      baseVersion: stored.version,
      patch: { notes: "我的提醒\n第二行" },
    };
    for (const value of [null, 5, "x".repeat(4001)])
      await assert.rejects(
        f.port.save(f.principals[0], { ...request, patch: { notes: value } }),
        hasCode("INVALID_INPUT"),
      );
    await assert.rejects(
      f.port.save(f.principals[1], request),
      hasCode("INVALID_INPUT"),
    );
    assert.deepEqual(await durable(f.DB), before);
    const saved = await f.port.save(f.principals[0], request);
    assert.equal(saved.task.notes, request.patch.notes);
    assert.equal(saved.task.next, stored.next);
    assert.equal(saved.task.title, stored.title);
    for (const key of Object.keys(stored).filter(
      (key) =>
        ![
          "version",
          "savedAt",
          "operationId",
          "syncStatus",
          "legacyPending",
        ].includes(key),
    ))
      assert.deepEqual(
        saved.task[key],
        stored[key],
        `original task field ${key} remains intact`,
      );
    assert.equal(
      (await f.port.save(f.principals[0], request)).task.notes,
      request.patch.notes,
    );
    const after = await durable(f.DB);
    delete before.workbench_snapshot;
    delete after.workbench_snapshot;
    assert.deepEqual(after, before);
    await assert.rejects(
      f.port.save(f.principals[0], {
        ...request,
        opId: intake,
        patch: { notes: "stale override" },
      }),
      hasCode("REVISION_CONFLICT"),
    );
    assert.equal(
      (await f.port.save(f.principals[0], request)).task.notes,
      request.patch.notes,
    );
  });

  test(`${runtime}: ordinary own-save preserves optimistic CAS, retries and cross-account isolation`, async (t) => {
    const f = await fixture(t, runtime);
    const create = {
      opId: operation,
      kind: "create",
      patch: {
        title: "Synthetic ordinary task",
        due: null,
        courseIds: [course],
      },
    };
    const created = await f.port.save(f.principals[0], create);
    assert.equal(created.saved, true);
    assert.equal(
      (await f.port.save(f.principals[0], create)).task.id,
      created.task.id,
    );
    const update = (opId, title) => ({
      opId,
      kind: "update",
      pageId: created.task.id,
      baseVersion: created.task.version,
      patch: { title },
    });
    const changed = await f.port.save(
      f.principals[0],
      update(operation2, "Updated once"),
    );
    assert.equal(changed.task.title, "Updated once");
    await assert.rejects(
      f.port.save(f.principals[0], update(intake, "Stale override")),
      hasCode("REVISION_CONFLICT"),
    );
    await assert.rejects(
      f.port.save(f.principals[1], update(intake, "Cross-account override")),
      hasCode("INVALID_INPUT"),
    );
    const states = (await rows(f.DB, "workbench_snapshot")).filter((row) =>
      row.id.startsWith("site-tasks:"),
    );
    assert.equal(states.length, 1);
    assert.equal(JSON.parse(states[0].payload).tasks[0].title, "Updated once");
  });

  test(`${runtime}: ordinary own-save concurrent stale-version updates have one durable winner`, async (t) => {
    const f = await fixture(t, runtime);
    const created = await f.port.save(f.principals[0], {
      opId: operation,
      kind: "create",
      patch: { title: "Synthetic initial task", due: null },
    });
    const results = await Promise.allSettled(
      [operation2, intake].map((opId) =>
        f.port.save(f.principals[0], {
          opId,
          kind: "update",
          pageId: created.task.id,
          baseVersion: created.task.version,
          patch: { title: "Concurrent synthetic " + opId },
        }),
      ),
    );
    const winners = results.filter((result) => result.status === "fulfilled");
    const failures = results.filter((result) => result.status === "rejected");
    assert.equal(winners.length, 1);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].reason.code, "REVISION_CONFLICT");
    const snapshots = await rows(f.DB, "workbench_snapshot");
    assert.equal(snapshots.length, 3); // State + create receipt + one update receipt.
    const current = JSON.parse(
      snapshots.find((row) => row.id === stateId(accounts[0].id)).payload,
    );
    assert.equal(current.tasks.length, 1);
    assert.equal(current.tasks[0].title, winners[0].value.task.title);
  });
}

// Joint-ordering checks use an actual immediate FK and synthetic version rows.
// They extend the original transaction matrix without changing its assertions.
for (const runtime of ["SQLite", "Miniflare D1"]) {
  test(`${runtime}: synthetic FK joint batch commits a new version before its task link and finalization`, async (t) => {
    const f = await fixture(t, runtime, { withForeignKey: true });
    const plan = await f.prepare();
    const before = await jointForeignKeySnapshot(f.DB);
    const calls = { ...f.writeCalls };
    f.port.winningGate(plan);
    assert.throws(
      () => f.port.winningGate(structuredClone(plan)),
      hasCode("INVALID_INPUT"),
    );
    assert.deepEqual(f.writeCalls, calls);
    assert.deepEqual(await jointForeignKeySnapshot(f.DB), before);
    const results = await f.DB.batch(jointForeignKeyStatements(f, plan));
    assert.ok(results.every((result) => result.success === true));
    await f.port.verify(plan);
    assert.deepEqual(
      (await rows(f.DB, "synthetic_material_versions")).map((row) => ({
        ...row,
      })),
      [
        {
          version_id: version,
          owner_id: accounts[0].id,
          operation_id: operation,
        },
      ],
    );
    const links = await rows(f.DB, "material_task_links");
    assert.equal(links.length, 1);
    assert.equal(links[0].material_version_id, version);
    assert.equal((await rows(f.DB, "account_task_content")).length, 1);
    assert.equal((await rows(f.DB, "synthetic_confirmed_materials")).length, 1);
    const intakes = await rows(f.DB, "synthetic_intakes");
    assert.equal(
      intakes.find((row) => row.owner_id === accounts[0].id).status,
      "confirmed",
    );
    assert.equal(
      intakes.find((row) => row.owner_id === accounts[1].id).status,
      "awaiting_confirmation",
    );
  });

  test(`${runtime}: synthetic FK rejects a task plan before its new version and rolls back the entire batch`, async (t) => {
    const f = await fixture(t, runtime, { withForeignKey: true });
    const plan = await f.prepare();
    const before = await jointForeignKeySnapshot(f.DB);
    await assert.rejects(
      f.DB.batch(
        jointForeignKeyStatements(f, plan, { taskPlanBeforeVersion: true }),
      ),
      /FOREIGN KEY constraint failed/,
    );
    assert.deepEqual(await jointForeignKeySnapshot(f.DB), before);
    await assert.rejects(f.port.verify(plan), hasCode("REVISION_CONFLICT"));
  });

  for (const target of ["task-state", "task-body"]) {
    test(`${runtime}: synthetic FK joint batch rolls back its already inserted version after ignored ${target}`, async (t) => {
      const f = await fixture(t, runtime, { withForeignKey: true });
      const plan = await f.prepare();
      const trigger =
        target === "task-state"
          ? `CREATE TRIGGER synthetic_fk_ignore_state BEFORE INSERT ON workbench_snapshot WHEN NEW.id='${stateId(accounts[0].id)}' BEGIN SELECT RAISE(IGNORE); END`
          : "CREATE TRIGGER synthetic_fk_ignore_body BEFORE INSERT ON account_task_content BEGIN SELECT RAISE(IGNORE); END";
      await f.DB.prepare(trigger).run();
      const before = await jointForeignKeySnapshot(f.DB);
      await assert.rejects(
        f.DB.batch(jointForeignKeyStatements(f, plan)),
        /NOT NULL constraint failed/,
      );
      assert.deepEqual(await jointForeignKeySnapshot(f.DB), before);
      assert.equal((await rows(f.DB, "synthetic_material_versions")).length, 0);
      await assert.rejects(f.port.verify(plan), hasCode("REVISION_CONFLICT"));
    });
  }

  test(`${runtime}: synthetic FK joint batch with a losing prerequisite creates no version or formal data`, async (t) => {
    const f = await fixture(t, runtime, { withForeignKey: true });
    const plan = await f.prepare();
    const before = await jointForeignKeySnapshot(f.DB);
    const results = await f.DB.batch(
      jointForeignKeyStatements(f, plan, {
        prerequisiteRevision: "stale-intake-revision",
      }),
    );
    assert.ok(results.every((result) => result.meta.changes === 0));
    assert.deepEqual(await jointForeignKeySnapshot(f.DB), before);
    await assert.rejects(f.port.verify(plan), hasCode("REVISION_CONFLICT"));
  });
}

// Local mapper checks only: the shared HTTP handler is not mounted here.
for (const runtime of ["SQLite", "Miniflare D1"]) {
  test(`${runtime}: task errors retain safe 422/409/503 envelopes through the shared response mapper`, async (t) => {
    const f = await fixture(t, runtime);
    await assertMappedFailure(
      () =>
        f.prepare(f.principals[0], operation, [
          { ...draft(), ownerId: accounts[1].id },
        ]),
      422,
      "INVALID_INPUT",
    );
    const uncommitted = await f.prepare();
    await assertMappedFailure(
      () => f.port.verify(uncommitted),
      409,
      "REVISION_CONFLICT",
    );
    await assertMappedFailure(
      () =>
        f.port.save(f.principals[0], {
          opId: operation,
          kind: "create",
          patch: { title: draft().title, due: null, ownerId: accounts[1].id },
        }),
      422,
      "INVALID_INPUT",
    );
    const created = await f.port.save(f.principals[0], {
      opId: operation,
      kind: "create",
      patch: { title: draft().title, due: null },
    });
    await f.port.save(f.principals[0], {
      opId: operation2,
      kind: "update",
      pageId: created.task.id,
      baseVersion: created.task.version,
      patch: { title: "Synthetic newer revision" },
    });
    const before = await durable(f.DB);
    await assertMappedFailure(
      () =>
        f.port.save(f.principals[0], {
          opId: intake,
          kind: "update",
          pageId: created.task.id,
          baseVersion: created.task.version,
          patch: { title: "Synthetic stale revision" },
        }),
      409,
      "REVISION_CONFLICT",
    );
    const raw = new Error(
      `synthetic raw driver failure SELECT payload owner=${accounts[0].id}: ${draft().body}`,
    );
    const unavailable = createTaskConfirmationPort(f.env, f.identity, {
      readOwnData: async () => {
        throw raw;
      },
    });
    await assertMappedFailure(
      () =>
        unavailable.save(f.principals[0], {
          opId: intake,
          kind: "create",
          patch: { title: draft().title, due: null },
        }),
      503,
      "UNAVAILABLE",
      true,
    );
    await assertSafeErrorEnvelope(
      accessErrorResponse(raw),
      503,
      "UNAVAILABLE",
      true,
    );
    assert.deepEqual(await durable(f.DB), before);
  });
}
