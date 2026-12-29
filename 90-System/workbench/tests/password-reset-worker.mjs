// Actual local workerd + D1, synthetic accounts only. No Wrangler config,
// credentials, remote database, email service or production deployment is read.
import { test, beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { Miniflare, NoOpLog } from "miniflare";
import { workerCmaps } from "./fixtures/worker-cmaps.mjs";
import { resetAccessSchema } from "./stage2-access-reset-fixture.mjs";
import {
  hashPassword,
  verifyPassword,
  tokenHash,
  passwordHashPattern,
} from "../cloud/account-crypto.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-reset-worker-"));
fs.chmodSync(temp, 0o700);
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const bundle = path.join(temp, "worker.mjs");
await build({
  stdin: {
    contents: `import {cloudRequest} from './cloud/handler.ts';
      export default {async fetch(request,env){
        return await cloudRequest(request,env) || new Response('No synthetic asset',{status:404});
      }};`,
    resolveDir: app,
    sourcefile: "synthetic-reset-worker.mjs",
  },
  outfile: bundle,
  plugins: [workerCmaps],
  bundle: true,
  platform: "neutral",
  format: "esm",
  mainFields: ["module", "main"],
  external: ["cloudflare:workers", "node:*"],
  logLevel: "silent",
});

const origin = "https://reset-worker.invalid";
const OLD = "Synthetic worker old password!";
const NEW = "Synthetic worker new password!";
const ADMIN = "Synthetic worker admin password!";
const PREVIEW = "Synthetic worker preview password!";
const fixtureHash = await hashPassword(OLD);
const { scryptAsync: deriveLegacyFixture } = await import(
  require.resolve("@noble/hashes/scrypt.js")
);
const legacySalt = Buffer.from("b9".repeat(16), "hex");
const legacyFixtureHash =
  "$scrypt$32768$8$3$" +
  legacySalt.toString("hex") +
  "$" +
  Buffer.from(
    await deriveLegacyFixture(OLD, legacySalt, {
      N: 32768,
      r: 8,
      p: 3,
      dkLen: 32,
      maxmem: 40 * 1024 * 1024,
    }),
  ).toString("hex");
const alice = { id: "alice_synthetic_id", username: "alice_synth" };
const bob = { id: "bob_synthetic_id", username: "bob_synth" };
let runtime, DB, ipSequence;

beforeEach(async () => {
  ipSequence = 0;
  runtime = new Miniflare({
    modules: [{ type: "ESModule", path: bundle }],
    modulesRoot: temp,
    compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"],
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "synthetic-reset-only" },
    d1Persist: false,
    bindings: {
      ACCOUNTS_ENABLED: "true",
      SESSION_SECRET: "synthetic-worker-reset-only-session-key",
      LOGIN_PASSWORD_HASH: await tokenHash(ADMIN),
      PREVIEW_PASSWORD_HASH: await tokenHash(PREVIEW),
    },
    outboundService: () => {
      throw new Error("External requests are forbidden in synthetic tests");
    },
  });
  DB = await runtime.getD1Database("DB");
  for (const file of [
    "cloud/schema.sql",
    "cloud/migrations/0002-isolated-account-preview.sql",
    "cloud/migrations/0004-student-email.sql",
    "cloud/migrations/0005-password-reset.sql",
  ]) {
    const statements = fs
      .readFileSync(path.join(app, file), "utf8")
      .replace(/^\s*--.*$/gm, "")
      .split(";")
      .map((sql) => sql.trim())
      .filter(Boolean);
    const results = await DB.batch(statements.map((sql) => DB.prepare(sql)));
    assert.ok(results.every((result) => result.success === true));
  }
  const accessResults = await DB.batch(
    resetAccessSchema
      .split(";")
      .map((query) => query.trim())
      .filter(Boolean)
      .map((query) => DB.prepare(query)),
  );
  assert.ok(accessResults.every((result) => result.success === true));
  // The live session reader now joins the profile and grant tables.
  const identityTables = fs
    .readFileSync(
      path.join(app, "cloud/migrations/0006-stage2-identity-audit.sql"),
      "utf8",
    )
    .replace(/^\s*--.*$/gm, "")
    .split(";")
    .map((row) => row.trim())
    .filter(Boolean);
  assert.ok(
    (await DB.batch(identityTables.map((sql) => DB.prepare(sql)))).every(
      (result) => result.success,
    ),
  );
  const emailMigration = fs
    .readFileSync(
      path.join(app, "cloud/migrations/0016-email-verification.sql"),
      "utf8",
    )
    .replace(/^\s*--.*$/gm, "");
  const [emailTables, ...emailTriggers] =
    emailMigration.split(/(?=CREATE TRIGGER )/);
  const emailStatements = emailTables
    .split(";")
    .map((sql) => sql.trim())
    .filter(Boolean);
  assert.ok(
    (await DB.batch(emailStatements.map((sql) => DB.prepare(sql)))).every(
      (result) => result.success === true,
    ),
  );
  assert.ok(
    (await DB.batch(emailTriggers.map((sql) => DB.prepare(sql.trim())))).every(
      (result) => result.success === true,
    ),
  );
  for (const account of [
    alice,
    bob,
    { id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", username: "provest" },
    { id: "reserved_admin_id", username: "admin" },
  ]) {
    await DB.batch([
      DB.prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,?,'user',?,?)",
      ).bind(
        account.id,
        account.username,
        fixtureHash,
        Date.now(),
        account.username + "@example.invalid",
      ),
      DB.prepare(
        "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?)",
      ).bind(account.id, JSON.stringify({ syntheticStudyMarker: account.id })),
    ]);
  }
  await DB.prepare(
    "INSERT INTO platform_owner VALUES(1,?,'synthetic-reset-owner')",
  )
    .bind("dddddddd-dddd-4ddd-8ddd-dddddddddddd")
    .run();
});
afterEach(async () => {
  await runtime?.dispose();
  runtime = undefined;
});
after(() => fs.rmSync(temp, { recursive: true, force: true }));

