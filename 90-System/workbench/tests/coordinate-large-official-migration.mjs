import test from "node:test";
import assert from "node:assert/strict";
import { coordinateOfficialLargeMigration } from "../scripts/coordinate-large-official-migration.mjs";
import { accountId } from "../scripts/release-backup.mjs";
import { bindingDeclarations } from "../scripts/release-candidate-config.mjs";
const sha = "a".repeat(40),
  oldId = "11111111-1111-4111-8111-111111111111",
  newId = "22222222-2222-4222-8222-222222222222";
const names = [
    "LARGE_PDF_CONTAINER",
    "LARGE_OFFICE_CONTAINER",
    "LARGE_IMAGE_CONTAINER",
  ],
  classes = [
    "LargePdfContainer",
    "LargeOfficeContainer",
    "LargeImageContainer",
  ];
function fixture() {
  let state = {
    phase: "images-staged",
    sourceSha: sha,
    runId: "123",
    owner: "release:123",
    images: Object.fromEntries(
      ["pdf", "office", "image"].map((kind) => [
        kind,
        `registry.cloudflare.com/${accountId}/unnc-${kind}@sha256:${"c".repeat(64)}`,
      ]),
    ),
  };
  const before = {
    id: oldId,
    version: {
      resources: {
        bindings: [
          {
            name: "STAGE2_MAINTENANCE_ENABLED",
            type: "plain_text",
            text: "true",
          },
        ],
        script_runtime: {
          assets: { hash: "synthetic", run_worker_first: true },
        },
      },
    },
  };
  const after = structuredClone(before);
  after.id = newId;
  after.version.annotations = { "workers/message": `UNNC Study 1.1 ${sha}` };
  after.version.resources.bindings.push(
    ...classes.map((class_name, i) => ({
      name: names[i],
      type: "durable_object_namespace",
      class_name,
      namespace_id: String(i),
    })),
  );
  const metadata = {
    keep_assets: true,
    assets: { config: { run_worker_first: true } },
    keep_bindings: ["plain_text", "json", "secret_text", "secret_key"],
    annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
    bindings: [
      ...bindingDeclarations(before.version.resources.bindings, {
        preserveMaintenance: true,
      }),
      ...classes.map((class_name, i) => ({
        name: names[i],
        type: "durable_object_namespace",
        class_name,
      })),
    ],
    migrations: {
      old_tag: "v1",
      new_tag: "v4-large-image",
      steps: classes.map((name) => ({ new_sqlite_classes: [name] })),
    },
  };
  let deployed = false,
    calls = 0;
  const opts = {
    env: {
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF: "refs/heads/main",
      GITHUB_SHA: sha,
      EXPECTED_RELEASE_SHA: sha,
      GITHUB_RUN_ID: "123",
      GITHUB_RUN_ATTEMPT: "1",
      UNNC_LEASE_OWNER: "release:123",
    },
    sha,
    checkpoint: {
      state: () => state,
      update: async (update) => {
        state = { ...state, ...update };
      },
    },
    assertLease: async () => {},
    verifySource: async () => {},
    verifyBackup: async () => {},
    assertMaintenance: async () => {},
    verifyImages: async () => true,
    verifyContainers: async () => true,
    readState: async () =>
      deployed
        ? {
            active: after,
            latestVersionId: newId,
            migrationTag: "v4-large-image",
          }
        : { active: before, latestVersionId: oldId, migrationTag: "v1" },
    serialize: async () => {
      const form = new FormData();
      form.set("metadata", JSON.stringify(metadata));
      form.set("index.js", new Blob(["synthetic"]), "index.js");
      const res = new Response(form);
      return {
        bytes: new Uint8Array(await res.arrayBuffer()),
        contentType: res.headers.get("Content-Type"),
        activeVersionId: oldId,
        deployable: false,
      };
    },
    deploy: async () => {
      calls++;
      deployed = true;
    },
  };
  return { opts, metadata, getState: () => state, getCalls: () => calls };
}
test("official deployment migrates closed classes with retained assets and no extra retry", async () => {
  const f = fixture(),
    result = await coordinateOfficialLargeMigration(f.opts);
  assert.equal(result.candidateVersionId, newId);
  assert.equal(result.trafficSelected, true);
  assert.equal(result.featureEnabled, false);
  assert.equal(f.getState().phase, "official-migration-selected");
  assert.equal(f.getCalls(), 1);
});
test("unknown upload, failed backup, unsafe metadata and uncertain deploy never retry", async () => {
  const a = fixture();
  await a.opts.checkpoint.update({ phase: "upload-starting" });
  await assert.rejects(coordinateOfficialLargeMigration(a.opts));
  assert.equal(a.getCalls(), 0);
  const b = fixture();
  b.opts.verifyBackup = async () => {
    throw Error("backup missing");
  };
  await assert.rejects(coordinateOfficialLargeMigration(b.opts));
  assert.equal(b.getCalls(), 0);
  const c = fixture();
  c.metadata.bindings.push({
    name: "LARGE_UPLOADS_ENABLED",
    type: "plain_text",
    text: "true",
  });
  await assert.rejects(coordinateOfficialLargeMigration(c.opts));
  assert.equal(c.getCalls(), 0);
  const d = fixture();
  let calls = 0;
  d.opts.deploy = async () => {
    calls++;
    throw Error("response unknown");
  };
  await assert.rejects(coordinateOfficialLargeMigration(d.opts));
  assert.equal(calls, 1);
  assert.equal(d.getState().phase, "official-migration-starting");
  await assert.rejects(coordinateOfficialLargeMigration(d.opts));
  assert.equal(calls, 1);
});

