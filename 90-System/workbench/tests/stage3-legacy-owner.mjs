// Synthetic identities; actual local SQLite and Miniflare D1 transactions.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-legacy-owner-"));
const require = createRequire(path.join(app, "package.json"));
const { Miniflare } = require("miniflare");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: 'export * from "./cloud/access/legacy-owner.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "owner.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const a = await import(pathToFileURL(path.join(temp, "owner.mjs")));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const FORMER = "11111111-1111-4111-8111-111111111111";
const DESTINY = "22222222-2222-4222-8222-222222222222";
const TARGET = "33333333-3333-4333-8333-333333333333";
const OP = "44444444-4444-4444-8444-444444444444";
const OP2 = "55555555-5555-4555-8555-555555555555";
const ACTIVATE = "66666666-6666-4666-8666-666666666666";
const TOKEN_HASH = "a".repeat(64);
const bridge = {
  mode: "isolated-development",
  bindingRevision: "synthetic-owner-1",
  formerProvestAccountId: FORMER,
  destinyAccountId: DESTINY,
  evidenceRef: "synthetic:verified-stable-identities",
};
const plan = {
  operationId: ACTIVATE,
  expectedFormerLogin: "provest",
  expectedFormerDisplay: "ProVest",
  expectedDestinyDisplay: "DestinyRR",
};
// Integrator owns the shared migration; this isolated fixture exercises its
// agreed additive shape without registering or applying a production migration.
const ownerDdl = [
  `CREATE TABLE platform_legacy_owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1),subject TEXT NOT NULL CHECK(subject='legacy:admin'),revision TEXT NOT NULL,alias_enabled INTEGER NOT NULL CHECK(alias_enabled=1),former_account_id TEXT NOT NULL REFERENCES auth_users(id),destiny_account_id TEXT NOT NULL REFERENCES auth_users(id),evidence_ref TEXT NOT NULL,CHECK(former_account_id<>destiny_account_id))`,
  `CREATE TRIGGER legacy_owner_insert BEFORE INSERT ON platform_legacy_owner WHEN EXISTS(SELECT 1 FROM platform_owner) BEGIN SELECT RAISE(ABORT,'owner conflict'); END`,
  `CREATE TRIGGER legacy_owner_update BEFORE UPDATE ON platform_legacy_owner WHEN EXISTS(SELECT 1 FROM platform_owner) BEGIN SELECT RAISE(ABORT,'owner conflict'); END`,
  `CREATE TRIGGER native_owner_insert BEFORE INSERT ON platform_owner WHEN EXISTS(SELECT 1 FROM platform_legacy_owner) BEGIN SELECT RAISE(ABORT,'owner conflict'); END`,
  `CREATE TRIGGER native_owner_update BEFORE UPDATE ON platform_owner WHEN EXISTS(SELECT 1 FROM platform_legacy_owner) BEGIN SELECT RAISE(ABORT,'owner conflict'); END`,
  `CREATE TABLE legacy_owner_operations(actor_subject TEXT NOT NULL CHECK(actor_subject='legacy:admin'),route TEXT NOT NULL,operation_id TEXT NOT NULL,request_hash TEXT NOT NULL CHECK(length(request_hash)=64),binding_revision TEXT NOT NULL,receipt TEXT NOT NULL CHECK(json_valid(receipt)),created_at TEXT NOT NULL,PRIMARY KEY(actor_subject,route,operation_id))`,
  `CREATE UNIQUE INDEX legacy_owner_activation_revision ON legacy_owner_operations(binding_revision) WHERE route='owner_activation'`,
  `CREATE TABLE legacy_owner_audit(event_id TEXT PRIMARY KEY,request_id TEXT NOT NULL,action TEXT NOT NULL,phase TEXT NOT NULL,actor_subject TEXT NOT NULL CHECK(actor_subject='legacy:admin'),binding_revision TEXT NOT NULL,target_owner TEXT,target_kind TEXT,target_id TEXT,target_revision TEXT,page INTEGER,purpose TEXT,reason TEXT,created_at TEXT NOT NULL)`,
  `CREATE TABLE legacy_owner_sessions(token_hash TEXT PRIMARY KEY REFERENCES auth_sessions(token_hash) ON DELETE CASCADE,binding_revision TEXT NOT NULL,created_at INTEGER NOT NULL)`,
];
const baseDdl = [
  "0002-isolated-account-preview.sql",
  "0004-student-email.sql",
  "0005-password-reset.sql",
  "stage2-drafts/0006-stage2-identity-audit.sql",
]
  .map((name) =>
    fs.readFileSync(path.join(app, "cloud/migrations", name), "utf8"),
  )
  .join("\n")
  .replace(/^\s*--.*$/gm, "")
  .split(";")
  .map((query) => query.trim())
  .filter(Boolean);