// Never include a response body, password, credential hash or token in failure
// messages. Assertions involving sensitive test values use boolean comparisons.
async function call(
  route,
  { method = "GET", cookie, body, headers = {}, ip, includeOrigin = true } = {},
) {
  const requestHeaders = {
    "CF-Connecting-IP": ip || "192.0.2." + ((++ipSequence % 250) + 1),
    "Sec-Fetch-Site": "same-origin",
    ...headers,
  };
  if (cookie) requestHeaders.Cookie = cookie;
  if (method === "POST" && includeOrigin && !("Origin" in requestHeaders))
    requestHeaders.Origin = origin;
  const response = await runtime.dispatchFetch(origin + route, {
    method,
    headers: requestHeaders,
    body,
    redirect: "manual",
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Login/reset GETs are HTML, and redirects have no JSON body.
  }
  return { status: response.status, headers: response.headers, text, json };
}
function cookie(response, name) {
  return (
    response.headers
      .getSetCookie()
      .flatMap((value) => value.split(/,(?=\s*__Host-)/))
      .map((value) => value.trim().split(";")[0])
      .find((value) => value.startsWith(name + "=")) || ""
  );
}
async function form(route = "/auth/reset", options = {}) {
  const page = await call(route, options);
  assert.equal(page.status, 200, "synthetic form must load");
  const csrf =
    page.text.match(/name="csrfToken" value="([a-f0-9]{64})"/)?.[1] ||
    page.text.match(/\b(?:let|const) csrfToken="([a-f0-9]{64})"/)?.[1];
  assert.ok(typeof csrf === "string", "form includes a bounded CSRF nonce");
  const formCookie = cookie(page, "__Host-workbench-csrf");
  assert.ok(formCookie === "__Host-workbench-csrf=" + csrf);
  assert.ok(
    page.headers
      .getSetCookie()
      .some((value) => /; HttpOnly; Secure; SameSite=Strict;/.test(value)),
  );
  return { csrf, cookie: formCookie, page };
}
async function login(username, password) {
  const f = await form("/auth/login");
  return call("/auth/login", {
    method: "POST",
    cookie: f.cookie,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      loginEmail: ["admin", "preview"].includes(username)
        ? username
        : `${username}@example.invalid`,
      password,
      csrfToken: f.csrf,
    }).toString(),
  });
}
async function session(username, password) {
  const response = await login(username, password);
  assert.equal(response.status, 303, "synthetic login redirects on success");
  const sessionCookie = cookie(response, "__Host-workbench");
  assert.ok(/^__Host-workbench=v2\.[a-f0-9]{64}$/.test(sessionCookie));
  const me = await call("/auth/me", { cookie: sessionCookie });
  assert.equal(me.status, 200);
  return { cookie: sessionCookie, csrf: me.json.csrfToken };
}
function adminPost(route, account, admin, options = {}) {
  return call(route, {
    method: "POST",
    cookie: admin.cookie,
    ...options,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Workbench-CSRF": admin.csrf,
      ...options.headers,
    },
    body: new URLSearchParams({ ...account, ...options.fields }).toString(),
  });
}
async function issue(account, admin) {
  const response = await adminPost("/auth/reset-links", account, admin);
  assert.equal(
    response.status,
    200,
    "administrator can issue a synthetic link",
  );
  const url = new URL(response.json.url);
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, "/auth/reset");
  assert.equal(url.search, "");
  const token = new URLSearchParams(url.hash.slice(1)).get("token");
  assert.ok(/^[a-f0-9]{64}$/.test(token));
  return { token, response };
}
async function redeem(token, options = {}) {
  const f = options.form || (await form("/auth/reset", { ip: options.ip }));
  return call("/auth/reset", {
    method: "POST",
    cookie: options.cookie ?? f.cookie,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...options.headers,
    },
    includeOrigin: options.includeOrigin,
    ip: options.ip,
    body: new URLSearchParams({
      token,
      password: NEW,
      confirmPassword: NEW,
      csrfToken: f.csrf,
      ...options.fields,
    }).toString(),
  });
}
async function rows(sql, ...values) {
  const result = await DB.prepare(sql)
    .bind(...values)
    .all();
  assert.ok(result.success === true);
  return result.results;
}
async function protectedState() {
  return JSON.stringify({
    users: await rows("SELECT * FROM auth_users ORDER BY id"),
    sessions: await rows("SELECT * FROM auth_sessions ORDER BY token_hash"),
    links: await rows(
      "SELECT * FROM auth_password_reset_tokens ORDER BY token_hash",
    ),
    study: await rows(
      "SELECT * FROM user_workbench_snapshots ORDER BY user_id",
    ),
  });
}

