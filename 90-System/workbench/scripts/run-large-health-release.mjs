import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { requireDispatch } from "./release-backup.mjs";
import { readActiveVersion } from "./release-retained-upload.mjs";
import { inspectLargeUploadResourceBindings } from "./large-upload-resource-check.mjs";
import { runLargePrivateHealth } from "./run-large-private-health.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { reconcileLargeHealth } from "./large-release-interlock.mjs";
import { largeReleaseCheckpointKey } from "./large-release-interlock.mjs";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { closedWorkerSource } from "./large-closed-source.mjs";
import { verifyLargeContainerApplications } from "./large-release-cloudflare-adapter.mjs";

// The same lease and workflow concurrency as ordinary deployment prevent a
// health probe from racing a release. This does not create or select a version.
export async function runLargeHealthRelease({
  env = process.env,
  lock = lease,
  active = readActiveVersion,
  probe = runLargePrivateHealth,
  reconcile = reconcileLargeHealth,
  query = d1,
  closedSource = closedWorkerSource,
} = {}) {
  requireDispatch(env);
  const sha = env.GITHUB_SHA;
  if (!/^[a-f0-9]{40}$/.test(sha ?? ""))
    throw Error("Exact workflow source required");
  const owner = `large-health:${randomUUID()}`;
  const acquired = await lock("acquire", owner);
  if (!acquired.held)
    throw Error("Another production operation holds the study lease");
  try {
    const before = await active();
    const rows = await query("SELECT payload FROM task_sync_state WHERE id=?", [
      largeReleaseCheckpointKey,
    ]);
    if (!Array.isArray(rows?.results) || rows.results.length > 1)
      throw Error("Large checkpoint unavailable");
    let workerSha = sha;
    if (rows.results.length) {
      let checkpoint;
      try {
        checkpoint = JSON.parse(rows.results[0].payload);
      } catch {
        throw Error("Large checkpoint invalid");
      }
      workerSha = closedSource(checkpoint, sha);
      if (checkpoint.candidateVersionId !== before.id)
        throw Error("Active candidate changed");
    }
    const check = inspectLargeUploadResourceBindings(before.version);
    if (
      !check.bindingsReady ||
      !check.switchesDisabled ||
      before.version.annotations?.["workers/message"] !==
        `UNNC Study 1.1 ${workerSha}`
    )
      throw Error("Active closed candidate and source not confirmed");
    await lock("assert", owner);
    const result = await probe();
    if (
      result?.allPrivateContainersReady !== true ||
      result.uploadEnabled !== false ||
      result.fullUploadVerified !== false
    )
      throw Error("Private container health not confirmed");
    await lock("assert", owner);
    const after = await active();
    if (after.id !== before.id)
      throw Error("Active version changed during health check");
    await reconcile({
      owner,
      sha: workerSha,
      active: after,
      verifyApps: verifyLargeContainerApplications,
      readActive: active,
    });
    return {
      allPrivateContainersReady: true,
      featureEnabled: false,
      fullUploadVerified: false,
    };
  } finally {
    await lock("release", owner);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(JSON.stringify(await runLargeHealthRelease()));
  } catch {
    console.error(
      "Private container health could not be confirmed; no version was selected or upload enabled.",
    );
    process.exitCode = 1;
  }
}