function sqliteD1(sql) {
  const DB = {
    beforeBatch: null,
    prepare(query) {
      const statement = sql.prepare(query);
      let bindings = [];
      const prepared = {
        bind(...values) {
          bindings = values;
          return prepared;
        },
        async first() {
          return statement.get(...bindings) ?? null;
        },
        async all() {
          return { success: true, results: statement.all(...bindings) };
        },
        async run() {
          return prepared._run();
        },
        _run() {
          return {
            success: true,
            meta: { changes: Number(statement.run(...bindings).changes) },
          };
        },
      };
      return prepared;
    },
    async batch(statements) {
      const before = DB.beforeBatch;
      DB.beforeBatch = null;
      if (before) before();
      sql.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map((statement) => statement._run());
        sql.exec("COMMIT");
        return results;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return DB;
}
async function seed(DB) {
  const now = Date.now();
  await DB.batch([
    ...[
      [FORMER, "provest", "ProVest"],
      [DESTINY, "destinyrr", "DestinyRR"],
      [TARGET, "student_a", "StuDent_A"],
    ].flatMap(([id, login, display]) => [
      DB.prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,'synthetic-hash','user',?,NULL)",
      ).bind(id, login, now),
      DB.prepare("INSERT INTO account_profiles VALUES(?,?)").bind(id, display),
      DB.prepare("INSERT INTO user_workbench_snapshots VALUES(?,?)").bind(
        id,
        JSON.stringify({ privateOwner: id }),
      ),
    ]),
    DB.prepare("INSERT INTO auth_sessions VALUES(?,NULL,'admin',?,?,?)").bind(
      TOKEN_HASH,
      now,
      now,
      now + 600000,
    ),
  ]);
  a.bindLegacyOwnerBridge(DB, bridge);
}
const sessionCheck = {
  sql: `SELECT CASE WHEN EXISTS(SELECT 1 FROM auth_sessions s JOIN legacy_owner_sessions e ON e.token_hash=s.token_hash
    WHERE s.token_hash=? AND s.role='admin' AND s.user_id IS NULL AND e.binding_revision=?
    AND s.expires_at>CAST(strftime('%s','now') AS INTEGER)*1000
    AND s.last_seen_at>CAST(strftime('%s','now') AS INTEGER)*1000-86400000
    AND s.created_at<=CAST(strftime('%s','now') AS INTEGER)*1000+999
    AND s.expires_at<=s.created_at+604800000) THEN 1 ELSE 0 END`,
  bindings: [TOKEN_HASH, bridge.bindingRevision],
};
async function enroll(DB) {
  await DB.prepare("INSERT INTO legacy_owner_sessions VALUES(?,?,?)")
    .bind(TOKEN_HASH, bridge.bindingRevision, Date.now())
    .run();
}
function identity(DB) {
  return {
    async revalidateLegacyOwner(principal) {
      const binding = await a.readLegacyOwnerBinding(DB);
      const session = await DB.prepare(sessionCheck.sql)
        .bind(...sessionCheck.bindings)
        .first();
      if (
        !binding ||
        !session ||
        Object.values(session)[0] !== 1 ||
        principal.grantRevision !== "lo:" + binding.bindingRevision
      )
        throw new a.LegacyOwnerError("FORBIDDEN");
      return a.principalFromLegacyOwner(binding);
    },
    async legacyOwnerTransactionChecks() {
      return [sessionCheck];
    },
  };
}
async function fixture(t, activated = true) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec([...baseDdl, ...ownerDdl].join(";\n") + ";");
  const DB = sqliteD1(sql);
  await seed(DB);
  if (activated) {
    await a.activateLegacyOwnerBridge(DB, plan);
    await enroll(DB);
  }
  const principal = activated
    ? a.principalFromLegacyOwner(await a.readLegacyOwnerBinding(DB))
    : null;
  return {
    sql,
    DB,
    principal,
    manager: a.createLegacyOwnerGrantManager(DB, identity(DB)),
  };
}
const assignment = (
  operationId = OP,
  expectedRevision = "g:ungranted.o:-",
) => ({
  contractVersion: "unnc-stage2-v1",
  operationId,
  targetAccountId: TARGET,
  administrator: true,
  expectedRevision,
});
const rejects = (promise, code) =>
  assert.rejects(promise, (error) => error.code === code);

