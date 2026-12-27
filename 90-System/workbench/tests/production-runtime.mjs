import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createHmac } from "node:crypto";
import { pathToFileURL } from "node:url";
import { verifyPublicRelease } from "../scripts/public-release-verification.mjs";
import versionPlugin, {
  readBuildCommit,
  readCurrentVersion,
} from "../build/version-plugin.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-production-runtime-"));
const syntheticCommit = "ab".repeat(20);
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/worker.ts")],
  outfile: path.join(temp, "worker.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "runtime-boundaries",
      setup(b) {
        b.onResolve(
          {
            filter:
              /^(virtual:workbench-version|virtual:workbench-range-pdf-assets|vinext\/server\/(?:app-router-entry|fetch-handler)|cloudflare:workers)$/,
          },
          (args) => ({ path: args.path, namespace: "runtime-mock" }),
        );
        b.onResolve({ filter: /^\.\/handler$/ }, (args) =>
          args.importer === path.join(app, "cloud/worker.ts")
            ? { path: args.path, namespace: "runtime-mock" }
            : null,
        );
        b.onLoad({ filter: /.*/, namespace: "runtime-mock" }, (args) => ({
          resolveDir: app,
          contents:
            args.path === "cloudflare:workers"
              ? "export class DurableObject {} export class WorkerEntrypoint {} export const env={}"
              : args.path === "virtual:workbench-version"
                ? `export default 'v0.4.1';export const appCommit=${JSON.stringify(syntheticCommit)}`
                : args.path === "virtual:workbench-range-pdf-assets"
                  ? "export const pageOcrManifest=[];export function builtRangePdfAssets(){throw Error('not installed')}"
                  : args.path.startsWith("vinext/server/")
                    ? "export default {fetch:async()=>new Response('synthetic framework')}"
                    : `export {sessionRole} from ${JSON.stringify(path.join(app, "cloud/handler.ts"))};export const cloudRequest=async(request,env)=>env.onCloudRequest?env.onCloudRequest(request):null`,
        }));
      },
    },
  ],
});
const workerModule = await import(pathToFileURL(path.join(temp, "worker.mjs")));
const worker = workerModule.default;
after(() => fs.rmSync(temp, { recursive: true, force: true }));

test("parser health entrypoint is exported by the Worker", () => {
  assert.equal(typeof workerModule.LargeParserHealth, "function");
});

// Synthetic Worker boundary checks; actual configured D1/R2 and academic flows
// are covered separately by runtime-configuration-1-1.mjs.
function maintenanceDb(payload = null) {
  return {
    prepare(sql) {
      if (
        sql === "SELECT token_hash FROM auth_revoked_legacy WHERE token_hash=?"
      )
        return {
          bind(hash) {
            assert.match(hash, /^[a-f0-9]{64}$/);
            return { first: async () => null };
          },
        };
      assert.equal(sql, "SELECT payload FROM task_sync_state WHERE id=?");
      return {
        bind(key) {
          assert.equal(key, "site:maintenance");
          return { first: async () => (payload === null ? null : { payload }) };
        },
      };
    },
  };
}
test("identity route never waits for or reads AI assembly", async () => {
  const env = {
    ACCOUNTS_ENABLED: "true",
    STAGE2_ACCESS_ENABLED: "true",
    MODEL_PROVIDER: "openai",
    DB: maintenanceDb(),
    get MATERIAL_ORIGINALS() {
      throw new Error("AI assembly must not be read");
    },
    onCloudRequest: () => new Response("identity reached"),
  };
  const result = await worker.fetch(
    new Request("https://workbench.invalid/api/local/v2/me"),
    env,
    {},
  );
  assert.equal(result.status, 200);
  assert.equal(await result.text(), "identity reached");
});
test("configured startup preserves legacy routes without reading R2 approvals or frozen schema evidence", async () => {
  let reads = 0;
  const bucket = () => ({
    async get() {
      reads++;
      assert.fail("configured startup read an R2 approval");
    },
    put() {},
    delete() {},
    list() {},
  });
  for (const resources of [
    {},
    { MATERIAL_ORIGINALS: bucket(), MATERIAL_CLEAN: bucket() },
  ]) {
    const env = {
      ACCOUNTS_ENABLED: "true",
      STAGE2_ACCESS_ENABLED: "true",
      DB: maintenanceDb(),
      ...resources,
      onCloudRequest: () => new Response("synthetic legacy route"),
    };
    const response = await worker.fetch(
      new Request("https://workbench.invalid/api/local/data"),
      env,
      {},
    );
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "synthetic legacy route");
    assert.equal(response.headers.get("X-Workbench-Commit"), syntheticCommit);
  }
  assert.equal(reads, 0);
});

