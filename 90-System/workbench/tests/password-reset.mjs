// Synthetic-only integration tests. No production account, remote D1, secret,
// email service, model, Cloudflare API or deployment is used by this suite.
import { test, beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { resetAccessSchema } from "./stage2-access-reset-fixture.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-reset-tests-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const KDF_COUNT = Symbol.for("unnc.test.password-reset-scrypt-count");
const KDF_GATE = Symbol.for("unnc.test.password-reset-scrypt-gate");
const KDF_TRACE = Symbol.for("unnc.test.password-reset-scrypt-trace");
const KDF_FAIL = Symbol.for("unnc.test.password-reset-scrypt-failure");
const originalCount = globalThis[KDF_COUNT];
const originalGate = globalThis[KDF_GATE];
const originalTrace = globalThis[KDF_TRACE];
const originalFailure = globalThis[KDF_FAIL];
globalThis[KDF_COUNT] = 0;
await build({
  stdin: {
    contents: `export {cloudRequest, digest, sessionToken} from './cloud/handler.ts';
      export * from './cloud/password-reset.mjs';
      export {hashPassword, verifyPassword, passwordHashPattern} from './cloud/account-crypto.mjs';`,
    resolveDir: app,
    sourcefile: "synthetic-reset-entry.mjs",
  },
  outfile: path.join(temp, "reset.mjs"),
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
    {
      name: "count-real-password-derivations",
      setup(b) {
        b.onResolve({ filter: /^@noble\/hashes\/scrypt\.js$/ }, () => ({
          path: "counted-scrypt",
          namespace: "counted",
        }));
        b.onLoad({ filter: /.*/, namespace: "counted" }, () => ({
          contents: `import {scryptAsync as actual} from ${JSON.stringify(require.resolve("@noble/hashes/scrypt.js"))};
            export async function scryptAsync(...args){
              globalThis[Symbol.for('unnc.test.password-reset-scrypt-count')]++;
              const trace=globalThis[Symbol.for('unnc.test.password-reset-scrypt-trace')],bytes=128*args[2].N*args[2].r;
              if(trace){trace.activeBytes+=bytes;trace.maxBytes=Math.max(trace.maxBytes,trace.activeBytes);trace.started.push({N:args[2].N,r:args[2].r,p:args[2].p});}
              try{const gate=globalThis[Symbol.for('unnc.test.password-reset-scrypt-gate')];if(gate)await gate;if(globalThis[Symbol.for('unnc.test.password-reset-scrypt-failure')])throw new Error('Synthetic derivation unavailable');return await actual(...args);}
              finally{if(trace)trace.activeBytes-=bytes;}
            }`,
          resolveDir: app,
        }));
      },
    },
  ],
});
const {
  cloudRequest,
  digest,
  sessionToken,
  hashPassword,
  verifyPassword,
  passwordHashPattern,
  listResetAccounts,
  resetPassword,
  issueResetLink,
  redeemResetLink,
  RESET_TTL,
} = await import(pathToFileURL(path.join(temp, "reset.mjs")));
const read = (file) => fs.readFileSync(path.join(app, file), "utf8");
const oldSchema = [
  "cloud/schema.sql",
  "cloud/migrations/0002-isolated-account-preview.sql",
  "cloud/migrations/0004-student-email.sql",
]
  .map(read)
  .join("\n");
const migration = read("cloud/migrations/0005-password-reset.sql");
const origin = "https://workbench.invalid";
const OLD = "Synthetic old password 2026!";
const NEW = "Synthetic new password 2026!";
const OTHER = "Synthetic second password 2026!";
const ADMIN = "Synthetic-admin-only password!";
const PREVIEW = "Synthetic-preview-only password!";
const fixtureHash = await hashPassword(OLD);
const currentHashPattern =
  /^\$scrypt\$16384\$8\$5\$[a-f0-9]{32}\$[a-f0-9]{64}$/;
const { scryptAsync: deriveLegacyFixture } = await import(
  pathToFileURL(require.resolve("@noble/hashes/scrypt.js"))
);
const legacyFixtureSalt = Buffer.from("a7".repeat(16), "hex");
const legacyFixtureHash =
  "$scrypt$32768$8$3$" +
  legacyFixtureSalt.toString("hex") +
  "$" +
  Buffer.from(
    await deriveLegacyFixture(OLD, legacyFixtureSalt, {
      N: 32768,
      r: 8,
      p: 3,
      dkLen: 32,
      maxmem: 40 * 1024 * 1024,
    }),
  ).toString("hex");
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
  throw new Error("External services are forbidden in synthetic reset tests");
};
let sql, DB, env, hooks, queries, ipSequence;

