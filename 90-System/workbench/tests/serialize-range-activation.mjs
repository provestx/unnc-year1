import test from "node:test";
import assert from "node:assert/strict";
import { serializeRangeActivation } from "../scripts/serialize-range-activation.mjs";
import { bindingDeclarations } from "../scripts/release-candidate-config.mjs";
import { personalReleaseTargets as target } from "../scripts/personal-release-targets.mjs";
const sha = "a".repeat(40),
  id = "11111111-1111-4111-8111-111111111111";
function closed() {
  const bindings = [
    {
      name: "DB",
      type: "d1",
      id: target.databaseId,
      database_id: target.databaseId,
    },
    {
      name: "MATERIAL_ORIGINALS",
      type: "r2_bucket",
      bucket_name: target.originals,
    },
    { name: "MATERIAL_CLEAN", type: "r2_bucket", bucket_name: target.clean },
    { name: "ASSETS", type: "assets" },
    { name: "RANGE_BROWSER", type: "browser" },
    { name: "LARGE_RANGE_UPLOADS_ENABLED", type: "plain_text", text: "false" },
    { name: "STAGE2_MAINTENANCE_ENABLED", type: "plain_text", text: "true" },
  ];
  return {
    id,
    version: {
      annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
      resources: { bindings },
    },
  };
}
async function retained(active) {
  const form = new FormData();
  form.set(
    "metadata",
    JSON.stringify({
      keep_assets: true,
      assets: { config: { run_worker_first: true } },
      annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
      keep_bindings: ["plain_text", "json", "secret_text", "secret_key"],
      bindings: bindingDeclarations(active.version.resources.bindings, {
        preserveMaintenance: true,
      }),
    }),
  );
  const encoded = new Response(form);
  return {
    bytes: new Uint8Array(await encoded.arrayBuffer()),
    contentType: encoded.headers.get("Content-Type"),
  };
}
test("offline range activation preserves bindings and prepares only intended switches", async () => {
  const active = closed(),
    output = await serializeRangeActivation({
      active,
      sha,
      retained: await retained(active),
    });
  assert.equal(output.deployable, false);
  assert.equal(output.activeVersionId, id);
  const form = await new Response(output.bytes, {
    headers: { "Content-Type": output.contentType },
  }).formData();
  const metadata = JSON.parse(form.get("metadata"));
  for (const name of [
    "LARGE_UPLOADS_ENABLED",
    "LARGE_OFFICE_UPLOADS_ENABLED",
    "LARGE_IMAGE_UPLOADS_ENABLED",
    "LARGE_RANGE_UPLOADS_ENABLED",
  ])
    assert.deepEqual(
      metadata.bindings.find((b) => b.name === name),
      { name, type: "plain_text", text: "true" },
    );
  assert.deepEqual(
    metadata.bindings.find((b) => b.name === "RANGE_BROWSER"),
    { name: "RANGE_BROWSER", type: "inherit" },
  );
  assert.deepEqual(
    metadata.bindings.find((b) => b.name === "STAGE2_MAINTENANCE_ENABLED"),
    { name: "STAGE2_MAINTENANCE_ENABLED", type: "inherit" },
  );
  assert.deepEqual(
    metadata.bindings.find((b) => b.name === "WORKER_VERSION_METADATA"),
    { name: "WORKER_VERSION_METADATA", type: "version_metadata" },
  );
});
test("wrong source, resource, browser, or nonclosed switch cannot prepare activation", async () => {
  for (const change of [
    (a) => {
      a.version.annotations["workers/message"] =
        `UNNC Study 1.1 ${"b".repeat(40)}`;
    },
    (a) => {
      a.version.resources.bindings.find((b) => b.name === "DB").id = "other";
    },
    (a) => {
      a.version.resources.bindings.find(
        (b) => b.name === "RANGE_BROWSER",
      ).type = "service";
    },
    (a) => {
      a.version.resources.bindings.find(
        (b) => b.name === "LARGE_RANGE_UPLOADS_ENABLED",
      ).text = "true";
    },
  ]) {
    const active = closed();
    change(active);
    await assert.rejects(
      serializeRangeActivation({
        active,
        sha,
        retained: await retained(active),
      }),
    );
  }
});