test("invalid maintenance state closes ordinary mutations without invoking cloud routes or R2", async () => {
  const env = {
    ACCOUNTS_ENABLED: "true",
    STAGE2_ACCESS_ENABLED: "false",
    DB: maintenanceDb('{"enabled":"invalid"}'),
    onCloudRequest() {
      assert.fail("invalid maintenance state entered cloud route");
    },
  };
  const response = await worker.fetch(
    new Request("https://workbench.invalid/api/local/data", { method: "POST" }),
    env,
    {},
  );
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("X-Workbench-Maintenance"), "1");
  assert.equal(response.headers.get("X-Workbench-Commit"), syntheticCommit);
});

test("Worker maintenance rejects legacy signed roles even with a valid signature", async () => {
  const secret = "SYNTHETIC_RUNTIME_SIGNATURE_ONLY";
  const env = {
    ACCOUNTS_ENABLED: "true",
    SESSION_SECRET: secret,
    DB: maintenanceDb(
      JSON.stringify({
        enabled: true,
        message: "正在升级",
        estimatedRestoreAt: "稍后",
        retryAfter: 30,
      }),
    ),
    onCloudRequest() {
      assert.fail("legacy signed role bypassed closed-site maintenance");
    },
  };
  const signed = (role, key = secret) => {
    const payload = role + "." + (Math.floor(Date.now() / 1000) + 3600);
    return (
      payload + "." + createHmac("sha256", key).update(payload).digest("hex")
    );
  };
  const call = (token) =>
    worker.fetch(
      new Request("https://workbench.invalid/api/local/data", {
        method: "POST",
        headers: { Cookie: "__Host-workbench=" + token },
      }),
      env,
      {},
    );
  assert.equal(
    (await call(signed("admin", "WRONG_SYNTHETIC_KEY"))).status,
    503,
  );
  assert.equal((await call(signed("preview"))).status, 503);
  // Since 0347ed3, maintenance exemption requires native owner/admin grants.
  // A valid legacy signature authenticates an old role but grants no bypass.
  const denied = await call(signed("admin"));
  assert.equal(denied.status, 503);
  assert.equal(denied.headers.get("X-Workbench-Maintenance"), "1");
  assert.equal(denied.headers.get("Retry-After"), "30");
  assert.equal((await denied.json()).error.code, "UNAVAILABLE");
});

test("unexpected downstream failures return plain 500 without claiming site maintenance", async () => {
  const response = await worker.fetch(
    new Request("https://workbench.invalid/api/local/data"),
    {
      ACCOUNTS_ENABLED: "true",
      DB: maintenanceDb(),
      onCloudRequest() {
        throw new Error("SYNTHETIC_UNEXPECTED_BUG");
      },
    },
    {},
  );
  assert.equal(response.status, 500);
  assert.equal(response.headers.get("X-Workbench-Maintenance"), null);
  assert.equal(response.headers.get("Retry-After"), null);
  assert.equal(response.headers.get("X-Workbench-Commit"), syntheticCommit);
  assert.doesNotMatch(await response.text(), /SYNTHETIC_UNEXPECTED_BUG/);
});

test("production accounts retain the real Worker HTTP to HTTPS redirect", async () => {
  const response = await worker.fetch(
    new Request("http://workbench.invalid/auth/register?returnTo=%2Fhistory"),
    { ACCOUNTS_ENABLED: "true" },
    {},
  );
  assert.equal(response.status, 308);
  assert.equal(
    response.headers.get("Location"),
    "https://workbench.invalid/auth/register?returnTo=%2Fhistory",
  );
  assert.equal(response.headers.get("X-Workbench-Version"), "v0.4.1");
  assert.equal(response.headers.get("X-Workbench-Commit"), syntheticCommit);
});

