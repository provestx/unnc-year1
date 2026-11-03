import { test } from "node:test";
import assert from "node:assert/strict";
import { createContainerCheckpoint, createContainerActivationCheckpoint, readContainerHealthProof } from "../scripts/container-deploy-checkpoint.mjs";

function fixture() {
  let saved = null, writes = 0, lease = true, loseResponse = false;
  const query = async (sql, params) => {
    if (sql.startsWith("SELECT")) return { results: saved === null ? [] : [{ payload: saved }] };
    writes++;
    if (sql.startsWith("INSERT")) saved ??= params[1];
    else if (sql.startsWith("UPDATE") && saved === params[2]) saved = params[0];
    else if (!sql.startsWith("UPDATE")) throw Error("unexpected SQL");
    if (loseResponse) throw Error("synthetic response loss");
    return { results: [] };
  };
  const options = { query, assertLease: async () => { if (!lease) throw Error("lease lost"); }, runId: "1-1", source: "a".repeat(40), tree: "b".repeat(40) };
  const started = { phase: "container-deploy-started", previousVersionId: "00000000-0000-0000-0000-000000000001", sha: options.source, tree: options.tree };
  const verified = { ...started, phase: "container-deploy-verified", candidateVersionId: "00000000-0000-0000-0000-000000000002" };
  const probe = { ...verified, phase: "container-probe-requested" };
  return { options, started, probe, verified, get saved() { return saved; }, get writes() { return writes; }, lose() { loseResponse = true; }, revoke() { lease = false; } };
}
test("checkpoint persists one start and exact verified result", async () => {
  const f = fixture(), checkpoint = createContainerCheckpoint(f.options);
  await checkpoint(f.started); await checkpoint(f.probe); await checkpoint(f.verified);
  assert.equal(JSON.parse(f.saved).phase, "container-deploy-verified"); assert.equal(f.writes, 3);
  await assert.rejects(createContainerCheckpoint({ ...f.options, runId: "2-1" })(f.started), /inspect state/);
  assert.equal(f.writes, 3);
});
test("lost writes reconcile exact checkpoint without replay and lost lease blocks writes", async () => {
  const f = fixture(), checkpoint = createContainerCheckpoint(f.options); f.lose();
  await checkpoint(f.started); assert.equal(f.writes, 1);
  await checkpoint(f.probe); await checkpoint(f.verified); assert.equal(f.writes, 3);
  const g = fixture(); g.revoke();
  await assert.rejects(createContainerCheckpoint(g.options)(g.started), /lease lost/); assert.equal(g.writes, 0);
});
test("verification without same process start never overwrites uncertain state", async () => {
  const f = fixture(); await createContainerCheckpoint(f.options)(f.started);
  await assert.rejects(createContainerCheckpoint(f.options)(f.verified), /inspect state/);
  assert.equal(JSON.parse(f.saved).phase, "container-deploy-started"); assert.equal(f.writes, 1);
});
test("health readback accepts only the exact ready receipt and no other run", async () => {
  const source = "a".repeat(40), tree = "b".repeat(40), candidateVersionId = "00000000-0000-0000-0000-000000000002";
  let row = null;
  const options = { source, tree, candidateVersionId, runId: "123-1", assertLease: async () => {}, query: async () => ({ results: row ? [{ payload: JSON.stringify(row) }] : [] }) };
  assert.equal(await readContainerHealthProof(options), false);
  row = { version: 1, runId: options.runId, sha: source, tree, candidateVersionId, state: "pending" };
  assert.equal(await readContainerHealthProof(options), false);
  row.state = "ready"; assert.equal(await readContainerHealthProof(options), true);
  row.runId = "124-1"; await assert.rejects(readContainerHealthProof(options), /inspect state/);
  row.runId = options.runId; row.state = "failed"; await assert.rejects(readContainerHealthProof(options), /inspect state/);
});
test("activation checkpoint advances once and refuses replay after an uncertain upload", async () => {
  const f = fixture(), checkpoint = createContainerActivationCheckpoint(f.options);
  const base = { stageVersionId: f.started.previousVersionId, sha: f.started.sha, tree: f.started.tree };
  await checkpoint({ ...base, phase: "activation-upload-started" });
  await assert.rejects(createContainerActivationCheckpoint(f.options)({ ...base, phase: "activation-upload-started" }), /inspect state/);
  const candidateVersionId = f.verified.candidateVersionId;
  for (const phase of ["activation-uploaded", "activation-selection-started", "activation-verified"])
    await checkpoint({ ...base, candidateVersionId, phase });
  assert.equal(JSON.parse(f.saved).phase, "activation-verified");
});
