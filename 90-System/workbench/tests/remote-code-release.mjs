// Execute the real deployment orchestration with entirely synthetic boundaries.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { verifyPublicRelease } from "../scripts/public-release-verification.mjs";
import { stagedBuildFixture } from "./fixtures/staged-build-provenance.mjs";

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
    contents: `export {publishRetainedProduction,publishReviewedRetainedProduction,publishOperatorRetainedProduction} from ${JSON.stringify(path.join(app, "scripts/remote-code-release.mjs"))}; export {registerReviewedResourceBindingDelta,proposeReviewedResourceBindingDelta} from ${JSON.stringify(path.join(app, "scripts/reviewed-resource-binding-delta.mjs"))}; export {createReviewedStagedBuildVerifier,stagedEvidenceDigest} from ${JSON.stringify(path.join(app, "scripts/staged-build-provenance.mjs"))}; export {setRuntime} from "synthetic-release-runtime";`,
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
              /^(synthetic-release-runtime|node:fs|node:child_process|\.\.\/\.\.\/cloud-backup\/lease\.mjs|\.\/retain-production-assets\.mjs|\.\/production-release-state\.mjs|\.\/production-task-preflight\.mjs)$/,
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
            "node:child_process": `${runtimeImport} export const spawnSync=(...args)=>getRuntime().spawn(...args);export const execFile=()=>getRuntime().forbidden('operator compile in old API');`,
            "../../cloud-backup/lease.mjs": `${runtimeImport} export const lease=(...args)=>getRuntime().lease(...args);`,
            "./retain-production-assets.mjs": `${runtimeImport} export const prepareRetainedAssets=()=>getRuntime().forbidden('prepareRetainedAssets');`,
            "./production-release-state.mjs": `${runtimeImport} export {projectProductionBindingDescriptors} from ${JSON.stringify(path.join(app, "scripts/production-release-state.mjs"))};export const readProductionReleaseState=(...args)=>getRuntime().readState(...args);export const assertStagedRetainedState=(...args)=>getRuntime().assertStaged(...args);export const assertSameRetainedState=(...args)=>getRuntime().assertSame(...args);export const assertRetainedRollback=()=>getRuntime().forbidden('operator rollback in old API');`,
            "./production-task-preflight.mjs": `${runtimeImport} export const readProductionTaskState=(...args)=>getRuntime().readTaskState(...args);export const assertProductionTaskStateUnchanged=(...args)=>getRuntime().assertTaskState(...args);`,
          }[args.path];
          assert.ok(contents, "unmocked release boundary");
          return { contents, resolveDir: app };
        });
      },
    },
  ],
});

const {
  publishRetainedProduction,
  publishReviewedRetainedProduction,
  setRuntime,
  createReviewedStagedBuildVerifier,
  stagedEvidenceDigest,
  publishOperatorRetainedProduction,
  registerReviewedResourceBindingDelta,
  proposeReviewedResourceBindingDelta,
} = await import(pathToFileURL(path.join(temp, "release.mjs")));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