test("public build metadata returns the exact version and full commit before authentication without touching D1 or credentials", async () => {
  const env = new Proxy(
    {
      ACCOUNTS_ENABLED: "true",
      LARGE_RANGE_UPLOADS_ENABLED: "true",
      onCloudRequest() {
        assert.fail("public metadata entered authentication");
      },
    },
    {
      get(target, key) {
        if (["DB", "SESSION_SECRET", "LOGIN_PASSWORD_HASH"].includes(key))
          assert.fail(
            "public metadata accessed account storage or credentials",
          );
        return Reflect.get(target, key);
      },
    },
  );
  const response = await worker.fetch(
    new Request(
      "https://workbench.invalid/api/public/app-version?ignored=value",
      {
        headers: { Cookie: "synthetic-caller-cookie=value" },
      },
    ),
    env,
    {},
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    version: "v0.4.1",
    commit: syntheticCommit,
  });
  assert.equal(response.headers.get("X-Workbench-Version"), "v0.4.1");
  assert.equal(response.headers.get("X-Workbench-Commit"), syntheticCommit);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Set-Cookie"), null);
  assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
});

test("public build metadata rejects mutations without authenticating or creating form tokens", async () => {
  const env = {
    ACCOUNTS_ENABLED: "true",
    get DB() {
      assert.fail("metadata mutation accessed D1");
    },
    onCloudRequest() {
      assert.fail("metadata mutation entered authentication");
    },
  };
  for (const method of ["POST", "PUT", "DELETE", "HEAD"]) {
    const response = await worker.fetch(
      new Request("https://workbench.invalid/api/public/app-version", {
        method,
      }),
      env,
      {},
    );
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("Allow"), "GET");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("Set-Cookie"), null);
  }
});

test("commit metadata supports explicit development fallback but rejects missing or mismatching production checkout metadata", async () => {
  const actual = readBuildCommit({ githubSha: null, required: true });
  assert.match(actual, /^[a-f0-9]{40}$/);
  assert.equal(readBuildCommit({ githubSha: actual }), actual);
  const wrong = actual === "0".repeat(40) ? "f".repeat(40) : "0".repeat(40);
  for (const githubSha of [wrong, "not-a-commit", actual.slice(0, 7)])
    assert.throws(
      () => readBuildCommit({ githubSha }),
      /GITHUB_SHA.*checkout HEAD/,
    );
  assert.equal(readBuildCommit({ cwd: temp, githubSha: null }), null);
  assert.throws(
    () => readBuildCommit({ cwd: temp, githubSha: null, required: true }),
    /停止生产构建/,
  );
  assert.throws(
    () => readBuildCommit({ cwd: temp, githubSha: actual }),
    /停止生产构建/,
  );
  const oldGithubSha = process.env.GITHUB_SHA;
  try {
    process.env.GITHUB_SHA = wrong;
    assert.throws(
      () => versionPlugin().configResolved({ command: "build" }),
      /GITHUB_SHA.*checkout HEAD/,
    );
    process.env.GITHUB_SHA = actual;
    const plugin = versionPlugin();
    plugin.configResolved({ command: "build" });
    const source = plugin.load.call(
      { addWatchFile() {} },
      plugin.resolveId("virtual:workbench-version"),
    );
    const metadata = await import(
      "data:text/javascript," + encodeURIComponent(source)
    );
    assert.equal(metadata.appCommit, actual);
    assert.equal(metadata.default, readCurrentVersion());
  } finally {
    if (oldGithubSha === undefined) delete process.env.GITHUB_SHA;
    else process.env.GITHUB_SHA = oldGithubSha;
  }
});

