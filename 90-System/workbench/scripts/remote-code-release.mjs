// Upload an undeployed code version while retaining the existing production
// asset collection. No local study import, asset manifest upload or D1 writes.
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { lease } from "../../cloud-backup/lease.mjs";
import { loadReviewedReleaseVerifier } from "./reviewed-release-loader.mjs";
import { prepareRetainedAssets } from "./retain-production-assets.mjs";
import {
  readProductionReleaseState,
  assertStagedRetainedState,
  assertSameRetainedState,
} from "./production-release-state.mjs";
import {
  readProductionTaskState,
  assertProductionTaskStateUnchanged,
} from "./production-task-preflight.mjs";
import {
  bindReviewedStagedBuild,
  verifyReviewedStagedBuild,
  assertReviewedStagedBuildCurrent,
  stagedEvidenceDigest,
} from "./staged-build-provenance.mjs";
import {
  readProductionResourceBindingObservation,
  readAndVerifyProductionResourceBindingDelta,
} from "./production-resource-metadata-reader.mjs";
import { assertReviewedResourceBindingDelta } from "./reviewed-resource-binding-delta.mjs";

function command(args, { capture = false } = {}) {
  const result = spawnSync(process.execPath, args, {
    env: process.env,
    ...(capture ? { encoding: "utf8" } : { stdio: "inherit" }),
  });
  if (capture) {
    process.stdout.write(result.stdout || "");
    process.stderr.write(result.stderr || "");
  }
  if (result.error || result.status !== 0)
    throw new Error(
      "Code release command failed: " + args.slice(0, 3).join(" "),
    );
  return result.stdout || "";
}

async function assertLease() {
  const owner = process.env.UNNC_LEASE_OWNER;
  if (!owner)
    throw new Error("Production code release requires the shared lease");
  await lease("renew", owner);
  await lease("assert", owner);
}

function versionSelectionConfig() {
  // No non-versioned settings, bindings or assets are supplied for selection.
  const configPath = ".sites-runtime/cloud/retained-version-config.json";
  fs.mkdirSync(".sites-runtime/cloud", { recursive: true });
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      name: "unncstudy-workbench",
      account_id: "b47e61f0f5f8d4c78c85f941a07ffa50",
      compatibility_date: "2026-05-15",
      workers_dev: false,
      preview_urls: false,
    }),
  );
  return configPath;
}

async function waitForMain(commit) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const fetch = spawnSync("git", ["fetch", "origin", "main"], {
      stdio: "inherit",
    });
    const head = spawnSync("git", ["rev-parse", "origin/main"], {
      encoding: "utf8",
    });
    if (fetch.status !== 0 || head.status !== 0)
      throw new Error("Cannot read the approved main head");
    if (head.stdout.trim() === commit) return;
    if (attempt % 8 === 0) await assertLease();
    console.log(
      "Candidate remains undeployed; waiting for the validated main merge",
    );
    await new Promise((resolve) => setTimeout(resolve, 15000));
  }
  throw new Error("Candidate was not merged; no traffic was changed");
}

// Server composition supplies the existing opaque B loader. No CLI/env flags
// install readers or bypass the original production lease/readback gates.
export async function publishReviewedRetainedProduction({
  reviewedLoader,
  ...options
} = {}) {
  const reviewedBuildVerifier = await loadReviewedReleaseVerifier(
    reviewedLoader,
    {
      expectedCommit: options.expectedCommit,
      expectedVersion: options.expectedVersion,
      stagedVersionId: options.stagedVersionId ?? null,
    },
  );
  return publishRetainedProduction({ ...options, reviewedBuildVerifier });
}

