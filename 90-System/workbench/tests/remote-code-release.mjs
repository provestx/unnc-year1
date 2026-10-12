// Execute the real deployment orchestration with entirely synthetic boundaries.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { verifyPublicRelease } from "../scripts/public-release-verification.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-release-orchestration-")),
  require = createRequire(path.join(app, "package.json")),
  { build: bundle } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  version = "v0.5.12",
  commit = "ab".repeat(20),
  oldCommit = "cd".repeat(20),
  candidateId = "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb",
  oldId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  leaseOwner = "synthetic-release-orchestration",
  configPath = ".sites-runtime/cloud/retained-version-config.json";

await bundle({
  stdin: {
    contents: `export {publishRetainedProduction} from ${JSON.stringify(path.join(app, "scripts/remote-code-release.mjs"))}; export {setRuntime} from "synthetic-release-runtime";`,
    resolveDir: app,
    sourcefile: "synthetic-release-entry.mjs",
  },
  outfile: path.join(temp, "release.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  // The actual orchestration never receives this test process's credentials.
  define: {
    "process.env": JSON.stringify({ UNNC_LEASE_OWNER: leaseOwner }),
    "process.execPath": JSON.stringify("synthetic-node"),
  },
  plugins: [
    {
      name: "synthetic-release-boundaries",
      setup(b) {
        b.onResolve(
          {
            filter:
              /^(synthetic-release-runtime|node:fs|node:child_process|\.\.\/\.\.\/cloud-backup\/lease\.mjs|\.\/retain-production-assets\.mjs|\.\/production-release-state\.mjs)$/,
          },
          (args) => ({ path: args.path, namespace: "release-boundary" }),
        );
        b.onLoad({ filter: /.*/, namespace: "release-boundary" }, (args) => {
          const runtimeImport =
            'import {getRuntime} from "synthetic-release-runtime";';
          const contents = {
            "synthetic-release-runtime":
              "let runtime;export function setRuntime(value){runtime=value;}export function getRuntime(){if(!runtime)throw new Error('Missing synthetic runtime');return runtime;}",
            "node:fs": `${runtimeImport} export default {mkdirSync:(...args)=>getRuntime().mkdir(...args),writeFileSync:(...args)=>getRuntime().write(...args),readFileSync:()=>getRuntime().forbidden('readFileSync'),appendFileSync:()=>getRuntime().forbidden('appendFileSync')};`,
            "node:child_process": `${runtimeImport} export const spawnSync=(...args)=>getRuntime().spawn(...args);`,
            "../../cloud-backup/lease.mjs": `${runtimeImport} export const lease=(...args)=>getRuntime().lease(...args);`,
            "./retain-production-assets.mjs": `${runtimeImport} export const prepareRetainedAssets=()=>getRuntime().forbidden('prepareRetainedAssets');`,
            "./production-release-state.mjs": `${runtimeImport} export const readProductionReleaseState=(...args)=>getRuntime().readState(...args);export const assertStagedRetainedState=(...args)=>getRuntime().assertStaged(...args);export const assertSameRetainedState=(...args)=>getRuntime().assertSame(...args);`,
          }[args.path];
          assert.ok(contents, "unmocked release boundary");
          return { contents };
        });
      },
    },
  ],
});

const { publishRetainedProduction, setRuntime } = await import(
  pathToFileURL(path.join(temp, "release.mjs"))
);
after(() => fs.rmSync(temp, { recursive: true, force: true }));

function fixture(t, { persistent = false, unsafe = null } = {}) {
  const baseline = {
      activeVersionId: oldId,
      latestVersionId: oldId,
      snapshotSha256: "ef".repeat(32),
      fileAssetsCount: 63,
      previewAssetsCount: 26,
    },
    staged = { ...baseline, latestVersionId: candidateId },
    released = { ...staged, activeVersionId: candidateId },
    commands = [],
    stateReads = [],
    stagedChecks = [],
    finalChecks = [],
    leaseCalls = [],
    directories = [],
    writes = [],
    requests = [],
    sleeps = [],
    logs = [],
    forbiddenCalls = [];
  let clock = 0,
    round = 0,
    verifications = 0;
  const forbidden = (name) => {
    forbiddenCalls.push(name);
    assert.fail(
      "unexpected build, upload, credential or file operation: " + name,
    );
  };
  const deployCalls = () => commands.filter(({ args }) => args[2] === "deploy");
  setRuntime({
    forbidden,
    mkdir(directory, options) {
      assert.equal(directory, ".sites-runtime/cloud");
      assert.deepEqual(options, { recursive: true });
      directories.push(directory);
    },
    write(file, body) {
      assert.equal(file, configPath);
      const config = JSON.parse(body);
      assert.deepEqual(Object.keys(config).sort(), [
        "account_id",
        "compatibility_date",
        "name",
        "preview_urls",
        "workers_dev",
      ]);
      assert.equal(config.name, "unncstudy-workbench");
      assert.equal(config.workers_dev, false);
      assert.equal(config.preview_urls, false);
      writes.push(file);
    },
    spawn(command, args, options) {
      commands.push({ command, args });
      if (command === "git") {
        assert.deepEqual(args, ["ls-remote", "origin", "refs/heads/main"]);
        assert.equal(options.encoding, "utf8");
        return { status: 0, stdout: `${commit}\trefs/heads/main\n` };
      }
      assert.equal(command, "synthetic-node");
      assert.deepEqual(args, [
        "node_modules/wrangler/bin/wrangler.js",
        "versions",
        "deploy",
        candidateId + "@100%",
        "--config",
        configPath,
        "--yes",
      ]);
      assert.deepEqual(options.env, { UNNC_LEASE_OWNER: leaseOwner });
      assert.equal(deployCalls().length, 1, "verification must never redeploy");
      assert.equal(commands[0].command, "git");
      assert.equal(stateReads.length, 2);
      assert.equal(stagedChecks.length, 2);
      assert.deepEqual(leaseCalls, ["renew", "assert", "renew", "assert"]);
      assert.deepEqual(requests, []);
      assert.deepEqual(finalChecks, []);
      return { status: 0, stdout: "" };
    },
    async lease(action, owner) {
      assert.equal(owner, leaseOwner);
      assert.ok(["renew", "assert"].includes(action));
      leaseCalls.push(action);
      return { held: true };
    },
    async readState(options) {
      stateReads.push(options);
      if (options) {
        assert.deepEqual(options, { candidateVersionId: candidateId });
        return staged;
      }
      assert.equal(deployCalls().length, 1);
      return released;
    },
    assertStaged(before, actual, options) {
      assert.equal(before, baseline);
      assert.equal(actual, staged);
      assert.deepEqual(options, { candidateVersionId: candidateId });
      stagedChecks.push(options);
    },
    assertSame(before, actual, options) {
      assert.equal(before, baseline);
      assert.equal(actual, released);
      assert.deepEqual(options, {
        candidateCommit: commit,
        candidateVersion: version,
      });
      finalChecks.push(options);
    },
  });
  t.after(() => setRuntime(null));
  t.mock.method(console, "log", (message) => logs.push(message));
  t.mock.method(globalThis, "fetch", () => forbidden("global network request"));

  const headers = {
      "X-Workbench-Version": version,
      "X-Workbench-Commit": commit,
    },
    privateMarker = "synthetic-private-content-never-log",
    fetchImpl = async (url, options) => {
      assert.equal(url.origin, "https://release-orchestration.invalid");
      assert.equal(url.username, "");
      assert.equal(url.password, "");
      assert.equal(options.method, "GET");
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "manual");
      assert.equal(options.cache, "no-store");
      assert.equal(options.body, undefined);
      const sentHeaders = new Headers(options.headers);
      assert.equal(sentHeaders.get("Cookie"), null);
      assert.equal(sentHeaders.get("Authorization"), null);
      assert.equal(deployCalls().length, 1);
      clock += 1000;
      const route = url.pathname + url.search;
      requests.push(route);
      if (route === "/api/public/app-version") {
        round++;
        return new Response(JSON.stringify({ version, commit }), { headers });
      }
      if (route === "/auth/login")
        return new Response("synthetic login", { headers });
      if (route === "/auth/register")
        return new Response(
          `<input name="registrationPassword" ${unsafe === "registration" ? "" : "required"} minlength="8"><div>${privateMarker}</div>`,
          {
            headers: {
              ...headers,
              ...(persistent || round === 1
                ? {
                    "X-Workbench-Version": "v0.5.11",
                    "X-Workbench-Commit": oldCommit,
                  }
                : {}),
              "Set-Cookie":
                "__Host-workbench-csrf=synthetic; Path=/; HttpOnly; Secure; SameSite=Strict",
            },
          },
        );
      if (route === "/api/local/history/capabilities")
        return new Response("synthetic unauthorized", {
          status: unsafe === "history" ? 200 : 401,
          headers,
        });
      if (route === "/auth/reset")
        return new Response(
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
      if (
        [
          "/auth/reset-accounts",
          "/auth/reset-links",
          "/auth/password-reset",
        ].includes(route)
      )
        return new Response(JSON.stringify({ error: "请先登录工作台" }), {
          status: 401,
          headers,
        });
      assert.equal(route, "/auth/reset?token=synthetic-invalid");
      return new Response(JSON.stringify({ error: "重置链接格式无效" }), {
        status: 400,
        headers,
      });
    };
  const publish = () =>
    publishRetainedProduction({
      build: () => forbidden("build"),
      patchConfig: () => forbidden("patchConfig"),
      expectedVersion: version,
      expectedCommit: commit,
      stagedBaseline: baseline,
      stagedVersionId: candidateId,
      verifyPublicRelease: () => {
        verifications++;
        return verifyPublicRelease({
          domain: "release-orchestration.invalid",
          expectedVersion: version,
          expectedCommit: commit,
          fetchImpl,
          sleep: async (ms) => {
            sleeps.push(ms);
            clock += ms;
          },
          now: () => clock,
          log: (message) => logs.push(message),
          timeoutMs: 30000,
          retryIntervalMs: 10000,
        });
      },
    });
  const assertSingleDeploy = () => {
    assert.equal(deployCalls().length, 1);
    assert.equal(
      commands.length,
      2,
      "only main lookup and one deploy are allowed",
    );
    assert.equal(verifications, 1);
    assert.deepEqual(forbiddenCalls, []);
    assert.deepEqual(directories, [".sites-runtime/cloud"]);
    assert.deepEqual(writes, [configPath]);
    assert.deepEqual(leaseCalls, ["renew", "assert", "renew", "assert"]);
    assert.equal(stagedChecks.length, 2);
    assert.ok(logs.every((message) => !message.includes(privateMarker)));
  };
  return {
    publish,
    assertSingleDeploy,
    requests,
    sleeps,
    stateReads,
    finalChecks,
    clock: () => clock,
  };
}

test("a staged release deploys exactly once while real public verification retries mixed endpoint versions", async (t) => {
  const f = fixture(t);
  await f.publish();
  f.assertSingleDeploy();
  assert.equal(f.requests.length, 18);
  assert.deepEqual(f.requests.slice(0, 9), f.requests.slice(9));
  assert.deepEqual(f.sleeps, [10000]);
  assert.equal(f.clock(), 28000);
  assert.equal(f.stateReads.length, 3);
  assert.equal(f.finalChecks.length, 1);
});

test("persistent mixed public versions exhaust the deadline without reuploading or redeploying the staged release", async (t) => {
  const f = fixture(t, { persistent: true });
  await assert.rejects(f.publish(), /线上版本与完整提交SHA未回读/);
  f.assertSingleDeploy();
  assert.equal(f.requests.length, 18);
  assert.deepEqual(f.sleeps, [10000, 2000]);
  assert.equal(f.clock(), 30000);
  assert.equal(f.stateReads.length, 2);
  assert.deepEqual(f.finalChecks, []);
});

for (const [unsafe, error, requestCount] of [
  ["registration", /线上内测注册表单验证失败/, 3],
  ["history", /线上个人历史权限验证失败/, 4],
]) {
  test(`a stale registration version cannot delay ${unsafe} security failure or cause a second deployment`, async (t) => {
    const f = fixture(t, { unsafe });
    await assert.rejects(f.publish(), error);
    f.assertSingleDeploy();
    assert.equal(f.requests.length, requestCount);
    assert.deepEqual(f.sleeps, []);
    assert.equal(f.stateReads.length, 2);
    assert.deepEqual(f.finalChecks, []);
  });
}
