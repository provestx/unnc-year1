// Production and local account modes: synthetic accounts and in-memory SQLite.
// No remote D1, Cloudflare configuration, Notion, email or model is contacted.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { resetAccessSchema } from "./stage2-access-reset-fixture.mjs";
import {
  disposableAccountPreviewSchemaSql,
  disposableAccountEmailSchemaSql,
} from "./fixtures/test-schema.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-multiuser-tests-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const KDF_COUNT = Symbol.for("unnc.test.registration-scrypt-count");
const originalKdfCount = globalThis[KDF_COUNT];
await build({
  stdin: {
    contents:
      'export {cloudRequest,sessionToken,digest} from "./cloud/handler.ts";export {installLocalEmailMock} from "./cloud/local-email-mock.ts";',
    resolveDir: app,
    sourcefile: "multiuser-current-fixture.ts",
    loader: "ts",
  },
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
    {
      name: "count-real-password-derivations",
      setup(b) {
        b.onResolve({ filter: /^@noble\/hashes\/scrypt\.js$/ }, () => ({
          path: "counted-scrypt",
          namespace: "counted",
        }));
        b.onLoad({ filter: /.*/, namespace: "counted" }, () => ({
          contents: `import {scryptAsync as actual} from ${JSON.stringify(require.resolve("@noble/hashes/scrypt.js"))}; export async function scryptAsync(...args){globalThis[Symbol.for('unnc.test.registration-scrypt-count')]++;const gate=globalThis[Symbol.for('unnc.test.scrypt-gate')];if(gate)await gate;return actual(...args);}`,
          resolveDir: app,
        }));
      },
    },
  ],
});
const { cloudRequest, sessionToken, digest, installLocalEmailMock } =
  await import(pathToFileURL(path.join(temp, "handler.mjs")));
const localMessages = [];
const productionMessages = [];
installLocalEmailMock(async (message) => {
  localMessages.push(message);
});
const schema = disposableAccountPreviewSchemaSql();
const origin = "https://workbench.invalid";
const PASSWORD = "Synthetic-only password 2026!";
const ADMIN_PASSWORD = "Synthetic-admin password 2026!";
const PREVIEW_PASSWORD = "Synthetic-preview password 2026!";
const REGISTRATION_PASSWORD = "Synthetic-beta-gate-only-2026!";
const STUDENT_EMAIL = "synthetic-student@example.invalid";
const ADMIN_MARKER = "SYNTHETIC_LEGACY_ADMIN_PRIVATE";
const ADMIN_SESSION = "11111111-1111-4111-8111-111111111111";
const ADMIN_QUESTION = "CALC-W03-RQ01";
const ADMIN_FILE = "synthetic-admin/Week03/recall-answers.md";
const ADMIN_NOTION =
  "https://app.notion.com/p/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
let sql, baseEnv, ipCounter, externalCalls, assetReads, legacyTableNames;
let localVerificationReady = false,
  localFormCounter = 0;

// D1's batch is atomic. The fake deliberately retains UNIQUE and FK constraints
// so duplicate registrations and failed batches exercise the real SQL behavior.
function d1(database) {
  return {
    prepare(query) {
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
          // D1 batch SELECT returns rows; preserve the atomic fake's real SQL.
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
    async exec(query) {
      database.exec(query);
      return { count: 1, duration: 0 };
    },
  };
}

const adminSnapshot = {
  today: "2026-10-11",
  project: ADMIN_MARKER,
  courses: [
    {
      id: "CALC",
      name: ADMIN_MARKER,
      dir: "synthetic-admin",
      questions: 1,
      mastery: {},
      files: [
        {
          path: ADMIN_FILE,
          name: "recall-answers.md",
          week: "Week03",
          size: 30,
        },
      ],
    },
  ],
  questions: [
    {
      id: ADMIN_QUESTION,
      course: "CALC",
      week: "Week03",
      short: ADMIN_MARKER,
      question: ADMIN_MARKER,
      originalQuestion: ADMIN_MARKER,
      hasReliableOriginal: true,
      mastery: "未作答",
      streak: 0,
      last: "",
      next: "2026-10-11",
      active: true,
      due: true,
    },
  ],
  tasks: [
    {
      id: "T-ADMIN",
      title: ADMIN_MARKER,
      type: "作业",
      due: "2026-10-12 23:59",
      next: "",
      notion: ADMIN_NOTION,
      course: "CALC",
      optional: false,
      completed: false,
      verified: true,
      overdue: false,
      withinWeek: true,
      changed: false,
    },
  ],
  sessions: [],
  feedback: [
    { course: "CALC", path: ADMIN_FILE, status: "synced", updatedAt: null },
  ],
  sync: {
    notionReadAt: null,
    notionComplete: true,
    notionTotal: 1,
    localAlignedAt: null,
    recordingsCheckedAt: null,
    liveConfigured: false,
    differences: 0,
  },
  fileAssets: {
    [ADMIN_FILE]: {
      url: "/__private/admin/recall-answers.md",
      type: "text/markdown",
    },
  },
  previewAssets: {},
};

function seedLegacy() {
  const at = "2026-10-10T16:00:00.000Z";
  sql
    .prepare("INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)")
    .run("personal", JSON.stringify(adminSnapshot));
  sql
    .prepare(
      "INSERT INTO cloud_sessions(id,owner,created_at,updated_at,status,payload) VALUES(?,?,?,?,?,?)",
    )
    .run(
      ADMIN_SESSION,
      "personal",
      at,
      at,
      "awaiting-review",
      JSON.stringify({
        workspace: "personal",
        mode: "recall",
        index: 1,
        items: [
          {
            id: ADMIN_QUESTION,
            question: ADMIN_MARKER,
            course: "CALC",
            week: "Week03",
            answer: ADMIN_MARKER,
            state: "answered",
          },
        ],
      }),
    );
  sql
    .prepare(
      "INSERT INTO cloud_reviews(session_id,status,graded_at,result) VALUES(?,?,?,?)",
    )
    .run(
      ADMIN_SESSION,
      "graded",
      at,
      JSON.stringify({
        items: [
          {
            id: ADMIN_QUESTION,
            answer: ADMIN_MARKER,
            verdict: "部分正确",
            gaps: ADMIN_MARKER,
            basis: ADMIN_MARKER,
            mastery: "模糊",
            nextStem: ADMIN_MARKER,
            streak: 0,
            last: "2026-10-10",
            next: "2026-10-13",
          },
        ],
      }),
    );
  sql
    .prepare(
      "INSERT INTO task_checks(page_id,task_id,title,notion,checked_at) VALUES(?,?,?,?,?)",
    )
    .run("a".repeat(32), "T-ADMIN", ADMIN_MARKER, ADMIN_NOTION, at);
  sql
    .prepare(
      "INSERT INTO cloud_sync(id,fired_at,session_url,finished_at) VALUES(?,?,?,?)",
    )
    .run("routine", at, "https://claude.invalid/" + ADMIN_MARKER, at);
  sql
    .prepare(
      "INSERT INTO recall_followups(basis_key,question_id,status,started_at,questions) VALUES(?,?,?,?,?)",
    )
    .run("synthetic-legacy", ADMIN_QUESTION, "ready", at, ADMIN_MARKER);
  sql
    .prepare(
      "INSERT INTO task_cache(page_id,version,observed_at,content_hash,payload) VALUES(?,?,?,?,?)",
    )
    .run(
      "a".repeat(32),
      "synthetic-v1",
      at,
      ADMIN_MARKER,
      JSON.stringify({ ...adminSnapshot.tasks[0], pageId: "a".repeat(32) }),
    );
  sql
    .prepare("INSERT INTO task_versions(page_id,version,payload) VALUES(?,?,?)")
    .run(
      "a".repeat(32),
      "synthetic-v1",
      JSON.stringify({ title: ADMIN_MARKER }),
    );
  sql
    .prepare(
      "INSERT INTO task_operations(op_id,entity_id,kind,base_version,base,patch,request_hash,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
    )
    .run(
      "synthetic-op",
      "a".repeat(32),
      "update",
      "synthetic-v1",
      "{}",
      JSON.stringify({ title: ADMIN_MARKER }),
      ADMIN_MARKER,
      "confirmed",
      at,
      at,
    );
  sql
    .prepare("INSERT INTO task_sync_state(id,payload) VALUES(?,?)")
    .run("synthetic-sync", JSON.stringify({ marker: ADMIN_MARKER }));
  sql
    .prepare(
      "INSERT INTO practice_archives(session_id,archived_at,restored_at,version,op_id) VALUES(?,?,?,?,?)",
    )
    .run(ADMIN_SESSION, at, at, "synthetic-v1", "synthetic-archive-op");
  sql
    .prepare(
      "INSERT INTO study_writer_lease(id,owner,expires_at) VALUES(?,?,?)",
    )
    .run("synthetic-lease", ADMIN_MARKER, Date.now() + 600000);
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
  externalCalls++;
  throw new Error("A synthetic account must not contact an external service");
};
beforeEach(async () => {
  sql?.close();
  sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(schema);
  localVerificationReady = false;
  localFormCounter = 0;
  localMessages.length = 0;
  productionMessages.length = 0;
  seedLegacy();
  legacyTableNames = sql
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'auth_%' AND name NOT LIKE 'user_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
  enableCurrentEmailSchema();
  ipCounter = 0;
  externalCalls = 0;
  assetReads = [];
  globalThis[KDF_COUNT] = 0;
  baseEnv = {
    DB: d1(sql),
    ACCOUNTS_ENABLED: "true",
    REGISTRATION_PASSWORD_HASH: await digest(REGISTRATION_PASSWORD),
    SESSION_SECRET: "synthetic-test-only-key",
    EMAIL_VERIFICATION_ENABLED: "true",
    EMAIL_CODE_SECRET: "unit-test-only-verification-key-never-deployed",
    EMAIL_FROM: "noreply@unncstudy.online",
    EMAIL: {
      async send(message) {
        productionMessages.push(message);
      },
    },
    LOGIN_PASSWORD_HASH: await digest(ADMIN_PASSWORD),
    PREVIEW_PASSWORD_HASH: await digest(PREVIEW_PASSWORD),
    ASSETS: {
      fetch: async (request) => {
        assetReads.push(new URL(request.url).pathname);
        return new Response(ADMIN_MARKER);
      },
    },
    ROUTINE_FIRE: {
      idFromName() {
        externalCalls++;
        throw new Error("No routine call allowed");
      },
      get() {
        externalCalls++;
        throw new Error("No routine call allowed");
      },
    },
    GRADER_API_KEY: "synthetic-unused-only",
    GRADER_BASE_URL: "https://model.invalid",
    IMPORT_ROUTINE_TOKEN: "synthetic-unused-only",
  };
});
after(() => {
  globalThis.fetch = originalFetch;
  if (originalKdfCount === undefined) delete globalThis[KDF_COUNT];
  else globalThis[KDF_COUNT] = originalKdfCount;
  sql?.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

async function call(
  route,
  {
    cookie,
    method = "GET",
    body,
    env = baseEnv,
    headers = {},
    includeOrigin = true,
    requestOrigin = origin,
  } = {},
) {
  const requestHeaders = new Headers({
    ...(includeOrigin ? { Origin: requestOrigin } : {}),
    ...(cookie ? { Cookie: cookie } : {}),
    ...headers,
  });
  const init = { method, headers: requestHeaders };
  if (body !== undefined)
    init.body =
      typeof body === "string" || body instanceof ReadableStream
        ? body
        : JSON.stringify(body);
  if (body instanceof ReadableStream) init.duplex = "half";
  const response = await cloudRequest(
    new Request(requestOrigin + route, init),
    env,
  );
  assert.ok(
    response instanceof Response,
    `${method} ${route} must be handled by the authentication boundary`,
  );
  const bytes = Buffer.from(await response.arrayBuffer()),
    text = bytes.toString("utf8");
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return {
    status: response.status,
    headers: response.headers,
    text,
    body: parsed,
    bytes,
  };
}
function cookies(response) {
  const values = response.headers.getSetCookie?.() || [
    response.headers.get("Set-Cookie") || "",
  ];
  return values
    .flatMap((v) => v.split(/,(?=\s*__Host-)/))
    .map((v) => v.trim().split(";")[0]);
}
function cookieValue(response, name) {
  return cookies(response).find((v) => v.startsWith(name + "=")) || "";
}
function csrfInput(html) {
  for (const input of html.matchAll(/<input\b[^>]*>/gi)) {
    if (/\bname=["']csrfToken["']/i.test(input[0]))
      return input[0].match(/\bvalue=["']([^"']*)["']/i)?.[1] || "";
  }
  return "";
}
function enableCurrentEmailSchema() {
  if (localVerificationReady) return;
  const hasProfiles = sql
    .prepare(
      "SELECT 1 AS n FROM sqlite_master WHERE type='table' AND name='account_profiles'",
    )
    .get();
  const hasLifecycle = sql
    .prepare(
      "SELECT 1 AS n FROM sqlite_master WHERE type='table' AND name='account_lifecycle'",
    )
    .get();
  if (!hasProfiles) sql.exec(resetAccessSchema);
  else if (!hasLifecycle)
    sql.exec(
      resetAccessSchema.match(
        /CREATE TABLE account_lifecycle \([\s\S]*?\);/,
      )[0],
    );
  sql.exec(disposableAccountEmailSchemaSql());
  localVerificationReady = true;
}
async function form(route, env = baseEnv, registrationEmail) {
  let page = await call(route, { env });
  let verifiedEmail, proof;
  if (new URL(route, origin).pathname === "/auth/register") {
    enableCurrentEmailSchema();
    verifiedEmail =
      registrationEmail ?? `account${++localFormCounter}@nottingham.edu.cn`;
    const requestCode = await call("/auth/registration-verification", {
      env,
      method: "POST",
      cookie: cookieValue(page, "__Host-workbench-csrf"),
      body: new URLSearchParams({
        csrfToken: csrfInput(page.text),
        action: "issue",
        email: verifiedEmail,
      }).toString(),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": `198.51.100.${++ipCounter}`,
      },
    });
    assert.match(requestCode.text, /请求已提交/);
    const message = productionMessages.findLast(
      (item) => item.to === verifiedEmail,
    );
    const code = message?.text.match(/\b\d{6}\b/)?.[0];
    assert.ok(code, "synthetic mail contains a verification code");
    page = await call("/auth/registration-verification", {
      env,
      method: "POST",
      cookie: cookieValue(requestCode, "__Host-workbench-csrf"),
      body: new URLSearchParams({
        csrfToken: csrfInput(requestCode.text),
        action: "verify",
        email: verifiedEmail,
        code,
      }).toString(),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": `198.51.100.${++ipCounter}`,
      },
    });
    proof = page.text.match(/name="ordinaryProof" value="([a-f0-9]{64})"/)?.[1];
    assert.ok(proof);
  }
  assert.equal(page.status, 200, page.text);
  const csrf = csrfInput(page.text),
    cookie = cookieValue(page, "__Host-workbench-csrf");
  assert.match(csrf, /^[a-f0-9]{64}$/);
  assert.equal(cookie, "__Host-workbench-csrf=" + csrf);
  assert.match(page.headers.get("Set-Cookie") || "", /HttpOnly/);
  assert.match(page.headers.get("Set-Cookie") || "", /Secure/);
  assert.match(page.headers.get("Set-Cookie") || "", /SameSite=Strict/);
  assert.match(page.headers.get("Cache-Control") || "", /no-store/);
  assert.match(
    page.headers.get("Content-Security-Policy") || "",
    /form-action 'self'/,
  );
  return { page, csrf, cookie, verifiedEmail, proof };
}
async function submit(
  route,
  {
    username = "alice_test",
    password = PASSWORD,
    confirmPassword = password,
    registrationPassword = REGISTRATION_PASSWORD,
    studentEmail,
    env = baseEnv,
    ip,
    authCookie = "",
    extra = {},
  } = {},
) {
  const requestedSchoolEmail =
    typeof studentEmail === "string" &&
    /^[^\s@]+@nottingham\.edu\.cn$/i.test(studentEmail.trim())
      ? studentEmail.trim().toLowerCase()
      : undefined;
  const f = await form(route, env, requestedSchoolEmail);
  return call(route, {
    env,
    method: "POST",
    cookie: [f.cookie, authCookie].filter(Boolean).join("; "),
    body: new URLSearchParams({
      username,
      ...(route === "/auth/login"
        ? {
            loginEmail:
              sql
                .prepare(
                  "SELECT COALESCE(v.email,u.student_email) AS student_email FROM auth_users u LEFT JOIN verified_account_emails v ON v.user_id=u.id WHERE u.username=? COLLATE NOCASE",
                )
                .get(username)?.student_email ||
              (["admin", "preview"].includes(username) || username.includes("@")
                ? username
                : username + "@nottingham.edu.cn"),
          }
        : {}),
      password,
      confirmPassword,
      ...(route === "/auth/register"
        ? {
            registrationPassword,
            studentEmail: studentEmail ?? f.verifiedEmail,
            ordinaryProof: f.proof,
          }
        : {}),
      csrfToken: f.csrf,
      ...extra,
    }).toString(),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "CF-Connecting-IP": ip || `198.51.100.${++ipCounter}`,
    },
  });
}
async function register(username = "alice_test", options = {}) {
  const response = await submit("/auth/register", { username, ...options });
  assert.equal(response.status, 303, response.text);
  const cookie = cookieValue(response, "__Host-workbench");
  assert.match(cookie, /^__Host-workbench=v2\.[a-f0-9]{64}$/);
  const me = await call("/auth/me", { cookie, env: options.env || baseEnv });
  assert.equal(me.status, 200, me.text);
  return { cookie, me: me.body, response };
}
const tokenFrom = (cookie) => cookie.replace(/^__Host-workbench=v2\./, "");

test("provider notice follows selected model provider without exposing configuration", async () => {
  const env = { ...baseEnv, MODEL_PROVIDER: "openai" };
  const visitor = await call("/", { env });
  assert.match(visitor.text, /交给 OpenAI 用于识别、出题和检查/);
  const page = await form("/auth/register", env);
  assert.match(page.page.text, /交由 OpenAI 用于识别、出题和检查/);
  const user = await register("luna_notice", { env });
  assert.equal(user.me.modelProvider, "OpenAI");
  const defaultMe = await call("/auth/me", {
    cookie: user.cookie,
    env: baseEnv,
  });
  assert.equal(defaultMe.body.modelProvider, "DeepSeek");
});

test("all three study origins keep visitor navigation, private routes, Host cookies and CSRF local", async () => {
  const old = "https://unncstudy.online";
  const next = "https://salistudy.com";
  for (const requestOrigin of [old, next, "https://an.unncstudy.online"]) {
    const page = await call("/", { requestOrigin });
    assert.equal(page.status, 200);
    assert.match(page.text, /<title>SaliStudy ·/);
    assert.equal(
      page.text.includes('href="https://salistudy.com/" rel="noreferrer"'),
      requestOrigin !== next,
    );
    assert.equal(page.headers.has("set-cookie"), false);
    assert.equal(page.headers.has("access-control-allow-origin"), false);
    const login = await call("/auth/login", { requestOrigin });
    assert.equal(login.status, 200);
    assert.match(login.text, /登录 · SaliStudy/);
    assert.match(
      login.headers.get("set-cookie"),
      /__Host-workbench-csrf=.+Path=\/; HttpOnly; Secure; SameSite=Strict/,
    );
    assert.doesNotMatch(login.headers.get("set-cookie"), /domain=/i);
    const denied = await call("/auth/login", {
      requestOrigin,
      method: "POST",
      cookie: cookieValue(login, "__Host-workbench-csrf"),
      body: new URLSearchParams({
        csrfToken: csrfInput(login.text),
      }).toString(),
      headers: {
        Origin: requestOrigin === old ? next : old,
        "Content-Type": "application/x-www-form-urlencoded",
      },
    });
    assert.equal(denied.status, 403);
    assert.equal((await call("/auth/me", { requestOrigin })).status, 401);
    const privateRoute = await call("/courses", { requestOrigin });
    assert.equal(privateRoute.status, 303);
    assert.equal(
      privateRoute.headers.get("location"),
      "/auth/login?returnTo=%2Fcourses",
    );
  }
});

test("visitor demo never creates account state or exposes private deep links or APIs", async () => {
  const before = sql.prepare("SELECT * FROM auth_form_tokens").all();
  const page = await call("/");
  assert.equal(page.status, 200);
  assert.match(page.text, /示例作答/);
  assert.match(page.text, /示例反馈/);
  assert.match(page.text, /<header><strong>SaliStudy<\/strong>/);
  assert.doesNotMatch(
    page.text,
    /预设演示|data-demo-replay|data-demo-skip|<button/,
  );
  assert.match(page.text, /内测注册密码/);
  assert.equal(page.headers.get("Set-Cookie"), null);
  assert.match(page.headers.get("Cache-Control"), /no-store/);
  assert.match(page.headers.get("Vary"), /Cookie/);
  assert.match(
    page.headers.get("Content-Security-Policy"),
    /default-src 'none'/,
  );
  const demoNonce = page.text.match(/<script nonce="([a-f0-9]{32})">/)?.[1];
  assert.ok(demoNonce);
  assert.ok(
    page.headers
      .get("Content-Security-Policy")
      .includes(`script-src 'nonce-${demoNonce}'`),
  );
  assert.doesNotMatch(page.text, /<form|csrfToken|SYNTHETIC_PRIVATE/);
  const head = await call("/", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.text, "");
  assert.deepEqual(sql.prepare("SELECT * FROM auth_form_tokens").all(), before);
  for (const target of [
    "/courses",
    "/practice/recall?mid=11111111-1111-4111-8111-111111111111",
  ]) {
    const response = await call(target);
    assert.equal(response.status, 303);
    assert.equal(
      response.headers.get("Location"),
      "/auth/login?returnTo=" + encodeURIComponent(target),
    );
  }
  assert.equal((await call("/api/local/data")).status, 401);
  assert.equal((await call("/auth/me")).status, 401);
  const legacyQuery = await call("/?view=practice");
  assert.equal(legacyQuery.status, 303);
  assert.doesNotMatch(legacyQuery.text, /示例作答/);
  assert.equal((await call("/", { method: "POST" })).status, 303);
});

const localOrigin = "http://localhost:5173";
const localEnv = () => ({
  ...baseEnv,
  ACCOUNTS_ENABLED: undefined,
  ACCOUNT_PREVIEW: "isolated-local",
  ACCOUNT_PREVIEW_HTTP_ORIGIN: localOrigin,
  EMAIL_VERIFICATION_PREVIEW: "isolated-local",
  EMAIL_CODE_SECRET: "synthetic-multiuser-fixture-only-secret",
});
async function localForm(env = localEnv()) {
  enableCurrentEmailSchema();
  const email = `local${++localFormCounter}@nottingham.edu.cn`;
  const initial = await call("/auth/register", {
    env,
    requestOrigin: localOrigin,
  });
  assert.equal(initial.status, 200);
  const requestCode = await call("/auth/registration-verification", {
    env,
    requestOrigin: localOrigin,
    method: "POST",
    cookie: cookieValue(initial, "workbench-local-csrf"),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      csrfToken: csrfInput(initial.text),
      action: "issue",
      email,
    }).toString(),
  });
  assert.match(requestCode.text, /请求已提交/);
  const message = localMessages.find(
    (item) => item.email === email && item.purpose === "bind-email",
  );
  assert.ok(message?.code);
  const page = await call("/auth/registration-verification", {
    env,
    requestOrigin: localOrigin,
    method: "POST",
    cookie: cookieValue(requestCode, "workbench-local-csrf"),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      csrfToken: csrfInput(requestCode.text),
      action: "verify",
      email,
      code: message.code,
    }).toString(),
  });
  const proof = page.text.match(
    /name="ordinaryProof" value="([a-f0-9]{64})"/,
  )?.[1];
  assert.ok(proof);
  return {
    page,
    env,
    csrf: csrfInput(page.text),
    cookie: cookieValue(page, "workbench-local-csrf"),
    email,
    proof,
  };
}
function localSubmit(f, extra = {}) {
  return call("/auth/register", {
    env: f.env,
    requestOrigin: localOrigin,
    method: "POST",
    cookie: f.cookie,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "CF-Connecting-IP": "198.51.100.240",
    },
    body: new URLSearchParams({
      username: "local_browser",
      studentEmail: f.email,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      registrationPassword: REGISTRATION_PASSWORD,
      ordinaryProof: f.proof,
      csrfToken: f.csrf,
    }).toString(),
    ...extra,
  });
}

