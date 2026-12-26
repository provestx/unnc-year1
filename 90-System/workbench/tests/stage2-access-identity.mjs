// Synthetic users, real local SQLite constraints/transactions and bundled TS.
// No production D1, credential, network, paid provider or migration is used.
import { test, after } from "node:test";
import { screenshotPng } from "./fixtures/stage2-dataset.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage2-identity-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/access/identity.ts"; export * from "./cloud/access/grants.ts"; export * from "./cloud/accounts.ts"; export * from "./lib/access/username.ts"; export * from "./lib/stage2-contracts.ts"; export {issueResetLink,redeemResetLink} from "./cloud/password-reset.mjs";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "access.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const a = await import(pathToFileURL(path.join(temp, "access.mjs")));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const OWNER = "33333333-3333-4333-8333-333333333333";
const OP1 = "44444444-4444-4444-8444-444444444444";
const OP2 = "55555555-5555-4555-8555-555555555555";
const OP3 = "66666666-6666-4666-8666-666666666666";
const origin = "https://synthetic.invalid";
const helpers = { legacyRole: async () => null, destination: () => "/" };

// Synthetic model input, deliberately not a repository/production migration.
const newSchema = `
CREATE TABLE account_profiles(user_id TEXT PRIMARY KEY REFERENCES auth_users(id),display_username TEXT NOT NULL);
CREATE TABLE account_grant_state(user_id TEXT PRIMARY KEY REFERENCES auth_users(id),revision TEXT NOT NULL);
CREATE TABLE account_capability_grants(user_id TEXT REFERENCES auth_users(id),capability TEXT NOT NULL,revision TEXT NOT NULL,revoked_at TEXT,PRIMARY KEY(user_id,capability));
CREATE TABLE platform_owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1),user_id TEXT UNIQUE REFERENCES auth_users(id),revision TEXT NOT NULL);
CREATE TABLE account_legacy_owner_map(legacy_scope TEXT PRIMARY KEY,account_id TEXT REFERENCES auth_users(id),evidence_ref TEXT NOT NULL,revision TEXT NOT NULL,writer_source TEXT NOT NULL,valid_from TEXT NOT NULL,valid_until TEXT NOT NULL);
CREATE TABLE account_access_operations(actor_id TEXT,route TEXT,operation_id TEXT,request_hash TEXT NOT NULL,receipt TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(actor_id,route,operation_id));
CREATE TABLE account_admin_audit(event_id TEXT PRIMARY KEY,request_id TEXT,action TEXT,phase TEXT,actor_id TEXT,grant_revision TEXT,target_owner TEXT,target_kind TEXT,target_id TEXT,target_revision TEXT,page INTEGER,purpose TEXT,reason TEXT,created_at TEXT);
`;
function d1(sql) {
  return {
    prepare(query) {
      const prepared = sql.prepare(query);
      let values = [];
      const s = {
        bind(...input) {
          values = input;
          return s;
        },
        async first() {
          return prepared.get(...values) ?? null;
        },
        async all() {
          return { success: true, results: prepared.all(...values) };
        },
        async run() {
          return s._run();
        },
        _run() {
          return {
            success: true,
            meta: { changes: Number(prepared.run(...values).changes) },
          };
        },
      };
      return s;
    },
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = statements.map((s) => s._run());
        sql.exec("COMMIT");
        return results;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
async function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/0002-isolated-account-preview.sql"),
      "utf8",
    ),
  );
  sql.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/0004-student-email.sql"),
      "utf8",
    ),
  );
  sql.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/0005-password-reset.sql"),
      "utf8",
    ),
  );
  sql.exec(newSchema);
  const tokens = new Map();
  for (const [index, id, name] of [
    [1, U1, "student_a"],
    [2, U2, "provest"],
    [3, OWNER, "ownerman"],
  ]) {
    sql
      .prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,?,'synthetic','user',?)",
      )
      .run(id, name, Date.now());
    const token = "v2." + String(index).repeat(64);
    tokens.set(id, token);
    const now = Date.now();
    sql
      .prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)")
      .run(await a.tokenHash(token), id, now, now, now + 600000);
  }
  sql.prepare("INSERT INTO account_profiles VALUES(?,?)").run(U1, "StuDent_A");
  sql.prepare("INSERT INTO platform_owner VALUES(1,?,'owner-1')").run(OWNER);
  const DB = d1(sql);
  const env = { DB, ACCOUNTS_ENABLED: "true", STAGE2_ACCESS_ENABLED: "true" };
  const port = a.createIdentityPort(env);
  const request = async (id, route = "/me", method = "GET", extra = {}) =>
    new Request(origin + "/api/local/v2" + route, {
      method,
      headers: {
        Cookie: "__Host-workbench=" + tokens.get(id),
        ...(method === "POST"
          ? {
              Origin: origin,
              "X-Workbench-CSRF": await a.tokenHash("csrf:" + tokens.get(id)),
            }
          : {}),
        ...extra,
      },
    });
  const principal = async (id, route = "/me", method = "GET") =>
    port.resolve(await request(id, route, method));
  const manager = a.createGrantManager(DB, port);
  return { sql, DB, env, port, request, principal, manager, tokens };
}
const assignment = (
  target,
  administrator,
  operationId = OP1,
  expectedRevision = "g:ungranted.o:-",
) => ({
  contractVersion: a.CONTRACT_VERSION,
  operationId,
  expectedRevision,
  targetAccountId: target,
  administrator,
});
const rejects = (promise, code, status) =>
  assert.rejects(
    promise,
    (error) =>
      error.code === code && (status === undefined || error.status === status),
  );
