// Actual local Miniflare D1 batch/SQLite engine. Synthetic identities only.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage2-identity-d1-"));
const require = createRequire(path.join(app, "package.json"));
const { Miniflare } = require("miniflare");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/access/identity.ts"; export * from "./cloud/access/grants.ts"; export * from "./cloud/accounts.ts"; export {createTaskConfirmationPort} from "./cloud/access/task-confirmation.ts"; export {issueResetLink,redeemResetLink} from "./cloud/password-reset.mjs";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "access.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
});
const a = await import(pathToFileURL(path.join(temp, "access.mjs")));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const OWNER = "33333333-3333-4333-8333-333333333333",
  USER = "11111111-1111-4111-8111-111111111111",
  OP = "44444444-4444-4444-8444-444444444444";
const stage2Schema = [
  "CREATE TABLE account_profiles(user_id TEXT PRIMARY KEY REFERENCES auth_users(id),display_username TEXT NOT NULL)",
  "CREATE TABLE account_grant_state(user_id TEXT PRIMARY KEY REFERENCES auth_users(id),revision TEXT NOT NULL)",
  "CREATE TABLE account_capability_grants(user_id TEXT REFERENCES auth_users(id),capability TEXT NOT NULL,revision TEXT NOT NULL,revoked_at TEXT,PRIMARY KEY(user_id,capability))",
  "CREATE TABLE platform_owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1),user_id TEXT UNIQUE REFERENCES auth_users(id),revision TEXT NOT NULL)",
  "CREATE TABLE account_legacy_owner_map(legacy_scope TEXT PRIMARY KEY,account_id TEXT REFERENCES auth_users(id),evidence_ref TEXT NOT NULL,revision TEXT NOT NULL,writer_source TEXT NOT NULL,valid_from TEXT NOT NULL,valid_until TEXT NOT NULL)",
  "CREATE TABLE account_access_operations(actor_id TEXT NOT NULL,route TEXT NOT NULL,operation_id TEXT NOT NULL,request_hash TEXT NOT NULL,receipt TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(actor_id,route,operation_id))",
  "CREATE TABLE account_admin_audit(event_id TEXT PRIMARY KEY,request_id TEXT,action TEXT,phase TEXT,actor_id TEXT,grant_revision TEXT,target_owner TEXT,target_kind TEXT,target_id TEXT,target_revision TEXT,page INTEGER,purpose TEXT,reason TEXT,created_at TEXT)",
];
async function setup(t) {
  const mf = new Miniflare({
    modules: true,
    script: 'export default {fetch(){return new Response("synthetic")}}',
    compatibilityDate: "2026-05-22",
    d1Databases: { DB: "stage2-synthetic" },
    d1Persist: false,
  });
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database("DB");
  const base = ["0002-isolated-account-preview.sql", "0005-password-reset.sql"]
    .map((name) =>
      fs.readFileSync(path.join(app, "cloud/migrations", name), "utf8"),
    )
    .join("\n")
    .replace(/^\s*--.*$/gm, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await DB.batch([...base, ...stage2Schema].map((query) => DB.prepare(query)));
  const now = Date.now(),
    token = "v2." + "1".repeat(64);
  await DB.batch([
    DB.prepare("INSERT INTO auth_users VALUES(?,?,'synthetic','user',?)").bind(
      OWNER,
      "ownerman",
      now,
    ),
    DB.prepare("INSERT INTO auth_users VALUES(?,?,'synthetic','user',?)").bind(
      USER,
      "student_a",
      now,
    ),
    DB.prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)").bind(
      await a.tokenHash(token),
      OWNER,
      now,
      now,
      now + 600000,
    ),
    DB.prepare("INSERT INTO platform_owner VALUES(1,?,'owner-1')").bind(OWNER),
  ]);
  const port = a.createIdentityPort({ DB, ACCOUNTS_ENABLED: "true" });
  const principal = await port.resolve(
    new Request("https://synthetic.invalid/api/local/v2/admins/assign", {
      method: "POST",
      headers: {
        Cookie: "__Host-workbench=" + token,
        Origin: "https://synthetic.invalid",
        "X-Workbench-CSRF": await a.tokenHash("csrf:" + token),
      },
    }),
  );
  const manager = a.createGrantManager(DB, port);
  const input = {
    contractVersion: "unnc-stage2-v1",
    operationId: OP,
    expectedRevision: "g:ungranted.o:-",
    targetAccountId: USER,
    administrator: true,
  };
  return { DB, port, principal, manager, input };
}
test("Miniflare revalidate and task prepare never touch an idle but valid session", async (t) => {
  const f = await setup(t);
  const oldSeen = Date.now() - 300000;
  await f.DB.prepare("UPDATE auth_sessions SET last_seen_at=? WHERE user_id=?")
    .bind(oldSeen, OWNER)
    .run();
  await f.DB.prepare(
    "CREATE TRIGGER forbid_session_touch BEFORE UPDATE OF last_seen_at ON auth_sessions BEGIN SELECT RAISE(ABORT,'unexpected session touch'); END",
  ).run();
  await f.DB.prepare(
    "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
  ).run();
  const fresh = await f.port.revalidate(f.principal, "own:intake:confirm");
  assert.equal(fresh.accountId, OWNER);
  const taskPort = a.createTaskConfirmationPort({ DB: f.DB }, f.port);
  const plan = await taskPort.prepare(
    f.principal,
    OP,
    "1".repeat(64),
    [],
    "55555555-5555-4555-8555-555555555555",
    "66666666-6666-4666-8666-666666666666",
  );
  assert.deepEqual(plan.taskIds, []);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT last_seen_at FROM auth_sessions WHERE user_id=?",
      )
        .bind(OWNER)
        .first()
    ).last_seen_at,
    oldSeen,
  );
  assert.equal(
    (await f.DB.prepare("SELECT COUNT(*) n FROM workbench_snapshot").first()).n,
    0,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM account_access_operations",
      ).first()
    ).n,
    0,
  );
  await f.DB.prepare("DROP TRIGGER forbid_session_touch").run();
  const token = "v2." + "1".repeat(64);
  await f.port.resolve(
    new Request("https://synthetic.invalid/api/local/v2/me", {
      headers: { Cookie: "__Host-workbench=" + token },
    }),
  );
  assert.ok(
    (
      await f.DB.prepare(
        "SELECT last_seen_at FROM auth_sessions WHERE user_id=?",
      )
        .bind(OWNER)
        .first()
    ).last_seen_at > oldSeen,
  );
});
test("Miniflare assignment persists exact receipt, two grants and audit; simultaneous retry yields one", async (t) => {
  const f = await setup(t);
  const responses = await Promise.all([
    f.manager.assign(f.principal, f.input),
    f.manager.assign(f.principal, f.input),
  ]);
  assert.deepEqual(responses[0], responses[1]);
  for (const [table, count] of [
    ["account_access_operations", 1],
    ["account_capability_grants", 2],
    ["account_admin_audit", 1],
  ])
    assert.equal(
      (await f.DB.prepare("SELECT COUNT(*) n FROM " + table).first()).n,
      count,
    );
  assert.equal(
    (await a.readAccountAuthority(f.DB, USER)).principal.role,
    "administrator",
  );
});
test("shell authentication does not need display profile but account details still do", async (t) => {
  const f = await setup(t);
  const env = {
    DB: f.DB,
    ACCOUNTS_ENABLED: "true",
    STAGE2_ACCESS_ENABLED: "true",
  };
  const helpers = { legacyRole: async () => null, destination: () => "/" };
  const headers = { Cookie: "__Host-workbench=v2." + "1".repeat(64) };
  await f.DB.prepare("DROP TABLE account_profiles").run();
  for (const path of [
    "/",
    "/practice/recall",
    "/_next/static/chunks/test.js",
  ]) {
    const result = await a.accountAuth(
      new Request("https://synthetic.invalid" + path, { headers }),
      env,
      helpers,
    );
    assert.equal(result.identity?.id, OWNER);
    assert.equal(result.response, undefined);
  }
  const details = await a.accountAuth(
    new Request("https://synthetic.invalid/auth/me", { headers }),
    env,
    helpers,
  );
  assert.equal(details.response.status, 503);
  await f.DB.prepare(stage2Schema[0]).run();
  await f.DB.prepare("INSERT INTO account_profiles VALUES(?,?)")
    .bind(OWNER, "OwnerMan")
    .run();
  const restored = await a.accountAuth(
    new Request("https://synthetic.invalid/auth/me", { headers }),
    env,
    helpers,
  );
  assert.equal((await restored.response.json()).account.username, "OwnerMan");
  await f.DB.prepare("DELETE FROM auth_sessions WHERE user_id=?")
    .bind(OWNER)
    .run();
  const revoked = await a.accountAuth(
    new Request("https://synthetic.invalid/practice/recall", { headers }),
    env,
    helpers,
  );
  assert.equal(revoked.response.status, 303);
  const anonymous = await a.accountAuth(
    new Request("https://synthetic.invalid/practice/recall"),
    env,
    helpers,
  );
  assert.equal(anonymous.response.status, 303);
});
test("native owner and administrators retain the same private learning capabilities and UUID ownership as users", async (t) => {
  const f = await setup(t);
  const student = (await a.readAccountAuthority(f.DB, USER)).principal;
  const owner = (await a.readAccountAuthority(f.DB, OWNER)).principal;
  await f.manager.assign(f.principal, f.input);
  const administrator = (await a.readAccountAuthority(f.DB, USER)).principal;
  for (const principal of [student, owner, administrator]) {
    assert.deepEqual(
      principal.capabilities.filter((capability) =>
        capability.startsWith("own:"),
      ),
      a.OWN_CAPABILITIES,
    );
    assert.equal(principal.dataOwner, principal.accountId);
  }
  assert.equal(owner.role, "platform_owner");
  assert.equal(administrator.role, "administrator");
  assert.equal(student.capabilities.includes("business:body:read"), false);
  assert.equal(owner.capabilities.includes("business:body:read"), true);
  assert.equal(owner.capabilities.includes("platform:admins:assign"), true);
  assert.equal(
    administrator.capabilities.includes("platform:admins:assign"),
    false,
  );
  const session = await a.accountAuth(
    new Request("https://synthetic.invalid/auth/me", {
      headers: { Cookie: "__Host-workbench=v2." + "1".repeat(64) },
    }),
    { DB: f.DB, ACCOUNTS_ENABLED: "true", STAGE2_ACCESS_ENABLED: "true" },
    { legacyRole: async () => null, destination: () => "/" },
  );
  const body = await session.response.json();
  assert.equal(body.account.id, OWNER);
  assert.equal(body.account.role, "user");
  assert.equal(body.accountPreview, true);
  assert.equal(
    (
      await f.DB.prepare("SELECT role FROM auth_users WHERE id=?")
        .bind(OWNER)
        .first()
    ).role,
    "user",
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM account_legacy_owner_map",
      ).first()
    ).n,
    0,
  );
  assert.equal(await a.readAccountAuthority(f.DB, "legacy:admin"), null);
  assert.equal(
    await a.readAccountAuthority(f.DB, "77777777-7777-4777-8777-777777777777"),
    null,
  );
});
test("Miniflare old reset ticket stays invalid after promotion and demotion", async (t) => {
  const f = await setup(t);
  await f.DB.prepare("UPDATE auth_users SET password_hash=? WHERE id=?")
    .bind(await a.hashPassword("Synthetic-old-password!"), USER)
    .run();
  const link = await a.issueResetLink(f.DB, {
    id: USER,
    username: "student_a",
    origin: "https://synthetic.invalid",
  });
  const reset = {
    token: link.url.split("=")[1],
    password: "Synthetic-new-password!",
    confirmPassword: "Synthetic-new-password!",
  };
  const saved = await f.manager.assign(f.principal, f.input);
  await assert.rejects(
    a.redeemResetLink(f.DB, reset),
    (error) => error.status === 400,
  );
  await f.manager.assign(f.principal, {
    ...f.input,
    operationId: "55555555-5555-4555-8555-555555555555",
    administrator: false,
    expectedRevision: saved.grantRevision,
  });
  await assert.rejects(
    a.redeemResetLink(f.DB, reset),
    (error) => error.status === 400,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM auth_password_reset_tokens WHERE user_id=?",
      )
        .bind(USER)
        .first()
    ).n,
    0,
  );
});
test("Miniflare ignored ticket delete aborts authority, audit and gate changes", async (t) => {
  const f = await setup(t),
    now = Date.now();
  await f.DB.prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)")
    .bind("a".repeat(64), USER, now, now + 600000)
    .run();
  await f.DB.prepare(
    "CREATE TRIGGER ignore_ticket_delete BEFORE DELETE ON auth_password_reset_tokens BEGIN SELECT RAISE(IGNORE); END",
  ).run();
  await assert.rejects(
    f.manager.assign(f.principal, f.input),
    (error) => error.code === "UNAVAILABLE" && error.status === 503,
  );
  for (const table of [
    "account_access_operations",
    "account_grant_state",
    "account_capability_grants",
    "account_admin_audit",
  ])
    assert.equal(
      (await f.DB.prepare("SELECT COUNT(*) n FROM " + table).first()).n,
      0,
    );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM auth_password_reset_tokens",
      ).first()
    ).n,
    1,
  );
  assert.equal(
    (await a.readAccountAuthority(f.DB, USER)).principal.role,
    "user",
  );
});
for (const [name, trigger] of [
  [
    "audit IGNORE",
    "CREATE TRIGGER ignore_audit BEFORE INSERT ON account_admin_audit BEGIN SELECT RAISE(IGNORE); END",
  ],
  [
    "state IGNORE",
    "CREATE TRIGGER ignore_state BEFORE INSERT ON account_grant_state BEGIN SELECT RAISE(IGNORE); END",
  ],
  [
    "grant IGNORE",
    "CREATE TRIGGER ignore_grant BEFORE INSERT ON account_capability_grants WHEN NEW.capability='business:body:read' BEGIN SELECT RAISE(IGNORE); END",
  ],
])
  test(
    "Miniflare " + name + " rolls back gate and all authority changes",
    async (t) => {
      const f = await setup(t);
      await f.DB.prepare(trigger).run();
      await assert.rejects(
        f.manager.assign(f.principal, f.input),
        (error) => error.code === "UNAVAILABLE" && error.status === 503,
      );
      for (const table of [
        "account_access_operations",
        "account_grant_state",
        "account_capability_grants",
        "account_admin_audit",
      ])
        assert.equal(
          (await f.DB.prepare("SELECT COUNT(*) n FROM " + table).first()).n,
          0,
        );
      assert.equal(
        (await a.readAccountAuthority(f.DB, USER)).principal.role,
        "user",
      );
    },
  );