test("activation preserves native UUID, hash, sessions and private snapshots", async (t) => {
  const f = await fixture(t, false);
  const before = {
    users: f.sql
      .prepare(
        "SELECT id,password_hash,role,created_at,student_email FROM auth_users ORDER BY id",
      )
      .all(),
    sessions: f.sql.prepare("SELECT * FROM auth_sessions").all(),
    private: f.sql
      .prepare("SELECT * FROM user_workbench_snapshots ORDER BY user_id")
      .all(),
  };
  const receipt = await a.activateLegacyOwnerBridge(f.DB, plan);
  assert.equal(receipt.formerAccountId, FORMER);
  assert.equal(
    f.sql.prepare("SELECT username FROM auth_users WHERE id=?").get(FORMER)
      .username,
    "provestx",
  );
  assert.equal(
    f.sql
      .prepare("SELECT display_username FROM account_profiles WHERE user_id=?")
      .get(FORMER).display_username,
    "Provestx",
  );
  assert.equal(
    f.sql
      .prepare("SELECT display_username FROM account_profiles WHERE user_id=?")
      .get(DESTINY).display_username,
    "DestinyRR",
  );
  assert.deepEqual(
    {
      users: f.sql
        .prepare(
          "SELECT id,password_hash,role,created_at,student_email FROM auth_users ORDER BY id",
        )
        .all(),
      sessions: f.sql.prepare("SELECT * FROM auth_sessions").all(),
      private: f.sql
        .prepare("SELECT * FROM user_workbench_snapshots ORDER BY user_id")
        .all(),
    },
    before,
  );
  assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM auth_users").get().n, 3);
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM legacy_owner_sessions").get().n,
    0,
  );
});

test("activation replays one audited receipt and rejects same-ID content conflicts", async (t) => {
  const f = await fixture(t, false);
  const first = await a.activateLegacyOwnerBridge(f.DB, plan);
  assert.deepEqual(await a.activateLegacyOwnerBridge(f.DB, plan), first);
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM legacy_owner_operations").get().n,
    1,
  );
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM legacy_owner_audit").get().n,
    1,
  );
  await rejects(
    a.activateLegacyOwnerBridge(f.DB, {
      ...plan,
      expectedFormerDisplay: "PROVEST",
    }),
    "IDEMPOTENCY_CONFLICT",
  );
});

