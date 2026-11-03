import test from "node:test";
import assert from "node:assert/strict";
import { runContainerProductionStage } from "../scripts/container-production-stage.mjs";
import { setReleaseMaintenance } from "../scripts/release-maintenance-setting.mjs";
import { largeUploadSchemaPlan } from "../scripts/large-upload-schema-plan.mjs";

test("missing independent 0024 evidence stops before any production request", async (t) => {
  const previous = globalThis.fetch; let requests = 0;
  globalThis.fetch = async () => { requests++; throw Error("unexpected network request"); };
  t.after(() => { globalThis.fetch = previous; });
  const env = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: "a".repeat(40), RELEASE_SOURCE_SHA: "a".repeat(40), RELEASE_SOURCE_TREE: "b".repeat(40),
    GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "1", UNNC_LEASE_OWNER: "publish-123-1", RELEASE_MAINTENANCE_ETA: "synthetic" };
  await assert.rejects(runContainerProductionStage({ env }), /no automatic retry/);
  assert.equal(requests, 0);
});
test("registry credential restriction stops release before any production request", async (t) => {
  const previous = globalThis.fetch; let requests = 0;
  globalThis.fetch = async () => { requests++; throw Error("unexpected network request"); };
  t.after(() => { globalThis.fetch = previous; });
  const env = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: "a".repeat(40), RELEASE_SOURCE_SHA: "a".repeat(40), RELEASE_SOURCE_TREE: "b".repeat(40),
    GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "1", UNNC_LEASE_OWNER: "publish-123-1", RELEASE_MAINTENANCE_ETA: "synthetic",
    RELEASE_0024_SQL_HASH: largeUploadSchemaPlan().sha256 };
  await assert.rejects(runContainerProductionStage({ env }), /creates temporary registry credentials/);
  assert.equal(requests, 0);
});
test("container maintenance uses the provided reason and recovery estimate", async () => {
  let payload = JSON.stringify({ enabled: false, message: "old", estimatedRestoreAt: "old", retryAfter: 60 });
  const query = async (sql, params) => {
    if (sql.startsWith("SELECT")) return { results: [{ payload }] };
    if (sql.startsWith("INSERT")) { payload = params[1]; return { results: [] }; }
    throw Error("unexpected query");
  };
  const note = { message: "synthetic release", estimatedRestoreAt: "synthetic estimate" };
  assert.deepEqual(await setReleaseMaintenance(query, true, note), { enabled: true, ...note, retryAfter: 60 });
  await assert.rejects(setReleaseMaintenance(query, true, { message: "", estimatedRestoreAt: "later" }), /concrete maintenance/);
});