test("local HTTP Cookie policy requires isolated mode, exact configured origin and a strict loopback hostname", async () => {
  const allowed = await localForm();
  const header = allowed.page.headers.get("Set-Cookie");
  assert.match(header, /^workbench-local-csrf=/);
  assert.match(header, /Path=\/; HttpOnly; SameSite=Strict/);
  assert.doesNotMatch(header, /Secure|Domain=|__Host-/);
  const cases = [
    {
      requestOrigin: "https://localhost:5173",
      configured: "https://localhost:5173",
    },
    { requestOrigin: "http://localhost:5174", configured: localOrigin },
    { requestOrigin: localOrigin, configured: undefined },
    {
      requestOrigin: "http://localhost.evil.invalid:5173",
      configured: "http://localhost.evil.invalid:5173",
    },
    {
      requestOrigin: "http://127.0.0.2:5173",
      configured: "http://127.0.0.2:5173",
    },
    {
      requestOrigin: "http://example.invalid:5173",
      configured: "http://example.invalid:5173",
    },
    { requestOrigin: localOrigin, configured: localOrigin, mode: undefined },
  ];
  for (const c of cases) {
    const env = {
      ...baseEnv,
      ACCOUNT_PREVIEW:
        c.mode === undefined && "mode" in c ? undefined : "isolated-local",
      ACCOUNT_PREVIEW_HTTP_ORIGIN: c.configured,
    };
    const page = await call("/auth/login", {
      env,
      requestOrigin: c.requestOrigin,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Forwarded-Host": "localhost:5173",
        "X-Forwarded-Proto": "http",
        "CF-Connecting-IP": "198.51.100.241",
      },
    });
    const value = page.headers.get("Set-Cookie");
    assert.match(value, /^__Host-workbench-csrf=|^__Host-workbench=/);
    assert.match(value, /; Secure;/);
    assert.doesNotMatch(value, /workbench-local/);
  }
});

test("local session issuance, reading, rotation and deletion use the same independent Cookie names", async () => {
  const f = await localForm(),
    registered = await localSubmit(f);
  assert.equal(registered.status, 303, registered.text);
  const current = cookieValue(registered, "workbench-local");
  assert.match(current, /^workbench-local=v2\.[a-f0-9]{64}$/);
  assert.doesNotMatch(registered.headers.get("Set-Cookie"), /Secure|__Host-/);
  const opts = { env: f.env, requestOrigin: localOrigin, cookie: current };
  const me = await call("/auth/me", opts);
  assert.equal(me.status, 200);
  assert.equal(me.body.account.role, "user");
  const page = await call("/auth/login", opts);
  const response = await call("/auth/login", {
    ...opts,
    method: "POST",
    cookie: current + "; " + cookieValue(page, "workbench-local-csrf"),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      loginEmail: f.email,
      password: PASSWORD,
      csrfToken: csrfInput(page.text),
    }).toString(),
  });
  assert.equal(response.status, 303);
  const next = cookieValue(response, "workbench-local");
  assert.notEqual(current, next);
  assert.equal((await call("/auth/me", opts)).status, 401);
  const nextOpts = { ...opts, cookie: next };
  const fresh = await call("/auth/me", nextOpts);
  const logout = await call("/auth/logout", {
    ...nextOpts,
    method: "POST",
    headers: { "X-Workbench-CSRF": fresh.body.csrfToken },
  });
  assert.equal(logout.status, 303);
  const cleared = logout.headers.getSetCookie();
  assert.equal(cleared.length, 2);
  assert.ok(
    cleared.some(
      (c) => c.startsWith("workbench-local=") && c.includes("Max-Age=0"),
    ),
  );
  assert.ok(
    cleared.some(
      (c) => c.startsWith("workbench-local-csrf=") && c.includes("Max-Age=0"),
    ),
  );
  assert.ok(
    cleared.every(
      (c) =>
        c.includes("HttpOnly") &&
        c.includes("SameSite=Strict") &&
        !c.includes("Secure"),
    ),
  );
  assert.equal((await call("/auth/me", nextOpts)).status, 401);
});

