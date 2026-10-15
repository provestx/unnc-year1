// Actual A ports + integrator's schema/assembly. B confirmation writes below are
// explicitly synthetic ordering/gate fixtures, not the B implementation.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";
import {
  stage2SchemaPlan,
  inspectStage2DraftCatalog,
} from "../scripts/stage2-schema-plan.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage2-a-joint-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/stage2-access-assembly.ts"; export {tokenHash, emptyAccountData} from "./cloud/accounts.ts"; export {listResetAccounts} from "./cloud/password-reset.mjs";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "assembly.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const a = await import(pathToFileURL(path.join(temp, "assembly.mjs")));
const alice = "11111111-1111-4111-8111-111111111111";
const bob = "22222222-2222-4222-8222-222222222222";
const owner = "33333333-3333-4333-8333-333333333333";
const course = "44444444-4444-4444-8444-444444444444";
const version = "55555555-5555-4555-8555-555555555555";
const intake = "66666666-6666-4666-8666-666666666666";
const original = "77777777-7777-4777-8777-777777777777";
const operation = "88888888-8888-4888-8888-888888888888";
const draftId = "99999999-9999-4999-8999-999999999999";
const resourceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const origin = "https://a-integration.synthetic.invalid";
const hash = "a".repeat(64);
const now = () => new Date().toISOString();
const oldFiles = [
  "schema.sql",
  "migrations/0002-isolated-account-preview.sql",
  "migrations/0003-owner-task-content.sql",
  "migrations/0004-student-email.sql",
  "migrations/0005-password-reset.sql",
];
function sqliteD1(sql) {
  const reads = [];
  return {
    reads,
    prepare(query) {
      const statement = sql.prepare(query);
      let values = [];
      const api = {
        bind(...input) {
          values = input;
          return api;
        },
        async first(column) {
          reads.push(query);
          const row = statement.get(...values) ?? null;
          return row && column ? row[column] : row;
        },
        async all() {
          reads.push(query);
          return { success: true, results: statement.all(...values) };
        },
        async run() {
          return api._run();
        },
        _run() {
          return {
            success: true,
            meta: { changes: Number(statement.run(...values).changes) },
          };
        },
      };
      return api;
    },
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const result = statements.map((statement) => statement._run());
        sql.exec("COMMIT");
        return result;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
async function fixture(t, runtime = "SQLite", { migrate = true, maps } = {}) {
  let DB;
  if (runtime === "SQLite") {
    const sql = new DatabaseSync(":memory:");
    sql.exec("PRAGMA foreign_keys=ON");
    t.after(() => sql.close());
    DB = sqliteD1(sql);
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
      d1Databases: { DB: "synthetic-a-integrator" },
      d1Persist: false,
      outboundService: () => {
        throw new Error("External calls forbidden");
      },
    });
    t.after(() => mf.dispose());
    DB = await mf.getD1Database("DB");
  }
  const run = (query, ...values) =>
    DB.prepare(query)
      .bind(...values)
      .run();
  const apply = async (sql) => {
    for (const statement of sql
      .replace(/--[^\n]*/g, "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await run(statement);
  };
  for (const file of oldFiles)
    await apply(fs.readFileSync(path.join(app, "cloud", file), "utf8"));
  if (migrate) {
    for (const step of stage2SchemaPlan()) await apply(step.sql);
    inspectStage2DraftCatalog(
      (await DB.prepare("SELECT name,type,sql FROM sqlite_master").all())
        .results,
      { requireAll: true },
    );
  }
  const tokens = new Map();
  for (const [id, username, digit] of [
    [alice, "alice_demo", "1"],
    [bob, "bob_demo", "2"],
    [owner, "owner_demo", "3"],
  ]) {
    await run(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,'SYNTHETIC_HASH','user',?,?)",
      id,
      username,
      Date.now(),
      username + "@example.invalid",
    );
    const token = "v2." + digit.repeat(64);
    tokens.set(id, token);
    await run(
      "INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)",
      await a.tokenHash(token),
      id,
      Date.now(),
      Date.now(),
      Date.now() + 600000,
    );
    const own = a.emptyAccountData();
    own.courses = [
      {
        id: course,
        name: "Synthetic course",
        code: "SYN",
        semester: "semester_1",
        dir: "",
        notion: null,
        files: [],
        questions: 0,
        due: 0,
        mastery: {},
      },
    ];
    await run(
      "INSERT INTO user_workbench_snapshots VALUES(?,?)",
      id,
      JSON.stringify(own),
    );
  }
  if (migrate) {
    await run(
      "INSERT INTO account_profiles(user_id,display_username) VALUES(?,'Alice_Demo')",
      alice,
    );
    await run("INSERT INTO platform_owner VALUES(1,?,'owner-1')", owner);
  }
  const env = { DB, ACCOUNTS_ENABLED: "true", STAGE2_ACCESS_ENABLED: "true" };
  const assembly = a.createStage2AccessAssembly(env, { legacyBodyMaps: maps });
  const request = async (
    id,
    route,
    { method = "GET", input, headers = {} } = {},
  ) =>
    new Request(origin + "/api/local/v2" + route, {
      method,
      ...(method === "POST"
        ? {
            body:
              typeof input === "string" ? input : JSON.stringify(input ?? {}),
          }
        : {}),
      headers: {
        Cookie: "__Host-workbench=" + tokens.get(id),
        ...(method === "POST"
          ? {
              Origin: origin,
              "Content-Type": "application/json",
              "X-Workbench-CSRF": await a.tokenHash("csrf:" + tokens.get(id)),
            }
          : {}),
        ...headers,
      },
    });
  return { DB, run, assembly, request, env };
}
test("actual A authority/assignment uses calibrated schema and role revocation stays in separate tables", async (t) => {
  const f = await fixture(t);
  const me = await f.assembly.request(await f.request(alice, "/me"));
  assert.equal((await me.json()).username, "Alice_Demo");
  const input = {
    contractVersion: "unnc-stage2-v1",
    operationId: operation,
    expectedRevision: "g:ungranted.o:-",
    targetAccountId: bob,
    administrator: true,
  };
  const issued = Date.now();
  await f.run(
    "INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)",
    "b".repeat(64),
    bob,
    issued,
    issued + 1000,
  );
  const response = await f.assembly.request(
    await f.request(owner, "/admins/assign", { method: "POST", input }),
  );
  assert.equal(response.status, 200);
  const receipt = await response.json();
  const replay = await f.assembly.request(
    await f.request(owner, "/admins/assign", { method: "POST", input }),
  );
  assert.deepEqual(await replay.json(), receipt);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM account_admin_audit WHERE action='administrator_assignment'",
      ).first()
    ).n,
    1,
  );
  assert.equal(
    (
      await f.DB.prepare("SELECT role FROM auth_users WHERE id=?")
        .bind(bob)
        .first()
    ).role,
    "user",
  );
  const fresh = await f.assembly.request(await f.request(bob, "/me"));
  assert.equal((await fresh.json()).role, "administrator");
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM auth_password_reset_tokens WHERE user_id=?",
      )
        .bind(bob)
        .first()
    ).n,
    0,
  );
  assert.deepEqual(
    (await a.listResetAccounts(f.DB)).map((account) => account.id),
    [alice],
  );
  const forbidden = await f.assembly.request(
    await f.request(bob, "/admins/assign", { method: "POST", input }),
  );
  assert.equal(forbidden.status, 403);
});
test("complete schema supports reset list with feature disabled; missing tables fail closed", async (t) => {
  const complete = await fixture(t);
  assert.equal((await a.listResetAccounts(complete.DB)).length, 2); // owner protected.
  const missing = await fixture(t, "SQLite", { migrate: false });
  await assert.rejects(
    a.listResetAccounts(missing.DB),
    (error) => error.status === 503,
  );
  const disabled = a.createStage2AccessAssembly({
    ...missing.env,
    STAGE2_ACCESS_ENABLED: "false",
  });
  const response = await disabled.request(await missing.request(alice, "/me"));
  assert.equal(response.status, 503);
  assert.equal(
    (await missing.DB.prepare("SELECT count(*) n FROM auth_users").first()).n,
    3,
  );
});
test("dedicated admin handler persists denial audit and audit storage failure prevents body access", async (t) => {
  const mapping = {
    kind: "task_body",
    resourceId,
    ownerId: bob,
    source: "account_task_content",
    storageOwner: bob,
    legacyId: "site_synthetic",
    evidenceRef: "synthetic-proof",
    mappingRevision: "map-1",
    windowStart: "2026-01-01T00:00:00.000Z",
    windowEnd: "2027-01-01T00:00:00.000Z",
  };
  const f = await fixture(t, "SQLite", {
    maps: {
      async lookup(kind, id) {
        return kind === "task_body" && id === resourceId ? mapping : null;
      },
    },
  });
  await f.run(
    "INSERT INTO account_task_content(owner_id,task_key,read_at,edited_at,payload) VALUES(?,'site_synthetic',?,NULL,?)",
    bob,
    now(),
    JSON.stringify({
      format: "markdown-v1",
      complete: true,
      markdown: "SYNTHETIC_PRIVATE_BODY",
    }),
  );
  const input = {
    contractVersion: "unnc-stage2-v1",
    kind: "task_body",
    resourceId,
    page: null,
    purpose: "support",
  };
  const denied = await f.assembly.request(
    await f.request(alice, "/admin/body", { method: "POST", input }),
  );
  assert.equal(denied.status, 403);
  const event = await f.DB.prepare(
    "SELECT * FROM account_admin_audit WHERE phase='denied'",
  ).first();
  assert.equal(event.actor_id, alice);
  assert.equal(event.target_id, null); // Request body was not consumed.
  const allowed = await f.assembly.request(
    await f.request(owner, "/admin/body", { method: "POST", input }),
  );
  assert.equal(allowed.status, 200);
  assert.match(await allowed.text(), /SYNTHETIC_PRIVATE_BODY/);
  assert.ok(allowed.headers.get("X-Admin-Audit-Reference"));
  f.DB.reads.length = 0;
  await f.run(
    "CREATE TRIGGER synthetic_audit_fail BEFORE INSERT ON account_admin_audit BEGIN SELECT RAISE(ABORT,'synthetic audit unavailable'); END",
  );
  const unavailable = await f.assembly.request(
    await f.request(owner, "/admin/body", { method: "POST", input }),
  );
  assert.equal(unavailable.status, 503);
  assert.doesNotMatch(
    await unavailable.text(),
    /synthetic audit unavailable|SYNTHETIC_HASH/,
  );
  assert.equal(
    f.DB.reads.filter((query) =>
      /SELECT[\s\S]*payload[\s\S]*FROM account_task_content/.test(query),
    ).length,
    0,
  );
});
async function syntheticConfirmation(f, { fault } = {}) {
  const actor = await f.assembly.identity.resolve(
    await f.request(alice, "/intake/confirm", { method: "POST" }),
  );
  const stamp = now();
  await f.run(
    "INSERT INTO course_catalog VALUES(?,?)",
    course,
    JSON.stringify({ courseId: course, academicYear: "2026-2027" }),
  );
  await f.run(
    "INSERT INTO material_originals VALUES(?,?,?,?,?)",
    original,
    alice,
    intake,
    "o1",
    JSON.stringify({
      intakeId: intake,
      revision: "o1",
      original: { originalId: original, ownerId: alice },
    }),
  );
  const staged = {
    ownerId: alice,
    status: {
      intakeId: intake,
      state: "awaiting_confirmation",
      revision: "i1",
      attempt: 1,
      retentionUntil: stamp,
      draft: { revision: "d1" },
    },
  };
  const receipt = {
    receiptId: "synthetic-receipt",
    intakeId: intake,
    accountId: alice,
    originalId: original,
    materialVersionId: null,
    committedAt: null,
    revokedAt: null,
  };
  await f.run(
    "INSERT INTO material_intakes VALUES(?,?,'awaiting_confirmation','i1',1,?,?,NULL)",
    intake,
    alice,
    stamp,
    JSON.stringify(staged),
  );
  await f.run(
    "INSERT INTO material_upload_receipts VALUES('synthetic-receipt',?,?,?,NULL,NULL,NULL,?)",
    alice,
    intake,
    original,
    JSON.stringify(receipt),
  );
  const plan = await f.assembly.tasks.prepare(
    actor,
    operation,
    hash,
    [
      {
        draftTaskId: draftId,
        title: "Synthetic confirmed task",
        kind: "preparation",
        deadline: { value: null, basis: "none" },
        body: "SYNTHETIC_CONFIRMATION_BODY",
        evidence: [{ page: 1, excerpt: "SYNTHETIC_EVIDENCE" }],
      },
    ],
    course,
    version,
  );
  const gate = f.assembly.tasks.gate(plan, {
    sql: "EXISTS(SELECT 1 FROM material_intakes WHERE intake_id=? AND owner_id=? AND state='awaiting_confirmation' AND revision='i1' AND json_extract(payload,'$.status.draft.revision')='d1' AND attempt=1)",
    bindings: [intake, alice],
  });
  const won = f.assembly.tasks.winningGate(plan);
  const applied = f.assembly.tasks.committedCondition(plan);
  if (fault === "task")
    await f.run(
      `CREATE TRIGGER synthetic_ignore_task BEFORE INSERT ON workbench_snapshot WHEN NEW.id='site-tasks:${alice}' BEGIN SELECT RAISE(IGNORE); END`,
    );
  if (fault === "receipt")
    await f.run(
      "CREATE TRIGGER synthetic_ignore_receipt BEFORE UPDATE ON material_upload_receipts BEGIN SELECT RAISE(IGNORE); END",
    );
  const statements = [
    gate,
    {
      sql: `INSERT INTO material_versions SELECT ?,?,?,?,'v1',? WHERE ${won.sql}`,
      bindings: [
        version,
        version,
        course,
        hash,
        JSON.stringify({
          version: {
            materialVersionId: version,
            materialId: version,
            courseId: course,
            serverSha256: hash,
            revision: "v1",
          },
        }),
        ...won.bindings,
      ],
    },
    ...plan.statements,
    {
      sql: `UPDATE material_upload_receipts SET version_id=?,committed_at=?,payload=? WHERE receipt_id='synthetic-receipt' AND owner_id=? AND ${applied.sql}`,
      bindings: [
        version,
        stamp,
        JSON.stringify({
          ...receipt,
          materialVersionId: version,
          committedAt: stamp,
        }),
        alice,
        ...applied.bindings,
      ],
    },
    {
      sql: `INSERT INTO material_contributors SELECT ?,?,'synthetic-receipt',?,'Synthetic' WHERE ${applied.sql}`,
      bindings: [version, alice, stamp, ...applied.bindings],
    },
    {
      sql: `UPDATE material_intakes SET state='committed',revision='i2',payload=? WHERE intake_id=? AND owner_id=? AND revision='i1' AND ${applied.sql}`,
      bindings: [
        JSON.stringify({
          ...staged,
          status: { ...staged.status, state: "committed", revision: "i2" },
        }),
        intake,
        alice,
        ...applied.bindings,
      ],
    },
  ];
  await f.DB.batch(
    statements.map((statement) =>
      f.DB.prepare(statement.sql).bind(...statement.bindings),
    ),
  );
  await f.assembly.tasks.verify(plan);
  return { plan, actor };
}
for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: actual A task plan accepts real version/link FK ordering and own task projection`, async (t) => {
    const f = await fixture(t, runtime);
    const { plan, actor } = await syntheticConfirmation(f);
    const projected = await f.assembly.projectOwnData(actor);
    assert.equal(projected.tasks.length, 1);
    assert.equal(projected.tasks[0].id, plan.taskIds[0]);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_task_links").first())
        .n,
      1,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_contributors",
        ).first()
      ).n,
      1,
    );
    const other = await f.assembly.identity.resolve(
      await f.request(bob, "/me"),
    );
    assert.equal((await f.assembly.projectOwnData(other)).tasks.length, 0);
  });
  test(`${runtime}: ignored task CAS aborts version/task/link/receipt writes in the same atomic batch`, async (t) => {
    const f = await fixture(t, runtime);
    await assert.rejects(syntheticConfirmation(f, { fault: "task" }));
    for (const table of [
      "material_versions",
      "material_task_links",
      "material_contributors",
      "account_access_operations",
      "account_task_content",
    ])
      assert.equal(
        (await f.DB.prepare("SELECT count(*) n FROM " + table).first()).n,
        0,
      );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT version_id FROM material_upload_receipts",
        ).first()
      ).version_id,
      null,
    );
    assert.equal(
      (await f.DB.prepare("SELECT state FROM material_intakes").first()).state,
      "awaiting_confirmation",
    );
  });
  test(`${runtime}: ignored upload receipt update aborts contributor and task writes through actual composite FK`, async (t) => {
    const f = await fixture(t, runtime);
    await assert.rejects(syntheticConfirmation(f, { fault: "receipt" }));
    for (const table of [
      "material_versions",
      "material_task_links",
      "material_contributors",
      "account_access_operations",
      "account_task_content",
    ])
      assert.equal(
        (await f.DB.prepare("SELECT count(*) n FROM " + table).first()).n,
        0,
      );
    assert.equal(
      (await f.DB.prepare("SELECT state FROM material_intakes").first()).state,
      "awaiting_confirmation",
    );
  });
}
