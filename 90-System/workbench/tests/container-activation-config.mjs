import test from "node:test";
import assert from "node:assert/strict";
import { bindingDeclarations, candidateConfiguration, releaseVariables } from "../scripts/release-candidate-config.mjs";

test("explicit container activation changes only its three flags", () => {
  const before = { resources: { bindings: [
    { name: "ASSETS", type: "assets" }, { name: "DB", type: "d1", id: "db", database_id: "db" },
    { name: "MATERIAL_ORIGINALS", type: "r2_bucket", bucket_name: "original" },
    { name: "MATERIAL_CLEAN", type: "r2_bucket", bucket_name: "clean" },
    { name: "SESSION_SECRET", type: "secret_text" },
    ...Object.entries(releaseVariables).map(([name, text]) => ({ name, type: "plain_text", text })),
  ], script_runtime: { assets: { run_worker_first: true } } } };
  const sha = "a".repeat(40);
  const declarations = bindingDeclarations(before.resources.bindings, { activateLargeUploads: true, activationSource: sha });
  for (const name of ["LARGE_UPLOADS_ENABLED", "LARGE_OFFICE_UPLOADS_ENABLED", "LARGE_IMAGE_UPLOADS_ENABLED"])
    assert.deepEqual(declarations.find((item) => item.name === name), { name, type: "plain_text", text: "true" });
  assert(!bindingDeclarations(before.resources.bindings).some((item) => item.name === "LARGE_UPLOADS_ENABLED"));
  const after = structuredClone(before);
  after.resources.bindings.push(...declarations.filter((item) => item.name.startsWith("LARGE_") || ["MODEL_PROVIDER", "OPENAI_MODEL_REVIEW_ID", "OPENAI_REVIEW_SOURCE_REVISION"].includes(item.name)));
  assert.equal(candidateConfiguration(before, after, { activateLargeUploads: true, activationSource: sha }).valid, true);
  after.resources.bindings.find((item) => item.name === "LARGE_UPLOADS_ENABLED").text = "false";
  assert.equal(candidateConfiguration(before, after, { activateLargeUploads: true, activationSource: sha }).valid, false);
  assert.equal(candidateConfiguration(before, after).valid, false);
});