test("activation never reuses a retired binding revision for an existing session", async (t) => {
  const f = await fixture(t);
  f.sql.exec("DELETE FROM platform_legacy_owner");
  assert.throws(
    () =>
      f.sql
        .prepare(
          "INSERT INTO legacy_owner_operations SELECT actor_subject,route,?,request_hash,binding_revision,receipt,created_at FROM legacy_owner_operations WHERE route='owner_activation'",
        )
        .run(OP2),
    /UNIQUE constraint/,
  );
  await rejects(
    a.activateLegacyOwnerBridge(f.DB, {
      ...plan,
      operationId: OP2,
      expectedFormerLogin: "provestx",
      expectedFormerDisplay: "Provestx",
    }),
    "REVISION_CONFLICT",
  );
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM platform_legacy_owner").get().n,
    0,
  );
  a.bindLegacyOwnerBridge(f.DB, {
    ...bridge,
    bindingRevision: "synthetic-owner-2",
  });
  await a.activateLegacyOwnerBridge(f.DB, {
    ...plan,
    operationId: OP2,
    expectedFormerLogin: "provestx",
    expectedFormerDisplay: "Provestx",
  });
  assert.equal(
    f.sql.prepare("SELECT binding_revision FROM legacy_owner_sessions").get()
      .binding_revision,
    "synthetic-owner-1",
  );
  await rejects(f.manager.assign(f.principal, assignment()), "FORBIDDEN");
});

test("unbinding the server bridge leaves records intact and removes owner admission", async (t) => {
  const f = await fixture(t);
  a.unbindLegacyOwnerBridge(f.DB);
  assert.equal(await a.readLegacyOwnerBinding(f.DB), null);
  assert.equal(await a.resolveLegacyOwnerLogin(f.DB, "provest"), null);
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM platform_legacy_owner").get().n,
    1,
  );
  await rejects(f.manager.assign(f.principal, assignment()), "FORBIDDEN");
});

test("rows alone, cloned DB objects and environment strings never enable owner or alias", async (t) => {
  const f = await fixture(t);
  const cloned = { ...f.DB, LEGACY_OWNER_ENABLED: "true" };
  assert.equal(await a.readLegacyOwnerBinding(cloned), null);
  assert.equal(await a.resolveLegacyOwnerLogin(cloned, "provest"), null);
  for (const raw of ["provest", "ProVest", "PROVEST"])
    assert.equal(await a.resolveLegacyOwnerLogin(f.DB, raw), "admin");
  for (const raw of [
    "admin",
    "provestx",
    "⁺destinyRR₊",
    "ＰＲＯＶＥＳＴ",
    "\u00a0provest\u00a0",
  ])
    assert.equal(await a.resolveLegacyOwnerLogin(f.DB, raw), null);
  assert.equal(f.principal.accountId, null);
  assert.equal(f.principal.dataOwner, "legacy:admin");
  assert.deepEqual(f.principal.capabilities, [
    "business:manage",
    "business:body:read",
    "platform:admins:assign",
  ]);
});

test("activation refuses native owners and stale identity snapshots without partial renames", async (t) => {
  const f = await fixture(t, false);
  f.sql
    .prepare("INSERT INTO platform_owner VALUES(1,?,'native-1')")
    .run(TARGET);
  await rejects(a.activateLegacyOwnerBridge(f.DB, plan), "REVISION_CONFLICT");
  assert.equal(
    f.sql.prepare("SELECT username FROM auth_users WHERE id=?").get(FORMER)
      .username,
    "provest",
  );
  f.sql.exec("DELETE FROM platform_owner");
  await rejects(
    a.activateLegacyOwnerBridge(f.DB, {
      ...plan,
      expectedFormerDisplay: "PROVEST",
    }),
    "REVISION_CONFLICT",
  );
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM legacy_owner_operations").get().n,
    0,
  );
});