// Keep actual FK/UNIQUE/CHECK constraints and real SQLite atomic rollback.
// Barriers execute before BEGIN, allowing controlled races without nesting
// transactions or replacing production compare-and-swap SQL with mock logic.
function d1(database, controls = {}) {
  return {
    prepare(query) {
      const statement = database.prepare(query);
      let values = [];
      const api = {
        bind(...next) {
          values = next;
          queries.push({ query, values });
          return api;
        },
        async first(column) {
          const row = statement.get(...values);
          if (controls.afterFirst) await controls.afterFirst(query, row);
          return row ? (column ? row[column] : row) : null;
        },
        async all() {
          if (controls.beforeAll) await controls.beforeAll(query);
          return { success: true, results: statement.all(...values) };
        },
        async run() {
          return api._run();
        },
        _query: query,
        _run() {
          if (controls.failQuery?.test(query))
            throw new Error("Synthetic injected SQL failure");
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
      if (controls.beforeBatch) await controls.beforeBatch(statements);
      database.exec("BEGIN");
      try {
        const result = statements.map((statement) => statement._run());
        database.exec("COMMIT");
        return result;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(async () => {
  sql?.close();
  sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(
    oldSchema +
      "\n" +
      migration +
      "\n" +
      resetAccessSchema +
      "\n" +
      read("cloud/migrations/0016-email-verification.sql"),
  );
  hooks = {};
  queries = [];
  DB = d1(sql, hooks);
  ipSequence = 0;
  globalThis[KDF_COUNT] = 0;
  delete globalThis[KDF_GATE];
  delete globalThis[KDF_TRACE];
  delete globalThis[KDF_FAIL];
  env = {
    DB,
    ACCOUNTS_ENABLED: "true",
    SESSION_SECRET: "synthetic-reset-suite-only",
    LOGIN_PASSWORD_HASH: await digest(ADMIN),
    PREVIEW_PASSWORD_HASH: await digest(PREVIEW),
    REGISTRATION_PASSWORD_HASH: await digest("Synthetic-beta-gate-only!"),
    ASSETS: {
      fetch() {
        throw new Error("Reset routes must not load external assets");
      },
    },
  };
});
afterEach(() => {
  for (const { values } of queries) {
    for (const value of values) {
      assert.notEqual(
        value,
        OLD,
        "plaintext must never become a SQL parameter",
      );
      assert.notEqual(
        value,
        NEW,
        "plaintext must never become a SQL parameter",
      );
      assert.notEqual(
        value,
        OTHER,
        "plaintext must never become a SQL parameter",
      );
    }
  }
});
after(() => {
  globalThis.fetch = originalFetch;
  if (originalCount === undefined) delete globalThis[KDF_COUNT];
  else globalThis[KDF_COUNT] = originalCount;
  if (originalGate === undefined) delete globalThis[KDF_GATE];
  else globalThis[KDF_GATE] = originalGate;
  if (originalTrace === undefined) delete globalThis[KDF_TRACE];
  else globalThis[KDF_TRACE] = originalTrace;
  if (originalFailure === undefined) delete globalThis[KDF_FAIL];
  else globalThis[KDF_FAIL] = originalFailure;
  sql?.close();
  fs.rmSync(temp, { recursive: true, force: true });
});
function seed(
  username = "donor_demo",
  id = "synthetic_" + username,
  storedHash = fixtureHash,
) {
  sql
    .prepare(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,?,'user',?,?)",
    )
    .run(
      id,
      username,
      storedHash,
      Date.now() - 1000,
      username + "@example.invalid",
    );
  sql
    .prepare(
      "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?)",
    )
    .run(
      id,
      JSON.stringify({ syntheticOnly: true, marker: "SYNTHETIC_STUDY_DATA" }),
    );
  return { id, username };
}
async function opaqueSession(account, role = "user") {
  const token = "v2." + crypto.randomUUID().replaceAll("-", "").repeat(2);
  const now = Date.now();
  sql
    .prepare(
      "INSERT INTO auth_sessions(token_hash,user_id,role,created_at,last_seen_at,expires_at) VALUES(?,?,?,?,?,?)",
    )
    .run(
      await digest(token),
      role === "user" ? account.id : null,
      role,
      now,
      now,
      now + 86400000,
    );
  return "__Host-workbench=" + token;
}
function state() {
  return Object.fromEntries(
    [
      "auth_users",
      "auth_sessions",
      "auth_password_reset_tokens",
      "user_workbench_snapshots",
    ].map((table) => [
      table,
      sql.prepare(`SELECT * FROM ${table} ORDER BY 1`).all(),
    ]),
  );
}
function hashOf(account) {
  return sql
    .prepare("SELECT password_hash FROM auth_users WHERE id=?")
    .get(account.id)?.password_hash;
}
function tokenOf(link) {
  const url = new URL(link.url);
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, "/auth/reset");
  assert.equal(url.search, "");
  const token = new URLSearchParams(url.hash.slice(1)).get("token");
  assert.match(token, /^[a-f0-9]{64}$/);
  return token;
}
async function call(
  route,
  {
    method = "GET",
    cookie,
    body,
    headers = {},
    includeOrigin = true,
    requestEnv = env,
  } = {},
) {
  const response = await cloudRequest(
    new Request(origin + route, {
      method,
      headers: {
        ...(includeOrigin ? { Origin: origin } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        "CF-Connecting-IP": `198.51.100.${++ipSequence}`,
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
    }),
    requestEnv,
  );
  assert.ok(response instanceof Response, `${method} ${route} must be handled`);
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
function cookieValue(response, name) {
  const values = response.headers.getSetCookie?.() || [
    response.headers.get("Set-Cookie") || "",
  ];
  return (
    values
      .flatMap((value) => value.split(/,(?=\s*__Host-)/))
      .map((value) => value.trim().split(";")[0])
      .find((value) => value.startsWith(name + "=")) || ""
  );
}
function csrfInput(html) {
  for (const match of html.matchAll(/<input\b[^>]*>/gi))
    if (/\bname=["']csrfToken["']/i.test(match[0]))
      return match[0].match(/\bvalue=["']([^"']*)["']/i)?.[1] || "";
  // Reset pages retain their nonce in a script closure rather than a DOM input.
  return html.match(/(?:const|let) csrfToken="([a-f0-9]{64})"/)?.[1] || "";
}
async function form(route = "/auth/reset") {
  const page = await call(route);
  assert.equal(page.status, 200, page.text);
  const csrf = csrfInput(page.text);
  assert.match(csrf, /^[a-f0-9]{64}$/);
  const cookie = cookieValue(page, "__Host-workbench-csrf");
  assert.equal(cookie, "__Host-workbench-csrf=" + csrf);
  assert.match(page.headers.get("Set-Cookie") || "", /HttpOnly/);
  assert.match(page.headers.get("Set-Cookie") || "", /Secure/);
  assert.match(page.headers.get("Set-Cookie") || "", /SameSite=Strict/);
  return { csrf, cookie, page };
}
async function login(account, password = OLD, authCookie = "") {
  const f = await form("/auth/login");
  return call("/auth/login", {
    method: "POST",
    cookie: [f.cookie, authCookie].filter(Boolean).join("; "),
    body: new URLSearchParams({
      loginEmail: `${account.username}@example.invalid`,
      password,
      csrfToken: f.csrf,
    }).toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });
}
async function resetPost(
  token,
  {
    password = NEW,
    confirmPassword = password,
    fields = {},
    headers = {},
    cookie,
    authCookie = "",
    includeOrigin = true,
    route = "/auth/reset",
  } = {},
) {
  const f = await form();
  return call(route, {
    method: "POST",
    cookie: cookie ?? [f.cookie, authCookie].filter(Boolean).join("; "),
    includeOrigin,
    body: new URLSearchParams({
      token,
      password,
      confirmPassword,
      csrfToken: f.csrf,
      ...fields,
    }).toString(),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...headers,
    },
  });
}
async function adminPost(
  route,
  account,
  { cookie, csrf, fields = {}, headers = {}, includeOrigin = true } = {},
) {
  return call(route, {
    method: "POST",
    cookie,
    includeOrigin,
    body: new URLSearchParams({ ...account, ...fields }).toString(),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Workbench-CSRF": csrf || "",
      ...headers,
    },
  });
}
async function administrator() {
  const account = seed("provest", "dddddddd-dddd-4ddd-8ddd-dddddddddddd");
  sql
    .prepare("INSERT INTO platform_owner VALUES(1,?,'synthetic-reset-owner')")
    .run(account.id);
  const cookie = await opaqueSession(account);
  const me = await call("/auth/me", { cookie });
  assert.equal(me.status, 200, me.text);
  return { cookie, csrf: me.body.csrfToken };
}

test("migration adds only reset tables and preserves synthetic old credentials, sessions and study snapshots", async () => {
  const older = new DatabaseSync(":memory:");
  older.exec("PRAGMA foreign_keys=ON");
  older.exec(oldSchema);
  for (const name of ["donor_demo", "companion_demo"]) {
    older
      .prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,?,'user',?,?)",
      )
      .run(
        "synthetic_" + name,
        name,
        fixtureHash,
        1,
        name + "@example.invalid",
      );
    older
      .prepare(
        "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?)",
      )
      .run(
        "synthetic_" + name,
        JSON.stringify({ marker: "SYNTHETIC_OLD_" + name }),
      );
    older
      .prepare(
        "INSERT INTO auth_sessions(token_hash,user_id,role,created_at,last_seen_at,expires_at) VALUES(?,?,'user',1,1,9999999999999)",
      )
      .run(await digest("synthetic_session_" + name), "synthetic_" + name);
  }
  const snapshot = () =>
    ["auth_users", "auth_sessions", "user_workbench_snapshots"].map((table) =>
      older.prepare(`SELECT * FROM ${table} ORDER BY 1`).all(),
    );
  const before = snapshot();
  older.exec(migration);
  older.exec(migration);
  assert.deepEqual(snapshot(), before);
  assert.equal(
    older.prepare("SELECT count(*) AS n FROM auth_password_reset_tokens").get()
      .n,
    0,
  );
  assert.throws(
    () =>
      older
        .prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)")
        .run("z".repeat(64), "synthetic_donor_demo", 1000, 2000),
    /CHECK/,
  );
  assert.throws(
    () =>
      older
        .prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)")
        .run("a".repeat(64), "missing_synthetic", 1000, 2000),
    /FOREIGN KEY/,
  );
  assert.throws(
    () =>
      older
        .prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)")
        .run(
          "a".repeat(64),
          "synthetic_donor_demo",
          1000,
          1000 + RESET_TTL + 1,
        ),
    /CHECK/,
  );
  older.close();
});

test("local reset atomically replaces a compatible scrypt credential, revokes all sessions and links, preserves study data", async () => {
  const account = seed(),
    companion = seed("companion_demo");
  const first = await opaqueSession(account),
    second = await opaqueSession(account),
    other = await opaqueSession(companion);
  const link = await issueResetLink(DB, { ...account, origin });
  const before = state();
  const result = await resetPassword(DB, {
    ...account,
    password: NEW,
    confirmPassword: NEW,
  });
  assert.deepEqual(result, { ok: true });
  const next = hashOf(account);
  assert.match(next, passwordHashPattern);
  assert.notEqual(next, fixtureHash);
  assert.ok(await verifyPassword(NEW, next));
  assert.ok(!(await verifyPassword(OLD, next)));
  assert.equal((await call("/auth/me", { cookie: first })).status, 401);
  assert.equal((await call("/auth/me", { cookie: second })).status, 401);
  assert.equal((await call("/auth/me", { cookie: other })).status, 200);
  assert.equal((await login(account, OLD)).status, 401);
  const newLogin = await login(account, NEW);
  assert.equal(newLogin.status, 303, newLogin.text);
  assert.match(
    cookieValue(newLogin, "__Host-workbench"),
    /^__Host-workbench=v2\.[a-f0-9]{64}$/,
  );
  await assert.rejects(
    redeemResetLink(DB, {
      token: tokenOf(link),
      password: OTHER,
      confirmPassword: OTHER,
    }),
  );
  assert.deepEqual(
    state().user_workbench_snapshots,
    before.user_workbench_snapshots,
  );
  assert.equal(hashOf(companion), fixtureHash);
});

test("stable ID and exact username must agree; protected names reject before any DB read, with no same-name fixtures", async () => {
  const account = seed(),
    companion = seed("companion_demo");
  await opaqueSession(account);
  const before = state();
  const noReads = {
    prepare() {
      throw new Error("A protected target must not reach SQL");
    },
  };
  for (const username of [
    "provest",
    "destiny",
    "destinyrr",
    "admin",
    "preview",
    "personal",
    "root",
    "system",
  ]) {
    for (const action of [resetPassword, issueResetLink])
      await assert.rejects(
        action(noReads, {
          id: "synthetic_rejected_request",
          username,
          origin,
          password: NEW,
          confirmPassword: NEW,
        }),
        (error) => error.status === 400,
      );
  }
  for (const target of [
    { id: account.id, username: companion.username },
    { id: companion.id, username: account.username },
    { id: account.id, username: account.username.toUpperCase() },
    { id: "missing_synthetic", username: account.username },
  ])
    await assert.rejects(
      resetPassword(DB, { ...target, password: NEW, confirmPassword: NEW }),
    );
  assert.deepEqual(state(), before);
  assert.equal(globalThis[KDF_COUNT], 0);
  const listed = await listResetAccounts(DB);
  assert.deepEqual(
    listed.map(({ id, username }) => ({ id, username })),
    [companion, account],
  );
  assert.ok(!JSON.stringify(listed).includes(fixtureHash));
});

test("bad or mismatched passwords preserve old credential, sessions and outstanding link without KDF", async () => {
  const account = seed();
  await opaqueSession(account);
  const link = await issueResetLink(DB, { ...account, origin });
  const before = state();
  for (const [password, confirmPassword] of [
    ["short", "short"],
    [NEW, OTHER],
    ["a".repeat(129), "a".repeat(129)],
    ["Synthetic中文", "Synthetic中文"],
    ["Synthetic\npassword", "Synthetic\npassword"],
  ]) {
    await assert.rejects(
      resetPassword(DB, { ...account, password, confirmPassword }),
    );
    await assert.rejects(
      redeemResetLink(DB, { token: tokenOf(link), password, confirmPassword }),
    );
  }
  assert.equal(globalThis[KDF_COUNT], 0);
  assert.deepEqual(state(), before);
});

test("links have 256 random bits in fragment, only SHA256 is stored, issuance invalidates previous links without changing password or session", async () => {
  const account = seed();
  await opaqueSession(account);
  const previous = state();
  const now = 2000000000000;
  const first = await issueResetLink(DB, { ...account, origin, now });
  const second = await issueResetLink(DB, { ...account, origin, now });
  const token = tokenOf(second);
  assert.notEqual(token, tokenOf(first));
  assert.equal(second.expiresAt, now + 900000);
  assert.deepEqual(second.account, account);
  const rows = sql.prepare("SELECT * FROM auth_password_reset_tokens").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].token_hash, await digest(token));
  assert.notEqual(rows[0].token_hash, token);
  assert.equal(rows[0].created_at, now);
  assert.equal(rows[0].expires_at, second.expiresAt);
  assert.ok(!JSON.stringify(rows).includes(token));
  assert.ok(!queries.some(({ values }) => values.includes(token)));
  assert.deepEqual(state().auth_users, previous.auth_users);
  assert.deepEqual(state().auth_sessions, previous.auth_sessions);
  await assert.rejects(
    redeemResetLink(DB, {
      token: tokenOf(first),
      password: NEW,
      confirmPassword: NEW,
      now,
    }),
  );
  for (const invalidOrigin of [
    "https://workbench.invalid/path",
    "https://user:pass@workbench.invalid",
    "https://workbench.invalid/",
    "http://remote.invalid",
    "javascript:alert(1)",
  ])
    await assert.rejects(
      issueResetLink(DB, { ...account, origin: invalidOrigin, now }),
    );
});