const route = (method, path) => {
  const found = a.STAGE2_ROUTES.find(
    (item) => item.method === method && item.path === "/api/local/v2" + path,
  );
  assert.ok(found, `${method} ${path} must remain registered`);
  return found;
};
test("privilege transitions permanently revoke pre-promotion reset tickets", async (t) => {
  const f = await fixture(t),
    owner = await f.principal(OWNER);
  f.sql
    .prepare("UPDATE auth_users SET password_hash=? WHERE id=?")
    .run(await a.hashPassword("Synthetic-old-password!"), U1);
  const link = await a.issueResetLink(f.DB, {
    id: U1,
    username: "student_a",
    origin,
  });
  const input = {
    token: link.url.split("=")[1],
    password: "Synthetic-new-password!",
    confirmPassword: "Synthetic-new-password!",
  };
  const receipt = await f.manager.assign(owner, assignment(U1, true));
  await assert.rejects(
    a.redeemResetLink(f.DB, input),
    (error) => error.status === 400,
  );
  await f.manager.assign(
    owner,
    assignment(U1, false, OP2, receipt.grantRevision),
  );
  await assert.rejects(
    a.redeemResetLink(f.DB, input),
    (error) => error.status === 400,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT COUNT(*) n FROM auth_password_reset_tokens WHERE user_id=?",
      )
      .get(U1).n,
    0,
  );
  const fresh = await a.issueResetLink(f.DB, {
    id: U1,
    username: "student_a",
    origin,
  });
  assert.deepEqual(
    await a.redeemResetLink(f.DB, { ...input, token: fresh.url.split("=")[1] }),
    { ok: true },
  );
});
test("ignored ticket revocation and missing ticket schema cannot change grants", async (t) => {
  const f = await fixture(t),
    owner = await f.principal(OWNER),
    now = Date.now();
  f.sql
    .prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)")
    .run("a".repeat(64), U1, now, now + 600000);
  f.sql.exec(
    "CREATE TRIGGER ignore_ticket_delete BEFORE DELETE ON auth_password_reset_tokens BEGIN SELECT RAISE(IGNORE); END;",
  );
  await rejects(
    f.manager.assign(owner, assignment(U1, true)),
    "UNAVAILABLE",
    503,
  );
  assert.equal((await f.principal(U1)).role, "user");
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM account_access_operations").get().n,
    0,
  );
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM account_admin_audit").get().n,
    0,
  );
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM auth_password_reset_tokens").get().n,
    1,
  );
  f.sql.exec("DROP TABLE auth_password_reset_tokens");
  await rejects(
    f.manager.assign(owner, assignment(U1, true)),
    "UNAVAILABLE",
    503,
  );
  assert.equal((await f.principal(U1)).role, "user");
});

