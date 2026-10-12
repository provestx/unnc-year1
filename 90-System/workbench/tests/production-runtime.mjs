import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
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
              /^(virtual:workbench-version|vinext\/server\/(?:app-router-entry|fetch-handler)|cloudflare:workers)$/,
          },
          (args) => ({ path: args.path, namespace: "runtime-mock" }),
        );
        b.onResolve({ filter: /^\.\/(handler|tasks)$/ }, (args) =>
          args.importer === path.join(app, "cloud/worker.ts")
            ? { path: args.path, namespace: "runtime-mock" }
            : null,
        );
        b.onLoad({ filter: /.*/, namespace: "runtime-mock" }, (args) => ({
          contents:
            args.path === "cloudflare:workers"
              ? "export class DurableObject {}"
              : args.path === "virtual:workbench-version"
                ? `export default 'v0.4.1';export const appCommit=${JSON.stringify(syntheticCommit)}`
                : args.path.startsWith("vinext/server/")
                  ? "export default {fetch:async()=>new Response('synthetic framework')}"
                  : args.path === "./handler"
                    ? "export const cloudRequest=async(request,env)=>env.onCloudRequest?env.onCloudRequest(request):null"
                    : "export const taskConnected=env=>Boolean(env.NOTION_TOKEN&&env.NOTION_TASK_SYNC_ENABLED==='true');export const nightlyTasks=async(env,data,time)=>env.onNightly(data,time);",
        }));
      },
    },
  ],
});
const worker = (await import(pathToFileURL(path.join(temp, "worker.mjs"))))
  .default;
after(() => fs.rmSync(temp, { recursive: true, force: true }));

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
  // Execute the actual verifier function without importing the publishing
  // script's deployment entry point. Every dependency is synthetic/local.
  const source = fs.readFileSync(
    path.join(app, "scripts/publish-cloud.mjs"),
    "utf8",
  );
  const start = source.indexOf("async function verifyPublicRelease() {");
  const end = source.indexOf("\n\nif (retainProductionAssets)", start);
  assert.ok(start >= 0 && end > start);
  const factory = new Function(
    "fs",
    "readCurrentVersion",
    "readBuildCommit",
    "fetch",
    "setTimeout",
    "console",
    source.slice(start, end) + ";return verifyPublicRelease;",
  );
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
  const verify = factory(
    {
      readFileSync: () =>
        JSON.stringify({ domain: "release-synthetic.invalid" }),
    },
    () => "v0.5.3",
    (options) => {
      assert.equal(options.required, true);
      return syntheticCommit;
    },
    async (url, options = {}) => {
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
      return new Response("synthetic unauthorized", { status: 401 });
    },
    (callback) => callback(),
    {
      log(message) {
        logs.push(message);
      },
    },
  );
  return { verify, calls, logs };
}

test("publishing preserves every registration assertion and logs only status and boolean checks", async () => {
  const validForm =
    '<input name="registrationPassword" required minlength="8">';
  const sensitiveMarker = "synthetic-private-do-not-log";
  const checks = [
    ["status200", { status: 503 }],
    ["exactBuild", { headers: { "X-Workbench-Commit": "cd".repeat(20) } }],
    [
      "registrationPasswordRequired",
      { body: '<input name="registrationPassword" minlength="8">' },
    ],
    [
      "passwordMinLength8",
      { body: '<input name="registrationPassword" required>' },
    ],
    ["productionForm", { body: validForm + "未发布的隔离预览" }],
  ];
  for (const [failedCheck, patch] of checks) {
    const release = releaseVerifier(
      {},
      {},
      {
        "/auth/register": {
          ...patch,
          body: (patch.body ?? validForm) + `<div>${sensitiveMarker}</div>`,
          headers: { ...patch.headers, "Set-Cookie": sensitiveMarker },
        },
      },
    );
    await assert.rejects(release.verify(), /线上内测注册表单验证失败/);
    assert.deepEqual(release.calls, [
      "/api/public/app-version",
      "/auth/login",
      "/auth/register",
    ]);
    assert.equal(release.logs.length, 1);
    assert.ok(release.logs[0].startsWith("线上注册表单只读诊断："));
    const diagnostic = JSON.parse(
      release.logs[0].slice("线上注册表单只读诊断：".length),
    );
    assert.deepEqual(Object.keys(diagnostic), ["status", "checks"]);
    assert.equal(diagnostic.status, patch.status ?? 200);
    assert.deepEqual(
      diagnostic.checks,
      Object.fromEntries(checks.map(([name]) => [name, name !== failedCheck])),
    );
    assert.ok(
      Object.values(diagnostic.checks).every(
        (value) => typeof value === "boolean",
      ),
    );
    assert.ok(!release.logs[0].includes(sensitiveMarker));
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
    [{ commit: syntheticCommit.slice(0, 7) }, {}],
    [{ version: "v0.5.2" }, {}],
    [{}, { "X-Workbench-Commit": "cd".repeat(20) }],
    [{}, { "X-Workbench-Version": "v0.5.2" }],
  ]) {
    const stale = releaseVerifier(metadata, headers);
    await assert.rejects(stale.verify(), /完整提交SHA/);
    assert.equal(stale.calls.length, 6);
    assert.ok(
      stale.calls.every((route) => route === "/api/public/app-version"),
    );
  }
  for (const [route, patch] of [
    ["/auth/reset", { status: 401 }],
    ["/auth/reset", { headers: { "X-Workbench-Commit": "cd".repeat(20) } }],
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
      "/auth/password-reset",
      { headers: { "X-Workbench-Commit": "cd".repeat(20) } },
    ],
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
    [
      "/auth/reset?token=synthetic-invalid",
      { headers: { "X-Workbench-Commit": "cd".repeat(20) } },
    ],
  ]) {
    const unsafe = releaseVerifier({}, {}, { [route]: patch });
    await assert.rejects(unsafe.verify(), /线上.*重置/);
  }
});

test("production accounts preserve the existing scheduled admin task job", async () => {
  const calls = [],
    pending = [],
    data = { tasks: [], marker: "synthetic existing admin snapshot" };
  const env = {
    ACCOUNTS_ENABLED: "true",
    NOTION_TOKEN: "synthetic unused token",
    NOTION_TASK_SYNC_ENABLED: "true",
    DB: {
      prepare(sql) {
        assert.equal(
          sql,
          "SELECT payload FROM workbench_snapshot WHERE id='personal'",
        );
        return { first: async () => ({ payload: JSON.stringify(data) }) };
      },
    },
    onNightly(value, time) {
      calls.push({ value, time });
    },
  };
  await worker.scheduled({ scheduledTime: 1000 }, env, {
    waitUntil(promise) {
      pending.push(promise);
    },
  });
  await Promise.all(pending);
  assert.deepEqual(calls, [{ value: data, time: 1000 }]);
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
