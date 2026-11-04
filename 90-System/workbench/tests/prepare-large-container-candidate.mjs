import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { prepareLargeContainerCandidate } from "../scripts/prepare-large-container-candidate.mjs";

test("offline proposal pins all three contexts and keeps upload disabled", async () => {
  const sourceSha = "a".repeat(40);
  const { proposal, dispose } = await prepareLargeContainerCandidate({
    sourceSha,
    verifySource: () => sourceSha,
  });
  const directories = proposal.containers
    .slice(1)
    .map((entry) => entry.image_build_context);
  try {
    assert.equal(proposal.deployable, false);
    assert.equal(proposal.featureEnabled, false);
    assert.deepEqual(
      proposal.bindings.map((entry) => entry.name),
      [
        "LARGE_PDF_CONTAINER",
        "LARGE_OFFICE_CONTAINER",
        "LARGE_IMAGE_CONTAINER",
      ],
    );
    assert.deepEqual(
      proposal.migrations.map((entry) => entry.tag),
      ["v2-large-pdf", "v3-large-office", "v4-large-image"],
    );
    assert.deepEqual(
      proposal.containers.map((entry) => entry.class_name),
      ["LargePdfContainer", "LargeOfficeContainer", "LargeImageContainer"],
    );
    assert.ok(
      proposal.containers.every(
        (entry) =>
          entry.instance_type === "basic" &&
          entry.max_instances === 1 &&
          fs.existsSync(entry.image),
      ),
    );
    assert.ok(
      Object.values(proposal.inputHashes).every((value) =>
        /^[a-f0-9]{64}$/.test(value),
      ),
    );
    assert.doesNotMatch(
      JSON.stringify(proposal),
      /CLOUDFLARE_API_TOKEN|secret_text|MATERIAL_ORIGINALS/,
    );
  } finally {
    dispose();
  }
  assert.ok(directories.every((directory) => !fs.existsSync(directory)));
});

test("offline proposal refuses invalid or mismatched source before preparing contexts", async () => {
  await assert.rejects(
    prepareLargeContainerCandidate({ sourceSha: "bad" }),
    /Exact source SHA/,
  );
  await assert.rejects(
    prepareLargeContainerCandidate({
      sourceSha: "a".repeat(40),
      verifySource: () => "b".repeat(40),
    }),
    /does not match/,
  );
});
