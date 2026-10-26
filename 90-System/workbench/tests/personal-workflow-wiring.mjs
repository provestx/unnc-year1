// Local contract/SQLite fixtures only; no Cloudflare/GitHub or secret access.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  inspectPersonalReleasePrerequisites,
  restoreSchemaQuery,
} from "../scripts/personal-release-preflight.mjs";
import { personalReleaseTargets as target } from "../scripts/personal-release-targets.mjs";
import {
  runPersonalReleaseWorkflow,
  personalWorkflowFailure,
} from "../scripts/personal-release-workflow.mjs";
import { createPersonalReleaseWorkflowRuntime } from "../scripts/personal-release-runtime.mjs";
import { personalReleaseFixture } from "./fixtures/personal-release.mjs";
import { PERSONAL_REVIEW_INPUT_PATHS } from "../scripts/stage6-production-package.mjs";
const sha = "a".repeat(40),
  tree = "b".repeat(40);
test("safe workflow failures retain known migration stage without exposing unknown provider fields", () => {
  const failed = personalWorkflowFailure({
    code: "PERSONAL_RELEASE_CLOSED",
    stage: "migrate-0013",
    maintenance: "closed",
    message: "SYNTHETIC_SECRET_VALUE",
    missing: ["SYNTHETIC_SECRET_VALUE"],
  });
  assert.equal(failed.stage, "migrate-0013");
  assert.equal(failed.maintenance, "closed");
  assert.equal(failed.automaticRetry, false);
  assert.doesNotMatch(JSON.stringify(failed), /SYNTHETIC_SECRET_VALUE/);
  assert.deepEqual(
    personalWorkflowFailure({
      code: "PERSONAL_NATIVE_HANDLES_MISSING",
      missing: ["protection", "SYNTHETIC_SECRET_VALUE"],
    }).missing,
    ["protection"],
  );
});
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_SHA: sha,
  GITHUB_RUN_ID: "123",
  GITHUB_RUN_ATTEMPT: "1",
  RELEASE_SOURCE_SHA: sha,
  RELEASE_SOURCE_TREE: tree,
};
function observation({ dirty = false, wrongDb = false } = {}) {
  const calls = [];
  const read = async (route, init) => {
    calls.push({ route, init });
    for (const [id, name] of [
      [target.databaseId, target.databaseName],
      [target.restoreDatabaseId, target.restoreDatabaseName],
    ])
      if (route === `/d1/database/${id}`)
        return { uuid: wrongDb ? crypto.randomUUID() : id, name };
    if (route === `/d1/database/${target.restoreDatabaseId}/query`) {
      assert.equal(init.method, "POST");
      assert.deepEqual(JSON.parse(init.body), {
        sql: restoreSchemaQuery,
        params: [],
      });
      return [
        {
          success: true,
          results: dirty
            ? [{ type: "table", name: "SYNTHETIC_PRIVATE_NAME" }]
            : [],
        },
      ];
    }
    if (route.endsWith("/settings"))
      return {
        bindings: [
          { type: "d1", name: "DB", id: target.databaseId },
          {
            type: "r2_bucket",
            name: "MATERIAL_ORIGINALS",
            bucket_name: target.originals,
          },
          {
            type: "r2_bucket",
            name: "MATERIAL_CLEAN",
            bucket_name: target.clean,
          },
          {
            type: "secret_text",
            name: "SYNTHETIC_SECRET_NAME",
            text: "SYNTHETIC_VALUE_NEVER_REPORT",
          },
        ],
      };
    if (route.endsWith("/domains/managed")) return { enabled: false };
    if (route.endsWith("/domains/custom")) return { domains: [] };
    for (const bucket of [target.originals, target.clean])
      if (route === `/r2/buckets/${bucket}`)
        return { name: bucket, storage_class: "Standard" };
    throw Error("Unexpected endpoint " + route);
  };
  return { calls, read };
}
test("fixed read-only preflight issues only metadata GETs and one recovery SELECT; observations grant nothing", async () => {
  const f = observation();
  const result = await runPersonalReleaseWorkflow({
    mode: "preflight",
    env,
    expectedSha: sha,
    checkout: () => sha,
    read: f.read,
  });
  assert.equal(result.observationsComplete, true);
  assert.equal(result.readyToPublish, false);
  assert.equal(result.releaseAuthorized, false);
  assert.equal(result.productionRpoZeroEstablished, false);
  assert.deepEqual(result.nativeHandlesMissing, [
    "resources",
    "maintenance",
    "protection",
    "migration",
  ]);
  assert.equal(f.calls.filter((c) => c.init.method === "POST").length, 1);
  assert.equal(f.calls.length, 10);
  assert.equal(
    f.calls.some((c) =>
      /secrets|tokens|lease|time_travel|export|upload/.test(c.route),
    ),
    false,
  );
  assert.doesNotMatch(
    JSON.stringify(result),
    /SYNTHETIC_VALUE|SYNTHETIC_SECRET_NAME/,
  );
});
test("dirty/unknown restore and metadata failure are conservative and never trigger cleanup/retry", async () => {
  const dirty = observation({ dirty: true });
  const result = await inspectPersonalReleasePrerequisites(dirty);
  assert.equal(result.observationsComplete, false);
  assert.deepEqual(result.blockers, ["restoreTargetEmpty"]);
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_PRIVATE_NAME/);
  const calls = [];
  const failed = await inspectPersonalReleasePrerequisites({
    read: async (route) => {
      calls.push(route);
      throw Error("SYNTHETIC_VALUE_NEVER_REPORT HTTP403");
    },
  });
  assert.equal(failed.observationsComplete, false);
  assert.equal(failed.checks.restoreTargetEmpty, false);
  assert.equal(
    calls.some((p) => p.endsWith("/query")),
    false,
  );
  assert.equal(new Set(calls).size, calls.length);
  assert.doesNotMatch(JSON.stringify(failed), /HTTP403|SYNTHETIC_VALUE/);
});
test("dispatch, repository, mode and checkout mismatches stop before every read; absent native handles block publish", async () => {
  let reads = 0,
    publications = 0;
  const options = {
    expectedSha: sha,
    env,
    checkout: () => sha,
    read: async () => {
      reads++;
    },
    publish: async () => {
      publications++;
    },
  };
  for (const patch of [
    { env: { ...env, GITHUB_EVENT_NAME: "push" } },
    { env: { ...env, GITHUB_REF: "refs/heads/other" } },
    { env: { ...env, GITHUB_REPOSITORY: "other/repo" } },
    { expectedSha: tree },
    { checkout: () => tree },
    { mode: "unknown" },
  ])
    await assert.rejects(
      runPersonalReleaseWorkflow({ ...options, mode: "preflight", ...patch }),
    );
  await assert.rejects(
    runPersonalReleaseWorkflow({ ...options, mode: "publish" }),
    (e) => e.code === "PERSONAL_NATIVE_HANDLES_MISSING",
  );
  assert.equal(reads, 0);
  assert.equal(publications, 0);
  assert.throws(() =>
    createPersonalReleaseWorkflowRuntime({
      handles: JSON.parse('{"resources":{},"protection":{"assertReady":true}}'),
    }),
  );
});
function handlesFixture() {
  const calls = [];
  return {
    calls,
    handles: {
      backupOperationId: crypto.randomUUID(),
      resources: {
        assertResources: async () => calls.push("resources"),
        verifySource: async () => ({ sha, tree }),
      },
      maintenance: Object.fromEntries(
        ["read", "freeze", "assertFrozen", "restore", "retainFailure"].map(
          (name) => [name, async () => calls.push(name)],
        ),
      ),
      protection: {
        assertReady: async () => calls.push("protection-ready"),
        captureAndRestore: async () => calls.push("capture"),
        verify: async () => calls.push("verify"),
      },
      migration: {
        preparePorts: async () => {
          throw Error("missing real approval/guard ports");
        },
      },
    },
  };
}
const publication = { deploy: async () => {}, verifyPublished: async () => {} };
test("runtime enforces fixed identities and selected methods; missing migration evidence cannot produce a runner", async () => {
  const f = handlesFixture(),
    runtime = createPersonalReleaseWorkflowRuntime({ ...f, publication });
  await assert.rejects(
    runtime.assertResources({
      resourceIds: {
        database: target.restoreDatabaseId,
        restoreDatabase: target.databaseId,
      },
    }),
  );
  assert.deepEqual(f.calls, []);
  await runtime.assertResources({
    resourceIds: {
      database: target.databaseId,
      restoreDatabase: target.restoreDatabaseId,
    },
  });
  assert.deepEqual(f.calls, ["resources", "protection-ready"]);
  f.handles.maintenance.freeze = () => {
    throw Error("substituted");
  };
  await runtime.freeze();
  assert.equal(f.calls.at(-1), "freeze");
  await assert.rejects(runtime.prepareMigration({}), /missing real/);
});
test("runtime preparation delegates to the unchanged exact0013 SQLite runner, retaining receipt and source data", async (t) => {
  const fixture = await personalReleaseFixture(t, {
    resourceId: target.databaseId,
  });
  const f = handlesFixture();
  f.handles.migration.preparePorts = async () => fixture.options;
  const runtime = createPersonalReleaseWorkflowRuntime({ ...f, publication });
  const runner = await runtime.prepareMigration({});
  assert.equal((await runner.inspect()).next, "0013");
  const receipt = await runner.apply();
  assert.equal(receipt.migrationId, "0013");
  assert.equal((await runner.inspect()).complete, true);
  assert.equal((await runner.apply()).operationHash, receipt.operationHash);
});
test("publish command preserves promoted source identity and run binding without changing global env or invoking a network default", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "personal-workflow-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "outputs/release-build/regression"), {
    recursive: true,
  });
  const source = "c".repeat(40);
  fs.writeFileSync(
    path.join(root, "outputs/release-build/regression/build.json"),
    JSON.stringify({
      actualCheckout: source,
      githubSha: source,
      gitTree: tree,
    }),
  );
  fs.writeFileSync(
    path.join(root, "outputs/release-build/workbench-build.tar.gz"),
    "SYNTHETIC_ARCHIVE",
  );
  const f = handlesFixture();
  const result = await runPersonalReleaseWorkflow({
    mode: "publish",
    env: { ...env, RELEASE_SOURCE_SHA: source },
    expectedSha: sha,
    checkout: () => sha,
    root,
    handles: f.handles,
    publication,
    publish: async (binding) => {
      assert.equal(binding.sourceRevision, source);
      assert.equal(binding.runId, "123-1");
      assert.deepEqual(binding.resourceIds, {
        database: target.databaseId,
        restoreDatabase: target.restoreDatabaseId,
      });
      assert.equal(binding.restoreOriginalMaintenance, false);
      return { synthetic: true };
    },
  });
  assert.deepEqual(result, { synthetic: true });
  assert.deepEqual(f.calls, []);
});
test("formal workflow separates metadata preflight and personal release from the legacy lease/export/failure path", () => {
  for (const file of [
    "scripts/personal-release-targets.mjs",
    "scripts/personal-release-preflight.mjs",
    "scripts/personal-release-runtime.mjs",
    "scripts/personal-release-workflow.mjs",
    "tests/personal-workflow-wiring.mjs",
  ])
    assert.ok(PERSONAL_REVIEW_INPUT_PATHS.includes(file));
  const workflow = fs.readFileSync(
    new URL("../../../.github/workflows/publish-site.yml", import.meta.url),
    "utf8",
  );
  const preflight = workflow
    .split("  personal-preflight:")[1]
    .split("  publish:")[0];
  assert.match(preflight, /personal-release-workflow.mjs preflight/);
  assert.doesNotMatch(
    preflight,
    /lease\.mjs|release-backup\.mjs|migrate|reopen|--close/,
  );
  assert.match(
    workflow,
    /Personal 0013 protected migration[\s\S]*personal-release-workflow\.mjs publish/,
  );
  assert.match(
    workflow,
    /Acquire shared study lease[\s\S]*?if: inputs.release_kind != 'personal'/,
  );
  assert.match(workflow, /always\(\) && inputs.release_kind != 'personal'/);
  assert.match(workflow, /secrets\.CLOUDFLARE_API_TOKEN/);
  assert.doesNotMatch(workflow, /PERSONAL_.*SECRET|BACKUP_.*TOKEN/);
});