function operatorReviewFixture(change = () => {}) {
  const bindings = [
    { name: "ASSETS", type: "assets", fingerprint: "1".repeat(64) },
    {
      name: "DB",
      type: "d1",
      database_id: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
      fingerprint: "2".repeat(64),
    },
    {
      name: "ACCOUNTS_ENABLED",
      type: "plain_text",
      text: "true",
      fingerprint: "3".repeat(64),
    },
    ...[
      "REGISTRATION_PASSWORD_HASH",
      "LOGIN_PASSWORD_HASH",
      "SESSION_SECRET",
    ].map((name) => ({ name, type: "secret_text" })),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const proposal = proposeReviewedResourceBindingDelta({
    sourceCommit: commit,
    baseline: {
      accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
      workerName: "unncstudy-workbench",
      bindings,
      settingsBindings: bindings,
    },
    preservedMetadata: Object.fromEntries(
      [
        "nonBindingSettingsSha256",
        "routesSha256",
        "cronSha256",
        "assetRetentionSha256",
        "authSecretMetadataSha256",
      ].map((name) => [name, "4".repeat(64)]),
    ),
  });
  const calls = [];
  let clock = 1000;
  const authority = registerReviewedResourceBindingDelta({
    actionApprovalRoot: {
      async read(scope) {
        const approval = {
          ...scope,
          schemaVersion: "unnc-reviewed-resource-binding-action-v1",
          expiresAt: 100000,
          additions: proposal.additions,
          inventoryReceiptSha256: {
            "unncstudy-private-originals": "5".repeat(64),
            "unncstudy-private-clean": "6".repeat(64),
          },
        };
        await change(approval, (value) => {
          clock = value;
        });
        return approval;
      },
    },
    inventoryReader: {
      read() {
        assert.fail("preflight cannot invent an inventory observation");
      },
    },
    now: () => clock,
  });
  const forbidden = () => {
    calls.push("production");
    assert.fail("unexpected production boundary");
  };
  setRuntime(new Proxy({}, { get: () => forbidden }));
  return {
    calls,
    authority,
    options: {
      expectedCommit: commit,
      expectedVersion: version,
      bindingDelta: { authority, proposal, reader: {} },
      migrate: forbidden,
      assertLease: forbidden,
      request: forbidden,
      build: forbidden,
      patchConfig: forbidden,
      verifyPublicRelease: forbidden,
    },
  };
}

test("direct operator cannot replace the independent B action with JSON, copied authority or old select arguments", async () => {
  const f = operatorReviewFixture();
  for (const authority of [
    undefined,
    {},
    structuredClone(f.authority),
    { read: async () => ({ approved: true }) },
  ])
    await assert.rejects(
      publishOperatorRetainedProduction({
        ...f.options,
        bindingDelta: { ...f.options.bindingDelta, authority },
      }),
      /operation closed/,
    );
  await assert.rejects(
    publishOperatorRetainedProduction({
      ...f.options,
      stagedVersionId: candidateId,
    }),
    /release closed/,
  );
  assert.deepEqual(f.calls, []);
  setRuntime(null);
});

test("both pre-upload B actions must be current and match the exact source before build, migration, lease or upload", async () => {
  for (const phase of ["candidate", "applied"])
    for (const change of [
      (a) => {
        if (a.phase === phase) a.expiresAt = 999;
      },
      (a) => {
        if (a.phase === phase) a.sourceCommit = oldCommit;
      },
      (a) => {
        if (a.phase === phase) a.additions = a.additions.slice(1);
      },
    ]) {
      const f = operatorReviewFixture(change);
      await assert.rejects(
        publishOperatorRetainedProduction(f.options),
        /operation closed/,
      );
      assert.deepEqual(f.calls, []);
    }
  const f = operatorReviewFixture(async (approval, setClock) => {
    if (approval.phase === "candidate") approval.expiresAt = 1500;
    else {
      await Promise.resolve();
      setClock(2000);
    }
  });
  await assert.rejects(
    publishOperatorRetainedProduction(f.options),
    /operation closed/,
  );
  assert.deepEqual(
    f.calls,
    [],
    "the candidate action cannot expire while awaiting the other phase",
  );
  setRuntime(null);
});

test("B publication composition refuses absent or JSON loaders before any production boundary", async () => {
  const events = [];
  setRuntime(
    new Proxy(
      {},
      {
        get: (_, name) => () => {
          events.push(name);
          throw Error("SYNTHETIC_FORBIDDEN_IO");
        },
      },
    ),
  );
  for (const reviewedLoader of [
    undefined,
    {},
    { expectedCommit: commit },
    { read: async () => ({ approved: true }) },
  ])
    await assert.rejects(
      publishReviewedRetainedProduction({
        reviewedLoader,
        expectedCommit: commit,
        expectedVersion: version,
        stagedVersionId: candidateId,
        reviewedBuildVerifier: {},
      }),
      /release closed/,
    );
  assert.deepEqual(events, []);
});

function fixture(
  t,
  {
    persistent = false,
    unsafe = null,
    stateFailure = null,
    rollbackFailure = null,
    preflightFailure = false,
    deployFailure = false,
    taskFailure = null,
    missingTaskProof = false,
    missingVerifier = false,
    proofFailure = null,
    expireDuringCut = false,
  } = {},
) {
  const taskProof = {
      version: 1,
      tables: Object.fromEntries(
        [
          "personal",
          "task_cache",
          "task_operations",
          "task_checks",
          "account_task_content",
          "task_sync_state",
          "task_versions",
          "site_tasks",
          "site_task_receipts",
        ].map((name) => [
          name,
          { present: true, count: 0, sha256: "a".repeat(64) },
        ]),
      ),
      view: {
        tasks: 0,
        completed: 0,
        saved: 0,
        legacyPending: 0,
        mapped: 0,
        unmapped: 0,
      },
    },
    baseline = {
      activeVersionId: oldId,
      latestVersionId: oldId,
      snapshotSha256: "ef".repeat(32),
      fileAssetsCount: 63,
      previewAssetsCount: 26,
      publicVersion: "v0.5.11",
      publicCommit: oldCommit,
      ...(missingTaskProof ? {} : { protectedTaskState: taskProof }),
    },
    staged = {
      ...baseline,
      latestVersionId: candidateId,
      accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
      workerName: "unncstudy-workbench",
      candidateBuild: {
        versionId: candidateId,
        tag: version,
        message: "Approved code-only " + version + " " + commit,
      },
    },
    released = {
      ...staged,
      activeVersionId: candidateId,
      publicVersion: version,
      publicCommit: commit,
    },
    rolledBack = { ...staged },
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
  const taskReads = [],
    taskChecks = [];
  let clock = 0,
    round = 0,
    verifications = 0;
  let proofClock = 1000,
    uploadedReads = 0;
  const buildProof = stagedBuildFixture({
    createVerifier: createReviewedStagedBuildVerifier,
    digest: stagedEvidenceDigest,
    now: () => proofClock,
    readUploadedVersion: async () => {
      uploadedReads++;
      return buildProof.response(
        (proofFailure === "stage" && uploadedReads === 1) ||
          (proofFailure === "cut" && uploadedReads === 2)
          ? { payload: Buffer.from("wrong worker bytes") }
          : {},
      );
    },
  });
  const forbidden = (name) => {
    forbiddenCalls.push(name);
    assert.fail(
      "unexpected build, upload, credential or file operation: " + name,
    );
  };
  const deployCalls = () => commands.filter(({ args }) => args[2] === "deploy");
  const candidateCalls = () =>
    deployCalls().filter(({ args }) => args[3] === candidateId + "@100%");
  const rollbackCalls = () =>
    deployCalls().filter(({ args }) => args[3] === oldId + "@100%");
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
      const rollback = args[3] === oldId + "@100%";
      assert.deepEqual(args, [
        "node_modules/wrangler/bin/wrangler.js",
        "versions",
        "deploy",
        (rollback ? oldId : candidateId) + "@100%",
        "--config",
        configPath,
        "--yes",
      ]);
      assert.deepEqual(options.env, { UNNC_LEASE_OWNER: leaseOwner });
      assert.equal(
        candidateCalls().length,
        1,
        "verification must never redeploy the candidate",
      );
      assert.equal(commands[0].command, "git");
      assert.equal(stagedChecks.length, 2);
      assert.equal(
        taskReads.length >= 2,
        true,
        "task proofs must be checked before any traffic change",
      );
      assert.deepEqual(
        leaseCalls,
        rollback
          ? ["renew", "assert", "renew", "assert", "renew", "assert"]
          : ["renew", "assert", "renew", "assert"],
      );
      if (rollback) {
        assert.equal(
          rollbackCalls().length,
          1,
          "only one previous-version rollback is allowed",
        );
        assert.equal(verifications, 1);
        assert.ok(
          logs.some((message) => message.includes('"verification-failed"')),
        );
        if (rollbackFailure === "command") return { status: 1 };
      } else {
        assert.equal(stateReads.length, 2);
        assert.deepEqual(requests, []);
        assert.deepEqual(finalChecks, []);
        if (deployFailure) return { status: 1 };
      }
      return { status: 0, stdout: "" };
    },
    async lease(action, owner) {
      assert.equal(owner, leaseOwner);
      assert.ok(["renew", "assert"].includes(action));
      leaseCalls.push(action);
      if (rollbackFailure === "lease" && leaseCalls.length === 5)
        throw new Error(privateMarker);
      return { held: true };
    },
    async readState(options) {
      stateReads.push(options);
      if (!options.expectedPublicBuild) {
        assert.deepEqual(options, { candidateVersionId: candidateId });
        return staged;
      }
      if (options.candidateVersionId) {
        assert.deepEqual(options, {
          candidateVersionId: candidateId,
          expectedPublicBuild: {
            version: baseline.publicVersion,
            commit: oldCommit,
          },
        });
        assert.equal(rollbackCalls().length, 1);
        if (rollbackFailure === "state") throw new Error(privateMarker);
        return rolledBack;
      }
      assert.deepEqual(options, { expectedPublicBuild: { version, commit } });
      assert.equal(candidateCalls().length, 1);
      assert.equal(rollbackCalls().length, 0);
      if (stateFailure === "read")
        throw new Error("synthetic post-deploy state failure");
      return released;
    },
    async readTaskState(...args) {
      assert.deepEqual(args, []);
      taskReads.push(taskProof);
      const phase = rollbackCalls().length
        ? "rollback"
        : taskReads.length === 1
          ? "stage"
          : taskReads.length === 2
            ? "cut"
            : "final";
      if (taskFailure === phase)
        throw new Error("synthetic protected task state failure");
      if (phase === "cut" && expireDuringCut) proofClock = 100000;
      return taskProof;
    },
    assertTaskState(before, after) {
      if (!before || !after)
        throw new Error("synthetic task baseline proof missing");
      assert.equal(before, taskProof);
      assert.equal(after, taskProof);
      taskChecks.push({ before, after });
    },
    assertStaged(before, actual, options) {
      assert.equal(before, baseline);
      assert.ok(actual === staged || actual === rolledBack);
      assert.deepEqual(options, { candidateVersionId: candidateId });
      stagedChecks.push(options);
      if (preflightFailure) throw new Error("synthetic unsafe staged state");
      if (actual === rolledBack && rollbackFailure === "guard")
        throw new Error(privateMarker);
    },
    assertSame(before, actual, options) {
      assert.equal(before, baseline);
      assert.equal(actual, released);
      assert.deepEqual(options, {
        candidateCommit: commit,
        candidateVersion: version,
      });
      finalChecks.push(options);
      if (stateFailure === "guard")
        throw new Error("synthetic post-deploy retention failure");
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
      assert.equal(candidateCalls().length, 1);
      assert.equal(rollbackCalls().length, 0);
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
      reviewedBuildVerifier: missingVerifier ? null : buildProof.verifier,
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
  const assertSingleDeploy = ({
    rollback = false,
    unverified = false,
    leaseFailed = false,
  } = {}) => {
    assert.equal(candidateCalls().length, 1);
    assert.equal(rollbackCalls().length, rollback ? 1 : 0);
    assert.equal(
      commands.length,
      rollback ? 3 : 2,
      "only main lookup, one candidate deploy and optionally one old-version rollback are allowed",
    );
    assert.equal(verifications, 1);
    assert.deepEqual(forbiddenCalls, []);
    assert.deepEqual(
      directories,
      Array(rollback ? 2 : 1).fill(".sites-runtime/cloud"),
    );
    assert.deepEqual(writes, Array(rollback ? 2 : 1).fill(configPath));
    assert.deepEqual(
      leaseCalls,
      leaseFailed
        ? ["renew", "assert", "renew", "assert", "renew"]
        : rollback
          ? ["renew", "assert", "renew", "assert", "renew", "assert"]
          : ["renew", "assert", "renew", "assert"],
    );
    if (rollback && !unverified) {
      assert.equal(stagedChecks.length, 3);
      assert.ok(
        logs.some((message) => message.includes('"rollback-verified"')),
      );
    }
    if (unverified) {
      assert.ok(
        logs.some((message) => message.includes('"rollback-unverified"')),
      );
      assert.ok(
        logs.every((message) => !message.includes('"rollback-verified"')),
      );
    }
    assert.ok(logs.every((message) => !message.includes(privateMarker)));
  };
  return {
    publish,
    assertSingleDeploy,
    requests,
    sleeps,
    stateReads,
    finalChecks,
    commands,
    leaseCalls,
    logs,
    taskReads,
    taskChecks,
    uploadedReads: () => uploadedReads,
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
  assert.equal(f.taskReads.length, 3);
  assert.equal(f.taskChecks.length, 4);
});

test("missing reviewed verifier rejects before lease, baseline state, files or traffic reads", async (t) => {
  const f = fixture(t, { missingVerifier: true });
  await assert.rejects(f.publish(), /release closed/);
  assert.deepEqual(f.leaseCalls, []);
  assert.deepEqual(f.stateReads, []);
  assert.deepEqual(f.taskReads, []);
  assert.deepEqual(f.commands, []);
  assert.deepEqual(f.logs, []);
  assert.equal(f.uploadedReads(), 0);
});
for (const phase of ["stage", "cut"])
  test(`actual uploaded byte mismatch at ${phase} preflight never selects traffic or rolls back`, async (t) => {
    const f = fixture(t, { proofFailure: phase });
    await assert.rejects(f.publish(), /release closed/);
    assert.equal(f.uploadedReads(), phase === "stage" ? 1 : 2);
    assert.equal(
      f.commands.some(({ args }) => args[2] === "deploy"),
      false,
    );
    assert.deepEqual(f.requests, []);
    assert.ok(f.logs.every((message) => !message.includes("rollback")));
  });
test("approval expiring during final async task read closes the synchronous pre-deploy gate", async (t) => {
  const f = fixture(t, { expireDuringCut: true });
  await assert.rejects(f.publish(), /release closed/);
  assert.equal(f.uploadedReads(), 2);
  assert.equal(f.taskReads.length, 2);
  assert.equal(
    f.commands.some(({ args }) => args[2] === "deploy"),
    false,
  );
  assert.ok(f.logs.every((message) => !message.includes("rollback")));
});

test("persistent mixed public versions exhaust the deadline without reuploading or redeploying the staged release", async (t) => {
  const f = fixture(t, { persistent: true });
  await assert.rejects(f.publish(), /线上版本与完整提交SHA未回读/);
  f.assertSingleDeploy({ rollback: true });
  assert.equal(f.requests.length, 18);
  assert.deepEqual(f.sleeps, [10000, 2000]);
  assert.equal(f.clock(), 30000);
  assert.equal(f.stateReads.length, 3);
  assert.deepEqual(f.finalChecks, []);
});

for (const [unsafe, error, requestCount] of [
  ["registration", /线上内测注册表单验证失败/, 3],
  ["history", /线上个人历史权限验证失败/, 4],
]) {
  test(`a stale registration version stops on ${unsafe} failure and rolls back only to the known baseline`, async (t) => {
    const f = fixture(t, { unsafe });
    await assert.rejects(f.publish(), error);
    f.assertSingleDeploy({ rollback: true });
    assert.equal(f.requests.length, requestCount);
    assert.deepEqual(f.sleeps, []);
    assert.equal(f.stateReads.length, 3);
    assert.deepEqual(f.finalChecks, []);
  });
}

for (const failure of ["read", "guard"])
  test(`post-cut ${failure} failure triggers one verified rollback and still fails the release`, async (t) => {
    const f = fixture(t, { stateFailure: failure });
    await assert.rejects(f.publish(), /synthetic post-deploy/);
    f.assertSingleDeploy({ rollback: true });
    assert.equal(f.stateReads.length, 4);
    assert.equal(f.finalChecks.length, failure === "guard" ? 1 : 0);
  });

for (const failure of ["lease", "command", "state", "guard"])
  test(`rollback ${failure} failure reports unverified production without masking it as success`, async (t) => {
    const f = fixture(t, { unsafe: "history", rollbackFailure: failure });
    await assert.rejects(f.publish(), (error) => {
      assert.equal(error.code, "RETAINED_ROLLBACK_UNVERIFIED");
      assert.match(error.message, /rollback could not be safely verified/);
      assert.equal(error.cause, undefined);
      assert.ok(!error.message.includes("synthetic-private"));
      return true;
    });
    f.assertSingleDeploy({
      rollback: failure !== "lease",
      unverified: true,
      leaseFailed: failure === "lease",
    });
  });

test("an unsafe staged state never deploys or rolls back", async (t) => {
  const f = fixture(t, { preflightFailure: true });
  await assert.rejects(f.publish(), /unsafe staged state/);
  assert.deepEqual(f.commands, []);
  assert.equal(f.stateReads.length, 1);
  assert.deepEqual(f.requests, []);
  assert.ok(f.logs.every((message) => !message.includes("rollback")));
});

test("an unacknowledged candidate deployment never starts rollback", async (t) => {
  const f = fixture(t, { deployFailure: true });
  await assert.rejects(f.publish(), /Code release command failed/);
  assert.equal(f.commands.length, 2);
  assert.equal(f.commands[1].args[3], candidateId + "@100%");
  assert.equal(f.stateReads.length, 2);
  assert.deepEqual(f.requests, []);
  assert.ok(f.logs.every((message) => !message.includes("rollback")));
});

test("a staged release without its original task proof stops before state reads or traffic changes", async (t) => {
  const f = fixture(t, { missingTaskProof: true });
  await assert.rejects(f.publish(), /task baseline proof missing/);
  assert.deepEqual(f.stateReads, []);
  assert.deepEqual(f.taskReads, []);
  assert.deepEqual(f.commands, []);
});

for (const phase of ["stage", "cut"])
  test(`protected task ${phase} read failure stops before traffic change without retry or rollback`, async (t) => {
    const f = fixture(t, { taskFailure: phase });
    await assert.rejects(f.publish(), /protected task state failure/);
    assert.equal(f.taskReads.length, phase === "stage" ? 1 : 2);
    assert.equal(
      f.commands.some(({ args }) => args[2] === "deploy"),
      false,
    );
    assert.deepEqual(f.requests, []);
    assert.ok(f.logs.every((message) => !message.includes("rollback")));
  });

test("post-cut protected task failure rolls back once and preserves the original failed release result", async (t) => {
  const f = fixture(t, { taskFailure: "final" });
  await assert.rejects(f.publish(), /protected task state failure/);
  f.assertSingleDeploy({ rollback: true });
  assert.equal(f.taskReads.length, 4);
});

test("unproved task integrity after rollback is reported as unverified", async (t) => {
  const f = fixture(t, { unsafe: "history", taskFailure: "rollback" });
  await assert.rejects(
    f.publish(),
    (error) => error.code === "RETAINED_ROLLBACK_UNVERIFIED",
  );
  f.assertSingleDeploy({ rollback: true, unverified: true });
  assert.equal(f.taskReads.length, 3);
});