test("local Cookie never authenticates HTTPS, other origins or production and secure Cookie is no local fallback", async () => {
  const f = await localForm(),
    registered = await localSubmit(f),
    local = cookieValue(registered, "workbench-local");
  assert.equal(registered.status, 303);
  for (const opts of [
    { env: f.env },
    { env: f.env, requestOrigin: "https://localhost:5173" },
    { env: f.env, requestOrigin: "http://localhost:5174" },
    {
      env: { ...f.env, ACCOUNT_PREVIEW: undefined, ACCOUNTS_ENABLED: "true" },
      requestOrigin: localOrigin,
    },
  ]) {
    const denied = await call("/api/local/data", { ...opts, cookie: local });
    assert.ok([401, 404].includes(denied.status));
  }
  const secureCookie = local.replace(/^workbench-local=/, "__Host-workbench=");
  assert.equal(
    (
      await call("/auth/me", {
        env: f.env,
        requestOrigin: localOrigin,
        cookie: secureCookie,
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await call("/auth/me", {
        env: f.env,
        requestOrigin: localOrigin,
        cookie: local,
      })
    ).status,
    200,
  );
});

test("local HTTP keeps exact Origin, fetch metadata, Cookie match, single-use and CSRF replay enforcement", async () => {
  const f = await localForm();
  const h = { "Content-Type": "application/x-www-form-urlencoded" };
  for (const extra of [
    { includeOrigin: false },
    { headers: { ...h, Origin: "http://attacker.invalid" } },
    { headers: { ...h, "Sec-Fetch-Site": "cross-site" } },
    { cookie: "" },
    { cookie: f.cookie + "; " + f.cookie },
    {
      cookie: f.cookie.replace("workbench-local-csrf", "__Host-workbench-csrf"),
    },
  ])
    assert.equal((await localSubmit(f, extra)).status, 403);
  const valid = await localSubmit(f);
  assert.equal(valid.status, 303);
  assert.equal((await localSubmit(f)).status, 403);
  const me = await call("/auth/me", {
    env: f.env,
    requestOrigin: localOrigin,
    cookie: cookieValue(valid, "workbench-local"),
  });
  assert.equal(
    (
      await call("/auth/logout", {
        env: f.env,
        requestOrigin: localOrigin,
        cookie: cookieValue(valid, "workbench-local"),
        method: "POST",
        headers: {
          "X-Workbench-CSRF": me.body.csrfToken,
          Origin: "http://attacker.invalid",
        },
      })
    ).status,
    403,
  );
});

test("local expired form nonce remains rejected before account creation", async () => {
  const f = await localForm();
  sql.prepare("UPDATE auth_form_tokens SET expires_at=?").run(Date.now() - 1);
  const result = await localSubmit(f);
  assert.equal(result.status, 403);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM auth_users").get().n, 0);
});

test("browser icon discovery returns empty responses without login redirects, Set-Cookie or new form nonces", async () => {
  const f = await localForm(),
    before = sql.prepare("SELECT * FROM auth_form_tokens").all();
  for (const path of [
    "/favicon.ico",
    "/apple-touch-icon.png",
    "/apple-touch-icon-precomposed.png",
  ])
    for (const method of ["GET", "HEAD"]) {
      const r = await call(path, {
        env: f.env,
        requestOrigin: localOrigin,
        method,
      });
      assert.equal(r.status, 204);
      assert.equal(r.headers.get("Set-Cookie"), null);
      assert.equal(r.headers.get("Location"), null);
      assert.equal(r.text, "");
    }
  assert.deepEqual(sql.prepare("SELECT * FROM auth_form_tokens").all(), before);
  assert.equal((await localSubmit(f)).status, 303);
});

test("another auth tab replaces the form Cookie: stale page fails closed and a fresh page retries safely", async () => {
  const old = await localForm(),
    newer = await localForm(old.env);
  const stale = await localSubmit(old, {
    cookie: newer.cookie,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "text/html",
    },
  });
  assert.equal(stale.status, 403);
  assert.match(stale.text, /重新打开/);
  assert.ok(!stale.text.includes(PASSWORD));
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM auth_users").get().n, 0);
  const fresh = await localForm(old.env);
  assert.equal((await localSubmit(fresh)).status, 303);
  assert.match(fresh.page.text, /pageshow[\s\S]*persisted[\s\S]*reload/);
});
function legacyState() {
  return Object.fromEntries(
    legacyTableNames.map((name) => [
      name,
      sql.prepare(`SELECT * FROM ${name}`).all(),
    ]),
  );
}
function accountState() {
  return Object.fromEntries(
    ["auth_users", "auth_sessions", "user_workbench_snapshots"].map((name) => [
      name,
      sql.prepare(`SELECT * FROM ${name} ORDER BY 1`).all(),
    ]),
  );
}

test("production mode has a required masked beta gate, secure Host cookies and no unpublished notice", async () => {
  assert.equal(baseEnv.ACCOUNTS_ENABLED, "true");
  assert.equal(baseEnv.ACCOUNT_PREVIEW, undefined);
  for (const route of ["/auth/register", "/auth/login"]) {
    const f = await form(route);
    assert.doesNotMatch(f.page.text, /未发布|隔离预览/);
    assert.ok(!f.page.text.includes(REGISTRATION_PASSWORD));
    assert.ok(!f.page.text.includes(baseEnv.REGISTRATION_PASSWORD_HASH));
    if (route === "/auth/register") {
      const email = [...f.page.text.matchAll(/<input\b[^>]*>/g)]
        .map((match) => match[0])
        .find((value) => value.includes('name="studentEmail"'));
      assert.ok(email, "registration requires a student email field");
      assert.match(email, /type="email"/);
      assert.match(email, /\brequired\b/);
      assert.match(f.page.text, /pattern="\[A-Za-z0-9_\]\{5,15\}"/);
      assert.match(
        f.page.text,
        /id="usernameHint">5–15 位字母、数字或下划线，不区分大小写<\/p>/,
      );
      assert.match(f.page.text, /id="passwordHint">至少 8 个字符<\/p>/);
      assert.doesNotMatch(f.page.text, /可用一句话/);
      assert.ok(
        f.page.text.indexOf('for="username"') <
          f.page.text.indexOf('for="studentEmail"'),
      );
      assert.ok(
        f.page.text.indexOf('for="studentEmail"') <
          f.page.text.indexOf('for="password"'),
      );
      assert.match(
        f.page.text,
        /<label for="registrationPassword">内测注册密码<\/label>/,
      );
      const input = [...f.page.text.matchAll(/<input\b[^>]*>/g)]
        .map((m) => m[0])
        .find((value) => value.includes('name="registrationPassword"'));
      assert.ok(input);
      assert.match(input, /type="password"/);
      assert.match(input, /\brequired\b/);
      assert.doesNotMatch(input, /\bvalue=/);
    } else {
      assert.doesNotMatch(
        f.page.text,
        /name="registrationPassword"|name="studentEmail"/,
      );
      assert.doesNotMatch(
        f.page.text,
        /新账号课程为空。暂不提供添加课程、练习提交或外部同步。/,
      );
    }
  }
  const http = await call("/auth/register", {
    env: { ...baseEnv, ACCOUNT_PREVIEW_HTTP_ORIGIN: localOrigin },
    requestOrigin: localOrigin,
    headers: {
      "X-Forwarded-Host": "localhost:5173",
      "X-Forwarded-Proto": "http",
    },
  });
  assert.equal(http.status, 200);
  assert.match(
    http.headers.get("Set-Cookie"),
    /^__Host-workbench-csrf=.*; Secure;/,
  );
  assert.doesNotMatch(http.headers.get("Set-Cookie"), /workbench-local/);
  assert.equal(globalThis[KDF_COUNT], 0);
  assert.equal(externalCalls, 0);
});

test("missing or malformed beta gate configuration suspends registration before scrypt or account writes", async () => {
  const before = accountState(),
    legacy = legacyState();
  for (const [index, hash] of [
    undefined,
    "",
    "0".repeat(63),
    "G".repeat(64),
    "a".repeat(64).toUpperCase(),
    " " + baseEnv.REGISTRATION_PASSWORD_HASH,
  ].entries()) {
    const response = await submit("/auth/register", {
      username: "gate_config_" + index,
      env: { ...baseEnv, REGISTRATION_PASSWORD_HASH: hash },
    });
    assert.equal(response.status, 503, response.text);
    assert.equal(response.body.error, "内测注册暂未开放，请稍后再试");
    assert.equal(cookieValue(response, "__Host-workbench"), "");
    assert.ok(!response.text.includes(REGISTRATION_PASSWORD));
    assert.deepEqual(accountState(), before);
    assert.equal(globalThis[KDF_COUNT], 0);
  }
  assert.deepEqual(legacyState(), legacy);
  assert.equal(externalCalls, 0);
});

test("missing, incorrect, changed-case and whitespace beta gates cannot create accounts or replace a session", async () => {
  const existing = await register("gate_existing"),
    before = accountState(),
    legacy = legacyState();
  globalThis[KDF_COUNT] = 0;
  const candidates = [
    "",
    "Synthetic-wrong-beta-gate-only!",
    REGISTRATION_PASSWORD.toLowerCase(),
    " " + REGISTRATION_PASSWORD,
    REGISTRATION_PASSWORD + " ",
    "x".repeat(129),
  ];
  for (const [index, registrationPassword] of candidates.entries()) {
    const response = await submit("/auth/register", {
      username: "gate_rejected_" + index,
      registrationPassword,
      authCookie: existing.cookie,
    });
    assert.equal(response.status, 403, response.text);
    assert.equal(response.body.error, "内测注册密码不正确");
    assert.equal(cookieValue(response, "__Host-workbench"), "");
    assert.ok(!response.text.includes(REGISTRATION_PASSWORD));
    assert.deepEqual(accountState(), before);
    assert.equal(globalThis[KDF_COUNT], 0);
  }
  assert.equal(
    (await call("/auth/me", { cookie: existing.cookie })).status,
    200,
  );
  assert.deepEqual(legacyState(), legacy);
  assert.equal(externalCalls, 0);
});

test("direct POST bypasses and duplicate beta gate fields fail closed without scrypt, snapshots or sessions", async () => {
  const before = accountState(),
    legacy = legacyState();
  for (const [index, gateFields, status] of [
    [0, [], 403],
    [1, [["registrationPassword", ""]], 403],
    [2, [["registrationPassword", "Synthetic-wrong-direct-gate!"]], 403],
    [
      3,
      [
        ["registrationPassword", REGISTRATION_PASSWORD],
        ["registrationPassword", REGISTRATION_PASSWORD],
      ],
      400,
    ],
    [
      4,
      [
        ["registrationPassword", "Synthetic-wrong-direct-gate!"],
        ["registrationPassword", REGISTRATION_PASSWORD],
      ],
      400,
    ],
    [
      5,
      [
        ["registrationPassword", REGISTRATION_PASSWORD],
        ["studentEmail", STUDENT_EMAIL],
      ],
      400,
    ],
  ]) {
    const f = await form("/auth/register"),
      fields = new URLSearchParams({
        username: "direct_gate_" + index,
        studentEmail: STUDENT_EMAIL,
        password: PASSWORD,
        confirmPassword: PASSWORD,
        csrfToken: f.csrf,
      });
    for (const pair of gateFields) fields.append(...pair);
    const response = await call("/auth/register", {
      method: "POST",
      cookie: f.cookie,
      body: fields.toString(),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": `198.51.100.${++ipCounter}`,
        Accept: "text/html",
      },
    });
    assert.equal(response.status, status, response.text);
    if (status === 403) assert.match(response.text, /内测注册密码不正确/);
    assert.ok(
      !response.text.includes(REGISTRATION_PASSWORD) &&
        !response.text.includes(PASSWORD),
    );
    assert.deepEqual(accountState(), before);
    assert.equal(globalThis[KDF_COUNT], 0);
    assert.equal(cookieValue(response, "__Host-workbench"), "");
  }
  assert.deepEqual(legacyState(), legacy);
  assert.equal(externalCalls, 0);
});

test("a correct beta gate creates an ordinary production account; existing user and legacy logins need no gate", async () => {
  const legacy = legacyState(),
    a = await register("gate_accepted");
  assert.equal(globalThis[KDF_COUNT], 1);
  assert.equal(sql.prepare("SELECT count(*) n FROM auth_users").get().n, 1);
  assert.equal(
    sql.prepare("SELECT count(*) n FROM user_workbench_snapshots").get().n,
    1,
  );
  assert.equal(sql.prepare("SELECT count(*) n FROM auth_sessions").get().n, 1);
  assert.ok(!JSON.stringify(accountState()).includes(REGISTRATION_PASSWORD));
  assert.match(
    a.response.headers.get("Set-Cookie"),
    /^__Host-workbench=.*; HttpOnly; Secure; SameSite=Strict/,
  );
  const noGate = { ...baseEnv, REGISTRATION_PASSWORD_HASH: undefined };
  for (const [username, password, role] of [
    ["gate_accepted", PASSWORD, "user"],
    ["admin", ADMIN_PASSWORD, "admin"],
    ["preview", PREVIEW_PASSWORD, "preview"],
  ]) {
    const page = await form("/auth/login", noGate);
    assert.doesNotMatch(page.page.text, /name="registrationPassword"/);
    const response = await submit("/auth/login", {
      username,
      password,
      env: noGate,
    });
    assert.equal(response.status, 303, response.text);
    assert.match(
      response.headers.get("Set-Cookie"),
      /^__Host-workbench=.*; Secure;/,
    );
    assert.doesNotMatch(response.headers.get("Set-Cookie"), /workbench-local/);
    const cookie = cookieValue(response, "__Host-workbench"),
      me = await call("/auth/me", { cookie, env: noGate });
    assert.equal(me.status, 200);
    assert.equal(me.body.account.role, role);
    const logout = await call("/auth/logout", {
      cookie,
      env: noGate,
      method: "POST",
      headers: { "X-Workbench-CSRF": me.body.csrfToken },
    });
    assert.equal(logout.status, 303);
    assert.ok(
      logout.headers
        .getSetCookie()
        .every(
          (value) =>
            value.startsWith("__Host-") &&
            value.includes("; Secure;") &&
            value.includes("Max-Age=0"),
        ),
    );
    assert.equal(
      (await call("/api/local/data", { cookie, env: noGate })).status,
      401,
    );
  }
  assert.deepEqual(legacyState(), legacy);
  assert.equal(externalCalls, 0);
  assert.deepEqual(assetReads, []);
});

function userSnapshot(marker, courseId, files) {
  return {
    ...structuredClone(adminSnapshot),
    project: marker,
    courses: [
      {
        id: courseId,
        name: marker,
        dir: "synthetic-" + courseId.toLowerCase(),
        files: files.map((p) => ({
          path: p,
          name: p.split("/").pop(),
          week: "Week03",
          size: 32,
        })),
        questions: 1,
        mastery: {},
      },
    ],
    questions: [
      {
        ...adminSnapshot.questions[0],
        id: courseId + "-W03-RQ01",
        course: courseId,
        question: marker,
        originalQuestion: marker,
        short: marker,
      },
    ],
    tasks: [],
    sessions: [],
    feedback: [],
    fileAssets: Object.fromEntries(
      files.map((p) => [
        p,
        {
          url: "/__private/" + marker,
          type: p.endsWith(".pdf") ? "application/pdf" : "text/markdown",
        },
      ]),
    ),
    previewAssets: {},
    cloudSync: null,
  };
}
function setSnapshot(userId, snapshot) {
  sql
    .prepare("UPDATE user_workbench_snapshots SET payload=? WHERE user_id=?")
    .run(JSON.stringify(snapshot), userId);
}
function setFile(userId, file, content, type = "text/markdown;charset=utf-8") {
  sql
    .prepare(
      "INSERT INTO user_files(user_id,path,content_base64,content_type) VALUES(?,?,?,?)",
    )
    .run(userId, file, Buffer.from(content).toString("base64"), type);
}