export async function publishRetainedProduction({
  build,
  patchConfig,
  verifyPublicRelease,
  expectedVersion,
  expectedCommit,
  waitForMainMerge = false,
  stageOnly = false,
  stagedBaseline = null,
  stagedVersionId = null,
  reviewedBuildVerifier = null,
  reviewedBindingDelta = null,
  assertPublishAction,
  refreshPublishAction,
}) {
  // No credential, lease, production body, upload or file read precedes this
  // server-owned gate. The accepted upload must already have independent review.
  const buildBinding = bindReviewedStagedBuild(reviewedBuildVerifier, {
    expectedCommit,
    expectedVersion,
    stagedVersionId,
  });
  if (
    assertPublishAction !== undefined &&
    typeof assertPublishAction !== "function"
  )
    throw new Error(
      "Synchronous publish action check unavailable; release closed",
    );
  if (
    refreshPublishAction !== undefined &&
    (typeof refreshPublishAction !== "function" ||
      typeof assertPublishAction !== "function")
  )
    throw new Error("Final publish action refresh unavailable; release closed");
  if (
    reviewedBindingDelta !== null &&
    (!reviewedBindingDelta ||
      typeof reviewedBindingDelta !== "object" ||
      Object.keys(reviewedBindingDelta).sort().join(",") !==
        "authority,proposal,reader" ||
      !reviewedBindingDelta.authority ||
      !reviewedBindingDelta.reader ||
      !reviewedBindingDelta.proposal)
  )
    throw new Error("Reviewed binding delta ports unavailable; release closed");
  if (
    (stagedBaseline === null) !== (stagedVersionId === null) ||
    (stagedVersionId !== null &&
      (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
        stagedVersionId,
      ) ||
        stageOnly))
  )
    throw new Error(
      "Staged deployment requires a valid paired baseline and version ID; no upload allowed",
    );
  await assertLease();
  const before = stagedBaseline || (await readProductionReleaseState());
  if (!stagedBaseline)
    before.protectedTaskState = await readProductionTaskState();
  // The staged JSON must carry the original validated task proof. Missing or
  // malformed proof is never reconstructed from whatever production has now.
  assertProductionTaskStateUnchanged(
    before.protectedTaskState,
    before.protectedTaskState,
  );
  if (reviewedBindingDelta) {
    const { proposal, reader } = reviewedBindingDelta;
    if (
      proposal.sourceCommit !== expectedCommit ||
      proposal.baselineSha256 !== stagedEvidenceDigest(before)
    )
      throw new Error(
        "Reviewed binding delta baseline mismatch; release closed",
      );
    const observed = await readProductionResourceBindingObservation(
      reader,
      before,
    );
    if (
      stagedEvidenceDigest(observed.preservedMetadata) !==
      stagedEvidenceDigest(proposal.preservedMetadata)
    )
      throw new Error(
        "Reviewed binding delta metadata changed; release closed",
      );
  }
  const deltaFor = async (state, phase) =>
    reviewedBindingDelta
      ? {
          ...(await readAndVerifyProductionResourceBindingDelta({
            ...reviewedBindingDelta,
            phase,
            state,
          })),
          candidateCommit: expectedCommit,
        }
      : {};
  const assertDeltaCurrent = (proof, phase) => {
    if (reviewedBindingDelta)
      assertReviewedResourceBindingDelta(proof.bindingDeltaProof, {
        sourceCommit: expectedCommit,
        baselineSha256: stagedEvidenceDigest(before),
        phase,
        actualMetadata: proof.bindingDeltaMetadata,
      });
  };
  console.log("Production retention baseline: " + JSON.stringify(before));
  let configPath = "dist/server/wrangler.json";
  let candidateVersionId = stagedVersionId;
  if (!candidateVersionId) {
    build();
    patchConfig();
    const frontend = prepareRetainedAssets(configPath);
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    if (
      config.assets ||
      config.unsafe?.metadata?.keep_assets !== true ||
      config.unsafe?.metadata?.assets?.config?.run_worker_first !== true ||
      Object.hasOwn(config.unsafe.metadata.assets, "jwt")
    )
      throw new Error("Retained asset upload/routing protection is incomplete");
    console.log(
      "Frontend modules: " +
        JSON.stringify({
          count: frontend.publicAssetCount,
          bytes: frontend.publicBytes,
          sha256: frontend.publicManifestSha256,
          keepAssets: true,
          assetManifestUpload: false,
          runWorkerFirst: true,
        }),
    );
    await assertLease();
    const output = command(
      [
        "node_modules/wrangler/bin/wrangler.js",
        "versions",
        "upload",
        "--config",
        configPath,
        "--message",
        "Approved code-only " + expectedVersion + " " + expectedCommit,
        "--tag",
        expectedVersion,
      ],
      { capture: true },
    );
    candidateVersionId = output
      .replace(/\x1b\[[0-9;]*m/g, "")
      .match(/(?:Worker )?Version ID:\s*([a-f0-9-]{36})/i)?.[1];
  } else {
    // versions deploy only selects an already-uploaded version. It must not
    // build/upload assets, update script settings, routes, crons or bindings.
    configPath = versionSelectionConfig();
  }
  if (!candidateVersionId)
    throw new Error(
      "Upload did not return a candidate version ID; no deployment requested",
    );
  const staged = await readProductionReleaseState({ candidateVersionId });
  const stagedDelta = await deltaFor(staged, "candidate");
  assertStagedRetainedState(before, staged, {
    candidateVersionId,
    ...stagedDelta,
  });
  const stagedBuildProof = await verifyReviewedStagedBuild(
    buildBinding,
    staged,
    {
      candidateVersionId,
    },
  );
  assertProductionTaskStateUnchanged(
    before.protectedTaskState,
    await readProductionTaskState(),
  );
  console.log(
    "UNDEPLOYED_CANDIDATE=" +
      JSON.stringify({
        versionId: candidateVersionId,
        commit: expectedCommit,
        staged,
      }),
  );
  if (stageOnly) {
    assertReviewedStagedBuildCurrent(buildBinding, stagedBuildProof, {
      candidateVersionId,
    });
    assertDeltaCurrent(stagedDelta, "candidate");
    if (process.env.GITHUB_OUTPUT)
      fs.appendFileSync(
        process.env.GITHUB_OUTPUT,
        "candidate_version_id=" +
          candidateVersionId +
          "\nbaseline=" +
          JSON.stringify(before) +
          "\n",
      );
    console.log(
      "Candidate upload verified; production traffic remains unchanged",
    );
    return;
  }
  // This gate deliberately requires a human/agent review of the staged result.
  // The authorized publisher moves main only after the full candidate CI passes.
  if (waitForMainMerge) await waitForMain(expectedCommit);
  const main = spawnSync("git", ["ls-remote", "origin", "refs/heads/main"], {
    encoding: "utf8",
  });
  if (main.status !== 0 || main.stdout.split(/\s+/)[0] !== expectedCommit)
    throw new Error(
      "The approved candidate is not the exact remote main head; no traffic changed",
    );
  await assertLease();
  const fresh = await readProductionReleaseState({ candidateVersionId });
  const freshDelta = await deltaFor(fresh, "candidate");
  assertStagedRetainedState(before, fresh, {
    candidateVersionId,
    ...freshDelta,
  });
  const freshBuildProof = await verifyReviewedStagedBuild(buildBinding, fresh, {
    candidateVersionId,
  });
  assertProductionTaskStateUnchanged(
    before.protectedTaskState,
    await readProductionTaskState(),
  );
  // Refresh the independent approval after every task/content await. A STOP,
  // moved pin or changed action must close before any candidate traffic cut.
  if (refreshPublishAction) {
    const refreshed = await refreshPublishAction();
    if (refreshed !== undefined && refreshed !== true)
      throw new Error("Final publish action refresh failed; release closed");
  }
  // No await follows these final synchronous lifetime and identity checks.
  assertReviewedStagedBuildCurrent(buildBinding, freshBuildProof, {
    candidateVersionId,
  });
  assertDeltaCurrent(freshDelta, "candidate");
  if (assertPublishAction) {
    const accepted = assertPublishAction();
    if (accepted !== undefined && accepted !== true)
      throw new Error(
        "Synchronous publish action check failed; release closed",
      );
  }
  command([
    "node_modules/wrangler/bin/wrangler.js",
    "versions",
    "deploy",
    candidateVersionId + "@100%",
    "--config",
    configPath,
    "--yes",
  ]);
  // Only an acknowledged candidate deployment can enter rollback. Preflight,
  // staged protection, main/lease failures and an uncertain deploy never do.
  try {
    await verifyPublicRelease();
    const after = await readProductionReleaseState({
      expectedPublicBuild: { version: expectedVersion, commit: expectedCommit },
    });
    if (after.activeVersionId !== candidateVersionId)
      throw new Error(
        "Active deployment is not the exact staged Worker version",
      );
    const appliedDelta = await deltaFor(after, "applied");
    assertSameRetainedState(before, after, {
      candidateCommit: expectedCommit,
      candidateVersion: expectedVersion,
      ...appliedDelta,
    });
    assertProductionTaskStateUnchanged(
      before.protectedTaskState,
      await readProductionTaskState(),
    );
    assertDeltaCurrent(appliedDelta, "applied");
    console.log("Production retained state verified: " + JSON.stringify(after));
  } catch (releaseError) {
    console.log(
      "RETAINED_RELEASE_STATUS=" +
        JSON.stringify({
          status: "verification-failed",
          candidateVersionId,
        }),
    );
    try {
      await assertLease();
      const rollbackConfig = versionSelectionConfig();
      command([
        "node_modules/wrangler/bin/wrangler.js",
        "versions",
        "deploy",
        before.activeVersionId + "@100%",
        "--config",
        rollbackConfig,
        "--yes",
      ]);
      const rolledBack = await readProductionReleaseState({
        candidateVersionId,
        expectedPublicBuild: {
          version: before.publicVersion,
          commit: before.publicCommit,
        },
      });
      const rollbackDelta = await deltaFor(rolledBack, "candidate");
      assertStagedRetainedState(before, rolledBack, {
        candidateVersionId,
        ...rollbackDelta,
      });
      assertProductionTaskStateUnchanged(
        before.protectedTaskState,
        await readProductionTaskState(),
      );
      assertDeltaCurrent(rollbackDelta, "candidate");
      console.log(
        "RETAINED_RELEASE_STATUS=" +
          JSON.stringify({
            status: "rollback-verified",
            activeVersionId: before.activeVersionId,
            version: rolledBack.publicVersion,
            commit: rolledBack.publicCommit,
          }),
      );
    } catch {
      console.log(
        "RETAINED_RELEASE_STATUS=" +
          JSON.stringify({
            status: "rollback-unverified",
            candidateVersionId,
          }),
      );
      const error = new Error(
        "Release verification failed and rollback could not be safely verified; production state requires manual review",
      );
      error.code = "RETAINED_ROLLBACK_UNVERIFIED";
      throw error;
    }
    throw releaseError;
  }
}
