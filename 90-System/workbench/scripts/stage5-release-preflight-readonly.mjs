import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

// Pinned review metadata only. No environment credential discovery, network,
// application/DB imports, SQL execution, provisioning or deployment is allowed.
export const PINNED_SOURCE = "6b55bfe7ed7a3a352ebebf31a478291d53f6da45";
export const REVIEW_FILES = Object.freeze([
  ".github/workflows/publish-site.yml",
  ".github/workflows/workbench-format.yml",
  ".github/workflows/workbench-regression.yml",
  "90-System/workbench/.openai/hosting.json",
  "90-System/workbench/package.json",
  "90-System/workbench/package-lock.json",
  "90-System/workbench/CHANGELOG.md",
  "90-System/workbench/vite.config.ts",
  "90-System/workbench/build/version-plugin.mjs",
  "90-System/workbench/lib/app-routes.mjs",
  "90-System/workbench/lib/stage2-contracts.ts",
  "90-System/workbench/lib/access/release-maintenance.ts",
  "90-System/workbench/lib/access/owner-rollback.ts",
  "90-System/workbench/cloud/worker.ts",
  "90-System/workbench/cloud/handler.ts",
  "90-System/workbench/cloud/stage2-runtime.ts",
  "90-System/workbench/cloud/stage2-modules.ts",
  "90-System/workbench/cloud/access/release-maintenance.ts",
  "90-System/workbench/cloud/access/owner-rollback.ts",
  "90-System/workbench/cloud/intake/adapters.ts",
  "90-System/workbench/scripts/stage5-release-plan.mjs",
  "90-System/workbench/scripts/stage3-schema-plan.mjs",
  "90-System/workbench/scripts/browser-regression.mjs",
  "90-System/workbench/scripts/release-version.mjs",
  "90-System/workbench/scripts/migrate-cloud.mjs",
  "90-System/workbench/scripts/patch-production-config.mjs",
  "90-System/workbench/scripts/publish-cloud.mjs",
  "90-System/workbench/scripts/remote-code-release.mjs",
  "90-System/workbench/scripts/production-release-state.mjs",
  "90-System/workbench/scripts/production-entry-verification.mjs",
  "90-System/workbench/scripts/retain-production-assets.mjs",
  "90-System/workbench/cloud/migrations/stage2-drafts/0006-stage2-identity-audit.sql",
  "90-System/workbench/cloud/migrations/stage2-drafts/0007-stage2-materials.sql",
  "90-System/workbench/cloud/migrations/stage2-drafts/0008-stage2-intake-sharing.sql",
  "90-System/workbench/cloud/migrations/stage3-drafts/0009-private-learning.sql",
  "90-System/workbench/cloud/migrations/stage3-drafts/0010-owner-material-lifecycle.sql",
  "90-System/workbench/cloud/migrations/stage3-drafts/0011-release-maintenance.sql",
  "90-System/workbench/docs/stage5-morning-handoff-20261013.md",
  "90-System/workbench/docs/stage5-release-maintenance.md",
  "90-System/workbench/docs/stage5-owner-rollback.md",
]);
const repository = fileURLToPath(new URL("../../..", import.meta.url));
const manifestPath = fileURLToPath(
  new URL(
    "../docs/evidence/stage5-release-preflight-20261013.json",
    import.meta.url,
  ),
);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fail = (message) => {
  throw new Error(message);
};

function readRegularFile(filename) {
  if (
    !fs.lstatSync(filename).isFile() ||
    fs.realpathSync(filename) !== path.resolve(filename)
  )
    fail("Regular review file without symlinks required");
  return fs.readFileSync(filename);
}

