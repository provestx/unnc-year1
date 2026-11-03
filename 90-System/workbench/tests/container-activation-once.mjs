import test from "node:test";
import assert from "node:assert/strict";
import { activateContainersOnce } from "../scripts/container-activation-once.mjs";
import { bindingDeclarations, releaseVariables } from "../scripts/release-candidate-config.mjs";
const sha = "a".repeat(40), tree = "b".repeat(40), stage = "00000000-0000-0000-0000-000000000001", next = "00000000-0000-0000-0000-000000000002";
function fixture({ health = true, migration = true, lost = false, originalMaintenance = false } = {}) {
  const version = { resources: { bindings: [
    { name: "ASSETS", type: "assets" }, { name: "DB", type: "d1", id: "db", database_id: "db" },
    { name: "MATERIAL_ORIGINALS", type: "r2_bucket", bucket_name: "original" }, { name: "MATERIAL_CLEAN", type: "r2_bucket", bucket_name: "clean" },
    { name: "MODEL_PROVIDER", type: "plain_text", text: "openai" },
    ...Object.entries(releaseVariables).map(([name, text]) => ({ name, type: "plain_text", text })),
  ], script_runtime: { assets: { run_worker_first: true } } } };
  let active = stage, uploaded = false, uploadCalls = 0, reopened = false; const events = [];
  const activeVersion = structuredClone(version);
  const declarations = bindingDeclarations(version.resources.bindings, { activateLargeUploads: true, activationSource: sha });
  for (const row of declarations.filter((entry) => entry.type === "plain_text")) {
    const i = activeVersion.resources.bindings.findIndex((entry) => entry.name === row.name);
    if (i < 0) activeVersion.resources.bindings.push(row); else activeVersion.resources.bindings[i] = row;
  }
  const options = { sha, tree, stageVersionId: stage, originalMaintenance, assertLease: async () => {}, assertMain: async () => {}, assertMaintenance: async () => {},
    inspectMigration: async () => ({ state: migration ? "already-applied-readback-confirmed" : "not-applied-readback-confirmed" }),
    verifyHealth: async () => health, assertModelSource: async () => true,
    readActive: async () => ({ id: active, version: active === stage ? version : activeVersion }),
    readLatest: async () => uploaded ? next : stage, restoreBuild: async () => {},
    upload: async ({ onUploaded }) => { uploadCalls++; uploaded = true; if (lost) throw Error("lost"); await onUploaded(next); return next; },
    select: async (id) => { active = id; }, readPublic: async () => ({ commit: sha }),
    checkpoint: async (value) => events.push(value.phase), reopen: async () => { reopened = true; }, verifyOpen: async () => {} };
  return { options, events, get uploadCalls() { return uploadCalls; }, get reopened() { return reopened; } };
}
test("activation follows verified health and only then reopens", async () => {
  const f = fixture(); assert.equal((await activateContainersOnce(f.options)).status, "activated-open");
  assert.equal(f.uploadCalls, 1); assert.equal(f.reopened, true);
  assert.deepEqual(f.events, ["activation-upload-started", "activation-uploaded", "activation-selection-started", "activation-verified"]);
});
test("unconfirmed migration or health never uploads or reopens", async () => {
  for (const input of [{ health: false }, { migration: false }]) { const f = fixture(input); await assert.rejects(activateContainersOnce(f.options), /unconfirmed/); assert.equal(f.uploadCalls, 0); assert.equal(f.reopened, false); }
});
test("lost activation upload is not retried or reopened", async () => {
  const f = fixture({ lost: true }); await assert.rejects(activateContainersOnce(f.options), /unconfirmed/);
  assert.equal(f.uploadCalls, 1); assert.equal(f.reopened, false); assert.deepEqual(f.events, ["activation-upload-started"]);
});
