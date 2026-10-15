// Real opaque delta/metadata factories and retained-state guards, synthetic IO.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { stagedBuildFixture } from "./fixtures/staged-build-provenance.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-delta-release-")),
  require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  stateModule = path.join(app, "scripts/production-release-state.mjs");
await build({
  stdin: {
    contents: `export {publishRetainedProduction} from ${JSON.stringify(path.join(app, "scripts/remote-code-release.mjs"))};export * from ${JSON.stringify(path.join(app, "scripts/production-resource-metadata-reader.mjs"))};export * from ${JSON.stringify(path.join(app, "scripts/reviewed-resource-binding-delta.mjs"))};export {projectProductionBindingDescriptors} from ${JSON.stringify(stateModule)};export {createReviewedStagedBuildVerifier,stagedEvidenceDigest} from ${JSON.stringify(path.join(app, "scripts/staged-build-provenance.mjs"))};export {setRuntime} from 'synthetic-delta-runtime';`,
    resolveDir: app,
  },
  outfile: path.join(temp, "release.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  define: {
    "process.env": JSON.stringify({
      UNNC_LEASE_OWNER: "synthetic-delta-release",
    }),
    "process.execPath": JSON.stringify("synthetic-node"),
  },
  plugins: [
    {
      name: "synthetic-delta-io",
      setup(builder) {
        builder.onResolve(
          { filter: /^\.\/production-release-state\.mjs$/ },
          (args) =>
            args.importer.endsWith("remote-code-release.mjs")
              ? { path: "state", namespace: "delta-io" }
              : null,
        );
        builder.onResolve(
          {
            filter:
              /^(synthetic-delta-runtime|node:fs|node:child_process|\.\.\/\.\.\/cloud-backup\/lease\.mjs|\.\/retain-production-assets\.mjs|\.\/production-task-preflight\.mjs)$/,
          },
          (args) => ({ path: args.path, namespace: "delta-io" }),
        );
        builder.onLoad({ filter: /.*/, namespace: "delta-io" }, (args) => {
          const runtime = "import {getRuntime} from 'synthetic-delta-runtime';";
          const contents = {
            "synthetic-delta-runtime":
              "let current;export const setRuntime=x=>{current=x};export const getRuntime=()=>current;",
            "node:fs": `${runtime} export default {mkdirSync(){},writeFileSync(){},readFileSync(){throw Error('UNEXPECTED_FILE_READ')},appendFileSync(){throw Error('UNEXPECTED_FILE_WRITE')}};`,
            "node:child_process": `${runtime} export const spawnSync=(...args)=>getRuntime().spawn(...args);`,
            "../../cloud-backup/lease.mjs": `${runtime} export const lease=async()=>({held:true});`,
            "./retain-production-assets.mjs":
              "export const prepareRetainedAssets=()=>{throw Error('UNEXPECTED_ASSET_READ')};",
            "./production-task-preflight.mjs": `${runtime} export const readProductionTaskState=()=>getRuntime().readTask();export const assertProductionTaskStateUnchanged=(a,b)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw Error('TASK_CHANGED')};`,
            state: `${runtime} export {assertStagedRetainedState,assertSameRetainedState} from ${JSON.stringify(stateModule)};export const readProductionReleaseState=(...args)=>getRuntime().readState(...args);`,
          }[args.path];
          assert.ok(contents, args.path);
          return { contents, resolveDir: app };
        });
      },
    },
  ],
});
const api = await import(pathToFileURL(path.join(temp, "release.mjs")));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const accountId = "b47e61f0f5f8d4c78c85f941a07ffa50",
  workerName = "unncstudy-workbench";
const oldId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  candidateId = "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb";
const commit = "ab".repeat(20),
  oldCommit = "cd".repeat(20),
  version = "v0.5.12";
const root = `https://api.cloudflare.com/client/v4/accounts/${accountId}`,
  script = `/workers/scripts/${workerName}`,
  environment = `/workers/services/${workerName}/environments/production`;