function releaseVerifier(
  metadataPatch = {},
  headerPatch = {},
  routeOverrides = {},
) {
  // Import the actual read-only module; publishing entry points never execute.
  let clock = 0;
  const calls = [],
    logs = [];
  const headers = {
    "X-Workbench-Version": "v0.5.3",
    "X-Workbench-Commit": syntheticCommit,
  };
  const reply = (route, body, options = {}) => {
    const patch = routeOverrides[route] || {};
    return new Response(patch.body ?? body, {
      ...options,
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      headers: { ...options.headers, ...patch.headers },
    });
  };
  const verify = () =>
    verifyPublicRelease({
      domain: "release-synthetic.invalid",
      expectedVersion: "v0.5.3",
      expectedCommit: syntheticCommit,
      now: () => clock,
      sleep: async (milliseconds) => {
        clock += milliseconds;
      },
      log: (message) => {
        logs.push(message);
      },
      fetchImpl: async (url, options = {}) => {
        assert.equal(url.origin, "https://release-synthetic.invalid");
        assert.equal(url.username, "");
        assert.equal(url.password, "");
        assert.equal(options.method || "GET", "GET");
        assert.equal(options.body, undefined);
        const sentHeaders = new Headers(options.headers);
        assert.equal(sentHeaders.get("Cookie"), null);
        assert.equal(sentHeaders.get("Authorization"), null);
        const route = url.pathname + url.search;
        calls.push(route);
        if (url.pathname === "/api/public/app-version")
          return new Response(
            JSON.stringify({
              version: "v0.5.3",
              commit: syntheticCommit,
              ...metadataPatch,
            }),
            {
              headers: { ...headers, ...headerPatch },
            },
          );
        if (url.pathname === "/auth/login")
          return new Response("synthetic login", { headers });
        if (url.pathname === "/auth/register")
          return reply(
            route,
            '<input name="registrationPassword" required minlength="8">',
            {
              headers: {
                ...headers,
                "Set-Cookie":
                  "__Host-workbench-csrf=synthetic; Path=/; HttpOnly; Secure; SameSite=Strict",
              },
            },
          );
        if (
          url.pathname.startsWith("/auth/reset") ||
          url.pathname === "/auth/password-reset"
        ) {
          assert.equal(options.credentials, "omit");
          if (url.search) {
            assert.equal(route, "/auth/reset?token=synthetic-invalid");
            return reply(route, JSON.stringify({ error: "重置链接格式无效" }), {
              status: 400,
              headers,
            });
          }
          if (url.pathname === "/auth/reset")
            return reply(
              route,
              '<input name="password" type="password" minlength="8" maxlength="128" required><input name="confirmPassword" type="password" minlength="8" maxlength="128" required>',
              {
                headers: {
                  ...headers,
                  "Cache-Control": "private, no-store",
                  "Referrer-Policy": "no-referrer",
                  "X-Robots-Tag": "noindex, nofollow",
                  "X-Content-Type-Options": "nosniff",
                  "Content-Security-Policy":
                    "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
                  "Set-Cookie":
                    "__Host-workbench-csrf=" +
                    "a".repeat(64) +
                    "; Path=/; HttpOnly; Secure; SameSite=Strict",
                },
              },
            );
          assert.ok(
            [
              "/auth/reset-accounts",
              "/auth/reset-links",
              "/auth/password-reset",
            ].includes(url.pathname),
          );
          return reply(route, JSON.stringify({ error: "请先登录工作台" }), {
            status: 401,
            headers,
          });
        }
        assert.equal(url.pathname, "/api/local/history/capabilities");
        return new Response("synthetic unauthorized", { status: 401, headers });
      },
    });
  return { verify, calls, logs, elapsed: () => clock };
}

test("publishing stops on every registration security assertion without logging sensitive content", async () => {
  const validForm =
    '<input name="registrationPassword" required minlength="8">';
  const sensitiveMarker = "synthetic-private-do-not-log";
  for (const patch of [
    { status: 503 },
    { body: '<input name="registrationPassword" minlength="8">' },
    { body: '<input name="registrationPassword" required>' },
    { body: validForm + "未发布的隔离预览" },
    { headers: { "Set-Cookie": sensitiveMarker } },
  ]) {
    const release = releaseVerifier(
      {},
      {},
      {
        "/auth/register": {
          ...patch,
          body: (patch.body ?? validForm) + `<div>${sensitiveMarker}</div>`,
        },
      },
    );
    await assert.rejects(release.verify(), /线上.*注册/);
    assert.deepEqual(release.calls, [
      "/api/public/app-version",
      "/auth/login",
      "/auth/register",
    ]);
    assert.equal(release.elapsed(), 0);
    assert.ok(release.logs.length > 0);
    assert.ok(!release.logs.join("\n").includes(sensitiveMarker));
  }
});