test("ignored activation profile or audit writes abort the entire rename and owner batch", async (t) => {
  for (const table of ["account_profiles", "legacy_owner_audit"]) {
    const f = await fixture(t, false);
    f.sql.exec(
      table === "account_profiles"
        ? `CREATE TRIGGER ignore_profile BEFORE UPDATE ON account_profiles BEGIN SELECT RAISE(IGNORE); END`
        : `CREATE TRIGGER ignore_audit BEFORE INSERT ON legacy_owner_audit BEGIN SELECT RAISE(IGNORE); END`,
    );
    await rejects(a.activateLegacyOwnerBridge(f.DB, plan), "UNAVAILABLE");
    assert.equal(
      f.sql.prepare("SELECT username FROM auth_users WHERE id=?").get(FORMER)
        .username,
      "provest",
    );
    assert.equal(
      f.sql.prepare("SELECT COUNT(*) n FROM platform_legacy_owner").get().n,
      0,
    );
    assert.equal(
      f.sql.prepare("SELECT COUNT(*) n FROM legacy_owner_operations").get().n,
      0,
    );
  }
});

test("mutual exclusion rejects INSERT and readers refuse already conflicting owners", async (t) => {
  const f = await fixture(t);
  assert.throws(
    () =>
      f.sql
        .prepare("INSERT INTO platform_owner VALUES(1,?,'native-1')")
        .run(TARGET),
    /owner conflict/,
  );
  f.sql.exec("DROP TRIGGER native_owner_insert");
  f.sql
    .prepare("INSERT INTO platform_owner VALUES(1,?,'native-1')")
    .run(TARGET);
  assert.throws(
    () => f.sql.prepare("UPDATE platform_owner SET revision='native-2'").run(),
    /owner conflict/,
  );
  assert.throws(
    () =>
      f.sql
        .prepare("UPDATE platform_legacy_owner SET revision='legacy-2'")
        .run(),
    /owner conflict/,
  );
  await rejects(a.readLegacyOwnerBinding(f.DB), "UNAVAILABLE");
});

test("legacy assignment persists strict actor audit, exact receipt and revokes reset tickets", async (t) => {
  const f = await fixture(t);
  f.sql
    .prepare(
      "INSERT INTO auth_password_reset_tokens(token_hash,user_id,created_at,expires_at) VALUES(?,?,1,2)",
    )
    .run("b".repeat(64), TARGET);
  const saved = await f.manager.assign(f.principal, assignment());
  assert.deepEqual(await f.manager.assign(f.principal, assignment()), saved);
  assert.equal(
    f.sql
      .prepare(
        "SELECT COUNT(*) n FROM account_capability_grants WHERE user_id=? AND revoked_at IS NULL",
      )
      .get(TARGET).n,
    2,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT COUNT(*) n FROM auth_password_reset_tokens WHERE user_id=?",
      )
      .get(TARGET).n,
    0,
  );
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM account_admin_audit").get().n,
    0,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT actor_subject FROM legacy_owner_audit WHERE action='administrator_assignment'",
      )
      .get().actor_subject,
    "legacy:admin",
  );
  await rejects(
    f.manager.assign(f.principal, { ...assignment(), administrator: false }),
    "IDEMPOTENCY_CONFLICT",
  );
  await rejects(
    f.manager.assign(f.principal, assignment(OP2)),
    "REVISION_CONFLICT",
  );
});

test("preexisting unenrolled admin session has no owner assignment authority", async (t) => {
  const f = await fixture(t);
  f.sql.exec("DELETE FROM legacy_owner_sessions");
  await rejects(f.manager.assign(f.principal, assignment()), "FORBIDDEN");
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM account_grant_state").get().n,
    0,
  );
});

test("logout, expiry, enrollment or binding revision changes before the batch fence stop writes", async (t) => {
  for (const mutation of [
    "DELETE FROM auth_sessions",
    "UPDATE auth_sessions SET expires_at=0",
    "UPDATE legacy_owner_sessions SET binding_revision='changed'",
    "UPDATE platform_legacy_owner SET revision='changed'",
    "UPDATE platform_legacy_owner SET evidence_ref='changed'",
  ]) {
    const f = await fixture(t);
    f.DB.beforeBatch = () => f.sql.exec(mutation);
    await rejects(
      f.manager.assign(f.principal, assignment()),
      "REVISION_CONFLICT",
    );
    assert.equal(
      f.sql.prepare("SELECT COUNT(*) n FROM account_grant_state").get().n,
      0,
    );
    assert.equal(
      f.sql
        .prepare(
          "SELECT COUNT(*) n FROM legacy_owner_audit WHERE action='administrator_assignment'",
        )
        .get().n,
      0,
    );
  }
});

