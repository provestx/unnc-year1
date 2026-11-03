import { test } from "node:test";
import assert from "node:assert/strict";
import { deployContainersOnce } from "../scripts/container-deploy-once.mjs";
import { releaseVariables } from "../scripts/release-candidate-config.mjs";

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
  const options = { sha, tree, assertLease: async () => {}, assertMain: async () => {}, assertMaintenance: async () => {},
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
  assert.deepEqual(f.events, ["container-deploy-started", "container-deploy-verified"]);
});
test("unknown migration never starts deployment", async () => {
  const f = fixture({ migration: "not-applied-readback-confirmed" });
  await assert.rejects(deployContainersOnce(f.options), /outcome unconfirmed/);
  assert.equal(f.calls, 0); assert.deepEqual(f.events, []);
});
test("lost response, changed resources or unready images never trigger another deploy or success", async () => {
  for (const options of [{ lost: true }, { mismatch: true }, { flagChanged: true }, { ready: false }]) {
    const f = fixture(options);
    await assert.rejects(deployContainersOnce(f.options), /outcome unconfirmed/);
    assert.equal(f.calls, 1); assert.equal(f.cleaned, true);
    assert.deepEqual(f.events, ["container-deploy-started"]);
  }
});