export function verifyPreflight(manifest, sourceRevision) {
  if (sourceRevision !== PINNED_SOURCE)
    fail("This review accepts only its exact pinned source SHA");
  if (
    manifest?.schemaVersion !== "unnc-stage5-release-preflight-v1" ||
    manifest.sourceRevision !== PINNED_SOURCE ||
    manifest.mode !== "dry_run_readonly_metadata" ||
    manifest.productionExecution !== false ||
    manifest.releaseReady !== false ||
    manifest.integrationOwner !== "01a12fd6-bfb0-76a7-bb96-4a396b7860dc"
  )
    fail("Review identity or non-execution boundary is invalid");
  const rows = manifest.sources;
  if (
    !Array.isArray(rows) ||
    rows.length !== REVIEW_FILES.length ||
    new Set(rows.map((row) => row.path)).size !== REVIEW_FILES.length ||
    rows.some((row) => !REVIEW_FILES.includes(row.path))
  )
    fail("Exact review file coverage required");
  for (const relative of REVIEW_FILES) {
    const row = rows.find((item) => item.path === relative);
    if (!/^[a-f0-9]{64}$/.test(row.sha256 ?? ""))
      fail("Review digest is invalid");
    let fixed;
    try {
      fixed = execFileSync("git", ["show", `${PINNED_SOURCE}:${relative}`], {
        cwd: repository,
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5000,
        maxBuffer: 4 * 1024 * 1024,
      });
    } catch {
      fail("Pinned Git source unavailable");
    }
    if (
      digest(fixed) !== row.sha256 ||
      !fixed.equals(readRegularFile(path.join(repository, relative)))
    )
      fail(`Review source drift: ${relative}`);
  }
  const packagePath = path.join(repository, "90-System/workbench/package.json");
  const lockPath = path.join(
    repository,
    "90-System/workbench/package-lock.json",
  );
  const pkg = JSON.parse(readRegularFile(packagePath));
  const lock = JSON.parse(readRegularFile(lockPath));
  if (
    pkg.version !== "1.0.0" ||
    lock.version !== "1.0.0" ||
    lock.packages?.[""].version !== "1.0.0" ||
    manifest.productVersion !== "1.0"
  )
    fail("Product/package/lock version mismatch");
  const requiredBlockers = ["B1", "B2", "B3", "B4", "B5", "B6"];
  if (
    !Array.isArray(manifest.blockers) ||
    manifest.blockers.length !== requiredBlockers.length ||
    new Set(manifest.blockers.map((gate) => gate.id)).size !==
      requiredBlockers.length ||
    manifest.blockers.some(
      (gate) =>
        !requiredBlockers.includes(gate.id) ||
        gate.status !== "blocked" ||
        typeof gate.summary !== "string" ||
        !gate.summary.trim(),
    )
  )
    fail("This pinned review cannot clear or omit release blockers");
  if (
    manifest.github?.sourceRevision !== PINNED_SOURCE ||
    manifest.github?.allEventsWorkflowRunCount !== 1 ||
    manifest.github?.runs?.[0]?.id !== 38315143640 ||
    manifest.github?.runs?.[0]?.conclusion !== "success" ||
    manifest.github?.runs?.[0]?.coverage !== "formatting_only"
  )
    fail("Pinned CI snapshot is invalid");
  return {
    schemaVersion: manifest.schemaVersion,
    sourceRevision: PINNED_SOURCE,
    mode: manifest.mode,
    metadataVerified: true,
    sourceFilesVerified: REVIEW_FILES.length,
    remoteSnapshotRefreshed: false,
    runtimeTestsExecuted: false,
    productionExecution: false,
    releaseReady: false,
    blockers: manifest.blockers.map(({ id, summary }) => ({ id, summary })),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 2 || args[0] !== "--source")
      fail(
        "Usage: node scripts/stage5-release-preflight-readonly.mjs --source <pinned SHA>",
      );
    const result = verifyPreflight(
      JSON.parse(readRegularFile(manifestPath)),
      args[1],
    );
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    // Metadata verification does not authorize or certify a production release.
    process.exitCode = 75;
  } catch (error) {
    process.stderr.write(`Read-only preflight rejected: ${error.message}\n`);
    process.exitCode = 2;
  }
}