test("gated beta registration creates a least-privileged user, an explicit empty snapshot and a hashed opaque session", async () => {
  const before = legacyState(),
    a = await register("Alice_Test");
  assert.equal(a.me.account.username, "alice_test");
  assert.equal(a.me.account.role, "user");
  assert.equal(a.me.accountPreview, true);
  assert.match(a.me.csrfToken, /^[a-f0-9]{64}$/);
  const user = sql
    .prepare("SELECT * FROM auth_users WHERE id=?")
    .get(a.me.account.id);
  assert.equal(user.username, "alice_test");
  assert.equal(user.role, "user");
  assert.match(user.password_hash, /scrypt/i);
  assert.ok(!user.password_hash.includes(PASSWORD));
  assert.notEqual(user.password_hash, await digest(PASSWORD));
  const sessions = sql
    .prepare("SELECT * FROM auth_sessions WHERE user_id=?")
    .all(user.id);
  assert.equal(sessions.length, 1);
  assert.match(sessions[0].token_hash, /^[a-f0-9]{64}$/);
  assert.notEqual(sessions[0].token_hash, tokenFrom(a.cookie));
  assert.ok(!JSON.stringify(sessions).includes(tokenFrom(a.cookie)));
  const snapshot = sql
    .prepare("SELECT payload FROM user_workbench_snapshots WHERE user_id=?")
    .get(user.id);
  assert.ok(snapshot);
  const data = await call("/api/local/data", { cookie: a.cookie });
  assert.equal(data.status, 200, data.text);
  assert.equal(data.body.userRole, "user");
  for (const key of ["courses", "questions", "tasks", "sessions", "feedback"])
    assert.deepEqual(data.body[key], [], key);
  assert.ok(!data.text.includes(ADMIN_MARKER));
  assert.deepEqual(legacyState(), before);
  assert.equal(externalCalls, 0);
  assert.deepEqual(assetReads, []);
  const cookieHeader = a.response.headers.get("Set-Cookie");
  for (const flag of ["Path=/", "HttpOnly", "Secure", "SameSite=Strict"])
    assert.ok(cookieHeader.includes(flag));
});

test("normal users register and log in without any legacy secret or password configuration", async () => {
  const env = {
    ...baseEnv,
    SESSION_SECRET: undefined,
    LOGIN_PASSWORD_HASH: undefined,
    PREVIEW_PASSWORD_HASH: undefined,
  };
  const a = await register("without_secret", { env });
  assert.equal(
    (await call("/api/local/data", { cookie: a.cookie, env })).status,
    200,
  );
  const login = await submit("/auth/login", {
    username: "without_secret",
    env,
  });
  assert.equal(login.status, 303, login.text);
  assert.equal(
    (
      await call("/auth/me", {
        cookie: cookieValue(login, "__Host-workbench"),
        env,
      })
    ).body.account.role,
    "user",
  );
  assert.equal(
    (
      await submit("/auth/login", {
        username: "admin",
        password: ADMIN_PASSWORD,
        env,
      })
    ).status,
    401,
  );
});

test("same-case and mixed-case duplicate usernames return clear 409 before scrypt; distinct owners and old login remain usable", async () => {
  const existing = await register("Mixed_Case"),
    before = accountState(),
    legacy = legacyState();
  globalThis[KDF_COUNT] = 0;
  for (const username of ["mixed_case", "MIXED_CASE", "MiXeD_CaSe"]) {
    const response = await submit("/auth/register", { username });
    assert.equal(response.status, 409, response.text);
    assert.equal(response.body.error, "该用户名已被使用");
    assert.equal(cookieValue(response, "__Host-workbench"), "");
    assert.equal(
      globalThis[KDF_COUNT],
      0,
      "duplicates must not derive passwords",
    );
    assert.deepEqual(accountState(), before);
  }
  const distinct = await register("mixed_case_2");
  assert.notEqual(distinct.me.account.id, existing.me.account.id);
  const login = await submit("/auth/login", { username: "MIXED_CASE" });
  assert.equal(login.status, 303, login.text);
  const me = await call("/auth/me", {
    cookie: cookieValue(login, "__Host-workbench"),
  });
  assert.equal(me.body.account.id, existing.me.account.id);
  assert.deepEqual(legacyState(), legacy);
  assert.equal(externalCalls, 0);
});

function deferred() {
  let resolve;
  const promise = new Promise((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}
for (const wrapped of [false, true])
  test(
    `two absent username prechecks race through real sequential scrypt and atomic SQLite; ${wrapped ? "wrapped D1 cause" : "SQLite error"} losing registration returns 409`,
    { timeout: 30000 },
    async () => {
      const db = d1(sql),
        observed = [],
        batches = [],
        bothChecked = deferred(),
        firstBatch = deferred(),
        secondBatch = deferred(),
        firstCommitted = deferred(),
        statements = new WeakMap(),
        legacy = legacyState();
      const raceDb = (index) => ({
        ...db,
        prepare(query) {
          const statement = db.prepare(query);
          statements.set(statement, query);
          if (query === "SELECT id FROM auth_users WHERE username=?") {
            const first = statement.first;
            statement.first = async (...args) => {
              const result = await first(...args);
              observed.push({ index, result });
              assert.equal(
                result,
                null,
                "both actual prechecks must see absence",
              );
              if (observed.length === 2) bothChecked.resolve();
              await bothChecked.promise;
              // The second precheck is cached before the first write, but its
              // return waits until the first real KDF has released the semaphore.
              if (index === 1) await firstBatch.promise;
              return result;
            };
          }
          return statement;
        },
        async batch(operations) {
          if (
            !operations.some((statement) =>
              /^INSERT INTO auth_users\b/.test(statements.get(statement) || ""),
            )
          )
            return db.batch(operations);
          batches.push(index);
          // Neither SQLite BEGIN nor a write occurs while waiting for the peer.
          if (index === 0) {
            firstBatch.resolve();
            await secondBatch.promise;
            const result = await db.batch(operations);
            firstCommitted.resolve();
            return result;
          }
          secondBatch.resolve();
          await firstCommitted.promise;
          try {
            return await db.batch(operations);
          } catch (error) {
            assert.match(
              error.message,
              /^UNIQUE constraint failed: auth_users\.username$/,
            );
            // Preserve the actual SQLite failure after its transaction rollback.
            throw wrapped
              ? new Error("D1 batch failed", {
                  cause: new Error("D1_ERROR", { cause: error }),
                })
              : error;
          }
        },
      });
      const requests = [
        submit("/auth/register", {
          username: "race_user",
          env: { ...baseEnv, DB: raceDb(0) },
        }),
        submit("/auth/register", {
          username: "RACE_USER",
          password: "Synthetic-loser-only-password!",
          env: { ...baseEnv, DB: raceDb(1) },
        }),
      ];
      let timer;
      try {
        const [winner, loser] = await Promise.race([
          Promise.all(requests),
          new Promise((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new Error("Registration race barriers did not complete"),
                ),
              20000,
            );
          }),
        ]);
        assert.deepEqual([winner.status, loser.status], [303, 409]);
        assert.equal(loser.body.error, "该用户名已被使用");
        assert.equal(cookieValue(loser, "__Host-workbench"), "");
        assert.deepEqual(observed.map((entry) => entry.index).sort(), [0, 1]);
        assert.deepEqual(batches, [0, 1]);
        assert.equal(
          globalThis[KDF_COUNT],
          2,
          "both real KDFs must run without a 429 substitute",
        );
        for (const table of [
          "auth_users",
          "user_workbench_snapshots",
          "auth_sessions",
        ])
          assert.equal(
            sql.prepare(`SELECT count(*) n FROM ${table}`).get().n,
            1,
            table,
          );
        const user = sql.prepare("SELECT id,username FROM auth_users").get();
        assert.equal(user.username, "race_user");
        assert.equal(
          sql.prepare("SELECT user_id FROM user_workbench_snapshots").get()
            .user_id,
          user.id,
        );
        assert.equal(
          sql.prepare("SELECT user_id FROM auth_sessions").get().user_id,
          user.id,
        );
        const me = await call("/auth/me", {
          cookie: cookieValue(winner, "__Host-workbench"),
        });
        assert.equal(me.status, 200);
        assert.equal(me.body.account.id, user.id);
        const wrongPassword = await submit("/auth/login", {
          username: "RACE_USER",
          password: "Synthetic-loser-only-password!",
        });
        assert.equal(
          wrongPassword.status,
          401,
          "losing registration must not replace the winning password",
        );
        assert.deepEqual(legacyState(), legacy);
        assert.equal(externalCalls, 0);
      } finally {
        clearTimeout(timer);
        for (const barrier of [
          bothChecked,
          firstBatch,
          secondBatch,
          firstCommitted,
        ])
          barrier.resolve();
        await Promise.allSettled(requests);
      }
    },
  );

test("unrelated real UNIQUE failures and lookalike username constraints remain 503 with complete registration rollback", async () => {
  const before = accountState(),
    legacy = legacyState();
  for (const [name, trigger] of [
    [
      "other_unique",
      "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(NEW.user_id,NEW.payload);",
    ],
    [
      "near_unique",
      "SELECT RAISE(ABORT,'UNIQUE constraint failed: auth_users.username_archive');",
    ],
  ]) {
    sql.exec(
      `CREATE TRIGGER synthetic_other_unique BEFORE INSERT ON user_workbench_snapshots BEGIN ${trigger} END;`,
    );
    const db = d1(sql),
      response = await submit("/auth/register", {
        username: name,
        env: {
          ...baseEnv,
          DB: {
            ...db,
            async batch(statements) {
              try {
                return await db.batch(statements);
              } catch (error) {
                throw new Error("D1_ERROR", { cause: error });
              }
            },
          },
        },
      });
    assert.equal(response.status, 503, response.text);
    assert.notEqual(response.body.error, "该用户名已被使用");
    assert.equal(cookieValue(response, "__Host-workbench"), "");
    assert.deepEqual(accountState(), before);
    sql.exec("DROP TRIGGER synthetic_other_unique");
  }
  assert.deepEqual(legacyState(), legacy);
  assert.equal(externalCalls, 0);
});

test("registration rejects malformed names, reserved identities, short/long/mismatched passwords and admin claims", async () => {
  for (const username of [
    "",
    "ab",
    "abcd",
    " abcde ",
    "abcde ",
    "bad name",
    "../admin",
    "<script>",
    "a".repeat(16),
    "admin",
    "ADMIN",
    "preview",
    "Preview",
    "personal",
    "Root",
    "SYSTEM",
  ]) {
    const r = await submit("/auth/register", { username });
    assert.equal(r.status, 400, username + " " + r.text);
  }
  assert.equal(globalThis[KDF_COUNT], 0);
  for (const options of [
    { password: "short" },
    { password: "x".repeat(201) },
    { confirmPassword: "different synthetic password" },
  ])
    assert.equal(
      (
        await submit("/auth/register", {
          username: "validation_test",
          ...options,
        })
      ).status,
      400,
    );
  assert.equal(sql.prepare("SELECT count(*) AS n FROM auth_users").get().n, 0);
  const a = await register("spoofed_admin", {
    extra: {
      role: "admin",
      owner: "personal",
      userId: "legacy:admin",
      canSync: "true",
    },
  });
  assert.equal(a.me.account.role, "user");
  assert.equal(
    sql.prepare("SELECT role FROM auth_users WHERE id=?").get(a.me.account.id)
      .role,
    "user",
  );
});

test("5 to 15 character numeric and underscore usernames register, normalize and log in as ordinary owners", async () => {
  for (const username of ["12345", "_Mixed", "9".repeat(15)]) {
    const registered = await register(username);
    assert.equal(registered.me.account.username, username.toLowerCase());
    assert.equal(registered.me.account.role, "user");
    const login = await submit("/auth/login", {
      username: username.toUpperCase(),
    });
    assert.equal(login.status, 303);
    const me = await call("/auth/me", {
      cookie: cookieValue(login, "__Host-workbench"),
    });
    assert.equal(me.body.account.id, registered.me.account.id);
    assert.equal(me.body.account.role, "user");
  }
  const duplicate = await submit("/auth/register", { username: "_MIXED" });
  assert.equal(duplicate.status, 409);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM auth_users").get().n, 3);
});

test("new passwords accept 8 to 128 printable ASCII characters and symbols, while short, long and non-ASCII input is rejected", async () => {
  for (const [username, password, status] of [
    ["seven", "1".repeat(7), 400],
    ["eight", "1".repeat(8), 303],
    ["eight_chinese", "中文口令测试八字", 400],
    ["emoji_seven", "🙂".repeat(7), 400],
    ["emoji_eight", "🙂".repeat(8), 400],
    ["max_plain", "a".repeat(128), 303],
    ["too_long", "a".repeat(129), 400],
    ["max_emoji", "🙂".repeat(128), 400],
    ["half_symbols", "Az09!@#$%^&*()_+-=[]{};:'\",.<>/?\\|~`", 303],
    ["keep_spaces", "  EightPass!  ", 303],
  ]) {
    const response = await submit("/auth/register", { username, password });
    assert.equal(response.status, status, username);
    if (status === 303) {
      const login = await submit("/auth/login", { username, password });
      assert.equal(login.status, 303);
      assert.equal(
        (
          await call("/auth/me", {
            cookie: cookieValue(login, "__Host-workbench"),
          })
        ).body.account.role,
        "user",
      );
    }
  }
});

test("ordinary registration requires a verified school email and stores its trimmed value", async () => {
  const before = accountState(),
    legacy = legacyState(),
    maximumEmail = "a".repeat(64) + "@nottingham.edu.cn",
    trimmedEmail = "student.trim@nottingham.edu.cn";
  for (const [index, studentEmail] of [
    "",
    "no-at-sign",
    "student@@example.invalid",
    "@example.invalid",
    "student@-example.invalid",
    "student@example-.invalid",
    "student@example..invalid",
    "student@" + "a".repeat(64) + ".invalid",
    "a".repeat(65) + "@example.invalid",
    maximumEmail + "x",
    "student name@example.invalid",
  ].entries()) {
    const response = await submit("/auth/register", {
      username: "email_bad_" + index,
      studentEmail,
    });
    assert.equal(response.status, 400, response.text);
    assert.match(response.body.error, /邮箱/);
    assert.equal(globalThis[KDF_COUNT], 0);
    assert.deepEqual(accountState(), before);
  }
  const f = await form("/auth/register"),
    missing = await call("/auth/register", {
      method: "POST",
      cookie: f.cookie,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        username: "email_absent",
        password: PASSWORD,
        confirmPassword: PASSWORD,
        registrationPassword: REGISTRATION_PASSWORD,
        csrfToken: f.csrf,
      }).toString(),
    });
  assert.equal(missing.status, 400);
  assert.equal(globalThis[KDF_COUNT], 0);
  assert.deepEqual(accountState(), before);
  const trimmed = await register("email_trim", {
    studentEmail: "  " + trimmedEmail + "  ",
  });
  assert.equal(
    sql
      .prepare("SELECT student_email FROM auth_users WHERE id=?")
      .get(trimmed.me.account.id).student_email,
    trimmedEmail,
  );
  const maximum = await register("email_max", { studentEmail: maximumEmail });
  assert.equal(maximumEmail.split("@")[0].length, 64);
  assert.equal(
    sql
      .prepare("SELECT student_email FROM auth_users WHERE id=?")
      .get(maximum.me.account.id).student_email,
    maximumEmail,
  );
  const distinct = await register("email_plus", {
    studentEmail: "synthetic.student+course@nottingham.edu.cn",
  });
  assert.notEqual(distinct.me.account.id, trimmed.me.account.id);
  assert.deepEqual(legacyState(), legacy);
  assert.equal(externalCalls, 0);
});

