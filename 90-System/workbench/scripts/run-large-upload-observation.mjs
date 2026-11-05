// User-dispatched inspection of an unknown Worker upload. This records an
// observation but deliberately never authorizes another upload or deployment.
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { requireDispatch, wrangler } from "./release-backup.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { verifyMain } from "./run-large-provision-release.mjs";
import { largeReleaseCloudflareAdapter } from "./large-release-cloudflare-adapter.mjs";
import { recordUnknownUploadObservation } from "./large-release-interlock.mjs";
import {
  verifyLargeRegistryImagesWithTemporaryRead,
  issueTemporaryRegistryRead,
} from "./verify-large-registry-images.mjs";
import { verifyLargeApplicationNamesAvailable } from "./large-container-inventory.mjs";
export async function runLargeUploadObservation({
  env = process.env,
  lock = lease,
  query = d1,
  verifyMainSource = (sha) => verifyMain(sha, env),
  isAncestor = (oldSha, currentSha) => {
    try {
      execFileSync("git", ["merge-base", "--is-ancestor", oldSha, currentSha], {
        stdio: "ignore",
      });
      return true;
    } catch {
      return false;
    }
  },
  readState,
  verifyImages,
  verifyContainers,
} = {}) {
  requireDispatch(env);
  const current = env.GITHUB_SHA,
    sha = env.EXPECTED_RELEASE_SHA,
    expectedRunId = env.FAILED_PROVISION_RUN_ID,
    expectedActiveVersion = env.EXPECTED_ACTIVE_VERSION;
  if (
    !/^[a-f0-9]{40}$/.test(current ?? "") ||
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
    !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? "") ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    !env.GH_TOKEN ||
    !isAncestor(sha, current)
  )
    throw Error("Exact source history unavailable");
  await verifyMainSource(current);
  const owner = `large-observe:${randomUUID()}`,
    acquired = await lock("acquire", owner);
  if (!acquired.held) throw Error("Shared lease unavailable");
  try {
    const runtimeEnv = { ...env, UNNC_LEASE_OWNER: owner };
    const read =
      readState ??
      largeReleaseCloudflareAdapter({
        env: runtimeEnv,
        checkpoint: async () => {
          throw Error("Unexpected checkpoint write");
        },
        verifySource: async () => {},
      }).readState;
    const images =
      verifyImages ??
      ((refs) =>
        verifyLargeRegistryImagesWithTemporaryRead(refs, {
          issue: () => issueTemporaryRegistryRead({ runWrangler: wrangler }),
        }));
    const containers =
      verifyContainers ?? (() => verifyLargeApplicationNamesAvailable());
    return await recordUnknownUploadObservation({
      query,
      owner,
      runId: env.GITHUB_RUN_ID,
      sha,
      expectedActiveVersion,
      expectedRunId,
      readState: read,
      verifySource: async (expected) => {
        if (expected !== sha || !isAncestor(sha, current))
          throw Error("Source history changed");
        await verifyMainSource(current);
      },
      verifyImages: images,
      verifyContainers: containers,
    });
  } finally {
    await lock("release", owner);
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(JSON.stringify(await runLargeUploadObservation()));
  } catch {
    console.error(
      "Upload observation not confirmed; checkpoint remains blocked and no upload was retried.",
    );
    process.exitCode = 1;
  }
}