test("publishing accepts only matching version and full SHA in public metadata and response headers", async () => {
  const exact = releaseVerifier();
  await exact.verify();
  assert.deepEqual(exact.calls, [
    "/api/public/app-version",
    "/auth/login",
    "/auth/register",
    "/api/local/history/capabilities",
    "/auth/reset",
    "/auth/reset-accounts",
    "/auth/reset-links",
    "/auth/password-reset",
    "/auth/reset?token=synthetic-invalid",
  ]);
  for (const [metadata, headers] of [
    [{ commit: "cd".repeat(20) }, {}],
    [{ version: "v0.5.2" }, {}],
    [{}, { "X-Workbench-Commit": "cd".repeat(20) }],
    [{}, { "X-Workbench-Version": "v0.5.2" }],
  ]) {
    const stale = releaseVerifier(metadata, headers);
    await assert.rejects(stale.verify(), /完整提交SHA/);
    assert.equal(
      stale.calls.filter((route) => route === "/api/public/app-version").length,
      6,
    );
    assert.equal(stale.elapsed(), 30000);
  }
  const invalid = releaseVerifier({ commit: syntheticCommit.slice(0, 7) });
  await assert.rejects(invalid.verify(), /元数据|完整提交SHA/);
  assert.equal(invalid.elapsed(), 0);
  for (const [route, patch] of [
    ["/auth/reset", { status: 401 }],
    ["/auth/reset", { headers: { "Cache-Control": "public" } }],
    ["/auth/reset", { headers: { "Referrer-Policy": "origin" } }],
    [
      "/auth/reset",
      { headers: { "Content-Security-Policy": "default-src *" } },
    ],
    [
      "/auth/reset",
      {
        headers: {
          "Set-Cookie":
            "__Host-workbench-csrf=" +
            "a".repeat(64) +
            "; Path=/; HttpOnly; SameSite=Strict",
        },
      },
    ],
    ["/auth/reset", { body: '<input name="password" type="text">' }],
    ["/auth/reset-accounts", { status: 200 }],
    ["/auth/reset-links", { status: 403 }],
    [
      "/auth/reset-accounts",
      {
        body: JSON.stringify({
          error: "请先登录工作台",
          accounts: [{ id: "synthetic" }],
        }),
      },
    ],
    [
      "/auth/reset-links",
      { body: JSON.stringify({ error: "synthetic-account-disclosure" }) },
    ],
    ["/auth/reset?token=synthetic-invalid", { status: 200 }],
    [
      "/auth/reset?token=synthetic-invalid",
      { body: JSON.stringify({ error: "synthetic-invalid" }) },
    ],
  ]) {
    const unsafe = releaseVerifier({}, {}, { [route]: patch });
    await assert.rejects(unsafe.verify(), /线上.*重置/);
    assert.equal(unsafe.elapsed(), 0);
  }
  for (const route of [
    "/auth/register",
    "/auth/reset",
    "/auth/password-reset",
    "/auth/reset?token=synthetic-invalid",
  ]) {
    const stale = releaseVerifier(
      {},
      {},
      { [route]: { headers: { "X-Workbench-Commit": "cd".repeat(20) } } },
    );
    await assert.rejects(stale.verify(), /完整提交SHA/);
    assert.equal(stale.elapsed(), 30000);
  }
});

test("website cron never reads or writes external tasks even with historical connection settings", async () => {
  await worker.scheduled(
    { scheduledTime: 1000 },
    {
      ACCOUNTS_ENABLED: "true",
      NOTION_TOKEN: "synthetic unused token",
      NOTION_TASK_SYNC_ENABLED: "true",
      DB: {
        prepare() {
          assert.fail("website cron read task storage");
        },
      },
      onNightly() {
        assert.fail("website cron called external task work");
      },
    },
    {
      waitUntil() {
        assert.fail("website cron started task work");
      },
    },
  );
});

test("isolated local mode still skips all scheduled database and Notion work", async () => {
  const env = {
    ACCOUNTS_ENABLED: "true",
    ACCOUNT_PREVIEW: "isolated-local",
    NOTION_TOKEN: "synthetic unused token",
    NOTION_TASK_SYNC_ENABLED: "true",
    DB: {
      prepare() {
        assert.fail("isolated job read a production snapshot");
      },
    },
    onNightly() {
      assert.fail("isolated job called Notion task work");
    },
  };
  await worker.scheduled({ scheduledTime: 1000 }, env, {
    waitUntil() {
      assert.fail("isolated job started work");
    },
  });
});