test("UUID principal preserves display, default own capabilities, no inferred staff and no token", async (t) => {
  const f = await fixture(t),
    p = await f.principal(U1),
    named = await f.principal(U2);
  assert.equal(p.username, "StuDent_A");
  assert.equal(p.dataOwner, U1);
  assert.equal(p.role, "user");
  assert.deepEqual([...p.capabilities], [...a.OWN_CAPABILITIES]);
  assert.equal(named.role, "user");
  assert.equal(JSON.stringify(p).includes("v2."), false);
  assert.equal(Object.isFrozen(p), true);
  assert.deepEqual(await f.port.taskScope(p), {
    ownerId: U1,
    source: "provided",
  });
  await f.port.authorize(p, route("GET", "/me"));
  await rejects(
    f.port.authorize(
      { ...p, role: "platform_owner", capabilities: a.capabilities },
      route("GET", "/me"),
    ),
    "FORBIDDEN",
  );
  await rejects(f.port.taskScope({ ...p, dataOwner: U2 }), "FORBIDDEN");
});
test("request hashing sorts object keys recursively while preserving array order", async () => {
  assert.equal(
    await a.accessRequestHash({ z: { b: 2, a: 1 }, a: [{ b: 2, a: 1 }] }),
    await a.accessRequestHash({ a: [{ a: 1, b: 2 }], z: { a: 1, b: 2 } }),
  );
  assert.notEqual(
    await a.accessRequestHash({ a: [1, 2] }),
    await a.accessRequestHash({ a: [2, 1] }),
  );
});
test("authorization rejects forged route capabilities and unknown encodings before body reads", async (t) => {
  const f = await fixture(t);
  const req = await f.request(U1, "/admins/assign", "POST", {
    "X-Role": "platform_owner",
  });
  let reads = 0;
  req.text = async () => {
    reads++;
    throw new Error("body was read");
  };
  const p = await f.port.resolve(req);
  await rejects(
    f.port.authorize(p, route("POST", "/admins/assign")),
    "FORBIDDEN",
  );
  await rejects(
    f.port.authorize(p, {
      ...route("POST", "/admins/assign"),
      capability: "authenticated",
    }),
    "FORBIDDEN",
  );
  for (const [method, route] of [
    ["GET", "/admins/assign"],
    ["POST", "/intake/upload/"],
    ["POST", "/intake/%75pload"],
    ["POST", "/sessions"],
  ])
    await rejects(
      a.authorizeStage2Request(await f.request(U1, route, method), f.port),
      "NOT_FOUND",
      404,
    );
  assert.equal(reads, 0);
});
test("POST Origin, CSRF and declared body limits fail before reading body", async (t) => {
  const f = await fixture(t);
  for (const [headers, code, status] of [
    [{ Origin: "https://evil.invalid" }, "FORBIDDEN", 403],
    [{ "X-Workbench-CSRF": "" }, "FORBIDDEN", 403],
    [{ "Content-Length": "65537" }, "INVALID_INPUT", 413],
    [{ "Content-Length": "wat" }, "INVALID_INPUT", 413],
  ]) {
    const request = await f.request(U1, "/tasks/save", "POST", headers);
    let reads = 0;
    request.text = async () => {
      reads++;
      throw new Error("body was read");
    };
    await rejects(a.authorizeStage2Request(request, f.port), code, status);
    assert.equal(reads, 0);
  }
  const result = await a.authorizeStage2Request(
    await f.request(U1, "/tasks/save", "POST"),
    f.port,
  );
  assert.equal(result.principal.dataOwner, U1);
});
test("confirmation accepts thirty schema-valid long tasks before body reading", async (t) => {
  const f = await fixture(t);
  const content = {
    contractVersion: a.CONTRACT_VERSION,
    operationId: OP1,
    expectedRevision: "intake-1",
    intakeId: OP2,
    draftRevision: "draft-1",
    classification: {
      courseId: OP3,
      academicYear: "2026-2027",
      term: "semester_1",
      officialWeek: null,
      materialType: "lecture",
      title: "Synthetic long material",
      confidence: "high",
      evidence: [{ page: 1, excerpt: "Synthetic source" }],
    },
    tasks: Array.from({ length: 30 }, () => ({
      draftTaskId: crypto.randomUUID(),
      title: "Synthetic task",
      kind: "assignment",
      deadline: { value: null, basis: "none" },
      body: "长".repeat(4000),
      evidence: Array.from({ length: 10 }, () => ({
        page: 1,
        excerpt: "源".repeat(500),
      })),
    })),
  };
  assert.equal(a.confirmationSchema.safeParse(content).success, true);
  const body = JSON.stringify(content),
    length = new TextEncoder().encode(body).byteLength;
  assert.ok(length > 64 * 1024);
  assert.ok(length < 2 * 1024 * 1024);
  const request = new Request(
    await f.request(U1, "/intake/confirm", "POST", {
      "Content-Length": String(length),
    }),
    { body },
  );
  await a.authorizeStage2Request(request, f.port);
  assert.equal(request.bodyUsed, false);
  assert.deepEqual(await request.json(), content);
});
test("confirmation retains a 2MiB pre-body ceiling and other JSON routes remain 64KiB", async (t) => {
  const f = await fixture(t);
  const confirm = a.STAGE2_ROUTES.find((route) =>
    route.path.endsWith("/intake/confirm"),
  );
  const upload = a.STAGE2_ROUTES.find((route) =>
    route.path.endsWith("/intake/upload"),
  );
  assert.equal(a.stage2BodyLimit(confirm), 2 * 1024 * 1024);
  assert.equal(a.stage2BodyLimit(upload), 21 * 1024 * 1024);
  const tooLarge = new Request(
    await f.request(U1, "/intake/confirm", "POST", {
      "Content-Length": String(2 * 1024 * 1024 + 1),
    }),
    { body: "synthetic unread body" },
  );
  await rejects(
    a.authorizeStage2Request(tooLarge, f.port),
    "INVALID_INPUT",
    413,
  );
  assert.equal(tooLarge.bodyUsed, false);
  for (const route of ["/intake/draft", "/tasks/save"]) {
    const spec = a.STAGE2_ROUTES.find(
      (value) => value.path === "/api/local/v2" + route,
    );
    assert.equal(a.stage2BodyLimit(spec), 64 * 1024);
    const request = new Request(
      await f.request(U1, route, "POST", { "Content-Length": "65537" }),
      { body: "synthetic unread body" },
    );
    await rejects(
      a.authorizeStage2Request(request, f.port),
      "INVALID_INPUT",
      413,
    );
    assert.equal(request.bodyUsed, false);
  }
});
for (const path of ["/materials/archived-ocr-page", "/intake/visual-batch"]) {
  test(
    path +
      " authorizes an ordinary multipart PNG without consuming it and caps the envelope at 9 MiB",
    async (t) => {
      const f = await fixture(t);
      const fields = new FormData();
      fields.set("contractVersion", "unnc-stage2-v1");
      if (path.endsWith("page")) {
        fields.set("revisionId", OP1);
        fields.set("page", "1");
      } else {
        fields.set("operationId", OP1);
        fields.set("intakeId", OP2);
        fields.set("expectedRevision", OP3);
        fields.set("firstPage", "9");
      }
      const key = path.endsWith("page") ? "image" : "image1";
      const image = screenshotPng(true);
      assert.equal(image.byteLength, 157822);
      fields.set(
        key,
        new File([image], "synthetic.png", { type: "image/png" }),
      );
      const request = new Request(await f.request(U1, path, "POST"), {
        body: fields,
      });
      const length = (await request.clone().arrayBuffer()).byteLength;
      request.headers.set("Content-Length", String(length));
      await a.authorizeStage2Request(request, f.port);
      assert.equal(request.bodyUsed, false);
      assert.equal((await request.formData()).get(key).size, image.byteLength);
      const maximum = 9 * 1024 * 1024;
      assert.equal(a.stage2BodyLimit(route("POST", path)), maximum);
      for (const size of [maximum, maximum + 1]) {
        const check = await f.request(U1, path, "POST", {
          "Content-Length": String(size),
        });
        if (size === maximum) await a.authorizeStage2Request(check, f.port);
        else
          await rejects(
            a.authorizeStage2Request(check, f.port),
            "INVALID_INPUT",
            413,
          );
        assert.equal(check.bodyUsed, false);
      }
    },
  );
}
test("large part authorization accepts exactly 5 MiB and rejects larger bodies before reading", async (t) => {
  const f = await fixture(t);
  const route = a.STAGE2_ROUTES.find(
    (r) => r.path === "/api/local/v2/intake/large-part",
  );
  assert.equal(a.stage2BodyLimit(route), 5 * 1024 * 1024);
  for (const [size, allowed] of [
    [5 * 1024 * 1024, true],
    [5 * 1024 * 1024 + 1, false],
  ]) {
    const request = new Request(
      await f.request(U1, "/intake/large-part", "POST", {
        "Content-Length": String(size),
      }),
      { body: "synthetic unread body" },
    );
    if (allowed) await a.authorizeStage2Request(request, f.port);
    else
      await rejects(
        a.authorizeStage2Request(request, f.port),
        "INVALID_INPUT",
        413,
      );
    assert.equal(request.bodyUsed, false);
  }
});
test("missing grants schema or corrupt profile fails closed; revoked session cannot revalidate", async (t) => {
  const f = await fixture(t),
    p = await f.principal(U1);
  f.sql.prepare("DELETE FROM auth_sessions WHERE user_id=?").run(U1);
  await rejects(f.port.revalidate(p), "AUTH_REQUIRED", 401);
  f.sql.exec("DROP TABLE account_capability_grants");
  await rejects(f.principal(U2), "UNAVAILABLE", 503);
});
test("platform owner alone assigns; grant+audit+receipt commit once and replay checks durable audit", async (t) => {
  const f = await fixture(t),
    owner = await f.principal(OWNER),
    user = await f.principal(U1);
  await rejects(f.manager.assign(user, assignment(U2, true)), "FORBIDDEN");
  await rejects(
    f.manager.assign(owner, { ...assignment(U2, true), ownerId: OWNER }),
    "INVALID_INPUT",
    422,
  );
  await rejects(f.manager.assign(owner, assignment(OWNER, false)), "FORBIDDEN");
  const saved = await f.manager.assign(owner, assignment(U2, true));
  assert.deepEqual(await f.manager.assign(owner, assignment(U2, true)), saved);
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM account_access_operations").get().n,
    1,
  );
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM account_admin_audit").get().n,
    1,
  );
  const admin = await f.principal(U2);
  assert.equal(admin.role, "administrator");
  assert.equal(admin.capabilities.includes("platform:admins:assign"), false);
  assert.equal((await f.port.taskScope(admin)).ownerId, U2);
  await rejects(f.manager.assign(admin, assignment(U1, true)), "FORBIDDEN");
  await rejects(
    f.manager.assign(owner, assignment(U2, false)),
    "IDEMPOTENCY_CONFLICT",
    409,
  );
  f.sql.exec("DELETE FROM account_admin_audit");
  await rejects(
    f.manager.assign(owner, assignment(U2, true)),
    "UNAVAILABLE",
    503,
  );
});
test("audit failure rolls back authority+operation, and stale target revision produces no gate", async (t) => {
  const f = await fixture(t),
    owner = await f.principal(OWNER);
  f.sql.exec(
    "CREATE TRIGGER refuse_audit BEFORE INSERT ON account_admin_audit BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END;",
  );
  await rejects(
    f.manager.assign(owner, assignment(U1, true)),
    "UNAVAILABLE",
    503,
  );
  assert.equal((await f.principal(U1)).role, "user");
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM account_access_operations").get().n,
    0,
  );
  f.sql.exec("DROP TRIGGER refuse_audit");
  const saved = await f.manager.assign(owner, assignment(U1, true));
  await rejects(
    f.manager.assign(owner, assignment(U1, false, OP2)),
    "REVISION_CONFLICT",
    409,
  );
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM account_access_operations").get().n,
    1,
  );
  await f.manager.assign(
    owner,
    assignment(U1, false, OP2, saved.grantRevision),
  );
  assert.equal((await f.principal(U1)).role, "user");
});
test("grant revocation is effective for an already resolved principal on its next authorization", async (t) => {
  const f = await fixture(t),
    owner = await f.principal(OWNER);
  const saved = await f.manager.assign(owner, assignment(U1, true));
  const admin = await f.principal(U1, "/admin/body", "POST");
  await f.port.authorize(admin, route("POST", "/admin/body"));
  await f.manager.assign(
    owner,
    assignment(U1, false, OP2, saved.grantRevision),
  );
  await rejects(
    f.port.authorize(admin, route("POST", "/admin/body")),
    "FORBIDDEN",
  );
});
test("concurrent same operation replays one receipt; competing stale operations cannot both win", async (t) => {
  const f = await fixture(t),
    owner = await f.principal(OWNER);
  const results = await Promise.all([
    f.manager.assign(owner, assignment(U1, true)),
    f.manager.assign(owner, assignment(U1, true)),
  ]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM account_admin_audit").get().n,
    1,
  );
  const race = await Promise.allSettled([
    f.manager.assign(owner, assignment(U2, true, OP3)),
    f.manager.assign(owner, assignment(U2, false, OP2)),
  ]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    race.find((r) => r.status === "rejected").reason.code,
    "REVISION_CONFLICT",
  );
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM account_admin_audit").get().n,
    2,
  );
});
test("historical access requires mapped actor plus exact writer source and verified time window", async (t) => {
  const f = await fixture(t),
    p = await f.principal(U1),
    other = await f.principal(U2);
  const record = {
    legacyScope: "personal",
    writerSource: "single-admin-web",
    createdAt: "2026-10-08T12:00:00Z",
  };
  assert.equal(await a.verifiedLegacyOwner(f.DB, f.port, p, record), null);
  f.sql
    .prepare(
      "INSERT INTO account_legacy_owner_map VALUES('personal',?,'review-note','map-1','single-admin-web','2026-10-01T00:00:00Z','2026-10-09T00:00:00Z')",
    )
    .run(U1);
  assert.equal(
    await a.verifiedLegacyOwner(f.DB, f.port, p, record),
    "legacy:admin",
  );
  assert.equal(await a.verifiedLegacyOwner(f.DB, f.port, other, record), null);
  assert.equal(
    await a.verifiedLegacyOwner(f.DB, f.port, p, {
      ...record,
      writerSource: "client-personal",
    }),
    null,
  );
  assert.equal(
    await a.verifiedLegacyOwner(f.DB, f.port, p, {
      ...record,
      createdAt: "2026-10-10T00:00:00Z",
    }),
    null,
  );
  assert.equal((await f.port.taskScope(p)).ownerId, U1);
});
test("legacy admin and preview never become a v2 UUID owner or get v2 writes", async (t) => {
  const f = await fixture(t);
  for (const [role, digit] of [
    ["admin", "4"],
    ["preview", "5"],
  ]) {
    const token = "v2." + digit.repeat(64),
      now = Date.now();
    f.sql
      .prepare("INSERT INTO auth_sessions VALUES(?,NULL,?,?,?,?)")
      .run(await a.tokenHash(token), role, now, now, now + 600000);
    const req = new Request(origin + "/api/local/v2/me", {
      headers: { Cookie: "__Host-workbench=" + token },
    });
    const p = await f.port.resolve(req);
    assert.equal(p.accountId, null);
    assert.deepEqual(p.capabilities, []);
    await rejects(f.port.authorize(p, route("GET", "/me")), "FORBIDDEN");
  }
});
test("username canonicalization stays ASCII and corrupt mismatched profiles are rejected", async (t) => {
  assert.deepEqual(a.registrationUsername("MiXeD_1"), {
    usernameNormalized: "mixed_1",
    usernameDisplay: "MiXeD_1",
  });
  assert.throws(() => a.registrationUsername("Ａlice1"));
  assert.throws(() => a.registrationUsername("admin"));
  assert.equal(a.normalizeUsername(" MiXeD_1 "), "mixed_1");
  const f = await fixture(t);
  f.sql
    .prepare(
      "UPDATE account_profiles SET display_username='Another1' WHERE user_id=?",
    )
    .run(U1);
  await rejects(f.principal(U1), "UNAVAILABLE", 503);
});
test("flagged registration atomically saves display; case-insensitive login and duplicate remain compatible", async (t) => {
  const f = await fixture(t),
    password = "Synthetic-password-2026!";
  f.env.REGISTRATION_PASSWORD_HASH = await a.tokenHash("Synthetic-register!");
  async function submit(action, username) {
    const page = await a.accountAuth(
      new Request(origin + action),
      f.env,
      helpers,
    );
    const html = await page.response.text(),
      csrf = html.match(/name="csrfToken" value="([a-f0-9]+)"/)[1];
    const cookie = page.response.headers.get("Set-Cookie").split(";")[0];
    return a.accountAuth(
      new Request(origin + action, {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: cookie,
          Accept: "application/json",
          "CF-Connecting-IP": "192.0.2.20",
        },
        body: new URLSearchParams({
          username,
          password,
          confirmPassword: password,
          studentEmail: "synthetic@example.invalid",
          registrationPassword: "Synthetic-register!",
          csrfToken: csrf,
        }),
      }),
      f.env,
      helpers,
    );
  }
  const created = await submit("/auth/register", "MiXeD_1");
  assert.equal(created.response.status, 303);
  const user = f.sql
    .prepare("SELECT id,username FROM auth_users WHERE username='mixed_1'")
    .get();
  assert.equal(user.username, "mixed_1");
  assert.equal(
    f.sql
      .prepare("SELECT display_username FROM account_profiles WHERE user_id=?")
      .get(user.id).display_username,
    "MiXeD_1",
  );
  assert.equal(
    (await submit("/auth/register", "mIxEd_1")).response.status,
    409,
  );
  const login = await submit("/auth/login", "MIXED_1");
  assert.equal(login.response.status, 303);
  const cookie = login.response.headers.get("Set-Cookie").split(";")[0];
  const me = await a.accountAuth(
    new Request(origin + "/auth/me", { headers: { Cookie: cookie } }),
    f.env,
    helpers,
  );
  assert.deepEqual((await me.response.json()).account, {
    id: user.id,
    username: "MiXeD_1",
    role: "user",
    canResetPasswords: false,
    usernameNormalized: "mixed_1",
    usernameDisplay: "MiXeD_1",
  });
  f.sql.exec(
    "CREATE TRIGGER refuse_profile BEFORE INSERT ON account_profiles WHEN NEW.display_username='Rollback1' BEGIN SELECT RAISE(ABORT,'synthetic profile failure'); END;",
  );
  assert.equal(
    (await submit("/auth/register", "Rollback1")).response.status,
    503,
  );
  assert.equal(
    f.sql
      .prepare("SELECT COUNT(*) n FROM auth_users WHERE username='rollback1'")
      .get().n,
    0,
  );
});
