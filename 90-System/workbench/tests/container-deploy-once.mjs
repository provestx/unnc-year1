import { test } from "node:test";
import assert from "node:assert/strict";
import { deployContainersOnce } from "../scripts/container-deploy-once.mjs";
import { releaseVariables } from "../scripts/release-candidate-config.mjs";
import { createContainerCheckpoint } from "../scripts/container-deploy-checkpoint.mjs";

function fixture({ migration = "already-applied-readback-confirmed", lost = false, mismatch = false, flagChanged = false, ready = true } = {}) {
  const sha = "a".repeat(40), tree = "b".repeat(40), old = "00000000-0000-0000-0000-000000000001", next = "00000000-0000-0000-0000-000000000002";
  const before = { resources: { bindings: [
    { name: "ASSETS", type: "assets" }, { name: "DB", type: "d1", id: "synthetic-db", database_id: "synthetic-db" },
    { name: "MATERIAL_ORIGINALS", type: "r2_bucket", bucket_name: "synthetic-original" },
    { name: "MATERIAL_CLEAN", type: "r2_bucket", bucket_name: "synthetic-clean" },
    { name: "SESSION_SECRET", type: "secret_text" },
    ...Object.entries(releaseVariables).map(([name, text]) => ({ name, type: "plain_text", text })),
  ], script_runtime: { assets: { run_worker_first: true } } } };
  const after = structuredClone(before);
  if (flagChanged) {
    before.resources.bindings.push({ name: "LARGE_UPLOADS_ENABLED", type: "plain_text", text: "false" });
    after.resources.bindings.push({ name: "LARGE_UPLOADS_ENABLED", type: "plain_text", text: "true" });
  }
  for (const [name, class_name] of [["LARGE_PDF_CONTAINER", "LargePdfContainer"], ["LARGE_OFFICE_CONTAINER", "LargeOfficeContainer"], ["LARGE_IMAGE_CONTAINER", "LargeImageContainer"]])
    after.resources.bindings.push({ name, class_name, type: "durable_object_namespace", namespace_id: "synthetic-namespace" });
  if (mismatch) after.resources.bindings.find((row) => row.name === "DB").id = "different";
  after.annotations = { "workers/message": `UNNC Study 1.1 ${sha}` };
  const events = []; let deployed = false, calls = 0, cleaned = false;
  const options = { sha, tree, assertLease: async () => {}, assertMain: async () => {}, assertMaintenance: async () => {}, assertOperationalConfiguration: async () => {},
    inspectMigration: async () => ({ migration: "0024", state: migration }),
    readActive: async () => deployed ? { id: next, version: after } : { id: old, version: before },
    readLatest: async () => old,
    prepare: async () => ({ cleanup() { cleaned = true; } }),
    deploy: async () => { calls++; deployed = true; if (lost) throw Error("response lost"); },
    verifyImages: async () => ready, readPublic: async () => ({ commit: sha }),
    checkpoint: async (value) => events.push(value.phase) };
  return { options, events, get calls() { return calls; }, get cleaned() { return cleaned; } };
}
test("container deploy verifies migration and retained resources before returning", async () => {
  const f = fixture();
  assert.equal((await deployContainersOnce(f.options)).status, "containers-verified-maintenance-retained");
  assert.equal(f.calls, 1); assert.equal(f.cleaned, true);
  assert.deepEqual(f.events, ["container-deploy-started", "container-probe-requested", "container-deploy-verified"]);
});
test("unknown migration never starts deployment", async () => {
  const f = fixture({ migration: "not-applied-readback-confirmed" });
  await assert.rejects(deployContainersOnce(f.options), /outcome unconfirmed/);
  assert.equal(f.calls, 0); assert.deepEqual(f.events, []);
});
test("unconfirmed production routes or schedules prevent deployment", async () => {
  const f = fixture(); f.options.assertOperationalConfiguration = async () => { throw Error("configuration mismatch"); };
  await assert.rejects(deployContainersOnce(f.options), /configuration mismatch/);
  assert.equal(f.calls, 0); assert.equal(f.cleaned, true); assert.deepEqual(f.events, []);
});
test("lost response, changed resources or unready images never trigger another deploy or success", async () => {
  for (const options of [{ lost: true }, { mismatch: true }, { flagChanged: true }, { ready: false }]) {
    const f = fixture(options);
    await assert.rejects(deployContainersOnce(f.options), /outcome unconfirmed/);
    assert.equal(f.calls, 1); assert.equal(f.cleaned, true);
    assert.deepEqual(f.events, options.ready === false ? ["container-deploy-started", "container-probe-requested"] : ["container-deploy-started"]);
  }
});
test("durable checkpoint blocks a second deployment after a lost response", async () => {
  const first = fixture({ lost: true }); let saved = null;
  const query = async (sql, params) => {
    if (sql.startsWith("SELECT")) return { results: saved === null ? [] : [{ payload: saved }] };
    if (sql.startsWith("INSERT")) saved ??= params[1];
    else if (sql.startsWith("UPDATE") && saved === params[2]) saved = params[0];
    else if (!sql.startsWith("UPDATE")) throw Error("unexpected SQL");
    return { results: [] };
  };
  const checkpoint = () => createContainerCheckpoint({ query, assertLease: async () => {}, runId: "123-1", source: first.options.sha, tree: first.options.tree });
  first.options.checkpoint = checkpoint();
  await assert.rejects(deployContainersOnce(first.options), /outcome unconfirmed/);
  assert.equal(first.calls, 1);
  const second = fixture(); second.options.checkpoint = checkpoint();
  await assert.rejects(deployContainersOnce(second.options), /inspect state/);
  assert.equal(second.calls, 0);
  assert.equal(JSON.parse(saved).phase, "container-deploy-started");
});