test("single use link changes only its target, revokes every target session, and replay cannot replace the winner", async () => {
  const account = seed(),
    other = seed("companion_demo");
  await opaqueSession(account);
  await opaqueSession(account);
  await opaqueSession(other);
  const link = await issueResetLink(DB, { ...account, origin });
  assert.deepEqual(
    await redeemResetLink(DB, {
      token: tokenOf(link),
      password: NEW,
      confirmPassword: NEW,
    }),
    { ok: true },
  );
  const after = state();
  assert.equal(
    sql
      .prepare("SELECT count(*) AS n FROM auth_sessions WHERE user_id=?")
      .get(account.id).n,
    0,
  );
  assert.equal(
    sql
      .prepare("SELECT count(*) AS n FROM auth_sessions WHERE user_id=?")
      .get(other.id).n,
    1,
  );
  await assert.rejects(
    redeemResetLink(DB, {
      token: tokenOf(link),
      password: OTHER,
      confirmPassword: OTHER,
    }),
  );
  assert.deepEqual(state(), after);
  assert.ok(await verifyPassword(NEW, hashOf(account)));
  assert.equal(hashOf(other), fixtureHash);
});

test("expired, future-dated and expiry-during-KDF links fail without mutation", async () => {
  const account = seed();
  await opaqueSession(account);
  const createdAt = 2000000000000;
  const link = await issueResetLink(DB, { ...account, origin, now: createdAt });
  const before = state();
  for (const now of [createdAt - 1, link.expiresAt, link.expiresAt + 1]) {
    await assert.rejects(
      redeemResetLink(DB, {
        token: tokenOf(link),
        password: NEW,
        confirmPassword: NEW,
        now,
      }),
    );
    assert.deepEqual(state(), before);
  }
  assert.equal(globalThis[KDF_COUNT], 0);
  let clockReads = 0;
  await assert.rejects(
    redeemResetLink(DB, {
      token: tokenOf(link),
      password: NEW,
      confirmPassword: NEW,
      now: () => (++clockReads === 1 ? link.expiresAt - 1 : link.expiresAt),
    }),
  );
  assert.equal(
    clockReads,
    2,
    "expiry is rechecked after expensive derivations",
  );
  assert.equal(
    globalThis[KDF_COUNT],
    2,
    "generation and verification use real existing scrypt costs",
  );
  assert.deepEqual(state(), before);
});

