import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { requireDispatch } from "./release-backup.mjs";
import { readActiveVersion } from "./release-retained-upload.mjs";
import { inspectLargeUploadResourceBindings } from "./large-upload-resource-check.mjs";
import { runLargePrivateHealth } from "./run-large-private-health.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { reconcileLargeHealth } from "./large-release-interlock.mjs";
import { verifyLargeContainerApplications } from "./large-release-cloudflare-adapter.mjs";

// The same lease and workflow concurrency as ordinary deployment prevent a
// health probe from racing a release. This does not create or select a version.
export async function runLargeHealthRelease({
  env = process.env,
  lock = lease,
  active = readActiveVersion,
  probe = runLargePrivateHealth,
  reconcile = reconcileLargeHealth,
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
    const check = inspectLargeUploadResourceBindings(before.version);
    if (
      !check.bindingsReady ||
      !check.switchesDisabled ||
      before.version.annotations?.["workers/message"] !==
        `UNNC Study 1.1 ${sha}`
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
      sha,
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