test("changed baseline, missing image and ambiguous deployment readback remain blocked", async () => {
  const image = fixture();
  image.opts.verifyImages = async () => false;
  await assert.rejects(coordinateOfficialLargeMigration(image.opts));
  assert.equal(image.getCalls(), 0);
  const inventory = fixture();
  inventory.opts.verifyContainers = async () => false;
  await assert.rejects(coordinateOfficialLargeMigration(inventory.opts));
  assert.equal(inventory.getCalls(), 0);
  const changed = fixture(),
    original = changed.opts.readState;
  let reads = 0;
  changed.opts.readState = async () => {
    const state = await original();
    if (++reads === 2) state.migrationTag = "changed";
    return state;
  };
  await assert.rejects(
    coordinateOfficialLargeMigration(changed.opts),
    (error) =>
      error.phase === "baseline-recheck" && error.code === "BASELINE_MISMATCH",
  );
  assert.equal(changed.getCalls(), 0);
  const uncertain = fixture(),
    read = uncertain.opts.readState;
  uncertain.opts.readState = async () => {
    const state = await read();
    if (state.active.id === newId) state.latestVersionId = oldId;
    return state;
  };
  await assert.rejects(
    coordinateOfficialLargeMigration(uncertain.opts),
    (error) =>
      error.phase === "migration-readback" &&
      error.code === "MIGRATION_READBACK_UNCONFIRMED",
  );
  assert.equal(uncertain.getCalls(), 1);
  assert.equal(uncertain.getState().phase, "official-migration-starting");
  await assert.rejects(coordinateOfficialLargeMigration(uncertain.opts));
  assert.equal(uncertain.getCalls(), 1);
});

test("recovered migration refuses any change to the recorded old active version or migration tag", async () => {
  for (const change of [
    { priorActiveVersionId: newId, priorMigrationTag: "v1" },
    { priorActiveVersionId: oldId, priorMigrationTag: "wrong" },
  ]) {
    const f = fixture();
    await f.opts.checkpoint.update({
      recoveredUnknownUpload: {
        ...change,
        outcome: "unknown",
        decision: "user-approved-distinct-official-migration",
      },
    });
    await assert.rejects(
      coordinateOfficialLargeMigration(f.opts),
      (error) =>
        error.phase === "baseline-read" && error.code === "BASELINE_MISMATCH",
    );
    assert.equal(f.getCalls(), 0);
  }
});