test("two redemptions that both finish KDF race the atomic CAS; exactly one credential wins", async () => {
  const account = seed();
  await opaqueSession(account);
  const token = tokenOf(await issueResetLink(DB, { ...account, origin }));
  const waiting = deferred(),
    release = deferred();
  let held = false;
  hooks.beforeBatch = async (statements) => {
    if (
      !held &&
      statements.some((statement) =>
        /^UPDATE auth_users/.test(statement._query),
      )
    ) {
      held = true;
      waiting.resolve();
      await release.promise;
    }
  };
  const first = redeemResetLink(DB, {
    token,
    password: NEW,
    confirmPassword: NEW,
  });
  await waiting.promise;
  const second = await redeemResetLink(DB, {
    token,
    password: OTHER,
    confirmPassword: OTHER,
  });
  release.resolve();
  await assert.rejects(first);
  assert.deepEqual(second, { ok: true });
  assert.equal(
    globalThis[KDF_COUNT],
    4,
    "both requests completed real generation and verification",
  );
  assert.ok(await verifyPassword(OTHER, hashOf(account)));
  assert.ok(!(await verifyPassword(NEW, hashOf(account))));
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM auth_password_reset_tokens").get().n,
    0,
  );
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM auth_sessions").get().n,
    0,
  );
});

test("a reset racing another local reset cannot overwrite the winner or revoke its later session", async () => {
  const account = seed();
  await opaqueSession(account);
  const waiting = deferred(),
    release = deferred();
  let held = false;
  hooks.beforeBatch = async (statements) => {
    if (
      !held &&
      statements.some((statement) =>
        /^UPDATE auth_users/.test(statement._query),
      )
    ) {
      held = true;
      waiting.resolve();
      await release.promise;
    }
  };
  const first = resetPassword(DB, {
    ...account,
    password: NEW,
    confirmPassword: NEW,
  });
  await waiting.promise;
  await resetPassword(DB, {
    ...account,
    password: OTHER,
    confirmPassword: OTHER,
  });
  const winnerSession = await opaqueSession(account);
  const winner = state();
  release.resolve();
  await assert.rejects(first);
  assert.deepEqual(state(), winner);
  assert.equal((await call("/auth/me", { cookie: winnerSession })).status, 200);
});

test("SQL failure after hash replacement rolls back old hash, sessions and link for both reset mechanisms", async () => {
  const account = seed();
  const cookie = await opaqueSession(account);
  const token = tokenOf(await issueResetLink(DB, { ...account, origin }));
  const before = state();
  hooks.failQuery = /^DELETE FROM auth_sessions WHERE user_id=/;
  await assert.rejects(
    resetPassword(DB, { ...account, password: NEW, confirmPassword: NEW }),
  );
  assert.deepEqual(state(), before);
  await assert.rejects(
    redeemResetLink(DB, { token, password: NEW, confirmPassword: NEW }),
  );
  assert.deepEqual(state(), before);
  delete hooks.failQuery;
  assert.equal((await call("/auth/me", { cookie })).status, 200);
  assert.deepEqual(
    await redeemResetLink(DB, { token, password: NEW, confirmPassword: NEW }),
    { ok: true },
  );
});

test("a failed link issuance transaction preserves the previous link and all existing credentials", async () => {
  const account = seed();
  await opaqueSession(account);
  await issueResetLink(DB, { ...account, origin });
  const before = state();
  hooks.failQuery = /^DELETE FROM auth_password_reset_tokens/;
  await assert.rejects(issueResetLink(DB, { ...account, origin }));
  assert.deepEqual(state(), before);
});

test("old password verified before a reset cannot mint a delayed session after that reset", async () => {
  const account = seed();
  const waiting = deferred(),
    release = deferred();
  let blocked = false;
  hooks.beforeBatch = async (statements) => {
    if (
      !blocked &&
      statements.some((statement) =>
        /^INSERT INTO auth_sessions/.test(statement._query),
      )
    ) {
      blocked = true;
      waiting.resolve();
      await release.promise;
    }
  };
  const staleLogin = login(account, OLD);
  await waiting.promise;
  assert.equal(
    globalThis[KDF_COUNT],
    1,
    "old login has completed password verification",
  );
  await resetPassword(DB, { ...account, password: NEW, confirmPassword: NEW });
  release.resolve();
  const rejected = await staleLogin;
  assert.ok(rejected.status >= 400, rejected.text);
  assert.equal(cookieValue(rejected, "__Host-workbench"), "");
  assert.equal(
    sql
      .prepare("SELECT count(*) AS n FROM auth_sessions WHERE user_id=?")
      .get(account.id).n,
    0,
  );
  assert.equal((await login(account, NEW)).status, 303);
});