test("every registration input rejects Han, Chinese punctuation, fullwidth and emoji before gate validation or password derivation", async () => {
  const message =
      "请使用英文、数字或半角符号，不要输入中文、中文标点或全角字符",
    before = accountState(),
    legacy = legacyState();
  for (const [index, field] of [
    "username",
    "studentEmail",
    "password",
    "confirmPassword",
    "registrationPassword",
  ].entries()) {
    for (const [suffix, disallowed] of [
      ["han", "中"],
      ["punct", "，"],
      ["wide", "Ａ"],
      ["emoji", "🙂"],
    ]) {
      const response = await submit("/auth/register", {
        username: "ascii_" + index + "_" + suffix,
        registrationPassword: "Wrong-synthetic-beta-gate!",
        [field]: "Synthetic" + disallowed + "Only!",
      });
      assert.equal(response.status, 400, field + " " + response.text);
      assert.equal(response.body.error, message);
      assert.equal(globalThis[KDF_COUNT], 0);
      assert.deepEqual(accountState(), before);
      assert.ok(!response.text.includes("Synthetic" + disallowed + "Only!"));
    }
  }
  assert.deepEqual(legacyState(), legacy);
  assert.equal(externalCalls, 0);
});

test("duplicate prechecks follow the beta gate, email format and password confirmation validation", async () => {
  await register("validate_order");
  const before = accountState();
  globalThis[KDF_COUNT] = 0;
  for (const [options, status, message] of [
    [
      { registrationPassword: "Wrong-synthetic-beta-gate!" },
      403,
      /内测注册密码/,
    ],
    [{ studentEmail: "not-an-email" }, 400, /邮箱/],
    [{ password: "short" }, 400, /密码/],
    [{ confirmPassword: "Different-synthetic-password!" }, 400, /密码/],
  ]) {
    const response = await submit("/auth/register", {
      username: "VALIDATE_ORDER",
      ...options,
    });
    assert.equal(response.status, status, response.text);
    assert.match(response.body.error, message);
    assert.equal(globalThis[KDF_COUNT], 0);
    assert.deepEqual(accountState(), before);
  }
});

test("existing long usernames and Han or fullwidth passwords still log in, while printable password spaces are never trimmed", async () => {
  const old = await register("legacy_pass"),
    password = "中文旧密码全角Ａ！🙂12345",
    salt = Buffer.from("00112233445566778899aabbccddeeff", "hex"),
    { scryptAsync } = await import(
      pathToFileURL(require.resolve("@noble/hashes/scrypt.js"))
    ),
    hash = await scryptAsync(password, salt, {
      N: 32768,
      r: 8,
      p: 3,
      dkLen: 32,
      maxmem: 40 * 1024 * 1024,
      asyncTick: 10,
    }),
    username = "legacy_long_username_2026";
  sql
    .prepare(
      "UPDATE auth_users SET username=?,password_hash=?,student_email=NULL WHERE id=?",
    )
    .run(
      username,
      "$scrypt$32768$8$3$" +
        salt.toString("hex") +
        "$" +
        Buffer.from(hash).toString("hex"),
      old.me.account.id,
    );
  const login = await submit("/auth/login", {
    username: username.toUpperCase(),
    password,
  });
  assert.equal(login.status, 303, login.text);
  const me = await call("/auth/me", {
    cookie: cookieValue(login, "__Host-workbench"),
  });
  assert.equal(me.body.account.id, old.me.account.id);
  assert.equal(me.body.account.role, "user");
  assert.equal(
    sql
      .prepare("SELECT student_email FROM auth_users WHERE id=?")
      .get(old.me.account.id).student_email,
    null,
  );
  const spaced = await register("ascii_spaces", { password: "  EightPass!  " }),
    trimmed = await submit("/auth/login", {
      username: "ascii_spaces",
      password: "EightPass!",
    });
  assert.equal(trimmed.status, 401);
  const exact = await submit("/auth/login", {
    username: "ascii_spaces",
    password: "  EightPass!  ",
  });
  assert.equal(exact.status, 303);
  assert.equal(
    (await call("/auth/me", { cookie: cookieValue(exact, "__Host-workbench") }))
      .body.account.id,
    spaced.me.account.id,
  );
  assert.equal(externalCalls, 0);
});

test("independent random password salts; wrong and unknown passwords fail without granting a session", async () => {
  await register("salt_a");
  await register("salt_b");
  const hashes = sql
    .prepare("SELECT password_hash FROM auth_users ORDER BY username")
    .all()
    .map((r) => r.password_hash);
  assert.notEqual(hashes[0], hashes[1]);
  const wrong = await submit("/auth/login", {
      username: "salt_a",
      password: "Another synthetic password!",
    }),
    unknown = await submit("/auth/login", {
      username: "no_such_user",
      password: "Another synthetic password!",
    });
  assert.equal(wrong.status, 401, wrong.text);
  assert.equal(unknown.status, 401, unknown.text);
  assert.equal(wrong.text, unknown.text);
  assert.equal(cookieValue(wrong, "__Host-workbench"), "");
  assert.equal(cookieValue(unknown, "__Host-workbench"), "");
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM auth_sessions").get().n,
    2,
  );
});

test("prelogin CSRF requires exact Origin, matching cookie, stored nonce, correct form content type and single-use token", async () => {
  const before = legacyState();
  for (const route of ["/auth/login", "/auth/register"]) {
    const f = await form(route);
    const body = new URLSearchParams({
      username: "csrf_test",
      password: PASSWORD,
      confirmPassword: PASSWORD,
      ...(route === "/auth/register"
        ? {
            registrationPassword: REGISTRATION_PASSWORD,
            studentEmail: f.verifiedEmail,
            ordinaryProof: f.proof,
          }
        : {}),
      csrfToken: f.csrf,
    }).toString();
    const headers = {
      "Content-Type": "application/x-www-form-urlencoded",
      "CF-Connecting-IP": "198.51.100.180",
    };
    assert.equal(
      (
        await call(route, {
          method: "POST",
          body,
          cookie: f.cookie,
          headers: { ...headers, Origin: "https://attacker.invalid" },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call(route, {
          method: "POST",
          body,
          cookie: f.cookie,
          headers,
          includeOrigin: false,
        })
      ).status,
      403,
    );
    assert.equal(
      (await call(route, { method: "POST", body, headers })).status,
      403,
    );
    assert.equal(
      (
        await call(route, {
          method: "POST",
          body: body.replace(f.csrf, "0".repeat(64)),
          cookie: f.cookie,
          headers,
        })
      ).status,
      403,
    );
    assert.ok(
      [400, 415].includes(
        (
          await call(route, {
            method: "POST",
            body,
            cookie: f.cookie,
            headers: { ...headers, "Content-Type": "application/json" },
          })
        ).status,
      ),
    );
  }
  const f = await form("/auth/register"),
    body = new URLSearchParams({
      username: "csrf_once",
      password: PASSWORD,
      confirmPassword: PASSWORD,
      registrationPassword: REGISTRATION_PASSWORD,
      studentEmail: f.verifiedEmail,
      ordinaryProof: f.proof,
      csrfToken: f.csrf,
    }).toString(),
    options = {
      method: "POST",
      body,
      cookie: f.cookie,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    };
  assert.equal((await call("/auth/register", options)).status, 303);
  assert.equal((await call("/auth/register", options)).status, 403);
  const forged = "f".repeat(64);
  assert.equal(
    (
      await call("/auth/register", {
        ...options,
        cookie: "__Host-workbench-csrf=" + forged,
        body: body.replace(f.csrf, forged),
      })
    ).status,
    403,
  );
  assert.deepEqual(legacyState(), before);
  assert.equal(externalCalls, 0);
});

test("auth rejects oversized form bodies before parsing and expired form tokens", async () => {
  const f = await form("/auth/register");
  const expired = Date.now() - 1;
  sql.prepare("UPDATE auth_form_tokens SET expires_at=?").run(expired);
  const options = {
    method: "POST",
    cookie: f.cookie,
    body: new URLSearchParams({
      username: "expired_form",
      password: PASSWORD,
      confirmPassword: PASSWORD,
      registrationPassword: REGISTRATION_PASSWORD,
      studentEmail: STUDENT_EMAIL,
      csrfToken: f.csrf,
    }).toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  };
  assert.equal((await call("/auth/register", options)).status, 403);
  let pulled = false;
  const stream = new ReadableStream(
    {
      pull(c) {
        pulled = true;
        c.enqueue(new TextEncoder().encode("not a form"));
        c.close();
      },
    },
    { highWaterMark: 0 },
  );
  const fresh = await form("/auth/register");
  assert.ok(
    [400, 413].includes(
      (
        await call("/auth/register", {
          method: "POST",
          cookie: fresh.cookie,
          body: stream,
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Content-Length": "170000",
          },
        })
      ).status,
    ),
  );
  assert.equal(pulled, false);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM auth_users").get().n, 0);
});

test("authentication failures are rate-limited across repeated requests on the same IP", async () => {
  const statuses = [];
  for (let n = 0; n < 16; n++) {
    const r = await submit("/auth/login", {
      username: "missing_user",
      password: "Synthetic wrong password!",
      ip: "198.51.100.190",
    });
    statuses.push(r.status);
    if (r.status === 429) break;
    assert.equal(r.status, 401, r.text);
  }
  assert.ok(
    statuses.includes(429),
    "no rate limit after " + statuses.length + " failed attempts",
  );
  // The per-username budget (8 per 15 minutes) is unchanged by IP loosening.
  assert.equal(statuses.indexOf(429), 8);
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM auth_sessions").get().n,
    0,
  );
});

test("IP login budgets cannot be bypassed by changing usernames and preauth form issuance is bounded", async () => {
  const ip = "198.51.100.191";
  let denied = false,
    accepted = 0;
  for (let n = 0; n < 70; n++) {
    const r = await submit("/auth/login", {
      username: "unknown_" + n,
      password: "Synthetic wrong password!",
      ip,
    });
    if (r.status === 429) {
      denied = true;
      break;
    }
    assert.equal(r.status, 401, r.text);
    accepted++;
  }
  assert.ok(denied, "IP budget must deny login despite different usernames");
  // Shared campus/carrier IPs get 60 login attempts per 15 minutes.
  assert.equal(accepted, 60);
  let formDenied = false,
    forms = 0;
  for (let n = 0; n < 210; n++) {
    const r = await call("/auth/login", {
      headers: { "CF-Connecting-IP": "198.51.100.192" },
    });
    if (r.status === 429) {
      formDenied = true;
      break;
    }
    assert.equal(r.status, 200, r.text);
    forms++;
  }
  assert.ok(formDenied, "form nonce storage must have an issuance rate limit");
  assert.equal(forms, 200);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM auth_users").get().n, 0);
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM auth_sessions").get().n,
    0,
  );
});

test("registration IP limit does not create users or snapshots after the request is denied", async () => {
  const ip = "198.51.100.193";
  let denied = false,
    created = 0;
  for (let n = 0; n < 40; n++) {
    const beforeUsers = sql
      .prepare("SELECT count(*) AS n FROM auth_users")
      .get().n;
    const r = await submit("/auth/register", {
      username: "reg_limit_" + n,
      ip,
    });
    if (r.status === 429) {
      assert.equal(
        sql.prepare("SELECT count(*) AS n FROM auth_users").get().n,
        beforeUsers,
      );
      denied = true;
      break;
    }
    assert.equal(r.status, 303, r.text);
    created++;
  }
  assert.ok(denied, "gated registration still needs an IP budget");
  // 30 classmates behind one shared IP can register within an hour.
  assert.equal(created, 30);
  const counts = sql
    .prepare(
      "SELECT (SELECT count(*) FROM auth_users) users,(SELECT count(*) FROM user_workbench_snapshots) snapshots",
    )
    .get();
  assert.equal(counts.users, counts.snapshots);
  assert.equal(externalCalls, 0);
});

test("failed snapshot initialization rolls back account creation; a clean retry registers normally", async () => {
  const before = legacyState();
  sql.exec(
    "CREATE TRIGGER synthetic_snapshot_failure BEFORE INSERT ON user_workbench_snapshots BEGIN SELECT RAISE(ABORT,'synthetic snapshot write failure'); END;",
  );
  const failure = await submit("/auth/register", {
    username: "atomic_creation",
  });
  assert.equal(failure.status, 503, failure.text);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM auth_users").get().n, 0);
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM user_workbench_snapshots").get().n,
    0,
  );
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM auth_sessions").get().n,
    0,
  );
  sql.exec("DROP TRIGGER synthetic_snapshot_failure");
  await register("atomic_creation");
  assert.deepEqual(legacyState(), before);
});

