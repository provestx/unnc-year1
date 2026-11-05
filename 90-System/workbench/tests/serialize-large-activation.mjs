import test from "node:test";
import assert from "node:assert/strict";
import { serializeLargeActivation } from "../scripts/serialize-large-activation.mjs";
import { bindingDeclarations } from "../scripts/release-candidate-config.mjs";
const sha = "a".repeat(40),
  id = "11111111-1111-4111-8111-111111111111";
async function fixture() {
  const bindings = [
    ["PDF", "Pdf"],
    ["OFFICE", "Office"],
    ["IMAGE", "Image"],
  ].map(([name, cls]) => ({
    name: `LARGE_${name}_CONTAINER`,
    type: "durable_object_namespace",
    class_name: `Large${cls}Container`,
    namespace_id: name,
  }));
  bindings.push(
    { name: "SECRET", type: "secret_text" },
    { name: "LARGE_UPLOADS_ENABLED", type: "plain_text", text: "false" },
  );
  const active = {
    id,
    version: {
      annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
      resources: { bindings },
    },
  };
  const metadata = {
    keep_assets: true,
    assets: { config: { run_worker_first: true } },
    keep_bindings: ["plain_text", "json", "secret_text", "secret_key"],
    annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
    bindings: bindingDeclarations(bindings, { preserveMaintenance: true }),
  };
  const form = new FormData();
  form.set("metadata", JSON.stringify(metadata));
  form.set("index.js", new Blob(["synthetic"]), "index.js");
  const encoded = new Response(form);
  const retained = {
    bytes: Buffer.from(await encoded.arrayBuffer()),
    contentType: encoded.headers.get("Content-Type"),
  };
  return { active, retained, metadata };
}
test("only prepares three enabled switches while retaining other declarations", async () => {
  const { active, retained, metadata } = await fixture();
  const result = await serializeLargeActivation({ active, retained, sha });
  assert.equal(result.deployable, false);
  const form = await new Response(result.bytes, {
    headers: { "Content-Type": result.contentType },
  }).formData();
  const resultMetadata = JSON.parse(form.get("metadata"));
  const names = [
    "LARGE_UPLOADS_ENABLED",
    "LARGE_OFFICE_UPLOADS_ENABLED",
    "LARGE_IMAGE_UPLOADS_ENABLED",
  ];
  assert.deepEqual(
    resultMetadata.bindings.filter((x) => names.includes(x.name)),
    names.map((name) => ({ name, type: "plain_text", text: "true" })),
  );
  assert.deepEqual(
    resultMetadata.bindings.filter((x) => !names.includes(x.name)),
    metadata.bindings.filter((x) => !names.includes(x.name)),
  );
  assert.equal(await form.get("index.js").text(), "synthetic");
});
test("rejects enabled or ambiguous baseline and tampered retained metadata", async () => {
  const x = await fixture();
  x.active.version.resources.bindings.at(-1).text = "true";
  await assert.rejects(serializeLargeActivation({ ...x, sha }));
  const y = await fixture();
  y.active.version.resources.bindings.push({
    ...y.active.version.resources.bindings[0],
  });
  await assert.rejects(serializeLargeActivation({ ...y, sha }));
  const z = await fixture();
  const form = new FormData();
  form.set("metadata", JSON.stringify({ ...z.metadata, keep_assets: false }));
  const encoded = new Response(form);
  z.retained = {
    bytes: Buffer.from(await encoded.arrayBuffer()),
    contentType: encoded.headers.get("Content-Type"),
  };
  await assert.rejects(serializeLargeActivation({ ...z, sha }));
});

test("cutover candidate explicitly includes version metadata without changing credentials", async () => {
  const { active, retained } = await fixture();
  const result = await serializeLargeActivation({
    active,
    retained,
    sha,
    includeDispatchMetadata: true,
  });
  const form = await new Response(result.bytes, {
    headers: { "Content-Type": result.contentType },
  }).formData();
  const metadata = JSON.parse(form.get("metadata"));
  assert.deepEqual(
    metadata.bindings.filter((item) => item.name === "WORKER_VERSION_METADATA"),
    [{ name: "WORKER_VERSION_METADATA", type: "version_metadata" }],
  );
  const conflict = await fixture();
  conflict.active.version.resources.bindings.push({
    name: "WORKER_VERSION_METADATA",
    type: "plain_text",
    text: "bad",
  });
  await assert.rejects(
    serializeLargeActivation({
      ...conflict,
      sha,
      includeDispatchMetadata: true,
    }),
  );
});