test("missing session SQL fence is unavailable rather than a binding-only grant", async (t) => {
  const f = await fixture(t);
  const manager = a.createLegacyOwnerGrantManager(f.DB, {
    ...identity(f.DB),
    async legacyOwnerTransactionChecks() {
      return [];
    },
  });
  await rejects(manager.assign(f.principal, assignment()), "UNAVAILABLE");
});

test("corrupt target grants fail closed instead of being adopted during promotion", async (t) => {
  const f = await fixture(t);
  f.sql
    .prepare("INSERT INTO account_grant_state VALUES(?,'state-1')")
    .run(TARGET);
  f.sql
    .prepare(
      "INSERT INTO account_capability_grants VALUES(?,'own:uploads:write','other-state',NULL)",
    )
    .run(TARGET);
  await rejects(
    f.manager.assign(f.principal, assignment(OP, "g:state-1.o:-")),
    "UNAVAILABLE",
  );
});

test("ignored grant, audit and reset revocation writes roll back operation and authority", async (t) => {
  for (const trigger of [
    "CREATE TRIGGER ignore_grant BEFORE INSERT ON account_capability_grants BEGIN SELECT RAISE(IGNORE); END",
    "CREATE TRIGGER ignore_audit BEFORE INSERT ON legacy_owner_audit WHEN NEW.action='administrator_assignment' BEGIN SELECT RAISE(IGNORE); END",
    "CREATE TRIGGER ignore_reset BEFORE DELETE ON auth_password_reset_tokens BEGIN SELECT RAISE(IGNORE); END",
  ]) {
    const f = await fixture(t);
    f.sql
      .prepare(
        "INSERT INTO auth_password_reset_tokens(token_hash,user_id,created_at,expires_at) VALUES(?,?,1,2)",
      )
      .run("b".repeat(64), TARGET);
    f.sql.exec(trigger);
    await rejects(f.manager.assign(f.principal, assignment()), "UNAVAILABLE");
    assert.equal(
      f.sql.prepare("SELECT COUNT(*) n FROM account_grant_state").get().n,
      0,
    );
    assert.equal(
      f.sql
        .prepare(
          "SELECT COUNT(*) n FROM legacy_owner_operations WHERE route='/api/local/v2/admins/assign'",
        )
        .get().n,
      0,
    );
    assert.equal(
      f.sql
        .prepare(
          "SELECT COUNT(*) n FROM auth_password_reset_tokens WHERE user_id=?",
        )
        .get(TARGET).n,
      1,
    );
  }
});

test("corrupted durable audit prevents receipt replay", async (t) => {
  const f = await fixture(t);
  await f.manager.assign(f.principal, assignment());
  f.sql.exec(
    "DELETE FROM legacy_owner_audit WHERE action='administrator_assignment'",
  );
  await rejects(f.manager.assign(f.principal, assignment()), "UNAVAILABLE");
});