test("failed session insertion rolls back registration and preserves the old browser session during rotation", async () => {
  const before = legacyState();
  const failSession = () =>
    sql.exec(
      "CREATE TRIGGER synthetic_session_failure BEFORE INSERT ON auth_sessions BEGIN SELECT RAISE(ABORT,'synthetic session write failure'); END;",
    );
  failSession();
  const noPrevious = await submit("/auth/register", {
    username: "atomic_new",
  });
  assert.equal(noPrevious.status, 503, noPrevious.text);
  for (const table of [
    "auth_users",
    "user_workbench_snapshots",
    "auth_sessions",
  ])
    assert.equal(
      sql.prepare(`SELECT count(*) AS n FROM ${table}`).get().n,
      0,
      table + " must roll back with the failed session",
    );
  assert.equal(cookieValue(noPrevious, "__Host-workbench"), "");
  sql.exec("DROP TRIGGER synthetic_session_failure");
  const previous = await register("atomic_old");
  const oldSession = sql
    .prepare("SELECT * FROM auth_sessions WHERE user_id=?")
    .get(previous.me.account.id);
  failSession();
  const rotating = await submit("/auth/register", {
    username: "atomic_new",
    authCookie: previous.cookie,
  });
  assert.equal(rotating.status, 503, rotating.text);
  assert.equal(
    sql.prepare("SELECT id FROM auth_users WHERE username=?").get("atomic_new"),
    undefined,
  );
  for (const table of [
    "auth_users",
    "user_workbench_snapshots",
    "auth_sessions",
  ])
    assert.equal(
      sql.prepare(`SELECT count(*) AS n FROM ${table}`).get().n,
      1,
      table + " must retain only the previous account/session",
    );
  assert.deepEqual(
    sql
      .prepare("SELECT * FROM auth_sessions WHERE user_id=?")
      .get(previous.me.account.id),
    oldSession,
  );
  assert.equal(
    (await call("/auth/me", { cookie: previous.cookie })).status,
    200,
  );
  assert.equal(
    (await call("/api/local/data", { cookie: previous.cookie })).status,
    200,
  );
  sql.exec("DROP TRIGGER synthetic_session_failure");
  const retried = await register("atomic_new", {
    authCookie: previous.cookie,
  });
  assert.notEqual(retried.me.account.id, previous.me.account.id);
  assert.equal(
    (await call("/api/local/data", { cookie: previous.cookie })).status,
    401,
  );
  assert.deepEqual(legacyState(), before);
  assert.equal(externalCalls, 0);
});

test("login rotates the opaque token and invalidates the previous authenticated browser session", async () => {
  const a = await register("rotation_test");
  const login = await submit("/auth/login", {
    username: "rotation_test",
    authCookie: a.cookie,
  });
  assert.equal(login.status, 303, login.text);
  const next = cookieValue(login, "__Host-workbench");
  assert.notEqual(next, a.cookie);
  assert.match(next, /v2\.[a-f0-9]{64}$/);
  assert.equal((await call("/auth/me", { cookie: next })).status, 200);
  assert.equal(
    (await call("/api/local/data", { cookie: a.cookie })).status,
    401,
  );
});

test("forged, tampered, unknown, expired and idle opaque sessions are rejected before reading any private data", async () => {
  const a = await register("expiry_test");
  for (const cookie of [
    "__Host-workbench=v2." + "0".repeat(64),
    a.cookie.slice(0, -1) + (a.cookie.endsWith("0") ? "1" : "0"),
    "__Host-workbench=v2." + tokenFrom(a.cookie).toUpperCase(),
    "__Host-workbench=admin",
    "__Host-workbench=v2.short",
    a.cookie + "; " + a.cookie,
  ]) {
    assert.equal(
      (await call("/api/local/data", { cookie })).status,
      401,
      cookie.slice(0, 35),
    );
  }
  assert.equal((await call("/api/local/data")).status, 401);
  const session = sql
    .prepare("SELECT * FROM auth_sessions WHERE user_id=?")
    .get(a.me.account.id);
  assert.equal(typeof session.expires_at, "number");
  assert.equal(typeof session.last_seen_at, "number");
  sql
    .prepare("UPDATE auth_sessions SET expires_at=? WHERE user_id=?")
    .run(Date.now() - 1, a.me.account.id);
  assert.equal(
    (await call("/api/local/data", { cookie: a.cookie })).status,
    401,
  );
  const fresh = await submit("/auth/login", { username: "expiry_test" });
  assert.equal(fresh.status, 303, fresh.text);
  const freshCookie = cookieValue(fresh, "__Host-workbench");
  sql
    .prepare("UPDATE auth_sessions SET last_seen_at=? WHERE user_id=?")
    .run(Date.now() - 86400000 - 1000, a.me.account.id);
  assert.equal(
    (await call("/api/local/data", { cookie: freshCookie })).status,
    401,
  );
  assert.deepEqual(assetReads, []);
  assert.equal(externalCalls, 0);
});

test("logout requires the current session CSRF and exact Origin; logout makes captured cookie replay fail", async () => {
  const a = await register("logout_a"),
    b = await register("logout_b");
  const options = {
    method: "POST",
    cookie: a.cookie,
    headers: { "X-Workbench-CSRF": a.me.csrfToken },
  };
  assert.equal(
    (await call("/auth/logout", { method: "POST", cookie: a.cookie })).status,
    403,
  );
  assert.equal(
    (
      await call("/auth/logout", {
        ...options,
        headers: { "X-Workbench-CSRF": b.me.csrfToken },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call("/auth/logout", {
        ...options,
        headers: { ...options.headers, Origin: "https://attacker.invalid" },
      })
    ).status,
    403,
  );
  assert.equal(
    (await call("/auth/logout", { ...options, includeOrigin: false })).status,
    403,
  );
  assert.equal((await call("/auth/me", { cookie: a.cookie })).status, 200);
  const response = await call("/auth/logout", options);
  assert.equal(response.status, 303, response.text);
  assert.match(response.headers.get("Set-Cookie") || "", /Max-Age=0/);
  assert.equal(
    (await call("/api/local/data", { cookie: a.cookie })).status,
    401,
  );
  assert.equal(
    sql
      .prepare("SELECT count(*) AS n FROM auth_sessions WHERE user_id=?")
      .get(a.me.account.id).n,
    0,
  );
  assert.equal((await call("/auth/me", { cookie: b.cookie })).status, 200);
});

test("A and B see only their own courses, questions and files even when request fields claim another owner", async () => {
  const before = legacyState(),
    a = await register("tenant_a"),
    b = await register("tenant_b");
  const aPath = "synthetic-a/Week03/revision.md",
    bPath = "synthetic-b/Week03/revision.md";
  setSnapshot(
    a.me.account.id,
    userSnapshot("SYNTHETIC_A_ONLY", "SYNTA", [aPath]),
  );
  setSnapshot(
    b.me.account.id,
    userSnapshot("SYNTHETIC_B_ONLY", "SYNTB", [bPath]),
  );
  setFile(a.me.account.id, aPath, "SYNTHETIC_A_FILE");
  setFile(b.me.account.id, bPath, "SYNTHETIC_B_FILE");
  for (const [viewer, own, foreign, ownPath, foreignPath] of [
    [a, "SYNTHETIC_A_ONLY", "SYNTHETIC_B_ONLY", aPath, bPath],
    [b, "SYNTHETIC_B_ONLY", "SYNTHETIC_A_ONLY", bPath, aPath],
  ]) {
    const data = await call(
      "/api/local/data?user_id=" +
        encodeURIComponent(viewer === a ? b.me.account.id : a.me.account.id) +
        "&owner=personal&role=admin",
      {
        cookie: viewer.cookie,
        headers: {
          "X-User-Id": viewer === a ? b.me.account.id : a.me.account.id,
          "X-Role": "admin",
        },
      },
    );
    assert.equal(data.status, 200, data.text);
    assert.ok(data.text.includes(own));
    assert.ok(!data.text.includes(foreign));
    assert.ok(!data.text.includes(ADMIN_MARKER));
    const ownFile = await call(
      "/api/local/file?path=" + encodeURIComponent(ownPath),
      { cookie: viewer.cookie },
    );
    assert.equal(ownFile.status, 200);
    assert.match(ownFile.text, /SYNTHETIC_[AB]_FILE/);
    for (const requestedPath of [
      foreignPath,
      ADMIN_FILE,
      "../" + foreignPath,
    ]) {
      const response = await call(
        "/api/local/file?path=" +
          encodeURIComponent(requestedPath) +
          "&user_id=" +
          encodeURIComponent(viewer === a ? b.me.account.id : a.me.account.id) +
          "&role=admin",
        { cookie: viewer.cookie, headers: { "X-Role": "admin" } },
      );
      assert.ok(
        [403, 404].includes(response.status),
        requestedPath + " " + response.text,
      );
      assert.ok(!response.text.includes(ADMIN_MARKER));
      assert.ok(
        !response.text.includes("SYNTHETIC_B_FILE") &&
          !response.text.includes("SYNTHETIC_A_FILE"),
      );
    }
  }
  assert.deepEqual(legacyState(), before);
  assert.deepEqual(assetReads, []);
  assert.equal(externalCalls, 0);
});

test("same file paths are bound to authenticated owner; PDF GET, HEAD and byte ranges cannot cross users", async () => {
  const a = await register("pdf_a"),
    b = await register("pdf_b");
  const shared = "synthetic-shared/Week03/lecture.pdf",
    onlyB = "synthetic-b/Week03/private.pdf";
  const aBytes = Buffer.from("%PDF-1.4\nSYNTHETIC_A_PDF_ONLY\n%%EOF"),
    bBytes = Buffer.from("%PDF-1.4\nSYNTHETIC_B_PDF_ONLY\n%%EOF");
  setSnapshot(
    a.me.account.id,
    userSnapshot("SYNTHETIC_A_ONLY", "SYNTA", [shared]),
  );
  setSnapshot(
    b.me.account.id,
    userSnapshot("SYNTHETIC_B_ONLY", "SYNTB", [shared, onlyB]),
  );
  setFile(a.me.account.id, shared, aBytes, "application/pdf");
  setFile(b.me.account.id, shared, bBytes, "application/pdf");
  setFile(b.me.account.id, onlyB, bBytes, "application/pdf");
  for (const [viewer, expected, foreign] of [
    [a, aBytes, bBytes],
    [b, bBytes, aBytes],
  ]) {
    const route =
      "/api/local/file?path=" +
      encodeURIComponent(shared) +
      "&userId=" +
      encodeURIComponent(viewer === a ? b.me.account.id : a.me.account.id);
    const full = await call(route, { cookie: viewer.cookie });
    assert.equal(full.status, 200);
    assert.deepEqual(full.bytes, expected);
    assert.notDeepEqual(full.bytes, foreign);
    assert.equal(full.headers.get("Content-Type"), "application/pdf");
    assert.equal(
      full.headers.get("Cache-Control"),
      "private, no-cache, must-revalidate",
    );
    const etag = full.headers.get("ETag");
    assert.ok(etag);
    const same = await call(route, {
      cookie: viewer.cookie,
      headers: { "If-None-Match": etag },
    });
    assert.equal(same.status, 304);
    assert.equal(same.bytes.length, 0);
    const other = await call(route, {
      cookie: (viewer === a ? b : a).cookie,
      headers: { "If-None-Match": etag },
    });
    assert.equal(other.status, 200);
    assert.deepEqual(other.bytes, foreign);
    assert.notEqual(other.headers.get("ETag"), etag);
    const head = await call(route, { cookie: viewer.cookie, method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.bytes.length, 0);
    assert.equal(Number(head.headers.get("Content-Length")), expected.length);
    const range = await call(route, {
      cookie: viewer.cookie,
      headers: { Range: "bytes=9-19" },
    });
    assert.equal(range.status, 206, range.text);
    assert.deepEqual(range.bytes, expected.subarray(9, 20));
    assert.equal(
      range.headers.get("Content-Range"),
      `bytes 9-19/${expected.length}`,
    );
    const invalid = await call(route, {
      cookie: viewer.cookie,
      headers: { Range: "bytes=99999-100000" },
    });
    assert.equal(invalid.status, 416);
  }
  for (const method of ["GET", "HEAD"])
    for (const headers of [{}, { Range: "bytes=0-12" }])
      assert.ok(
        [403, 404].includes(
          (
            await call("/api/local/file?path=" + encodeURIComponent(onlyB), {
              cookie: a.cookie,
              method,
              headers,
            })
          ).status,
        ),
      );
  assert.deepEqual(assetReads, []);
  assert.equal(externalCalls, 0);
});

test("direct A requests using B exercise and review IDs are denied without reading answers or starting grading/sync", async () => {
  const a = await register("exercise_a"),
    b = await register("exercise_b");
  const sessionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    questionId = "SYNTB-W03-RQ01",
    at = "2026-10-10T17:00:00.000Z",
    marker = "SYNTHETIC_B_EXERCISE_PRIVATE";
  setSnapshot(a.me.account.id, userSnapshot("SYNTHETIC_A_ONLY", "SYNTA", []));
  setSnapshot(b.me.account.id, userSnapshot("SYNTHETIC_B_ONLY", "SYNTB", []));
  // Read-only history is owner-scoped; exercise mutations still fail at the
  // shared guard before any grading, sync or global legacy helper can run.
  sql
    .prepare(
      "INSERT INTO cloud_sessions(id,owner,created_at,updated_at,status,payload) VALUES(?,?,?,?,?,?)",
    )
    .run(
      sessionId,
      b.me.account.id,
      at,
      at,
      "awaiting-review",
      JSON.stringify({
        id: sessionId,
        mode: "recall",
        items: [
          {
            id: questionId,
            course: "SYNTB",
            answer: marker,
            state: "answered",
          },
        ],
      }),
    );
  sql
    .prepare(
      "INSERT INTO cloud_reviews(session_id,status,graded_at,result) VALUES(?,?,?,?)",
    )
    .run(
      sessionId,
      "graded",
      at,
      JSON.stringify({
        items: [
          { id: questionId, answer: marker, basis: marker, verdict: "正确" },
        ],
      }),
    );
  const before = legacyState();
  for (const [route, status] of [
    ["/api/local/history/session?id=" + sessionId, 404],
    ["/api/local/history/question?question=" + questionId, 200],
    ["/api/local/history/recent?course=SYNTB", 403],
    ["/api/local/sessions?id=" + sessionId, 403],
  ]) {
    const response = await call(route, {
      cookie: a.cookie,
      headers: { "X-User-Id": b.me.account.id, "X-Role": "admin" },
    });
    assert.equal(response.status, status, route);
    assert.ok(!response.text.includes(marker));
    if (status === 200) assert.deepEqual(response.body.attempts, []);
  }
  for (const route of [
    "/api/local/sessions",
    "/api/local/sessions/drill-answer",
    "/api/local/sessions/grade",
    "/api/local/sessions/import",
    "/api/local/history/archive",
  ]) {
    let pulled = false;
    const stream = new ReadableStream(
      {
        pull(c) {
          pulled = true;
          c.enqueue(
            new TextEncoder().encode(
              JSON.stringify({
                id: sessionId,
                sessionId,
                userId: b.me.account.id,
                owner: "personal",
                role: "admin",
                answer: "synthetic attack",
              }),
            ),
          );
          c.close();
        },
      },
      { highWaterMark: 0 },
    );
    const response = await call(route, {
      cookie: a.cookie,
      method: "POST",
      body: stream,
      headers: {
        "Content-Type": "application/json",
        "X-Workbench-CSRF": a.me.csrfToken,
      },
    });
    assert.equal(response.status, 403, route);
    assert.equal(pulled, false, route);
    assert.ok(!response.text.includes(marker));
  }
  const own = await call("/api/local/data", { cookie: a.cookie });
  assert.equal(own.status, 200);
  assert.ok(
    !own.text.includes("SYNTHETIC_B_ONLY") && !own.text.includes(marker),
  );
  assert.deepEqual(legacyState(), before);
  assert.equal(externalCalls, 0);
  assert.deepEqual(assetReads, []);
});

test("user snapshot is safely projected: hidden legacy/session/task/asset metadata cannot elevate or leak", async () => {
  const a = await register("projection_test");
  setSnapshot(a.me.account.id, {
    ...userSnapshot("SYNTHETIC_A_ONLY", "SYNTA", []),
    userRole: "admin",
    account: { id: "legacy:admin", role: "admin" },
    canSync: true,
    owner: "personal",
    sessions: [{ id: ADMIN_SESSION, answer: ADMIN_MARKER }],
    tasks: [{ id: "own_task", title: "SYNTHETIC_OWN_TASK" }],
    feedback: [{ path: ADMIN_FILE }],
    cloudSync: { url: ADMIN_MARKER },
    fileAssets: {
      [ADMIN_FILE]: {
        url: "/__private/" + ADMIN_MARKER,
        type: "text/markdown",
      },
    },
    unexpectedPrivate: { marker: ADMIN_MARKER },
  });
  const r = await call("/api/local/data", { cookie: a.cookie });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.userRole, "user");
  assert.ok(!r.text.includes(ADMIN_MARKER));
  for (const key of ["sessions", "feedback"])
    assert.deepEqual(r.body[key], [], key);
  assert.equal(r.body.tasks[0].title, "SYNTHETIC_OWN_TASK");
  assert.ok(!r.body.fileAssets);
  assert.ok(!r.body.unexpectedPrivate);
  assert.equal(
    (
      await call("/api/local/history/session?id=" + ADMIN_SESSION, {
        cookie: a.cookie,
      })
    ).status,
    404,
  );
});

test("every non-adapted API and private route denies users before body reads, DB writes, asset fetches or external calls", async () => {
  const a = await register("blocked_user"),
    b = await register("foreign_user"),
    before = legacyState();
  const light = await call("/api/local/tasks/data?userId=" + b.me.account.id, {
    cookie: a.cookie,
  });
  assert.equal(light.status, 200);
  assert.equal(light.body.account.id, a.me.account.id);
  assert.deepEqual(light.body.tasks, []);
  assert.equal(light.body.courses, undefined);
  assert.equal(light.body.questions, undefined);
  const routes = [
    "/api/local/tasks/status",
    "/api/local/tasks/body?id=" + "a".repeat(32),
    "/api/local/tasks/pull",
    "/api/local/tasks/operations",
    "/api/local/tasks/retry",
    "/api/local/tasks/sync",
    "/api/local/tasks/check",
    "/api/local/sessions",
    "/api/local/sessions/drill-answer",
    "/api/local/sessions/grade",
    "/api/local/sessions/import",
    "/api/local/preview/grade",
    "/api/local/preview/drill-answer",
    "/api/local/questions/split",
    "/api/local/history",
    "/api/local/history/meta",
    "/api/local/history/session?id=" + ADMIN_SESSION,
    "/api/local/history/question?id=SYNTB-W03-RQ01",
    "/api/local/history/recent?course=SYNTB",
    "/api/local/history/capabilities",
    "/api/local/history/archive",
    "/api/local/sync",
    "/api/local/notion-refresh",
    "/api/local/future-endpoint",
    "/api/future-endpoint",
    "/__private/admin/recall-answers.md",
    "/__private/preview/anything.md",
  ];
  for (const route of routes)
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
      // Phase 2 explicitly adapts these five GET readers; all their mutation and
      // HEAD paths remain in the refusal matrix. Own/foreign reads have separate tests.
      if (
        method === "GET" &&
        [
          "/api/local/history",
          "/api/local/history/meta",
          "/api/local/history/session",
          "/api/local/history/question",
          "/api/local/history/capabilities",
        ].includes(new URL(route, origin).pathname)
      )
        continue;
      let pulled = false;
      const body = ["GET", "HEAD"].includes(method)
        ? undefined
        : new ReadableStream(
            {
              pull(c) {
                pulled = true;
                c.enqueue(
                  new TextEncoder().encode(
                    JSON.stringify({
                      id: ADMIN_SESSION,
                      userId: b.me.account.id,
                      role: "admin",
                      owner: "personal",
                      canSync: true,
                      answer: "synthetic attacker answer",
                    }),
                  ),
                );
                c.close();
              },
            },
            { highWaterMark: 0 },
          );
      const r = await call(route, {
        method,
        cookie: a.cookie,
        body,
        headers: {
          "Content-Type": "application/json",
          "X-Role": "admin",
          "X-Owner": "personal",
          "X-Workbench-CSRF": a.me.csrfToken,
        },
      });
      assert.ok(
        [403, 404].includes(r.status),
        `${method} ${route}: ${r.status} ${r.text}`,
      );
      assert.equal(
        pulled,
        false,
        `${method} ${route} must reject before parsing body`,
      );
      assert.ok(!r.text.includes(ADMIN_MARKER));
    }
  for (const method of ["POST", "PUT", "PATCH", "DELETE"])
    for (const route of [
      "/api/local/data",
      "/api/local/tasks/data",
      "/api/local/file?path=" + encodeURIComponent(ADMIN_FILE),
    ])
      assert.equal(
        (
          await call(route, {
            method,
            cookie: a.cookie,
            body: { role: "admin" },
          })
        ).status,
        403,
      );
  assert.deepEqual(legacyState(), before);
  assert.deepEqual(assetReads, []);
  assert.equal(externalCalls, 0);
});

test("missing user snapshot, malformed snapshot, missing schema and DB read failure return 503 without legacy fallback", async () => {
  const a = await register("failure_test");
  sql
    .prepare("DELETE FROM user_workbench_snapshots WHERE user_id=?")
    .run(a.me.account.id);
  const missing = await call("/api/local/data", { cookie: a.cookie });
  assert.equal(missing.status, 503, missing.text);
  assert.ok(!missing.text.includes(ADMIN_MARKER));
  sql.exec("PRAGMA ignore_check_constraints=ON");
  sql
    .prepare(
      "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?)",
    )
    .run(a.me.account.id, "not-json");
  sql.exec("PRAGMA ignore_check_constraints=OFF");
  const invalid = await call("/api/local/data", { cookie: a.cookie });
  assert.equal(invalid.status, 503, invalid.text);
  const readFail = {
    ...baseEnv,
    DB: {
      ...baseEnv.DB,
      prepare(query) {
        if (/user_workbench_snapshots/.test(query))
          throw new Error("synthetic read failure");
        return baseEnv.DB.prepare(query);
      },
    },
  };
  assert.equal(
    (await call("/api/local/data", { cookie: a.cookie, env: readFail })).status,
    503,
  );
  setSnapshot(a.me.account.id, userSnapshot("SYNTHETIC_A_ONLY", "SYNTA", []));
  const fileReadFail = {
    ...baseEnv,
    DB: {
      ...baseEnv.DB,
      prepare(query) {
        if (/user_files/.test(query))
          throw new Error("synthetic files unavailable");
        return baseEnv.DB.prepare(query);
      },
    },
  };
  assert.equal(
    (await call("/api/local/data", { cookie: a.cookie, env: fileReadFail }))
      .status,
    503,
  );
  assert.equal(
    (
      await call("/api/local/file?path=synthetic_a.pdf", {
        cookie: a.cookie,
        env: fileReadFail,
      })
    ).status,
    503,
  );
  const authFail = {
    ...baseEnv,
    DB: {
      ...baseEnv.DB,
      prepare() {
        throw new Error("synthetic authentication DB unavailable");
      },
    },
  };
  assert.equal(
    (await call("/api/local/data", { cookie: a.cookie, env: authFail })).status,
    503,
  );
  const oldOnly = new DatabaseSync(":memory:");
  oldOnly.exec(fs.readFileSync(path.join(app, "cloud/schema.sql"), "utf8"));
  try {
    const r = await call("/auth/register", {
      env: { ...baseEnv, DB: d1(oldOnly) },
    });
    assert.equal(r.status, 503, r.text);
    assert.ok(!r.text.includes(ADMIN_MARKER));
  } finally {
    oldOnly.close();
  }
  assert.deepEqual(assetReads, []);
  assert.equal(externalCalls, 0);
});

test("old signed personal/admin sessions remain admin-compatible and become server-revoked after logout", async () => {
  const before = legacyState();
  for (const role of ["personal", "admin"]) {
    const cookie =
      "__Host-workbench=" + (await sessionToken(baseEnv.SESSION_SECRET, role));
    const me = await call("/auth/me", { cookie });
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body.account.role, "admin");
    const data = await call("/api/local/data", { cookie });
    assert.equal(data.status, 200, data.text);
    assert.equal(data.body.userRole, "admin");
    assert.ok(data.text.includes(ADMIN_MARKER));
    const history = await call(
      "/api/local/history/session?id=" + ADMIN_SESSION,
      { cookie },
    );
    assert.equal(history.status, 200, history.text);
    assert.ok(history.text.includes(ADMIN_MARKER));
    const logout = await call("/auth/logout", {
      cookie,
      method: "POST",
      headers: { "X-Workbench-CSRF": me.body.csrfToken },
    });
    assert.equal(logout.status, 303, logout.text);
    assert.equal((await call("/api/local/data", { cookie })).status, 401);
  }
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM auth_revoked_legacy").get().n,
    2,
  );
  assert.deepEqual(legacyState(), before);
});

