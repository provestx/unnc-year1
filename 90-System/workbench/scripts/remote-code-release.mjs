// Retain the production asset collection without local study/asset imports.
// The operator path runs its separately approved additive migration callback.
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { lease } from "../../cloud-backup/lease.mjs";
import { loadReviewedReleaseVerifier } from "./reviewed-release-loader.mjs";
import { prepareRetainedAssets } from "./retain-production-assets.mjs";
import { uploadRetainedCodeVersion } from "./upload-retained-code-version.mjs";
import { inspectReviewedResourceBindingDelta } from "./reviewed-resource-binding-delta.mjs";
import {
  readAndVerifyProductionResourceBindingDelta,
  readProductionResourceBindingObservation,
} from "./production-resource-metadata-reader.mjs";
import {
  readProductionReleaseState,
  assertStagedRetainedState,
  assertSameRetainedState,
  assertRetainedRollback,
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

function assertMain(commit) {
  const main = spawnSync("git", ["ls-remote", "origin", "refs/heads/main"], {
    encoding: "utf8",
  });
  if (main.status !== 0 || main.stdout.split(/\s+/)[0] !== commit)
    throw new Error(
      "The approved candidate is not the exact remote main head; no traffic changed",
    );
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

// Operator-only B path. The existing C select-only API below retains its
// opaque build proof; this entry consumes the existing independent B actions.
async function inspectBindingActions({ authority, proposal }) {
  const checks = [];
  for (const phase of ["candidate", "applied"])
    checks.push(
      await inspectReviewedResourceBindingDelta(authority, { proposal, phase }),
    );
  return () => checks.forEach((assertCurrent) => assertCurrent());
}

export async function publishOperatorRetainedProduction({
  bindingDelta,
  migrate,
  assertLease: checkedLease,
  request,
  ...options
} = {}) {
  if (
    !bindingDelta ||
    !/^[a-f0-9]{40}$/.test(options.expectedCommit ?? "") ||
    typeof migrate !== "function" ||
    typeof checkedLease !== "function" ||
    typeof request !== "function" ||
    options.stagedVersionId ||
    options.stagedBaseline ||
    options.stageOnly ||
    options.waitForMainMerge ||
    bindingDelta?.proposal?.sourceCommit !== options.expectedCommit
  )
    throw new Error("Operator retained release unavailable; release closed");
  const assertActionsCurrent = await inspectBindingActions(bindingDelta);
  assertActionsCurrent();
  return releaseRetainedProduction(options, {
    bindingDelta,
    migrate,
    assertLease: checkedLease,
    request,
  });
}

export async function publishRetainedProduction(options) {
  return releaseRetainedProduction(options);
}

async function releaseRetainedProduction(
  {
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
  },
  operator = null,
) {
  // The C API keeps its independently reviewed upload gate. The operator B
  // entry already inspected both independent binding actions before reaching it.
  const buildBinding = operator
    ? null
    : bindReviewedStagedBuild(reviewedBuildVerifier, {
        expectedCommit,
        expectedVersion,
        stagedVersionId,
      });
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
  const checkLease = operator?.assertLease ?? assertLease;
  const delta = async (state, phase) => {
    if (!operator) return {};
    if (
      phase === "candidate" &&
      (state.candidateBuild?.versionId !== state.latestVersionId ||
        state.candidateBuild.tag !== expectedVersion ||
        state.candidateBuild.message !==
          "Approved code-only " + expectedVersion + " " + expectedCommit)
    )
      throw new Error("Candidate version readback mismatch; release closed");
    return {
      candidateCommit: expectedCommit,
      ...(await readAndVerifyProductionResourceBindingDelta({
        ...operator.bindingDelta,
        state,
        phase,
      })),
    };
  };
  await checkLease();
  const before = stagedBaseline || (await readProductionReleaseState());
  if (!stagedBaseline)
    before.protectedTaskState = await readProductionTaskState();
  // The staged JSON must carry the original validated task proof. Missing or
  // malformed proof is never reconstructed from whatever production has now.
  assertProductionTaskStateUnchanged(
    before.protectedTaskState,
    before.protectedTaskState,
  );
  if (
    operator &&
    (stagedEvidenceDigest(before) !==
      operator.bindingDelta.proposal.baselineSha256 ||
      stagedEvidenceDigest(
        (
          await readProductionResourceBindingObservation(
            operator.bindingDelta.reader,
            before,
          )
        ).preservedMetadata,
      ) !==
        stagedEvidenceDigest(operator.bindingDelta.proposal.preservedMetadata))
  )
    throw new Error("Approved production baseline changed; release closed");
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
    if (operator) {
      assertMain(expectedCommit);
      await operator.migrate();
      assertProductionTaskStateUnchanged(
        before.protectedTaskState,
        await readProductionTaskState(),
      );
      candidateVersionId = await uploadRetainedCodeVersion({
        configPath,
        before,
        expectedCommit,
        expectedVersion,
        request: operator.request,
        beforeUpload: async () => {
          await checkLease();
          assertMain(expectedCommit);
          const current = await readProductionReleaseState();
          current.protectedTaskState = await readProductionTaskState();
          if (stagedEvidenceDigest(current) !== stagedEvidenceDigest(before))
            throw new Error("Production changed before upload; release closed");
          return inspectBindingActions(operator.bindingDelta);
        },
      });
    } else {
      await checkLease();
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
    }
  } else {
    // versions deploy only selects an already-uploaded version. It must not
    // build/upload assets, update script settings, routes, crons or bindings.
    configPath = versionSelectionConfig();
  }
  if (!candidateVersionId)
    throw new Error(
      "Upload did not return a candidate version ID; no deployment requested",
    );
  if (operator) configPath = versionSelectionConfig();
  const staged = await readProductionReleaseState({ candidateVersionId });
  assertStagedRetainedState(before, staged, {
    candidateVersionId,
    ...(await delta(staged, "candidate")),
  });
  const stagedBuildProof = operator
    ? null
    : await verifyReviewedStagedBuild(buildBinding, staged, {
        candidateVersionId,
      });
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
  assertMain(expectedCommit);
  await checkLease();
  const fresh = await readProductionReleaseState({ candidateVersionId });
  const freshDelta = await delta(fresh, "candidate");
  assertStagedRetainedState(before, fresh, {
    candidateVersionId,
    ...freshDelta,
  });
  const freshBuildProof = operator
    ? null
    : await verifyReviewedStagedBuild(buildBinding, fresh, {
        candidateVersionId,
      });
  assertProductionTaskStateUnchanged(
    before.protectedTaskState,
    await readProductionTaskState(),
  );
  // The final async task read may consume the remaining approval lifetime.
  // Recheck synchronously immediately before selecting any traffic.
  if (operator) {
    const assertActionsCurrent = await inspectBindingActions(
      operator.bindingDelta,
    );
    assertActionsCurrent();
    assertStagedRetainedState(before, fresh, {
      candidateVersionId,
      ...freshDelta,
    });
  } else
    assertReviewedStagedBuildCurrent(buildBinding, freshBuildProof, {
      candidateVersionId,
    });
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
    assertSameRetainedState(before, after, {
      candidateCommit: expectedCommit,
      candidateVersion: expectedVersion,
      ...(await delta(after, "applied")),
    });
    assertProductionTaskStateUnchanged(
      before.protectedTaskState,
      await readProductionTaskState(),
    );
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
      await checkLease();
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
      if (operator) {
        assertRetainedRollback(before, rolledBack, { candidateVersionId });
        const metadata = await readProductionResourceBindingObservation(
          operator.bindingDelta.reader,
          rolledBack,
        );
        if (
          stagedEvidenceDigest(metadata.preservedMetadata) !==
          stagedEvidenceDigest(operator.bindingDelta.proposal.preservedMetadata)
        )
          throw new Error("Rollback retained settings changed");
      } else
        assertStagedRetainedState(before, rolledBack, { candidateVersionId });
      assertProductionTaskStateUnchanged(
        before.protectedTaskState,
        await readProductionTaskState(),
      );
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
