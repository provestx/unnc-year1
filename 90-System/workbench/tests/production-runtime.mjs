import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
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

test("enabled 1.0 flags with missing bindings, R2 approval or assembly evidence preserve legacy HTTP routes", async () => {
  const base = {
    ACCOUNTS_ENABLED: "true",
    STAGE2_ACCESS_ENABLED: "true",
    DB: {
      prepare() {
        assert.fail("rejected approval touched D1");
      },
    },
    onCloudRequest: () => new Response("synthetic legacy route"),
  };
  const bucket = (get) => ({ get, put() {}, delete() {}, list() {} });
  const absent = bucket(async () => null);
  const deploymentOnly = bucket(async (key) => {
    if (!key.startsWith("release-reviews/deployments/")) return null;
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        schemaVersion: "unnc-production-bootstrap-v1",
        sourceRevision: syntheticCommit,
        assemblyApprovalId: "absent-synthetic-approval",
      }),
    );
    return { size: bytes.length, arrayBuffer: async () => bytes.buffer };
  });
  for (const env of [
    base,
    {
      ...base,
      MATERIAL_ORIGINALS: absent,
      MATERIAL_CLEAN: bucket(async () => null),
    },
    {
      ...base,
      MATERIAL_ORIGINALS: deploymentOnly,
      MATERIAL_CLEAN: bucket(async () => null),
    },
    {
      ...base,
      MATERIAL_ORIGINALS: bucket(async () => {
        throw Error("SYNTHETIC_R2_UNAVAILABLE");
      }),
      MATERIAL_CLEAN: absent,
    },
  ]) {
    const response = await worker.fetch(
      new Request("https://workbench.invalid/api/local/data"),
      env,
      {},
    );
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "synthetic legacy route");
    assert.equal(response.headers.get("X-Workbench-Commit"), syntheticCommit);
    await worker.scheduled({}, env);
  }
});

test("a validated R2 review followed by ensureRuntime schema rejection still reaches the legacy route", async () => {
  const approvalId = "synthetic-schema-rejection";
  const manifestHash = "a".repeat(64);
  const records = new Map();
  const evidence = {};
  for (const kind of [
    "schema",
    "nativeIdentity",
    "privateResources",
    "backgroundRecovery",
    "completeBackupRestore",
    "permissionAudit",
    "sourceValidation",
  ]) {
    const payload = {
      kind,
      method:
        kind === "completeBackupRestore"
          ? "d1-export-restore"
          : kind === "permissionAudit"
            ? "review"
            : "verified",
      summary: "SYNTHETIC_ONLY: Worker control-flow evidence",
    };
    const digest = createHash("sha256")
      .update(JSON.stringify(payload))
      .digest("hex");
    evidence[kind] = digest;
    records.set(`evidence/${kind}/${digest}.json`, {
      binding: { approvalId, sourceRevision: syntheticCommit, manifestHash },
      evidence: payload,
    });
  }
  records.set(`assembly/${approvalId}.json`, {
    schemaVersion: "unnc-production-assembly-approval-v1",
    approvalId,
    sourceRevision: syntheticCommit,
    deploymentRevision: "synthetic-worker-schema",
    resourceIds: {
      database: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
      originals:
        "r2:b47e61f0f5f8d4c78c85f941a07ffa50:unncstudy-private-originals",
      clean: "r2:b47e61f0f5f8d4c78c85f941a07ffa50:unncstudy-private-clean",
      background: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
    },
    backgroundKind: "durable_outbox",
    initialClosedRevision: "11111111-1111-4111-8111-111111111111",
    manifestHash,
    schemaHash: "f".repeat(64),
    modelDispatch: "disabled",
    evidence,
    expiresAt: Date.now() + 60000,
  });
  records.set(`deployments/${syntheticCommit}.json`, {
    schemaVersion: "unnc-production-bootstrap-v1",
    sourceRevision: syntheticCommit,
    assemblyApprovalId: approvalId,
  });
  let schemaReads = 0;
  const env = {
    ACCOUNTS_ENABLED: "true",
    STAGE2_ACCESS_ENABLED: "true",
    DB: {
      prepare(sql) {
        assert.match(sql, /FROM sqlite_schema/);
        schemaReads++;
        return { all: async () => ({ success: true, results: [] }) };
      },
    },
    MATERIAL_ORIGINALS: {
      async get(key) {
        const record = records.get(key.replace(/^release-reviews\//, ""));
        if (!record) return null;
        const bytes = new TextEncoder().encode(JSON.stringify(record));
        return { size: bytes.length, arrayBuffer: async () => bytes.buffer };
      },
      put() {},
      delete() {},
      list() {},
    },
    MATERIAL_CLEAN: { get() {}, put() {}, delete() {}, list() {} },
    onCloudRequest: () =>
      new Response("synthetic legacy after schema rejection"),
  };
  const response = await worker.fetch(
    new Request("https://workbench.invalid/api/local/data"),
    env,
    {},
  );
  assert.equal(response.status, 200);
  assert.equal(
    await response.text(),
    "synthetic legacy after schema rejection",
  );
  assert.equal(
    schemaReads,
    1,
    "The actual ensureRuntime reached its schema check",
  );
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