test("legacy admin/preview password login uses revocable DB sessions and cannot grant a registered user admin rights", async () => {
  const before = legacyState();
  for (const [username, password, role] of [
    ["admin", ADMIN_PASSWORD, "admin"],
    ["preview", PREVIEW_PASSWORD, "preview"],
  ]) {
    const response = await submit("/auth/login", { username, password });
    assert.equal(response.status, 303, response.text);
    const cookie = cookieValue(response, "__Host-workbench");
    assert.match(cookie, /v2\.[a-f0-9]{64}$/);
    const me = await call("/auth/me", { cookie });
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body.account.role, role);
    const logout = await call("/auth/logout", {
      cookie,
      method: "POST",
      headers: { "X-Workbench-CSRF": me.body.csrfToken },
    });
    assert.equal(logout.status, 303);
    assert.equal((await call("/api/local/data", { cookie })).status, 401);
  }
  const a = await register("least_privilege");
  assert.equal(
    (
      await call("/api/local/data", {
        cookie: a.cookie,
        headers: { "X-Role": "admin", "X-User-Id": "legacy:admin" },
      })
    ).body.userRole,
    "user",
  );
  assert.equal(
    sql
      .prepare("SELECT count(*) AS n FROM auth_users WHERE role!=?")
      .get("user").n,
    0,
  );
  assert.deepEqual(legacyState(), before);
});

test("reauthenticating a valid signed legacy cookie as admin or an ordinary user revokes its captured token", async () => {
  const user = await register("legacy_rotate"),
    before = legacyState();
  for (const [legacyRole, username, password, expectedRole] of [
    ["admin", "admin", ADMIN_PASSWORD, "admin"],
    ["personal", "legacy_rotate", PASSWORD, "user"],
  ]) {
    const token = await sessionToken(baseEnv.SESSION_SECRET, legacyRole),
      oldCookie = "__Host-workbench=" + token;
    assert.equal(
      (await call("/auth/me", { cookie: oldCookie })).body.account.role,
      "admin",
    );
    const rejected = await submit("/auth/login", {
      username,
      password: "Synthetic incorrect password!",
      authCookie: oldCookie,
    });
    assert.equal(rejected.status, 401, rejected.text);
    assert.equal(
      (await call("/api/local/data", { cookie: oldCookie })).status,
      200,
      "failed reauthentication must preserve the existing session",
    );
    const response = await submit("/auth/login", {
      username,
      password,
      authCookie: oldCookie,
    });
    assert.equal(response.status, 303, response.text);
    const nextCookie = cookieValue(response, "__Host-workbench");
    assert.match(nextCookie, /^__Host-workbench=v2\.[a-f0-9]{64}$/);
    const me = await call("/auth/me", { cookie: nextCookie });
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body.account.role, expectedRole);
    assert.equal(
      me.body.account.id,
      expectedRole === "user" ? user.me.account.id : "legacy:admin",
    );
    assert.equal((await call("/auth/me", { cookie: oldCookie })).status, 401);
    assert.equal(
      (await call("/api/local/data", { cookie: oldCookie })).status,
      401,
    );
    const revoked = sql
      .prepare("SELECT expires_at FROM auth_revoked_legacy WHERE token_hash=?")
      .get(await digest(token));
    assert.ok(revoked);
    assert.equal(revoked.expires_at, Number(token.split(".")[1]) * 1000);
  }
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM auth_revoked_legacy").get().n,
    2,
  );
  assert.deepEqual(legacyState(), before);
  assert.equal(externalCalls, 0);
});

test("account-mode admin and preview data publish the trusted identity for both legacy and opaque cookies", async () => {
  // An imported/global snapshot cannot supply the current account identity.
  sql.prepare("UPDATE workbench_snapshot SET payload=? WHERE id=?").run(
    JSON.stringify({
      ...adminSnapshot,
      account: {
        id: "SYNTHETIC_UNTRUSTED_ACCOUNT",
        username: "spoofed_account",
      },
      userRole: "user",
    }),
    "personal",
  );
  const before = legacyState();
  for (const [role, password] of [
    ["admin", ADMIN_PASSWORD],
    ["preview", PREVIEW_PASSWORD],
  ]) {
    const signed =
      "__Host-workbench=" + (await sessionToken(baseEnv.SESSION_SECRET, role));
    const login = await submit("/auth/login", { username: role, password });
    assert.equal(login.status, 303, login.text);
    for (const cookie of [signed, cookieValue(login, "__Host-workbench")]) {
      const response = await call(
        "/api/local/data?userId=foreign_user&owner=personal&role=user",
        {
          cookie,
          headers: {
            "X-Role": role === "admin" ? "preview" : "admin",
            "X-User-Id": "foreign_user",
          },
        },
      );
      assert.equal(response.status, 200, response.text);
      assert.deepEqual(response.body.account, {
        id: "legacy:" + role,
        username: role,
      });
      assert.equal(response.body.userRole, role);
      assert.ok(
        !response.text.includes("SYNTHETIC_UNTRUSTED_ACCOUNT") &&
          !response.text.includes("spoofed_account"),
      );
      const me = await call("/auth/me", { cookie });
      assert.equal(me.body.account.id, response.body.account.id);
      assert.equal(me.body.account.role, response.body.userRole);
    }
  }
  assert.deepEqual(legacyState(), before);
  assert.equal(externalCalls, 0);
});

