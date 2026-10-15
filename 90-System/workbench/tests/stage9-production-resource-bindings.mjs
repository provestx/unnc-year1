// Synthetic resource composition only; no native account/permission audit.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";

const SOURCE = "b".repeat(40);
async function setup(t) {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/production-resource-bindings.ts";export * from "./cloud/production-assembly.ts";',
  });
  const fetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw Error("Stage 9 external requests forbidden");
  };
  t.after(() => (globalThis.fetch = fetch));
  return api;
}
function config(api) {
  const n = api.productionResourceNames;
  return {
    name: n.worker,
    account_id: n.account,
    assets: { binding: "ASSETS", directory: "../client" },
    d1_databases: [
      { binding: "DB", database_name: n.database, database_id: n.databaseId },
    ],
    durable_objects: {
      bindings: [{ name: "ROUTINE_FIRE", class_name: "RoutineFire" }],
    },
    triggers: { crons: ["30,50 14 * * *", "10 15 * * *"] },
    migrations: [
      { tag: "v1-routine-fire", new_sqlite_classes: ["RoutineFire"] },
    ],
    routes: [{ pattern: "unncstudy.online", custom_domain: true }],
    vars: { ACCOUNTS_ENABLED: "true", SYNTHETIC_SETTING: "retained" },
    keep_vars: true,
  };
}
function environment() {
  let queries = 0;
  const fail = () => {
    queries++;
    throw Error("Database use forbidden before independent evidence");
  };
  const bucket = () => ({ get: fail, put: fail, delete: fail, list: fail });
  return {
    env: {
      ACCOUNTS_ENABLED: "true",
      STAGE2_ACCESS_ENABLED: "true",
      DB: { prepare: fail, batch: fail },
      MATERIAL_ORIGINALS: bucket(),
      MATERIAL_CLEAN: bucket(),
    },
    queries: () => queries,
  };
}
function review(api) {
  const kinds = [
    "schema",
    "nativeIdentity",
    "privateResources",
    "backgroundRecovery",
    "completeBackupRestore",
    "permissionAudit",
    "sourceValidation",
  ];
  return {
    schemaVersion: "unnc-production-assembly-approval-v1",
    approvalId: "synthetic-resource-review",
    sourceRevision: SOURCE,
    deploymentRevision: "synthetic-deployment",
    resourceIds: api.productionResourceIds,
    backgroundKind: "durable_outbox",
    initialClosedRevision: "12345678-1234-4234-8234-123456789012",
    manifestHash: "a".repeat(64),
    schemaHash: "c".repeat(64),
    modelDispatch: "disabled",
    evidence: Object.fromEntries(
      kinds.map((kind, i) => [kind, `${i + 1}`.repeat(64)]),
    ),
    expiresAt: 1000,
  };
}

test("proposal preserves existing resources and does not enable or deploy", async (t) => {
  const api = await setup(t);
  const current = config(api);
  const before = structuredClone(current);
  const proposed = api.proposeProductionResourceConfig(current);
  assert.deepEqual(current, before);
  assert.deepEqual(proposed.r2_buckets, [
    {
      binding: "MATERIAL_ORIGINALS",
      bucket_name: "unncstudy-private-originals",
    },
    { binding: "MATERIAL_CLEAN", bucket_name: "unncstudy-private-clean" },
  ]);
  delete proposed.r2_buckets;
  assert.deepEqual(proposed, before);
  proposed.d1_databases[0].database_id = "changed-local-copy";
  assert.equal(
    current.d1_databases[0].database_id,
    api.productionResourceIds.database,
  );
  assert.equal(current.vars.STAGE2_ACCESS_ENABLED, undefined);
  assert.equal(current.queues, undefined);
  assert.equal(
    api.productionResourceIds.background,
    api.productionResourceIds.database,
  );
});

test("config drift and generic hosting buckets reject before proposal", async (t) => {
  const api = await setup(t);
  const mutations = [
    (c) => (c.name = "another-worker"),
    (c) => (c.account_id = "another-account"),
    (c) => (c.d1_databases[0].database_id = "another-database"),
    (c) => (c.assets.binding = "PUBLIC"),
    (c) => (c.durable_objects.bindings[0].class_name = "Uploads"),
    (c) => (c.durable_objects.bindings[0].script_name = "another-worker"),
    (c) => c.durable_objects.bindings.push({ name: "UNREVIEWED" }),
    (c) => (c.triggers.crons = ["* * * * *"]),
    (c) =>
      (c.r2_buckets = [{ binding: "GENERIC", bucket_name: "site-creator-r2" }]),
    (c) => (c.queues = { consumers: [{ queue: "unreviewed" }] }),
  ];
  for (const mutate of mutations) {
    const current = config(api);
    mutate(current);
    assert.throws(
      () => api.proposeProductionResourceConfig(current),
      /admission closed/,
    );
  }
});

test("missing or aliased bindings reject without storage/model calls", async (t) => {
  const api = await setup(t);
  for (const alter of [
    (e) => delete e.MATERIAL_CLEAN,
    (e) => (e.MATERIAL_CLEAN = e.MATERIAL_ORIGINALS),
    (e) => (e.MATERIAL_CLEAN.get = undefined),
    (e) => (e.STAGE2_ACCESS_ENABLED = "false"),
  ]) {
    const f = environment();
    alter(f.env);
    assert.throws(
      () => api.registerNamedProductionResourceAssembly(f.env, {}),
      /admission closed/,
    );
    assert.equal(f.queries(), 0);
  }
  const f = environment();
  assert.equal(
    await api.ensureReviewedProductionRuntime(f.env, SOURCE),
    undefined,
  );
  assert.equal(f.queries(), 0);
});

test("named registration still requires exact independent resource and evidence records", async (t) => {
  const api = await setup(t);
  for (const wrong of [null, "database", "originals", "clean", "background"]) {
    const f = environment();
    const saved = structuredClone(review(api));
    if (wrong) saved.resourceIds[wrong] = "different-physical-resource";
    let evidenceReads = 0;
    const root = {
      async read() {
        return saved;
      },
      async readEvidence() {
        evidenceReads++;
        return null;
      },
    };
    api.registerNamedProductionResourceAssembly(f.env, {
      approvalId: saved.approvalId,
      sourceRevision: SOURCE,
      root,
      now: () => 100,
    });
    await assert.rejects(
      api.ensureReviewedProductionRuntime(f.env, SOURCE),
      /admission closed/,
    );
    assert.equal(evidenceReads, wrong ? 0 : 1);
    assert.equal(f.queries(), 0);
    assert.equal(
      await api.ensureReviewedProductionRuntime({ ...f.env }, SOURCE),
      undefined,
    );
    await assert.rejects(
      api.ensureReviewedProductionRuntime(f.env, "d".repeat(40)),
      /admission closed/,
    );
    assert.equal(f.queries(), 0);
  }
});