test("real workerd authenticates opaque sessions, stores only reset digests and revokes every old user session on redemption", async () => {
  const admin = await session("provest", OLD);
  const first = await session(alice.username, OLD);
  const second = await session(alice.username, OLD);
  const other = await session(bob.username, OLD);
  const listed = await call("/auth/reset-accounts", { cookie: admin.cookie });
  assert.equal(listed.status, 200);
  assert.deepEqual(
    listed.json.accounts.map(({ username }) => username),
    ["alice_synth", "bob_synth"],
  );
  assert.ok(
    listed.json.accounts.every(
      (account) =>
        Object.keys(account).sort().join(",") ===
        "createdAt,id,studentEmail,username",
    ),
  );
  assert.ok(!listed.text.includes(fixtureHash));
  const { token, response } = await issue(alice, admin);
  const stored = await rows("SELECT * FROM auth_password_reset_tokens");
  assert.equal(stored.length, 1);
  assert.ok(stored[0].token_hash === (await tokenHash(token)));
  assert.ok(stored[0].token_hash !== token);
  assert.equal(stored[0].expires_at - stored[0].created_at, 900000);
  assert.equal(response.json.expiresAt, stored[0].expires_at);
  const f = await form();
  assert.equal(f.page.headers.get("Referrer-Policy"), "no-referrer");
  assert.equal(f.page.headers.get("Cache-Control"), "private, no-store");
  assert.ok(!f.page.text.includes(token));
  assert.equal(
    (await rows("SELECT * FROM auth_password_reset_tokens")).length,
    1,
  );
  const studyBefore = JSON.stringify(
    await rows("SELECT * FROM user_workbench_snapshots ORDER BY user_id"),
  );
  const success = await redeem(token, {
    form: f,
    cookie: other.cookie + "; " + f.cookie,
  });
  assert.equal(success.status, 200);
  assert.ok(
    success.json?.ok === true && Object.keys(success.json).length === 1,
  );
  assert.equal(success.headers.get("Clear-Site-Data"), null);
  assert.equal(cookie(success, "__Host-workbench"), "");
  assert.equal(
    cookie(success, "__Host-workbench-csrf"),
    "__Host-workbench-csrf=",
  );
  assert.equal(
    (await rows("SELECT * FROM auth_sessions WHERE user_id=?", alice.id))
      .length,
    0,
  );
  assert.equal(
    (await rows("SELECT * FROM auth_password_reset_tokens")).length,
    0,
  );
  for (const old of [first, second])
    assert.equal((await call("/auth/me", { cookie: old.cookie })).status, 401);
  assert.equal((await call("/auth/me", { cookie: other.cookie })).status, 200);
  assert.equal((await call("/auth/me", { cookie: admin.cookie })).status, 200);
  const updated = (
    await rows("SELECT password_hash FROM auth_users WHERE id=?", alice.id)
  )[0];
  assert.ok(passwordHashPattern.test(updated.password_hash));
  assert.ok(updated.password_hash !== fixtureHash);
  assert.ok(await verifyPassword(NEW, updated.password_hash));
  assert.ok(
    studyBefore ===
      JSON.stringify(
        await rows("SELECT * FROM user_workbench_snapshots ORDER BY user_id"),
      ),
  );
  assert.equal((await login(alice.username, OLD)).status, 401);
  assert.equal((await login(alice.username, NEW)).status, 303);
  const replay = await redeem(token);
  const unknown = await redeem("f".repeat(64));
  assert.equal(replay.status, 400);
  assert.ok(JSON.stringify(replay.json) === JSON.stringify(unknown.json));
  assert.ok(!replay.text.includes(alice.username));
});