test("public reset GET never consumes a link, includes privacy headers and removes fragment before other browser work", async () => {
  const account = seed();
  const link = await issueResetLink(DB, { ...account, origin });
  const before = state();
  const f = await form();
  assert.deepEqual(state(), before);
  assert.match(f.page.headers.get("Cache-Control") || "", /no-store/);
  assert.equal(f.page.headers.get("Referrer-Policy"), "no-referrer");
  assert.match(
    f.page.headers.get("Content-Security-Policy") || "",
    /form-action 'self'/,
  );
  assert.match(
    f.page.headers.get("Content-Security-Policy") || "",
    /base-uri 'none'/,
  );
  assert.match(f.page.text, /history\.replaceState/);
  assert.match(f.page.text, /location\.hash/);
  // Execute the parser-time script with a minimal browser boundary. URL cleanup
  // must finish before its DOM-ready callback can register or initiate requests.
  const script = f.page.text.match(/<script\b[^>]*>([\s\S]*?)<\/script>/i)?.[1];
  assert.ok(script);
  const browserEvents = [];
  const location = { hash: "#token=" + tokenOf(link), pathname: "/auth/reset" };
  runInNewContext(
    script,
    {
      URLSearchParams,
      window: {
        location,
        history: {
          replaceState(_state, _unused, path) {
            assert.equal(path, "/auth/reset");
            location.hash = "";
            browserEvents.push("clean-url");
          },
        },
        addEventListener() {},
      },
      document: {
        addEventListener(event) {
          assert.equal(location.hash, "");
          browserEvents.push(event);
        },
      },
    },
    { timeout: 1000 },
  );
  assert.deepEqual(browserEvents, ["clean-url", "DOMContentLoaded"]);
  assert.ok(!f.page.text.includes(tokenOf(link)));
  assert.ok(!f.page.text.includes(account.username));
  assert.ok(!f.page.text.includes("@example.invalid"));
  assert.ok(
    !/<(?:script|link|img)[^>]+(?:src|href)=["']https?:\/\//i.test(f.page.text),
  );
  for (const route of [
    "/auth/reset?token=" + tokenOf(link),
    "/auth/reset?token=invalid",
    "/auth/reset?token=a&token=b",
  ]) {
    const response = await call(route);
    assert.ok(response.status >= 400, response.text);
    assert.ok(!response.text.includes(tokenOf(link)));
    assert.deepEqual(state(), before);
  }
});

test("public web redemption succeeds once with no session creation or account disclosure; missing, invalid and replay responses agree", async () => {
  const account = seed();
  const cookie = await opaqueSession(account);
  const adminCookie = await opaqueSession(null, "admin");
  const token = tokenOf(await issueResetLink(DB, { ...account, origin }));
  const success = await resetPost(token, { authCookie: adminCookie });
  assert.equal(success.status, 200, success.text);
  assert.equal(success.body.ok, true);
  assert.equal(cookieValue(success, "__Host-workbench"), "");
  assert.equal(success.headers.get("Clear-Site-Data"), null);
  assert.ok(!success.text.includes(account.username));
  assert.ok(!success.text.includes(token));
  assert.ok(!success.text.includes(NEW));
  assert.ok(!success.text.includes(hashOf(account)));
  assert.equal((await call("/auth/me", { cookie })).status, 401);
  assert.equal((await call("/auth/me", { cookie: adminCookie })).status, 200);
  const replay = await resetPost(token),
    unknown = await resetPost("f".repeat(64)),
    absent = await resetPost("");
  assert.equal(replay.status, 400, replay.text);
  assert.equal(unknown.status, replay.status);
  assert.equal(absent.status, replay.status);
  assert.deepEqual(unknown.body, replay.body);
  assert.deepEqual(absent.body, replay.body);
  assert.ok(!replay.text.includes(account.username));
  assert.equal((await login(account, NEW)).status, 303);
});

test("ordinary users, preview and unauthenticated clients cannot enumerate, issue links or directly reset accounts", async () => {
  const account = seed();
  const ordinary = await opaqueSession(account),
    preview = await opaqueSession(null, "preview");
  const before = state();
  for (const cookie of [undefined, ordinary, preview]) {
    for (const route of ["/auth/accounts", "/auth/reset-accounts"]) {
      const response = await call(route, {
        cookie,
        headers: { "X-Role": "admin", "X-User-Id": "legacy:admin" },
      });
      assert.ok(
        response.status === 401 ||
          response.status === 403 ||
          (!cookie &&
            route === "/auth/accounts" &&
            response.status === 303 &&
            response.headers
              .get("Location")
              ?.startsWith("/auth/login?returnTo=")),
        response.text,
      );
      assert.ok(!response.text.includes(account.username));
      assert.ok(!response.text.includes("@example.invalid"));
    }
    for (const route of ["/auth/reset-links", "/auth/password-reset"]) {
      const response = await adminPost(route, account, {
        cookie,
        csrf: "a".repeat(64),
        fields: { password: NEW, confirmPassword: NEW },
        headers: { "X-Role": "admin", "X-User-Id": "legacy:admin" },
      });
      assert.ok(
        response.status === 401 || response.status === 403,
        response.text,
      );
      assert.ok(!response.text.includes(account.username));
    }
  }
  assert.deepEqual(state().auth_users, before.auth_users);
  assert.deepEqual(
    state().auth_password_reset_tokens,
    before.auth_password_reset_tokens,
  );
  assert.deepEqual(
    state().user_workbench_snapshots,
    before.user_workbench_snapshots,
  );
  assert.equal(globalThis[KDF_COUNT], 0);
});

test("admin account list is minimal and authenticated; both admin mutation routes require matching CSRF and exact Origin", async () => {
  const account = seed(),
    admin = await administrator();
  const list = await call("/auth/reset-accounts", { cookie: admin.cookie });
  assert.equal(list.status, 200, list.text);
  assert.equal(list.body.csrfToken, admin.csrf);
  assert.deepEqual(
    list.body.accounts.map(({ id, username }) => ({ id, username })),
    [account],
  );
  assert.ok(!list.text.includes(fixtureHash));
  const html = await call("/auth/accounts", { cookie: admin.cookie });
  assert.equal(html.status, 200, html.text);
  const before = state();
  for (const route of ["/auth/reset-links", "/auth/password-reset"]) {
    for (const options of [
      { csrf: "a".repeat(64) },
      { includeOrigin: false },
      { headers: { Origin: "https://evil.invalid" } },
      { headers: { Origin: origin + "/" } },
      { headers: { "Sec-Fetch-Site": "cross-site" } },
    ]) {
      const response = await adminPost(route, account, {
        ...admin,
        fields: { password: NEW, confirmPassword: NEW },
        ...options,
      });
      assert.equal(response.status, 403, response.text);
      assert.deepEqual(state().auth_users, before.auth_users);
      assert.deepEqual(
        state().auth_password_reset_tokens,
        before.auth_password_reset_tokens,
      );
    }
  }
  const issued = await adminPost("/auth/reset-links", account, admin);
  assert.equal(issued.status, 200, issued.text);
  assert.match(tokenOf(issued.body), /^[a-f0-9]{64}$/);
  const reset = await adminPost("/auth/password-reset", account, {
    ...admin,
    fields: { password: NEW, confirmPassword: NEW },
  });
  assert.equal(reset.status, 200, reset.text);
  assert.equal(reset.body.ok, true);
  assert.ok(!reset.text.includes(NEW));
  assert.equal((await call("/auth/me", { cookie: admin.cookie })).status, 200);
});

test("only the bound native provest has reset permission; admin, provestx and staff cannot inherit it", async () => {
  const account = seed();
  const provest = await administrator();
  assert.equal(
    (await call("/auth/me", { cookie: provest.cookie })).body.account
      .canResetPasswords,
    true,
  );
  const staff = seed("provestx", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
  sql
    .prepare(
      "INSERT INTO account_capability_grants VALUES(?,'business:manage','staff-only',NULL)",
    )
    .run(staff.id);
  const adminCookie = await opaqueSession(null, "admin");
  const signedAdmin =
    "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "admin"));
  for (const cookie of [adminCookie, signedAdmin, await opaqueSession(staff)]) {
    const me = await call("/auth/me", { cookie });
    assert.equal(me.body.account.canResetPasswords, false);
    const actor = { cookie, csrf: me.body.csrfToken };
    for (const route of ["/auth/accounts", "/auth/reset-accounts"])
      assert.equal(
        (
          await call(route, {
            cookie,
            headers: { "X-User-Id": "provest", "X-Role": "platform_owner" },
          })
        ).status,
        403,
      );
    for (const route of ["/auth/reset-links", "/auth/password-reset"])
      assert.equal(
        (
          await adminPost(route, account, {
            ...actor,
            fields: {
              actorId: "provest",
              canResetPasswords: "true",
              password: NEW,
              confirmPassword: NEW,
            },
          })
        ).status,
        403,
      );
  }
  // Even a different current owner named provestx is not the requested identity.
  sql.prepare("UPDATE platform_owner SET user_id=?").run(staff.id);
  assert.equal(
    (await call("/auth/me", { cookie: provest.cookie })).body.account
      .canResetPasswords,
    false,
  );
  assert.equal(
    (await call("/auth/reset-accounts", { cookie: await opaqueSession(staff) }))
      .status,
    403,
  );
  assert.equal(hashOf(account), fixtureHash);
  assert.equal(globalThis[KDF_COUNT], 0);
});

test("reset audits identify native provest without changing owner or staff grants", async () => {
  const account = seed(),
    actor = await administrator();
  const authorityBefore = sql.prepare("SELECT * FROM platform_owner").all();
  const grantsBefore = sql
    .prepare("SELECT * FROM account_capability_grants")
    .all();
  assert.equal(
    (await adminPost("/auth/reset-links", account, actor)).status,
    200,
  );
  assert.equal(
    (
      await adminPost("/auth/password-reset", account, {
        ...actor,
        fields: { password: NEW, confirmPassword: NEW },
      })
    ).status,
    200,
  );
  const audits = sql
    .prepare("SELECT actor_id,grant_revision,phase FROM account_admin_audit")
    .all();
  assert.equal(audits.length, 4);
  assert.ok(
    audits.every(
      (row) =>
        row.actor_id === "dddddddd-dddd-4ddd-8ddd-dddddddddddd" &&
        row.grant_revision ===
          "password-reset:provest:v1.o:synthetic-reset-owner",
    ),
  );
  assert.deepEqual(
    sql.prepare("SELECT * FROM platform_owner").all(),
    authorityBefore,
  );
  assert.deepEqual(
    sql.prepare("SELECT * FROM account_capability_grants").all(),
    grantsBefore,
  );
});

test("session revocation, expiry and exact owner/name binding changes deny reset at commit", async () => {
  for (const route of ["/auth/reset-links", "/auth/password-reset"]) {
    for (const change of ["revoke", "expire", "owner", "revision", "rename"]) {
      sql.prepare("DELETE FROM platform_owner").run();
      sql
        .prepare(
          "DELETE FROM auth_sessions WHERE user_id='dddddddd-dddd-4ddd-8ddd-dddddddddddd'",
        )
        .run();
      sql
        .prepare(
          "DELETE FROM user_workbench_snapshots WHERE user_id='dddddddd-dddd-4ddd-8ddd-dddddddddddd'",
        )
        .run();
      sql
        .prepare(
          "DELETE FROM auth_users WHERE id='dddddddd-dddd-4ddd-8ddd-dddddddddddd'",
        )
        .run();
      const actor = await administrator();
      const account = seed(
        `race_${change}_${route.endsWith("reset") ? "d" : "l"}`,
      );
      const beforeHash = hashOf(account);
      hooks.beforeBatch = (statements) => {
        if (!statements[0]._query.startsWith("INSERT INTO account_admin_audit"))
          return;
        delete hooks.beforeBatch;
        if (change === "revoke")
          sql
            .prepare(
              "DELETE FROM auth_sessions WHERE user_id='dddddddd-dddd-4ddd-8ddd-dddddddddddd'",
            )
            .run();
        if (change === "expire")
          sql
            .prepare(
              "UPDATE auth_sessions SET expires_at=0 WHERE user_id='dddddddd-dddd-4ddd-8ddd-dddddddddddd'",
            )
            .run();
        if (change === "owner") sql.prepare("DELETE FROM platform_owner").run();
        if (change === "revision")
          sql.prepare("UPDATE platform_owner SET revision='superseded'").run();
        if (change === "rename")
          sql
            .prepare(
              "UPDATE auth_users SET username='former_provest' WHERE id='dddddddd-dddd-4ddd-8ddd-dddddddddddd'",
            )
            .run();
      };
      const response = await adminPost(route, account, {
        ...actor,
        fields: { password: NEW, confirmPassword: NEW },
      });
      assert.equal(
        response.status,
        400,
        `${route} ${change}: ${response.text}`,
      );
      assert.equal(hashOf(account), beforeHash);
      assert.equal(
        sql
          .prepare(
            "SELECT COUNT(*) AS n FROM auth_password_reset_tokens WHERE user_id=?",
          )
          .get(account.id).n,
        0,
      );
      assert.equal(
        sql
          .prepare(
            "SELECT COUNT(*) AS n FROM account_admin_audit WHERE target_id=? AND phase IN ('approved','succeeded')",
          )
          .get(account.id).n,
        0,
      );
    }
  }
});

test("public reset rejects missing CSRF, mismatching cookie, duplicate fields, oversized bodies and cross-origin requests before KDF", async () => {
  const account = seed();
  await opaqueSession(account);
  const token = tokenOf(await issueResetLink(DB, { ...account, origin }));
  const before = state();
  for (const options of [
    { includeOrigin: false },
    { headers: { Origin: "https://evil.invalid" } },
    { headers: { "Sec-Fetch-Site": "cross-site" } },
    { cookie: "" },
    { fields: { csrfToken: "a".repeat(64) } },
    { headers: { "Content-Type": "text/plain" } },
    { headers: { "Content-Type": "application/x-www-form-urlencoded-bogus" } },
    { headers: { "Content-Length": "4097" } },
    { fields: { unknownPadding: "x".repeat(4097) } },
    { route: "/auth/reset?token=" + token },
  ]) {
    const response = await resetPost(token, options);
    assert.ok(response.status >= 400, response.text);
    assert.ok(!response.text.includes(token));
    assert.ok(!response.text.includes(NEW));
    assert.deepEqual(state(), before);
  }
  for (const field of ["token", "password", "confirmPassword", "csrfToken"]) {
    const f = await form();
    const body = new URLSearchParams({
      token,
      password: NEW,
      confirmPassword: NEW,
      csrfToken: f.csrf,
    });
    body.append(field, body.get(field));
    const response = await call("/auth/reset", {
      method: "POST",
      cookie: f.cookie,
      body: body.toString(),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    assert.equal(response.status, 400, response.text);
    assert.deepEqual(state(), before);
  }
  assert.equal(globalThis[KDF_COUNT], 0);
});

test("both admin reset routes reject duplicate stable IDs/usernames and bounded malformed bodies before mutation", async () => {
  const account = seed(),
    admin = await administrator();
  const before = state();
  for (const route of ["/auth/reset-links", "/auth/password-reset"]) {
    for (const field of ["id", "username", "password", "confirmPassword"]) {
      const fields = new URLSearchParams({
        ...account,
        password: NEW,
        confirmPassword: NEW,
      });
      fields.append(field, fields.get(field));
      const response = await call(route, {
        method: "POST",
        cookie: admin.cookie,
        body: fields.toString(),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Workbench-CSRF": admin.csrf,
        },
      });
      assert.equal(response.status, 400, response.text);
      assert.deepEqual(state().auth_users, before.auth_users);
      assert.deepEqual(
        state().auth_password_reset_tokens,
        before.auth_password_reset_tokens,
      );
    }
    for (const headers of [
      { "Content-Type": "text/plain" },
      { "Content-Length": "4097" },
    ]) {
      const response = await adminPost(route, account, {
        ...admin,
        fields: { password: NEW, confirmPassword: NEW },
        headers,
      });
      assert.ok(
        response.status === 413 || response.status === 415,
        response.text,
      );
    }
  }
  assert.equal(globalThis[KDF_COUNT], 0);
});

test("reset budgets limit a token across IPs and an IP across tokens before any password derivation", async () => {
  const account = seed();
  const token = tokenOf(await issueResetLink(DB, { ...account, origin }));
  const before = state();
  let blockedByToken;
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await resetPost(token, {
      password: "short",
      confirmPassword: "short",
    });
    if (response.status === 429) {
      blockedByToken = response;
      break;
    }
    assert.equal(response.status, 400, response.text);
  }
  assert.ok(
    blockedByToken,
    "same token must have a budget shared across client IPs",
  );
  const tokenBlocked = await resetPost(token);
  assert.equal(tokenBlocked.status, 429, tokenBlocked.text);
  let blockedByIP;
  for (let attempt = 0; attempt < 40; attempt++) {
    const response = await resetPost(
      (attempt + 1).toString(16).padStart(64, "0"),
      { headers: { "CF-Connecting-IP": "203.0.113.99" } },
    );
    if (response.status === 429) {
      blockedByIP = response;
      break;
    }
    assert.equal(response.status, 400, response.text);
  }
  assert.ok(blockedByIP, "varying tokens must not bypass the shared IP budget");
  assert.equal(globalThis[KDF_COUNT], 0);
  assert.deepEqual(state(), before);
  const limits = sql.prepare("SELECT * FROM auth_rate_limits").all();
  assert.ok(limits.length > 0);
  assert.ok(!JSON.stringify(limits).includes(token));
  assert.ok(!JSON.stringify(limits).includes("203.0.113.99"));
});

test("web SQL failure returns a generic retryable error and preserves the account, session and usable reset link", async () => {
  const account = seed();
  await opaqueSession(account);
  const token = tokenOf(await issueResetLink(DB, { ...account, origin }));
  const before = state();
  hooks.failQuery = /^DELETE FROM auth_sessions WHERE user_id=/;
  const response = await resetPost(token);
  assert.equal(response.status, 503, response.text);
  assert.ok(!response.text.includes("Synthetic injected SQL failure"));
  assert.ok(!response.text.includes(account.username));
  assert.ok(!response.text.includes(token));
  assert.ok(!response.text.includes(NEW));
  assert.deepEqual(state(), before);
  delete hooks.failQuery;
  assert.equal((await resetPost(token)).status, 200);
});

test("missing additive reset migration fails closed while old login remains usable and all existing data survive", async () => {
  const account = seed();
  const cookie = await opaqueSession(account);
  sql.exec("DROP TABLE auth_password_reset_tokens");
  const beforeUsers = sql.prepare("SELECT * FROM auth_users").all();
  const beforeSessions = sql.prepare("SELECT * FROM auth_sessions").all();
  await assert.rejects(
    resetPassword(DB, { ...account, password: NEW, confirmPassword: NEW }),
  );
  await assert.rejects(issueResetLink(DB, { ...account, origin }));
  const page = await call("/auth/reset");
  assert.equal(page.status, 503, page.text);
  assert.ok(!page.text.includes("no such table"));
  assert.equal(globalThis[KDF_COUNT], 0);
  assert.deepEqual(sql.prepare("SELECT * FROM auth_users").all(), beforeUsers);
  assert.deepEqual(
    sql.prepare("SELECT * FROM auth_sessions").all(),
    beforeSessions,
  );
  assert.equal((await call("/auth/me", { cookie })).status, 200);
  assert.equal((await login(account, OLD)).status, 303);
});

test("a failed public submission consumes CSRF but leaves the link usable after same-origin JSON form refresh", async () => {
  const account = seed();
  const token = tokenOf(await issueResetLink(DB, { ...account, origin }));
  const initial = await form();
  const submitWith = (csrf, cookie, confirmPassword) =>
    call("/auth/reset", {
      method: "POST",
      cookie,
      body: new URLSearchParams({
        token,
        password: NEW,
        confirmPassword,
        csrfToken: csrf,
      }).toString(),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
  const rejected = await submitWith(initial.csrf, initial.cookie, OTHER);
  assert.equal(rejected.status, 400, rejected.text);
  assert.equal(hashOf(account), fixtureHash);
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM auth_password_reset_tokens").get().n,
    1,
  );
  const reused = await submitWith(initial.csrf, initial.cookie, NEW);
  assert.equal(reused.status, 403, reused.text);
  const refresh = await call("/auth/reset", {
    cookie: initial.cookie,
    headers: { Accept: "application/json" },
  });
  assert.equal(refresh.status, 200, refresh.text);
  assert.match(refresh.body.csrfToken, /^[a-f0-9]{64}$/);
  assert.notEqual(refresh.body.csrfToken, initial.csrf);
  const freshCookie = cookieValue(refresh, "__Host-workbench-csrf");
  assert.equal(freshCookie, "__Host-workbench-csrf=" + refresh.body.csrfToken);
  assert.ok(!refresh.text.includes(token));
  assert.equal(
    (await submitWith(refresh.body.csrfToken, freshCookie, NEW)).status,
    200,
  );
});

test("cross-origin or cross-site JSON form refresh cannot mint a CSRF cookie", async () => {
  for (const headers of [
    { Origin: "https://evil.invalid" },
    { Origin: origin + "/" },
    { "Sec-Fetch-Site": "cross-site" },
    { "Sec-Fetch-Site": "same-site" },
  ]) {
    const response = await call("/auth/reset", {
      headers: { Accept: "application/json", ...headers },
    });
    assert.equal(response.status, 403, response.text);
    assert.equal(cookieValue(response, "__Host-workbench-csrf"), "");
    assert.ok(!response.body.csrfToken);
  }
});

test("signed legacy admin and preview cannot list or issue reset links", async () => {
  const account = seed();
  for (const role of ["admin", "preview"]) {
    const cookie =
      "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, role));
    const before = state();
    assert.equal((await call("/auth/reset-accounts", { cookie })).status, 403);
    const me = await call("/auth/me", { cookie });
    const denied = await adminPost("/auth/reset-links", account, {
      cookie,
      csrf: me.body.csrfToken,
    });
    assert.equal(denied.status, 403, denied.text);
    assert.deepEqual(state(), before);
  }
});

test("both legacy and current stored credentials reset through local and web flows to the current scrypt format", async () => {
  for (const [format, stored] of [
    ["legacy", legacyFixtureHash],
    ["current", fixtureHash],
  ]) {
    for (const flow of ["local", "web"]) {
      const account = seed(
        format + "_" + flow,
        "synthetic_" + format + "_" + flow,
        stored,
      );
      const cookie = await opaqueSession(account);
      const learning = state().user_workbench_snapshots;
      const token = tokenOf(await issueResetLink(DB, { ...account, origin }));
      if (flow === "local")
        assert.deepEqual(
          await resetPassword(DB, {
            ...account,
            password: NEW,
            confirmPassword: NEW,
          }),
          { ok: true },
        );
      else {
        const response = await resetPost(token);
        assert.equal(response.status, 200, response.text);
      }
      const replacement = hashOf(account);
      assert.match(replacement, currentHashPattern);
      assert.notEqual(replacement, stored);
      assert.ok(await verifyPassword(NEW, replacement));
      assert.ok(!(await verifyPassword(OLD, replacement)));
      assert.equal((await call("/auth/me", { cookie })).status, 401);
      assert.deepEqual(state().user_workbench_snapshots, learning);
      assert.equal(
        sql
          .prepare(
            "SELECT count(*) AS n FROM auth_password_reset_tokens WHERE user_id=?",
          )
          .get(account.id).n,
        0,
      );
    }
  }
});

test("legacy login upgrades once, preserves account fields and old sessions, and does not invalidate an issued reset link", async () => {
  const account = seed(
    "legacy_demo",
    "synthetic_legacy_demo",
    legacyFixtureHash,
  );
  const oldSession = await opaqueSession(account);
  const token = tokenOf(await issueResetLink(DB, { ...account, origin }));
  const before = state();
  assert.equal((await login(account, OTHER)).status, 401);
  assert.equal(hashOf(account), legacyFixtureHash);
  assert.equal((await login(account, OLD)).status, 303);
  const upgraded = hashOf(account);
  assert.match(upgraded, currentHashPattern);
  const accountBefore = { ...before.auth_users[0] };
  const accountAfter = { ...state().auth_users[0] };
  delete accountBefore.password_hash;
  delete accountAfter.password_hash;
  assert.deepEqual(accountAfter, accountBefore);
  assert.deepEqual(
    state().user_workbench_snapshots,
    before.user_workbench_snapshots,
  );
  assert.equal((await call("/auth/me", { cookie: oldSession })).status, 200);
  assert.equal((await login(account, OLD)).status, 303);
  assert.equal(
    hashOf(account),
    upgraded,
    "current hashes are not rewritten on every login",
  );
  assert.deepEqual(
    await redeemResetLink(DB, { token, password: NEW, confirmPassword: NEW }),
    { ok: true },
  );
  assert.equal((await call("/auth/me", { cookie: oldSession })).status, 401);
});

test("a delayed legacy upgrade loses to reset CAS and cannot restore an old password or mint a session", async () => {
  const account = seed(
    "upgrade_demo",
    "synthetic_upgrade_demo",
    legacyFixtureHash,
  );
  const unrelatedCookie = await opaqueSession(null, "admin");
  const waiting = deferred(),
    release = deferred();
  let held = false;
  hooks.beforeBatch = async (statements) => {
    if (
      !held &&
      statements.some((statement) =>
        /^INSERT INTO auth_sessions/.test(statement._query),
      )
    ) {
      held = true;
      assert.ok(
        statements.some((statement) =>
          /^UPDATE auth_users/.test(statement._query),
        ),
        "legacy upgrade and guarded session creation share one transaction",
      );
      waiting.resolve();
      await release.promise;
    }
  };
  const stale = login(account, OLD, unrelatedCookie);
  try {
    await waiting.promise;
    assert.equal(
      globalThis[KDF_COUNT],
      2,
      "both legacy verification and new-format upgrade derivation finished",
    );
    assert.equal(
      hashOf(account),
      legacyFixtureHash,
      "upgrade SQL has not committed",
    );
    await resetPassword(DB, {
      ...account,
      password: NEW,
      confirmPassword: NEW,
    });
    const resetWinner = state();
    release.resolve();
    const response = await stale;
    assert.equal(response.status, 401, response.text);
    assert.equal(cookieValue(response, "__Host-workbench"), "");
    assert.deepEqual(state(), resetWinner);
    assert.match(hashOf(account), currentHashPattern);
    assert.equal(
      (await call("/auth/me", { cookie: unrelatedCookie })).status,
      200,
    );
    assert.equal(
      sql
        .prepare("SELECT count(*) AS n FROM auth_sessions WHERE user_id=?")
        .get(account.id).n,
      0,
    );
    assert.equal((await login(account, OLD)).status, 401);
    assert.equal((await login(account, NEW)).status, 303);
  } finally {
    release.resolve();
    await Promise.allSettled([stale]);
  }
});

test("a reset with a stale legacy snapshot loses to a login upgrade and preserves its later session and existing link", async () => {
  const account = seed(
    "snapshot_demo",
    "synthetic_snapshot_demo",
    legacyFixtureHash,
  );
  const token = tokenOf(await issueResetLink(DB, { ...account, origin }));
  const waiting = deferred(),
    release = deferred();
  let held = false;
  hooks.afterFirst = async (query) => {
    if (
      !held &&
      /SELECT id,username,password_hash FROM auth_users/.test(query)
    ) {
      held = true;
      waiting.resolve();
      await release.promise;
    }
  };
  const staleReset = resetPassword(DB, {
    ...account,
    password: NEW,
    confirmPassword: NEW,
  });
  try {
    await waiting.promise;
    const response = await login(account, OLD);
    assert.equal(response.status, 303, response.text);
    const winnerCookie = cookieValue(response, "__Host-workbench");
    const winner = state();
    assert.match(hashOf(account), currentHashPattern);
    release.resolve();
    await assert.rejects(staleReset, (error) => error.status === 400);
    assert.deepEqual(state(), winner);
    assert.equal(
      (await call("/auth/me", { cookie: winnerCookie })).status,
      200,
    );
    assert.deepEqual(
      await redeemResetLink(DB, { token, password: NEW, confirmPassword: NEW }),
      { ok: true },
    );
  } finally {
    release.resolve();
    await Promise.allSettled([staleReset]);
  }
});

function holdDerivations() {
  const hold = deferred();
  globalThis[KDF_GATE] = hold.promise;
  globalThis[KDF_TRACE] = { activeBytes: 0, maxBytes: 0, started: [] };
  return () => {
    delete globalThis[KDF_GATE];
    hold.resolve();
  };
}
async function waitFor(predicate) {
  const deadline = Date.now() + 2000;
  while (!predicate()) {
    assert.ok(
      Date.now() < deadline,
      "synthetic request did not reach the expected test barrier",
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
const settleRequests = () => new Promise((resolve) => setTimeout(resolve, 50));

test("legacy login, current login and password reset share one bounded KDF working-memory budget", async () => {
  const legacy = seed(
    "memory_legacy",
    "synthetic_memory_legacy",
    legacyFixtureHash,
  );
  const current = seed("memory_current");
  const target = seed("memory_reset");
  const release = holdDerivations();
  const pending = [login(legacy), login(current)];
  try {
    await waitFor(() => globalThis[KDF_COUNT] === 2);
    const trace = globalThis[KDF_TRACE];
    assert.ok(
      trace.started.some(({ N, r, p }) => N === 32768 && r === 8 && p === 3),
    );
    assert.ok(
      trace.started.some(({ N, r, p }) => N === 16384 && r === 8 && p === 5),
    );
    pending.push(
      resetPassword(DB, { ...target, password: NEW, confirmPassword: NEW }),
    );
    await settleRequests();
    assert.equal(
      globalThis[KDF_COUNT],
      2,
      "reset must wait while the legacy and current login buffers occupy the budget",
    );
    assert.equal(hashOf(target), fixtureHash);
    release();
    const [oldLogin, newLogin, reset] = await Promise.all(pending);
    assert.equal(oldLogin.status, 303, oldLogin.text);
    assert.equal(newLogin.status, 303, newLogin.text);
    assert.deepEqual(reset, { ok: true });
    assert.ok(
      trace.maxBytes <= 48 * 1024 * 1024,
      "observed simultaneous requested scrypt working buffers stay bounded",
    );
    assert.equal(trace.activeBytes, 0);
    assert.match(hashOf(target), currentHashPattern);
  } finally {
    release();
    await Promise.allSettled(pending);
  }
});

test("a full shared login queue makes local and web reset busy without spending CSRF or reset budgets; the same forms then succeed", async () => {
  const target = seed("busy_reset");
  const admin = await administrator();
  const token = tokenOf(await issueResetLink(DB, { ...target, origin }));
  const f = await form();
  const ip = "203.0.113.121";
  const publicPost = () =>
    call("/auth/reset", {
      method: "POST",
      cookie: f.cookie,
      body: new URLSearchParams({
        token,
        password: NEW,
        confirmPassword: NEW,
        csrfToken: f.csrf,
      }).toString(),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": ip,
      },
    });
  const release = holdDerivations();
  const waiting = Array.from({ length: 15 }, (_, index) =>
    login(seed("queue_demo_" + index)),
  );
  try {
    await waitFor(() => globalThis[KDF_COUNT] === 3);
    await settleRequests();
    const before = state();
    const rates = sql
      .prepare("SELECT * FROM auth_rate_limits ORDER BY id")
      .all();
    const busy = await publicPost();
    assert.equal(busy.status, 503, busy.text);
    assert.equal(busy.headers.get("X-Workbench-Busy"), "1");
    assert.equal(busy.headers.get("Retry-After"), "2");
    assert.equal(busy.body.busy, true);
    assert.equal(cookieValue(busy, "__Host-workbench-csrf"), "");
    assert.ok(
      sql
        .prepare("SELECT token_hash FROM auth_form_tokens WHERE token_hash=?")
        .get(await digest(f.csrf)),
    );
    const adminBusy = await adminPost("/auth/password-reset", target, {
      ...admin,
      fields: { password: OTHER, confirmPassword: OTHER },
    });
    assert.equal(adminBusy.status, 503, adminBusy.text);
    assert.equal(adminBusy.body.busy, true);
    await assert.rejects(
      resetPassword(DB, { ...target, password: OTHER, confirmPassword: OTHER }),
      (error) => error.status === 503 && error.busy === true,
    );
    assert.deepEqual(state(), before);
    assert.deepEqual(
      sql.prepare("SELECT * FROM auth_rate_limits ORDER BY id").all(),
      rates,
    );
    assert.equal(
      globalThis[KDF_COUNT],
      3,
      "busy responses cannot begin another derivation",
    );
    release();
    for (const response of await Promise.all(waiting))
      assert.equal(response.status, 303, response.text);
    assert.equal(
      (await publicPost()).status,
      200,
      "the exact unused CSRF nonce can retry after capacity returns",
    );
    assert.equal(
      (
        await adminPost("/auth/password-reset", target, {
          ...admin,
          fields: { password: OTHER, confirmPassword: OTHER },
        })
      ).status,
      200,
    );
  } finally {
    release();
    await Promise.allSettled(waiting);
  }
});

test("failed password derivations release shared capacity and preserve credentials for a later successful reset", async () => {
  const target = seed("failed_kdf");
  await opaqueSession(target);
  const token = tokenOf(await issueResetLink(DB, { ...target, origin }));
  const before = state();
  globalThis[KDF_FAIL] = true;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      await assert.rejects(
        resetPassword(DB, { ...target, password: NEW, confirmPassword: NEW }),
        (error) =>
          error.status === 503 &&
          !error.message.includes("Synthetic derivation unavailable"),
      );
      assert.deepEqual(state(), before);
    }
  } finally {
    delete globalThis[KDF_FAIL];
  }
  assert.deepEqual(
    await redeemResetLink(DB, { token, password: NEW, confirmPassword: NEW }),
    { ok: true },
  );
  assert.match(hashOf(target), currentHashPattern);
});