test("browser wrong-login and duplicate-registration errors have accessible reopen links that issue fresh CSRF", async () => {
  await register("browser_retry");
  const before = legacyState();
  for (const scenario of [
    {
      route: "/auth/login",
      username: "browser_retry",
      password: "Synthetic incorrect password!",
      status: 401,
      retryUsername: "browser_retry",
      returnTo: "/tasks/RETRY_TASK_ID",
      destination: "/tasks/RETRY_TASK_ID",
    },
    {
      route: "/auth/register",
      username: "browser_retry",
      password: PASSWORD,
      status: 409,
      retryUsername: "browser_new",
      returnTo: "/",
      destination: "/",
    },
    ...[
      ["browser_retry", PASSWORD, "//evil.invalid/tasks/ID"],
      ["browser_retry", PASSWORD, "/auth/login?returnTo=/tasks/ID"],
      ["browser_retry", PASSWORD, "/\\evil.invalid/tasks/ID"],
      ["browser_retry", PASSWORD, "/tasks/ID\n"],
    ].map(([username, retryPassword, returnTo]) => ({
      route: "/auth/login",
      username,
      password: "Synthetic incorrect password!",
      status: 401,
      retryUsername: username,
      retryPassword,
      returnTo,
      destination: "/",
    })),
  ]) {
    const reopenUrl =
        scenario.route +
        (scenario.destination === "/"
          ? ""
          : "?returnTo=" + encodeURIComponent(scenario.destination)),
      f = await form(
        scenario.route + "?returnTo=" + encodeURIComponent(scenario.returnTo),
      ),
      fields = {
        username: scenario.username,
        ...(scenario.route === "/auth/login"
          ? {
              loginEmail: sql
                .prepare(
                  "SELECT email FROM verified_account_emails WHERE user_id=(SELECT id FROM auth_users WHERE username=?)",
                )
                .get(scenario.username).email,
            }
          : {}),
        password: scenario.password,
        confirmPassword: scenario.password,
        ...(scenario.route === "/auth/register"
          ? {
              registrationPassword: REGISTRATION_PASSWORD,
              studentEmail: f.verifiedEmail,
              ordinaryProof: f.proof,
            }
          : {}),
        csrfToken: f.csrf,
        returnTo: scenario.returnTo,
      };
    assert.ok(f.page.text.includes(`action="${reopenUrl}"`));
    const opposite = scenario.route.endsWith("register")
      ? "/auth/login"
      : "/auth/register";
    assert.ok(
      f.page.text.includes(
        `href="${opposite}${reopenUrl.slice(scenario.route.length)}"`,
      ),
    );
    const browser = await call(scenario.route, {
      method: "POST",
      cookie: f.cookie,
      body: new URLSearchParams(fields).toString(),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "text/html,application/xhtml+xml",
        "CF-Connecting-IP": `198.51.100.${++ipCounter}`,
      },
    });
    assert.equal(browser.status, scenario.status, browser.text);
    assert.match(browser.headers.get("Content-Type") || "", /^text\/html/);
    assert.match(browser.text, /<html lang="zh-CN">/);
    assert.match(browser.text, /<meta name="viewport"/);
    assert.match(browser.text, /<h1>[^<]+<\/h1>/);
    const alert = browser.text.match(/<p role="alert">([^<]+)<\/p>/)?.[1];
    assert.ok(alert, "an accessible alert must explain the failure");
    assert.ok(
      !browser.text.includes(PASSWORD) &&
        !browser.text.includes(scenario.password),
    );
    assert.equal(csrfInput(browser.text), "");
    assert.match(browser.headers.get("Cache-Control") || "", /no-store/);
    assert.match(
      browser.headers.get("Content-Security-Policy") || "",
      /base-uri 'none'/,
    );
    const reopen = browser.text.match(
      /<a href="([^"]+)">重新打开[^<]+<\/a>/,
    )?.[1];
    assert.equal(reopen, reopenUrl);
    assert.equal(
      sql
        .prepare("SELECT token_hash FROM auth_form_tokens WHERE token_hash=?")
        .get(await digest(f.csrf)),
      undefined,
      "submitted nonce is consumed",
    );
    const fresh = await form(reopen);
    assert.notEqual(fresh.csrf, f.csrf);
    assert.notEqual(fresh.cookie, f.cookie);
    assert.ok(
      sql
        .prepare("SELECT token_hash FROM auth_form_tokens WHERE token_hash=?")
        .get(await digest(fresh.csrf)),
    );
    const recovered = await call(reopen, {
      method: "POST",
      cookie: fresh.cookie,
      body: new URLSearchParams({
        username: scenario.retryUsername,
        ...(scenario.route === "/auth/login"
          ? {
              loginEmail: sql
                .prepare(
                  "SELECT email FROM verified_account_emails WHERE user_id=(SELECT id FROM auth_users WHERE username=?)",
                )
                .get(scenario.retryUsername).email,
            }
          : {}),
        password: scenario.retryPassword || PASSWORD,
        confirmPassword: scenario.retryPassword || PASSWORD,
        ...(scenario.route === "/auth/register"
          ? {
              registrationPassword: REGISTRATION_PASSWORD,
              studentEmail: fresh.verifiedEmail,
              ordinaryProof: fresh.proof,
            }
          : {}),
        csrfToken: fresh.csrf,
        returnTo: fresh.page.text.match(/name="returnTo" value="([^"]*)"/)?.[1],
      }).toString(),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "text/html",
        "CF-Connecting-IP": `198.51.100.${++ipCounter}`,
      },
    });
    assert.equal(recovered.status, 303, recovered.text);
    assert.equal(recovered.headers.get("Location"), scenario.destination);
    assert.match(
      cookieValue(recovered, "__Host-workbench"),
      /^__Host-workbench=v2\.[a-f0-9]{64}$/,
    );
    const api = await submit(scenario.route, {
      username: scenario.username,
      password: scenario.password,
      extra: { returnTo: scenario.returnTo },
    });
    assert.equal(api.status, scenario.status, api.text);
    assert.match(api.headers.get("Content-Type") || "", /^application\/json/);
    assert.equal(api.body.error, alert);
    assert.equal(api.body.retryUrl, reopenUrl);
    assert.ok(!api.text.includes("<html"));
  }
  assert.deepEqual(legacyState(), before);
  assert.equal(externalCalls, 0);
});

test("authentication errors retain a validated retry destination before and after form parsing", async () => {
  const destination = "/tasks/RETRY_TASK_ID",
    retryUrl = "/auth/login?returnTo=" + encodeURIComponent(destination),
    before = legacyState();
  for (const accept of ["text/html", "application/json"]) {
    const f = await form(retryUrl),
      fields = {
        username: "synthetic_retry",
        password: PASSWORD,
        csrfToken: f.csrf,
        returnTo: destination,
      },
      body = new URLSearchParams(fields).toString(),
      headers = {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: accept,
      };
    for (const [route, options, status] of [
      [
        retryUrl,
        { headers: { ...headers, Origin: "https://evil.invalid" } },
        403,
      ],
      [
        retryUrl,
        { headers: { ...headers, "Content-Type": "text/plain" } },
        415,
      ],
      [retryUrl, { headers: { ...headers, "Content-Length": "5000" } }, 413],
      [retryUrl, { body: body + "&username=duplicate" }, 400],
      ["/auth/login", { body: body.replace(f.csrf, "0".repeat(64)) }, 403],
      [retryUrl, { method: "PUT" }, 405],
      [
        retryUrl,
        {
          method: "GET",
          body: undefined,
          env: {
            ...baseEnv,
            DB: {
              ...baseEnv.DB,
              prepare() {
                throw new Error("Synthetic database unavailable");
              },
            },
          },
        },
        503,
      ],
    ]) {
      const response = await call(route, {
        method: "POST",
        cookie: f.cookie,
        body,
        headers,
        ...options,
      });
      assert.equal(response.status, status, response.text);
      const reopen =
        response.body?.retryUrl ||
        response.text.match(/<a href="([^"]+)">重新打开[^<]+<\/a>/)?.[1];
      assert.equal(reopen, retryUrl);
      assert.equal(cookieValue(response, "__Host-workbench"), "");
      assert.ok(!response.text.includes(PASSWORD));
    }
  }
  assert.deepEqual(legacyState(), before);
  assert.equal(externalCalls, 0);
});

const KDF_GATE = Symbol.for("unnc.test.scrypt-gate");
function holdKdf() {
  let open;
  globalThis[KDF_GATE] = new Promise((resolve) => (open = resolve));
  return () => {
    delete globalThis[KDF_GATE];
    open();
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

test("concurrent ordinary logins queue for the bounded KDF budget instead of failing", async () => {
  for (const name of [
    "queue_a1",
    "queue_a2",
    "queue_a3",
    "queue_a4",
    "queue_a5",
  ])
    await register(name);
  globalThis[KDF_COUNT] = 0;
  const release = holdKdf();
  try {
    const pending = [
      "queue_a1",
      "queue_a2",
      "queue_a3",
      "queue_a4",
      "queue_a5",
    ].map((username) => submit("/auth/login", { username }));
    await settle();
    // Three current-format hashes fit the budget; the rest wait in order.
    assert.equal(globalThis[KDF_COUNT], 3);
    release();
    const responses = await Promise.all(pending);
    for (const r of responses) assert.equal(r.status, 303, r.text);
    assert.equal(globalThis[KDF_COUNT], 5);
  } finally {
    release();
  }
});

test("an overfull KDF queue answers busy before spending the form token or rate budget, and the same form then succeeds", async () => {
  await register("queue_late");
  const loginEmail = sql
    .prepare(
      "SELECT email FROM verified_account_emails WHERE user_id=(SELECT id FROM auth_users WHERE username=?)",
    )
    .get("queue_late").email;
  const release = holdKdf();
  let waiting = [];
  try {
    // 3 running + 12 queued unknown users fill the budget and the queue.
    waiting = Array.from({ length: 15 }, (_, i) =>
      submit("/auth/login", { username: "queue_fill_" + i }),
    );
    await settle();
    const f = await form("/auth/login");
    const post = () =>
      call("/auth/login", {
        method: "POST",
        cookie: f.cookie,
        body: new URLSearchParams({
          loginEmail,
          password: PASSWORD,
          csrfToken: f.csrf,
        }).toString(),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "CF-Connecting-IP": "198.51.100.250",
        },
      });
    const busy = await post();
    assert.equal(busy.status, 503, busy.text);
    assert.equal(busy.headers.get("X-Workbench-Busy"), "1");
    assert.equal(busy.headers.get("Retry-After"), "2");
    assert.equal(busy.body.busy, true);
    assert.equal(cookieValue(busy, "__Host-workbench"), "");
    assert.equal(
      sql
        .prepare("SELECT count(*) AS n FROM auth_rate_limits WHERE id=?")
        .get(await digest("login:" + loginEmail)).n,
      0,
    );
    release();
    for (const r of await Promise.all(waiting))
      assert.equal(r.status, 401, r.text);
    const retried = await post();
    assert.equal(retried.status, 303, retried.text);
    // The same bucket query now finds the budget the successful retry spent.
    assert.equal(
      sql
        .prepare("SELECT count(*) AS n FROM auth_rate_limits WHERE id=?")
        .get(await digest("login:" + loginEmail)).n,
      1,
    );
    assert.match(
      cookieValue(retried, "__Host-workbench"),
      /^__Host-workbench=v2\.[a-f0-9]{64}$/,
    );
  } finally {
    release();
    await Promise.allSettled(waiting);
  }
});

test("legacy 32 MB scrypt hashes still log in and are upgraded once to the current parameters", async () => {
  await register("legacy_kdf");
  const { scryptAsync } = await import(
    pathToFileURL(require.resolve("@noble/hashes/scrypt.js"))
  );
  const salt = "ab".repeat(16),
    derived = await scryptAsync(PASSWORD, Buffer.from(salt, "hex"), {
      N: 32768,
      r: 8,
      p: 3,
      dkLen: 32,
      maxmem: 40 * 1024 * 1024,
    }),
    legacy =
      "$scrypt$32768$8$3$" + salt + "$" + Buffer.from(derived).toString("hex");
  const stored = () =>
    sql
      .prepare("SELECT password_hash FROM auth_users WHERE username=?")
      .get("legacy_kdf").password_hash;
  sql
    .prepare("UPDATE auth_users SET password_hash=? WHERE username=?")
    .run(legacy, "legacy_kdf");
  const wrong = await submit("/auth/login", {
    username: "legacy_kdf",
    password: "Another synthetic password!",
  });
  assert.equal(wrong.status, 401, wrong.text);
  assert.equal(stored(), legacy);
  const first = await submit("/auth/login", { username: "legacy_kdf" });
  assert.equal(first.status, 303, first.text);
  const upgraded = stored();
  assert.match(upgraded, /^\$scrypt\$16384\$8\$5\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
  const second = await submit("/auth/login", { username: "legacy_kdf" });
  assert.equal(second.status, 303, second.text);
  assert.equal(stored(), upgraded);
});

test("others' wrong admin passwords cannot lock out the correct admin password, while wrong guesses stay capped", async () => {
  for (let n = 0; n < 8; n++) {
    const r = await submit("/auth/login", {
      username: "admin",
      password: "Synthetic wrong password!",
      ip: "203.0.113." + (10 + n),
    });
    assert.equal(r.status, 401, r.text);
  }
  const guess = await submit("/auth/login", {
    username: "admin",
    password: "Synthetic wrong password!",
    ip: "203.0.113.99",
  });
  assert.equal(guess.status, 429, "admin guesses keep the strict 8 overall");
  const real = await submit("/auth/login", {
    username: "admin",
    password: ADMIN_PASSWORD,
    ip: "198.51.100.77",
  });
  assert.equal(real.status, 303, real.text);
});

test("ordinary accounts: one IP gets 8 guesses, other IPs can still log in, and 50 overall failures cap guessing", async () => {
  await register("lockout_target");
  for (let n = 0; n < 8; n++) {
    const r = await submit("/auth/login", {
      username: "lockout_target",
      password: "Synthetic wrong password!",
      ip: "203.0.113.50",
    });
    assert.equal(r.status, 401, r.text);
  }
  const sameIp = await submit("/auth/login", {
    username: "lockout_target",
    ip: "203.0.113.50",
  });
  assert.equal(sameIp.status, 429, "the guessing IP is limited");
  const owner = await submit("/auth/login", {
    username: "lockout_target",
    ip: "198.51.100.60",
  });
  assert.equal(owner.status, 303, "the owner on another IP is not locked out");
  // Budgets count attempts (reserved before the KDF), so the owner's
  // successful login above is the 9th of 50.
  let attempts = 9;
  for (let n = 0; attempts < 50; n++) {
    const r = await submit("/auth/login", {
      username: "lockout_target",
      password: "Synthetic wrong password!",
      ip: "203.0.113." + (100 + Math.floor(n / 8)),
    });
    assert.equal(r.status, 401, r.text);
    attempts++;
  }
  const capped = await submit("/auth/login", {
    username: "lockout_target",
    ip: "198.51.100.61",
  });
  assert.equal(capped.status, 429, "50 failures per username cap guessing");
});