test("real Worker enforces administrator identity, protected names, Origin and CSRF before issuing or changing credentials", async () => {
  const admin = await session("provest", OLD);
  const ordinary = await session(alice.username, OLD);
  const preview = await session("preview", PREVIEW);
  const oldAdmin = await session("admin", ADMIN);
  for (const actor of [{ cookie: "", csrf: "" }, ordinary, preview, oldAdmin]) {
    const expected = actor.cookie ? 403 : 401;
    const list = await call("/auth/reset-accounts", { cookie: actor.cookie });
    assert.equal(list.status, expected);
    assert.ok(!list.text.includes(alice.username));
    for (const route of ["/auth/reset-links", "/auth/password-reset"]) {
      const response = await adminPost(route, alice, actor, {
        fields: { password: NEW, confirmPassword: NEW, role: "admin" },
        headers: { "X-Role": "admin", "X-User-Id": "legacy:admin" },
      });
      assert.equal(response.status, expected);
    }
  }
  const originalHash = (
    await rows("SELECT password_hash FROM auth_users WHERE id=?", alice.id)
  )[0].password_hash;
  for (const route of ["/auth/reset-links", "/auth/password-reset"]) {
    for (const options of [
      { headers: { "X-Workbench-CSRF": "a".repeat(64) } },
      { includeOrigin: false },
      { headers: { Origin: "https://other.invalid" } },
      { headers: { "Sec-Fetch-Site": "cross-site" } },
    ]) {
      const response = await adminPost(route, alice, admin, {
        fields: { password: NEW, confirmPassword: NEW },
        ...options,
      });
      assert.equal(response.status, 403);
    }
    for (const account of [{ id: "reserved_admin_id", username: "admin" }]) {
      const response = await adminPost(route, account, admin, {
        fields: { password: NEW, confirmPassword: NEW },
      });
      assert.equal(response.status, 400);
    }
  }
  assert.equal(
    (await rows("SELECT * FROM auth_password_reset_tokens")).length,
    0,
  );
  assert.ok(
    (await rows("SELECT password_hash FROM auth_users WHERE id=?", alice.id))[0]
      .password_hash === originalHash,
  );
  const { token } = await issue(alice, admin);
  for (const options of [
    { headers: { Origin: "https://other.invalid" } },
    { includeOrigin: false },
    { fields: { csrfToken: "a".repeat(64) } },
    { cookie: "__Host-workbench-csrf=" + "b".repeat(64) },
  ])
    assert.equal((await redeem(token, options)).status, 403);
  assert.equal(
    (await rows("SELECT * FROM auth_password_reset_tokens")).length,
    1,
  );
});

