// Minimal trusted composition: selected existing handles only. No credentials,
// key generation, module discovery, resource provisioning or default runtime.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { verifyTestedBuild } from "./release-tested-build.mjs";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fail = () => {
  throw Object.assign(
    new Error(
      "Verified personal release runtime unavailable; no production action started",
    ),
    { code: "PERSONAL_RUNTIME_UNAVAILABLE" },
  );
};
export function createReviewedPersonalReleaseProvider({
  runtime,
  root = process.cwd(),
  evidence = "outputs/release-build/regression/build.json",
  artifact = "outputs/release-build/workbench-build.tar.gz",
} = {}) {
  if (
    !runtime ||
    typeof runtime.assertResources !== "function" ||
    typeof runtime.verifySource !== "function" ||
    !runtime.backup ||
    typeof runtime.backup.captureAndRestore !== "function" ||
    typeof runtime.backup.verify !== "function"
  )
    fail();
  const names = [
    "readMaintenance",
    "freeze",
    "assertFrozen",
    "prepareMigration",
    "deploy",
    "verifyPublished",
    "restoreMaintenance",
    "retainFailure",
  ];
  if (names.some((n) => typeof runtime[n] !== "function")) fail();
  const methods = Object.fromEntries(
    names.map((n) => [n, runtime[n].bind(runtime)]),
  );
  const assertResources = runtime.assertResources.bind(runtime),
    verifySource = runtime.verifySource.bind(runtime),
    backup = runtime.backup,
    backupOperationId = runtime.backupOperationId;
  root = path.resolve(root);
  const artifactFile = path.resolve(root, artifact),
    evidenceFile = path.resolve(root, evidence);
  if (
    !artifactFile.startsWith(root + path.sep) ||
    !evidenceFile.startsWith(root + path.sep)
  )
    fail();
  return Object.freeze({
    ...methods,
    backup,
    backupOperationId,
    async verifyCandidate(binding) {
      await assertResources(binding);
      const ci = await verifySource(binding);
      if (
        ci?.sha !== binding.sourceRevision ||
        ci.tree !== binding.sourceTree ||
        ci.artifactSha256 !== binding.artifactSha256 ||
        ci.buildEvidenceSha256 !== digest(fs.readFileSync(evidenceFile)) ||
        !["full", "targeted-linux", "targeted-main"].includes(
          ci.validationScope,
        ) ||
        !Number.isSafeInteger(ci.runId) ||
        ci.runId <= 0 ||
        !Number.isSafeInteger(ci.artifactId) ||
        ci.artifactId <= 0
      )
        fail();
      verifyTestedBuild({
        sha: binding.sourceRevision,
        tree: binding.sourceTree,
        root,
        evidence: evidenceFile,
      });
      const stat = fs.lstatSync(artifactFile);
      if (!stat.isFile() || stat.isSymbolicLink()) fail();
      if (digest(fs.readFileSync(artifactFile)) !== binding.artifactSha256)
        fail();
      return {
        sourceRevision: binding.sourceRevision,
        sourceTree: binding.sourceTree,
        artifactSha256: binding.artifactSha256,
      };
    },
  });
}
