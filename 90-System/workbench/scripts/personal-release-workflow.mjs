import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { cloudflare, requireDispatch } from "./release-backup.mjs";
import { inspectPersonalReleasePrerequisites } from "./personal-release-preflight.mjs";
import {
  createPersonalReleaseWorkflowRuntime,
  missingPersonalRuntimeHandles,
} from "./personal-release-runtime.mjs";
import { publishPersonalMaterialsRelease } from "./release-1-1.mjs";
import { personalReleaseTargets as target } from "./personal-release-targets.mjs";
const stages = new Set([
  "verify-candidate",
  "read-original-maintenance",
  "freeze-writers",
  "protect-and-restore",
  "prepare-migration",
  "migrate-0013",
  "deploy-tested-artifact",
  "read-only-verification",
  "restore-original-maintenance",
]);
export function personalWorkflowFailure(error) {
  const nativeMissing = error?.code === "PERSONAL_NATIVE_HANDLES_MISSING";
  const result = {
    code: nativeMissing ? error.code : "PERSONAL_WORKFLOW_CLOSED",
    productionState: "not-confirmed",
    automaticRetry: false,
  };
  if (nativeMissing && Array.isArray(error.missing))
    result.missing = error.missing.filter((name) =>
      [
        "resources",
        "maintenance",
        "protection",
        "migration",
        "backupOperationId",
      ].includes(name),
    );
  if (error?.code === "PERSONAL_RELEASE_CLOSED" && stages.has(error.stage)) {
    result.stage = error.stage;
    if (["closed", "unconfirmed"].includes(error.maintenance))
      result.maintenance = error.maintenance;
  }
  return result;
}
export async function runPersonalReleaseWorkflow({
  mode,
  expectedSha,
  root = process.cwd(),
  env = process.env,
  read = cloudflare,
  handles,
  publication,
  publish = publishPersonalMaterialsRelease,
  checkout = () =>
    execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
} = {}) {
  requireDispatch(env);
  if (
    env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
    !/^[a-f0-9]{40}$/.test(expectedSha ?? "") ||
    expectedSha !== env.GITHUB_SHA ||
    checkout() !== expectedSha ||
    !["preflight", "publish"].includes(mode)
  )
    throw Error("PERSONAL_WORKFLOW_SOURCE_MISMATCH");
  if (mode === "preflight") {
    const observation = await inspectPersonalReleasePrerequisites({ read });
    return {
      ...observation,
      sourceRevision: expectedSha,
      nativeHandlesMissing: missingPersonalRuntimeHandles(handles),
      readyToPublish: false,
    };
  }
  // A shell dispatch has no native key/guard/root handles. Reject before any
  // read/lease/backup/migration until a reviewed server composition supplies them.
  const runtime = createPersonalReleaseWorkflowRuntime({
    handles,
    root,
    publication,
  });
  const manifest = JSON.parse(
    fs.readFileSync(
      path.join(root, "outputs/release-build/regression/build.json"),
      "utf8",
    ),
  );
  const { createHash } = await import("node:crypto");
  const digest = createHash("sha256")
    .update(
      fs.readFileSync(
        path.join(root, "outputs/release-build/workbench-build.tar.gz"),
      ),
    )
    .digest("hex");
  if (
    manifest.actualCheckout !== env.RELEASE_SOURCE_SHA ||
    manifest.gitTree !== env.RELEASE_SOURCE_TREE
  )
    throw Error("PERSONAL_WORKFLOW_BUILD_MISMATCH");
  return publish({
    runtime,
    root,
    sourceRevision: env.RELEASE_SOURCE_SHA,
    sourceTree: env.RELEASE_SOURCE_TREE,
    artifactSha256: digest,
    runId: `${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`,
    resourceIds: {
      database: target.databaseId,
      restoreDatabase: target.restoreDatabaseId,
    },
    restoreOriginalMaintenance:
      env.RELEASE_REOPEN_AFTER_VERIFICATION === "true",
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const output = process.env.PERSONAL_PREFLIGHT_OUTPUT;
  try {
    const result = await runPersonalReleaseWorkflow({
      mode: process.argv[2],
      expectedSha: process.env.EXPECTED_RELEASE_SHA,
    });
    // Result contains only selected booleans/identifiers, never provider bodies.
    if (output && process.argv[2] === "preflight")
      fs.writeFileSync(output, JSON.stringify(result, null, 2) + "\n", {
        mode: 0o600,
      });
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(JSON.stringify(personalWorkflowFailure(error)));
    process.exitCode = 1;
  }
}