test("genuine D1 batch failure after credential replacement rolls back local reset and public redemption, leaving the link retryable", async () => {
  const admin = await session("provest", OLD);
  const old = await session(alice.username, OLD);
  const { token } = await issue(alice, admin);
  // Abort the second SQL operation using SQLite itself, without a fake DB or
  // replacement batch implementation. UPDATE has already executed in batch.
  await DB.prepare(
    "CREATE TRIGGER synthetic_reset_failure BEFORE DELETE ON auth_sessions WHEN OLD.user_id='alice_synthetic_id' BEGIN SELECT RAISE(ABORT,'synthetic batch failure'); END",
  ).run();
  const before = await protectedState();
  const local = await adminPost("/auth/password-reset", alice, admin, {
    fields: { password: NEW, confirmPassword: NEW },
  });
  assert.equal(local.status, 503);
  assert.ok(
    before === (await protectedState()),
    "D1 rollback preserves credentials, sessions, links and study rows",
  );
  const publicFailure = await redeem(token);
  assert.equal(publicFailure.status, 503);
  assert.ok(
    before === (await protectedState()),
    "public redemption also rolls back atomically",
  );
  for (const response of [local, publicFailure])
    assert.ok(
      ![NEW, fixtureHash, token, "synthetic batch failure"].some((value) =>
        response.text.includes(value),
      ),
    );
  await DB.prepare("DROP TRIGGER synthetic_reset_failure").run();
  assert.equal((await redeem(token)).status, 200);
  assert.equal((await call("/auth/me", { cookie: old.cookie })).status, 401);
});

test("real Worker rejects expired links and permits only one concurrent redemption of a current link", async () => {
  const admin = await session("provest", OLD);
  const expired = await issue(alice, admin);
  const now = Date.now();
  await DB.prepare(
    "UPDATE auth_password_reset_tokens SET created_at=?,expires_at=? WHERE user_id=?",
  )
    .bind(now - 900001, now - 1, alice.id)
    .run();
  const denied = await redeem(expired.token);
  assert.equal(denied.status, 400);
  assert.ok(
    (await rows("SELECT password_hash FROM auth_users WHERE id=?", alice.id))[0]
      .password_hash === fixtureHash,
  );
  const fresh = await issue(alice, admin);
  const forms = [await form(), await form()];
  const results = await Promise.all(
    forms.map((f) => redeem(fresh.token, { form: f })),
  );
  assert.equal(results.filter((result) => result.status === 200).length, 1);
  assert.ok(results.every((result) => [200, 400, 429].includes(result.status)));
  assert.equal(
    (await rows("SELECT * FROM auth_password_reset_tokens")).length,
    0,
  );
  assert.equal((await redeem(fresh.token)).status, 400);
  assert.equal((await login(alice.username, NEW)).status, 303);
});

test("genuine D1 rate budgets bound one reset token across IPs and one IP across unrelated tokens without consuming valid links", async () => {
  const admin = await session("provest", OLD);
  const { token } = await issue(alice, admin);
  for (let i = 0; i < 5; i++) {
    const response = await redeem(token, {
      ip: "198.51.100." + (i + 1),
      fields: { password: "short", confirmPassword: "short" },
    });
    assert.equal(response.status, 400);
  }
  assert.equal((await redeem(token, { ip: "198.51.100.99" })).status, 429);
  for (let i = 0; i < 10; i++) {
    const response = await redeem("e".repeat(63) + i.toString(16), {
      ip: "203.0.113.42",
    });
    assert.equal(response.status, 400);
  }
  assert.equal(
    (await redeem("d".repeat(64), { ip: "203.0.113.42" })).status,
    429,
  );
  assert.equal(
    (await rows("SELECT * FROM auth_password_reset_tokens")).length,
    1,
  );
  assert.ok(
    (await rows("SELECT password_hash FROM auth_users WHERE id=?", alice.id))[0]
      .password_hash === fixtureHash,
  );
});