test("hashed build assets stay private and are reusable only after HTTP 200", async () => {
  const env = {
    DB: maintenanceDb(),
    onCloudRequest: () => null,
    ASSETS: {
      async fetch(request) {
        const url = new URL(request.url);
        return new Response("synthetic static", {
          status: url.pathname.includes("missing")
            ? 404
            : url.pathname.includes("broken")
              ? 500
              : 200,
          headers: {
            "Content-Type": url.pathname.endsWith(".css")
              ? "text/css"
              : "application/javascript",
            Vary: "Accept-Encoding, Cookie",
            ...(url.pathname.includes("cookie")
              ? { "Set-Cookie": "session=synthetic" }
              : {}),
            ...(url.pathname.includes("private")
              ? { "Cache-Control": "private, no-store" }
              : {}),
          },
        });
      },
    },
  };
  for (const pathname of [
    "/_next/static/chunks/page-C6iKWvVi.js",
    "/_next/static/css/page.Ce-m7d5q.css",
    "/_next/static/media/KaTeX_Main-Regular.B22Nviop.woff2",
    "/_next/static/chunks/private-C6iKWvVi.js",
  ]) {
    const response = await worker.fetch(
      new Request("https://workbench.invalid" + pathname),
      env,
      {},
    );
    assert.equal(response.status, 200);
    assert.equal(
      response.headers.get("Cache-Control"),
      "private, max-age=31536000, immutable",
    );
    assert.equal(response.headers.get("Vary"), "Cookie");
  }
  for (const pathname of [
    "/_next/static/chunks/page.js",
    "/_next/static/chunks/page-overview.js",
    "/_next/static/chunks/missing-C6iKWvVi.js",
    "/_next/static/chunks/broken-C6iKWvVi.js",
    "/_next/static/chunks/cookie-C6iKWvVi.js",
    "/_next/static/chunks/page-C6iKWvVi.js?variant=1",
    "/auth/login",
  ]) {
    const response = await worker.fetch(
      new Request("https://workbench.invalid" + pathname),
      env,
      {},
    );
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  }
  const denied = await worker.fetch(
    new Request(
      "https://workbench.invalid/_next/static/chunks/page-C6iKWvVi.js",
    ),
    {
      ...env,
      onCloudRequest: () =>
        new Response("denied", {
          status: 401,
          headers: { "Cache-Control": "private, no-store" },
        }),
    },
    {},
  );
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get("Cache-Control"), "private, no-store");
});

test("candidate gateway rejects wrong worker or source before touching database", async () => {
  const versionId = "11111111-1111-4111-8111-111111111111";
  let databaseReads = 0;
  for (const [actual, commit, suffix] of [
    [
      "22222222-2222-4222-8222-222222222222",
      syntheticCommit,
      "/api/local/v2/intake/large-part",
    ],
    [versionId, "cd".repeat(20), "/api/local/v2/intake/large-part"],
    [undefined, syntheticCommit, "/api/local/v2/intake/large-part"],
    [versionId, syntheticCommit, "/api/local/v2/admin/maintenance"],
    [versionId, syntheticCommit, "/api/local/v2/intake/confirm"],
    [versionId, syntheticCommit, "/api/local/v2/materials/archived-ocr"],
  ]) {
    const env = {
      WORKER_VERSION_METADATA: { id: actual },
      get DB() {
        databaseReads++;
        throw Error("unexpected database access");
      },
    };
    const request = new Request(
      `https://workbench.invalid/__range_candidate/v1/${versionId}/${commit}${suffix}`,
      { method: "POST", body: "synthetic" },
    );
    const response = await worker.fetch(request, env, {});
    assert.equal(response.status, 404);
  }
  assert.equal(databaseReads, 0);
});

test("candidate gateway passes the exact version request unchanged to the normal handler", async () => {
  const versionId = "11111111-1111-4111-8111-111111111111";
  let invoked = 0;
  const env = {
    WORKER_VERSION_METADATA: { id: versionId },
    DB: maintenanceDb(),
    async onCloudRequest(request) {
      invoked++;
      assert.equal(
        new URL(request.url).pathname,
        "/api/local/v2/intake/large-part",
      );
      assert.equal(new URL(request.url).search, "?synthetic=1");
      assert.equal(request.headers.get("Cookie"), "synthetic=1");
      assert.equal(request.headers.get("X-Workbench-CSRF"), "synthetic-csrf");
      assert.equal(await request.text(), "synthetic-body");
      return new Response("synthetic-ok");
    },
  };
  const request = new Request(
    `https://workbench.invalid/__range_candidate/v1/${versionId}/${syntheticCommit}/api/local/v2/intake/large-part?synthetic=1`,
    {
      method: "POST",
      headers: { Cookie: "synthetic=1", "X-Workbench-CSRF": "synthetic-csrf" },
      body: "synthetic-body",
    },
  );
  const response = await worker.fetch(request, env, {});
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "synthetic-ok");
  assert.equal(response.headers.get("X-Workbench-Worker-Version"), versionId);
  assert.equal(invoked, 1);
});