const rawBindings = [
  { name: "DB", type: "d1", id: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6" },
  { name: "ASSETS", type: "assets", id: "synthetic-assets" },
  { name: "ACCOUNTS_ENABLED", type: "plain_text", text: "true" },
  ...[
    "REGISTRATION_PASSWORD_HASH",
    "LOGIN_PASSWORD_HASH",
    "SESSION_SECRET",
  ].map((name) => ({ name, type: "secret_text" })),
];
const additions = [...api.materialR2Additions, ...api.stage2VariableAdditions];

async function fixture(t, options = {}) {
  let phase = "baseline",
    stateReads = 0,
    taskReads = 0,
    deltaClock = 1000,
    actionExpired = false,
    actionChecks = 0,
    finalSignalChanged = false,
    refreshChecks = 0;
  const commands = [],
    approvals = [],
    observations = [],
    logs = [];
  const baseline = {
    accountId,
    workerName,
    databaseId: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
    activeVersionId: oldId,
    latestVersionId: oldId,
    bindings: api.projectProductionBindingDescriptors(rawBindings),
    settingsBindings: api.projectProductionBindingDescriptors(rawBindings),
    snapshotSha256: "e".repeat(64),
    fileAssetsCount: 63,
    previewAssetsCount: 26,
    publicVersion: "v0.5.11",
    publicCommit: oldCommit,
    protectedTaskState: { synthetic: "unchanged" },
  };
  const request = async (url, init) => {
    assert.equal(init.method, "GET");
    assert.ok(url.startsWith(root));
    const path = url.slice(root.length);
    observations.push({ phase, path });
    const applied = phase === "applied";
    const activeId = applied ? candidateId : oldId;
    const currentBindings = applied
      ? [...rawBindings, ...additions]
      : rawBindings;
    const drift = options.drift === phase;
    let value;
    if (path === script + "/versions/" + oldId)
      value = { id: oldId, resources: { bindings: rawBindings } };
    else if (path === script + "/versions/" + candidateId)
      value = {
        id: candidateId,
        resources: { bindings: [...rawBindings, ...additions] },
      };
    else if (path === script + "/settings")
      value = {
        bindings: currentBindings,
        compatibility_date: "2026-05-15",
        assets: { html_handling: "none" },
      };
    else if (path === script + "/schedules")
      value = { schedules: drift ? [{ cron: "* * * * *" }] : [] };
    else if (
      path === environment + "/routes?show_zonename=true" ||
      path === `/workers/domains?service=${workerName}&environment=production`
    )
      value = [];
    else if (path === environment + "/subdomain")
      value = { enabled: false, previews_enabled: false };
    else if (path === script + "/deployments")
      value = {
        deployments: [
          { versions: [{ version_id: activeId, percentage: 100 }] },
        ],
      };
    else if (path === script + "/versions")
      value = { items: [{ id: phase === "baseline" ? oldId : candidateId }] };
    else if (
      /^\/r2\/buckets\/unncstudy-private-(?:originals|clean)$/.test(path)
    )
      value = { name: path.split("/").at(-1), storage_class: "Standard" };
    else if (
      /^\/r2\/buckets\/unncstudy-private-(?:originals|clean)\/domains\/managed$/.test(
        path,
      )
    )
      value = { enabled: false, domain: "synthetic.r2.dev" };
    else if (
      /^\/r2\/buckets\/unncstudy-private-(?:originals|clean)\/domains\/custom$/.test(
        path,
      )
    )
      value = { domains: [] };
    else assert.fail("Unexpected metadata endpoint");
    return Response.json({ success: true, result: value });
  };
  const reader = api.createProductionResourceMetadataReader({ request });
  const preservedMetadata = (
    await api.readProductionResourceBindingObservation(reader, baseline)
  ).preservedMetadata;
  const proposal = api.proposeReviewedResourceBindingDelta({
    sourceCommit: commit,
    baseline,
    preservedMetadata,
  });
  const inventoryReceiptSha256 = Object.fromEntries(
    api.materialR2Additions.map((row) => [
      row.bucket_name,
      api.stagedEvidenceDigest({
        schemaVersion: "unnc-reviewed-r2-inventory-receipt-v1",
        accountId,
        bucketName: row.bucket_name,
        exists: true,
        publicDevelopmentUrlEnabled: false,
        customDomains: [],
        storageClass: "Standard",
      }),
    ]),
  );
  const authority = api.registerReviewedResourceBindingDelta({
    actionApprovalRoot: {
      read: async (scope) => {
        approvals.push(scope.phase);
        return {
          schemaVersion: "unnc-reviewed-resource-binding-action-v1",
          ...scope,
          expiresAt: 5000,
          additions: proposal.additions,
          inventoryReceiptSha256,
        };
      },
    },
    inventoryReader: api.createProductionBucketInventoryReader({ request }),
    now: () => deltaClock,
  });
  const staged = {
    ...baseline,
    latestVersionId: candidateId,
    candidateBindings: proposal.expectedBindings,
    candidateBuild: {
      versionId: candidateId,
      tag: version,
      message: `Approved code-only ${version} ${commit}`,
    },
  };
  const released = {
    ...baseline,
    activeVersionId: candidateId,
    latestVersionId: candidateId,
    bindings: proposal.expectedBindings,
    settingsBindings: proposal.expectedBindings,
    publicVersion: version,
    publicCommit: commit,
  };
  const buildProof = stagedBuildFixture({
    createVerifier: api.createReviewedStagedBuildVerifier,
    digest: api.stagedEvidenceDigest,
  });
  api.setRuntime({
    spawn(command, args) {
      commands.push({ command, args });
      if (command === "git")
        return { status: 0, stdout: `${commit}\trefs/heads/main\n` };
      assert.equal(command, "synthetic-node");
      assert.equal(args[2], "deploy");
      if (args[3] === oldId + "@100%") phase = "rollback";
      else {
        assert.equal(args[3], candidateId + "@100%");
        phase = "applied";
      }
      return { status: 0, stdout: "" };
    },
    readState(input) {
      if (input.expectedPublicBuild)
        return input.candidateVersionId ? staged : released;
      stateReads++;
      phase = stateReads === 1 ? "stage" : "cut";
      return staged;
    },
    readTask() {
      taskReads++;
      if (options.expireDuringCut && taskReads === 2) deltaClock = 5000;
      if (options.expirePublishAction && taskReads === 2) actionExpired = true;
      if (options.refreshSignalChange && taskReads === 2)
        finalSignalChanged = true;
      return baseline.protectedTaskState;
    },
  });
  t.after(() => api.setRuntime(null));
  t.mock.method(console, "log", (value) => logs.push(value));
  t.mock.method(globalThis, "fetch", () =>
    assert.fail("Unexpected global network"),
  );
  const publish = () =>
    api.publishRetainedProduction({
      build: () => assert.fail("Unexpected build"),
      patchConfig: () => assert.fail("Unexpected config patch"),
      verifyPublicRelease: async () => {
        if (options.publicFailure) throw Error("SYNTHETIC_PUBLIC_FAILURE");
      },
      expectedCommit: commit,
      expectedVersion: version,
      stagedBaseline: baseline,
      stagedVersionId: candidateId,
      reviewedBuildVerifier: buildProof.verifier,
      reviewedBindingDelta: {
        reader,
        proposal,
        authority: options.fakeAuthority ? {} : authority,
      },
      assertPublishAction:
        options.expirePublishAction ||
        options.expireDuringRefresh ||
        options.refreshSignalChange ||
        options.falseRefresh ||
        options.successfulRefresh
          ? () => {
              actionChecks++;
              if (actionExpired)
                throw Error("SYNTHETIC_PUBLISH_ACTION_EXPIRED");
            }
          : options.asyncPublishAction
            ? () => Promise.resolve(true)
            : undefined,
      refreshPublishAction: options.fakeRefresh
        ? {}
        : options.refreshSignalChange ||
            options.expireDuringRefresh ||
            options.falseRefresh ||
            options.successfulRefresh
          ? async () => {
              refreshChecks++;
              assert.equal(
                taskReads,
                2,
                "fresh approval read follows the final task await",
              );
              await Promise.resolve();
              if (finalSignalChanged)
                throw Error("SYNTHETIC_FINAL_" + options.refreshSignalChange);
              if (options.expireDuringRefresh) actionExpired = true;
              if (options.falseRefresh) return false;
            }
          : undefined,
    });
  return {
    publish,
    commands,
    approvals,
    observations,
    logs,
    actionChecks: () => actionChecks,
    refreshChecks: () => refreshChecks,
  };
}

test("real metadata and opaque delta proofs permit only the exact four additions through staged, cut and applied guards", async (t) => {
  const f = await fixture(t);
  await f.publish();
  assert.equal(f.commands.filter((row) => row.args[2] === "deploy").length, 1);
  assert.deepEqual(f.approvals, [
    "candidate",
    "candidate",
    "candidate",
    "candidate",
    "applied",
    "applied",
  ]);
});
for (const drift of ["stage", "cut"])
  test(`metadata drift at ${drift} stops selection without rollback`, async (t) => {
    const f = await fixture(t, { drift });
    await assert.rejects(f.publish(), /closed/);
    assert.equal(
      f.commands.some((row) => row.args[2] === "deploy"),
      false,
    );
  });
test("a fake delta authority cannot select traffic", async (t) => {
  const f = await fixture(t, { fakeAuthority: true });
  await assert.rejects(f.publish(), /closed/);
  assert.equal(
    f.commands.some((row) => row.args[2] === "deploy"),
    false,
  );
});
test("delta expiry during the last task read closes the synchronous cut gate", async (t) => {
  const f = await fixture(t, { expireDuringCut: true });
  await assert.rejects(f.publish(), /closed/);
  assert.equal(
    f.commands.some((row) => row.args[2] === "deploy"),
    false,
  );
});
test("applied metadata drift triggers one rollback whose original bindings are independently verified", async (t) => {
  const f = await fixture(t, { drift: "applied" });
  await assert.rejects(f.publish(), /closed/);
  assert.deepEqual(
    f.commands
      .filter((row) => row.args[2] === "deploy")
      .map((row) => row.args[3]),
    [candidateId + "@100%", oldId + "@100%"],
  );
  assert.ok(f.logs.some((row) => row.includes('"rollback-verified"')));
});
test("rollback metadata drift cannot be reported as verified", async (t) => {
  const f = await fixture(t, { publicFailure: true, drift: "rollback" });
  await assert.rejects(
    f.publish(),
    (error) => error.code === "RETAINED_ROLLBACK_UNVERIFIED",
  );
  assert.equal(f.commands.filter((row) => row.args[2] === "deploy").length, 2);
  assert.ok(f.logs.some((row) => row.includes('"rollback-unverified"')));
});

test("publish action expiry during the last task read stops the exact traffic cut", async (t) => {
  const f = await fixture(t, { expirePublishAction: true });
  await assert.rejects(f.publish(), /PUBLISH_ACTION_EXPIRED/);
  assert.equal(f.actionChecks(), 1);
  assert.equal(
    f.commands.some((row) => row.args[2] === "deploy"),
    false,
  );
});
test("an asynchronous publish action check cannot authorize selection", async (t) => {
  const f = await fixture(t, { asyncPublishAction: true });
  await assert.rejects(f.publish(), /Synchronous publish action check failed/);
  assert.equal(
    f.commands.some((row) => row.args[2] === "deploy"),
    false,
  );
});

for (const change of ["STOP", "PIN_MOVED", "DIGEST_CHANGED"])
  test(`final approval refresh detects ${change} arriving during the task read before selection`, async (t) => {
    const f = await fixture(t, { refreshSignalChange: change });
    await assert.rejects(f.publish(), new RegExp("SYNTHETIC_FINAL_" + change));
    assert.equal(f.refreshChecks(), 1);
    assert.equal(f.actionChecks(), 0);
    assert.equal(
      f.commands.some((row) => row.args[2] === "deploy"),
      false,
    );
  });
test("approval expiry during final refresh is rejected by the immediately following synchronous gate", async (t) => {
  const f = await fixture(t, { expireDuringRefresh: true });
  await assert.rejects(f.publish(), /PUBLISH_ACTION_EXPIRED/);
  assert.equal(f.refreshChecks(), 1);
  assert.equal(f.actionChecks(), 1);
  assert.equal(
    f.commands.some((row) => row.args[2] === "deploy"),
    false,
  );
});
test("a false final approval refresh never selects traffic", async (t) => {
  const f = await fixture(t, { falseRefresh: true });
  await assert.rejects(f.publish(), /Final publish action refresh failed/);
  assert.equal(f.refreshChecks(), 1);
  assert.equal(f.actionChecks(), 0);
  assert.equal(
    f.commands.some((row) => row.args[2] === "deploy"),
    false,
  );
});
test("unchanged final approval is refreshed once before the synchronous gate and single selection", async (t) => {
  const f = await fixture(t, { successfulRefresh: true });
  await f.publish();
  assert.equal(f.refreshChecks(), 1);
  assert.equal(f.actionChecks(), 1);
  assert.equal(f.commands.filter((row) => row.args[2] === "deploy").length, 1);
});
test("a JSON final approval refresh cannot reach selection", async (t) => {
  const f = await fixture(t, { fakeRefresh: true });
  await assert.rejects(f.publish(), /Final publish action refresh unavailable/);
  assert.equal(f.commands.length, 0);
});