test("legacy audit accepts strict metadata and rejects bodies, tokens, paths and compatibility slugs", () => {
  const event = {
    eventId: OP,
    requestId: OP2,
    action: "body_read",
    phase: "approved",
    actorSubject: "legacy:admin",
    bindingRevision: bridge.bindingRevision,
    targetOwner: TARGET,
    targetKind: "material_clean_page",
    targetId: DESTINY,
    targetRevision: "page:revision_1",
    page: 1,
    purpose: "support",
    reason: null,
    createdAt: "2026-10-12T12:00:00.000Z",
  };
  assert.ok(a.legacyOwnerAuditInsert(event).sql.includes("legacy_owner_audit"));
  for (const patch of [
    { targetId: "private/course/file.pdf" },
    { targetId: "v2." + TOKEN_HASH },
    { targetId: TOKEN_HASH },
    { targetRevision: "the private answer is..." },
    { targetRevision: TOKEN_HASH },
    { targetRevision: "v2." + TOKEN_HASH },
    { reason: "private answer contents" },
    { reason: "v2." + TOKEN_HASH },
    { createdAt: "2026-10-12T12:00:00+08:00" },
    { targetKind: "account" },
    { actorSubject: TARGET },
  ])
    assert.throws(() => a.legacyOwnerAuditInsert({ ...event, ...patch }));
  assert.throws(() =>
    a.legacyOwnerAuditInsert({
      ...event,
      action: "password_reset",
      targetKind: "account",
      targetId: "legacy_slug",
      page: null,
      purpose: null,
    }),
  );
  assert.throws(() =>
    a.legacyOwnerAuditInsert({
      ...event,
      action: "administrator_assignment",
      targetKind: "account",
    }),
  );
});

test("identity errors preserve safe authentication codes without exposing internal failures", async (t) => {
  const f = await fixture(t);
  for (const [code, status, expected] of [
    ["AUTH_REQUIRED", 401, "AUTH_REQUIRED"],
    ["FORBIDDEN", 403, "FORBIDDEN"],
    ["INTERNAL_DETAILS", 500, "UNAVAILABLE"],
  ]) {
    const manager = a.createLegacyOwnerGrantManager(f.DB, {
      ...identity(f.DB),
      async revalidateLegacyOwner() {
        throw Object.assign(new Error("internal details"), { code, status });
      },
    });
    await rejects(manager.assign(f.principal, assignment()), expected);
  }
});

async function miniflareFixture(t) {
  const mf = new Miniflare({
    modules: true,
    script: 'export default {fetch(){return new Response("synthetic")}}',
    compatibilityDate: "2026-05-22",
    d1Databases: { DB: "legacy-owner-synthetic" },
    d1Persist: false,
  });
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database("DB");
  await DB.batch([...baseDdl, ...ownerDdl].map((query) => DB.prepare(query)));
  await seed(DB);
  await a.activateLegacyOwnerBridge(DB, plan);
  await enroll(DB);
  const principal = a.principalFromLegacyOwner(
    await a.readLegacyOwnerBinding(DB),
  );
  return {
    DB,
    principal,
    manager: a.createLegacyOwnerGrantManager(DB, identity(DB)),
  };
}
test("actual D1 simultaneous retry yields one assignment receipt, two grants and one audit", async (t) => {
  const f = await miniflareFixture(t);
  const receipts = await Promise.all([
    f.manager.assign(f.principal, assignment()),
    f.manager.assign(f.principal, assignment()),
  ]);
  assert.deepEqual(receipts[0], receipts[1]);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM legacy_owner_audit WHERE action='administrator_assignment'",
      ).first()
    ).n,
    1,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM account_capability_grants WHERE user_id=? AND revoked_at IS NULL",
      )
        .bind(TARGET)
        .first()
    ).n,
    2,
  );
});
test("actual D1 silently ignored audit rolls back grants and durable operation", async (t) => {
  const f = await miniflareFixture(t);
  await f.DB.prepare(
    "CREATE TRIGGER ignore_audit BEFORE INSERT ON legacy_owner_audit WHEN NEW.action='administrator_assignment' BEGIN SELECT RAISE(IGNORE); END",
  ).run();
  await rejects(f.manager.assign(f.principal, assignment()), "UNAVAILABLE");
  assert.equal(
    (await f.DB.prepare("SELECT COUNT(*) n FROM account_grant_state").first())
      .n,
    0,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM legacy_owner_operations WHERE route='/api/local/v2/admins/assign'",
      ).first()
    ).n,
    0,
  );
});