test("genuine workerd and D1 accept both deployed credential formats and web-reset both to current scrypt without unrelated mutations", async () => {
  const admin = await session("provest", OLD);
  await DB.prepare("UPDATE auth_users SET password_hash=? WHERE id=?")
    .bind(legacyFixtureHash, alice.id)
    .run();
  const oldCookies = new Map();
  for (const account of [alice, bob]) {
    // Seed old sessions directly so the legacy fixture reaches reset unchanged;
    // logging in here would legitimately upgrade it before reset is tested.
    const opaque = "v2." + crypto.randomUUID().replaceAll("-", "").repeat(2);
    const now = Date.now();
    await DB.prepare(
      "INSERT INTO auth_sessions(token_hash,user_id,role,created_at,last_seen_at,expires_at) VALUES(?,?,'user',?,?,?)",
    )
      .bind(await tokenHash(opaque), account.id, now, now, now + 86400000)
      .run();
    oldCookies.set(account.id, "__Host-workbench=" + opaque);
  }
  const learning = JSON.stringify(
    await rows("SELECT * FROM user_workbench_snapshots ORDER BY user_id"),
  );
  let successfulAliceCookie;
  for (const [account, stored] of [
    [alice, legacyFixtureHash],
    [bob, fixtureHash],
  ]) {
    const original = (
      await rows("SELECT * FROM auth_users WHERE id=?", account.id)
    )[0];
    assert.ok(
      original.password_hash === stored,
      "expected synthetic credential format reaches real reset unchanged",
    );
    const { token } = await issue(account, admin);
    assert.equal((await redeem(token)).status, 200);
    const updated = (
      await rows("SELECT * FROM auth_users WHERE id=?", account.id)
    )[0];
    assert.ok(
      /^\$scrypt\$16384\$8\$5\$[a-f0-9]{32}\$[a-f0-9]{64}$/.test(
        updated.password_hash,
      ),
    );
    assert.ok(updated.password_hash !== stored);
    assert.ok(await verifyPassword(NEW, updated.password_hash));
    assert.ok(!(await verifyPassword(OLD, updated.password_hash)));
    delete original.password_hash;
    delete updated.password_hash;
    assert.deepEqual(
      updated,
      original,
      "reset preserves stable identity and every noncredential field",
    );
    assert.equal(
      (await call("/auth/me", { cookie: oldCookies.get(account.id) })).status,
      401,
    );
    assert.equal(
      (await call("/auth/me", { cookie: admin.cookie })).status,
      200,
    );
    assert.ok(
      learning ===
        JSON.stringify(
          await rows("SELECT * FROM user_workbench_snapshots ORDER BY user_id"),
        ),
    );
    assert.equal((await login(account.username, OLD)).status, 401);
    const response = await login(account.username, NEW);
    assert.equal(response.status, 303);
    if (account.id === alice.id) {
      successfulAliceCookie = cookie(response, "__Host-workbench");
      assert.equal(
        (await call("/auth/me", { cookie: oldCookies.get(bob.id) })).status,
        200,
      );
    } else {
      assert.equal(
        (await call("/auth/me", { cookie: successfulAliceCookie })).status,
        200,
      );
    }
    assert.equal((await redeem(token)).status, 400);
  }
});

test("genuine D1 legacy-login upgrade keeps a previously issued link usable for later web reset", async () => {
  const admin = await session("provest", OLD);
  await DB.prepare("UPDATE auth_users SET password_hash=? WHERE id=?")
    .bind(legacyFixtureHash, alice.id)
    .run();
  const { token } = await issue(alice, admin);
  const loggedIn = await login(alice.username, OLD);
  assert.equal(loggedIn.status, 303);
  const upgraded = (
    await rows("SELECT password_hash FROM auth_users WHERE id=?", alice.id)
  )[0].password_hash;
  assert.ok(
    /^\$scrypt\$16384\$8\$5\$[a-f0-9]{32}\$[a-f0-9]{64}$/.test(upgraded),
  );
  assert.equal(
    (
      await rows(
        "SELECT * FROM auth_password_reset_tokens WHERE user_id=?",
        alice.id,
      )
    ).length,
    1,
  );
  assert.equal((await redeem(token)).status, 200);
  assert.equal(
    (await call("/auth/me", { cookie: cookie(loggedIn, "__Host-workbench") }))
      .status,
    401,
  );
  assert.equal((await login(alice.username, OLD)).status, 401);
  assert.equal((await login(alice.username, NEW)).status, 303);
  assert.equal((await call("/auth/me", { cookie: admin.cookie })).status, 200);
});
