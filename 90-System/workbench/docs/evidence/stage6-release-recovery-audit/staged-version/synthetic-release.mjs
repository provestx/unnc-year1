// <define:process.env>
var define_process_env_default = { UNNC_LEASE_OWNER: "synthetic-offline-audit" };

// audit:synthetic-audit-runtime
var runtime;
function setRuntime(value) {
  runtime = value;
}
function getRuntime() {
  if (!runtime) throw new Error("Missing synthetic runtime");
  return runtime;
}

// audit:node:fs
var node_fs_default = { mkdirSync: (...a) => getRuntime().mkdir(...a), writeFileSync: (...a) => getRuntime().write(...a), readFileSync: () => getRuntime().forbidden(), appendFileSync: () => getRuntime().forbidden() };

// audit:node:child_process
var spawnSync = (...a) => getRuntime().spawn(...a);

// audit:../../cloud-backup/lease.mjs
var lease = (...a) => getRuntime().lease(...a);

// audit:./retain-production-assets.mjs
var prepareRetainedAssets = () => getRuntime().forbidden();

// audit:./production-release-state.mjs
var readProductionReleaseState = (...a) => getRuntime().readState(...a);
var assertStagedRetainedState = (...a) => getRuntime().assertStaged(...a);
var assertSameRetainedState = (...a) => getRuntime().assertSame(...a);

// audit:./production-task-preflight.mjs
var readProductionTaskState = () => getRuntime().readTaskState();
var assertProductionTaskStateUnchanged = (...a) => getRuntime().assertTaskState(...a);

// 90-System/workbench/scripts/remote-code-release.mjs
function command(args, { capture = false } = {}) {
  const result = spawnSync("synthetic-node", args, {
    env: define_process_env_default,
    ...capture ? { encoding: "utf8" } : { stdio: "inherit" }
  });
  if (capture) {
    process.stdout.write(result.stdout || "");
    process.stderr.write(result.stderr || "");
  }
  if (result.error || result.status !== 0)
    throw new Error(
      "Code release command failed: " + args.slice(0, 3).join(" ")
    );
  return result.stdout || "";
}
async function assertLease() {
  const owner = define_process_env_default.UNNC_LEASE_OWNER;
  if (!owner)
    throw new Error("Production code release requires the shared lease");
  await lease("renew", owner);
  await lease("assert", owner);
}
function versionSelectionConfig() {
  const configPath = ".sites-runtime/cloud/retained-version-config.json";
  node_fs_default.mkdirSync(".sites-runtime/cloud", { recursive: true });
  node_fs_default.writeFileSync(
    configPath,
    JSON.stringify({
      name: "unncstudy-workbench",
      account_id: "b47e61f0f5f8d4c78c85f941a07ffa50",
      compatibility_date: "2026-05-15",
      workers_dev: false,
      preview_urls: false
    })
  );
  return configPath;
}
async function waitForMain(commit) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const fetch = spawnSync("git", ["fetch", "origin", "main"], {
      stdio: "inherit"
    });
    const head = spawnSync("git", ["rev-parse", "origin/main"], {
      encoding: "utf8"
    });
    if (fetch.status !== 0 || head.status !== 0)
      throw new Error("Cannot read the approved main head");
    if (head.stdout.trim() === commit) return;
    if (attempt % 8 === 0) await assertLease();
    console.log(
      "Candidate remains undeployed; waiting for the validated main merge"
    );
    await new Promise((resolve) => setTimeout(resolve, 15e3));
  }
  throw new Error("Candidate was not merged; no traffic was changed");
}
async function publishRetainedProduction({
  build,
  patchConfig,
  verifyPublicRelease,
  expectedVersion,
  expectedCommit,
  waitForMainMerge = false,
  stageOnly = false,
  stagedBaseline = null,
  stagedVersionId = null
}) {
  if (stagedBaseline === null !== (stagedVersionId === null) || stagedVersionId !== null && (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
    stagedVersionId
  ) || stageOnly))
    throw new Error(
      "Staged deployment requires a valid paired baseline and version ID; no upload allowed"
    );
  await assertLease();
  const before = stagedBaseline || await readProductionReleaseState();
  if (!stagedBaseline)
    before.protectedTaskState = await readProductionTaskState();
  assertProductionTaskStateUnchanged(
    before.protectedTaskState,
    before.protectedTaskState
  );
  console.log("Production retention baseline: " + JSON.stringify(before));
  let configPath = "dist/server/wrangler.json";
  let candidateVersionId = stagedVersionId;
  if (!candidateVersionId) {
    build();
    patchConfig();
    const frontend = prepareRetainedAssets(configPath);
    const config = JSON.parse(node_fs_default.readFileSync(configPath, "utf8"));
    if (config.assets || config.unsafe?.metadata?.keep_assets !== true || config.unsafe?.metadata?.assets?.config?.run_worker_first !== true || Object.hasOwn(config.unsafe.metadata.assets, "jwt"))
      throw new Error("Retained asset upload/routing protection is incomplete");
    console.log(
      "Frontend modules: " + JSON.stringify({
        count: frontend.publicAssetCount,
        bytes: frontend.publicBytes,
        sha256: frontend.publicManifestSha256,
        keepAssets: true,
        assetManifestUpload: false,
        runWorkerFirst: true
      })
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
        expectedVersion
      ],
      { capture: true }
    );
    candidateVersionId = output.replace(/\x1b\[[0-9;]*m/g, "").match(/(?:Worker )?Version ID:\s*([a-f0-9-]{36})/i)?.[1];
  } else {
    configPath = versionSelectionConfig();
  }
  if (!candidateVersionId)
    throw new Error(
      "Upload did not return a candidate version ID; no deployment requested"
    );
  const staged = await readProductionReleaseState({ candidateVersionId });
  assertStagedRetainedState(before, staged, { candidateVersionId });
  assertProductionTaskStateUnchanged(
    before.protectedTaskState,
    await readProductionTaskState()
  );
  console.log(
    "UNDEPLOYED_CANDIDATE=" + JSON.stringify({
      versionId: candidateVersionId,
      commit: expectedCommit,
      staged
    })
  );
  if (stageOnly) {
    if (define_process_env_default.GITHUB_OUTPUT)
      node_fs_default.appendFileSync(
        define_process_env_default.GITHUB_OUTPUT,
        "candidate_version_id=" + candidateVersionId + "\nbaseline=" + JSON.stringify(before) + "\n"
      );
    console.log(
      "Candidate upload verified; production traffic remains unchanged"
    );
    return;
  }
  if (waitForMainMerge) await waitForMain(expectedCommit);
  const main = spawnSync("git", ["ls-remote", "origin", "refs/heads/main"], {
    encoding: "utf8"
  });
  if (main.status !== 0 || main.stdout.split(/\s+/)[0] !== expectedCommit)
    throw new Error(
      "The approved candidate is not the exact remote main head; no traffic changed"
    );
  await assertLease();
  const fresh = await readProductionReleaseState({ candidateVersionId });
  assertStagedRetainedState(before, fresh, { candidateVersionId });
  assertProductionTaskStateUnchanged(
    before.protectedTaskState,
    await readProductionTaskState()
  );
  command([
    "node_modules/wrangler/bin/wrangler.js",
    "versions",
    "deploy",
    candidateVersionId + "@100%",
    "--config",
    configPath,
    "--yes"
  ]);
  try {
    await verifyPublicRelease();
    const after = await readProductionReleaseState({
      expectedPublicBuild: { version: expectedVersion, commit: expectedCommit }
    });
    if (after.activeVersionId !== candidateVersionId)
      throw new Error(
        "Active deployment is not the exact staged Worker version"
      );
    assertSameRetainedState(before, after, {
      candidateCommit: expectedCommit,
      candidateVersion: expectedVersion
    });
    assertProductionTaskStateUnchanged(
      before.protectedTaskState,
      await readProductionTaskState()
    );
    console.log("Production retained state verified: " + JSON.stringify(after));
  } catch (releaseError) {
    console.log(
      "RETAINED_RELEASE_STATUS=" + JSON.stringify({
        status: "verification-failed",
        candidateVersionId
      })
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
        "--yes"
      ]);
      const rolledBack = await readProductionReleaseState({
        candidateVersionId,
        expectedPublicBuild: {
          version: before.publicVersion,
          commit: before.publicCommit
        }
      });
      assertStagedRetainedState(before, rolledBack, { candidateVersionId });
      assertProductionTaskStateUnchanged(
        before.protectedTaskState,
        await readProductionTaskState()
      );
      console.log(
        "RETAINED_RELEASE_STATUS=" + JSON.stringify({
          status: "rollback-verified",
          activeVersionId: before.activeVersionId,
          version: rolledBack.publicVersion,
          commit: rolledBack.publicCommit
        })
      );
    } catch {
      console.log(
        "RETAINED_RELEASE_STATUS=" + JSON.stringify({
          status: "rollback-unverified",
          candidateVersionId
        })
      );
      const error = new Error(
        "Release verification failed and rollback could not be safely verified; production state requires manual review"
      );
      error.code = "RETAINED_ROLLBACK_UNVERIFIED";
      throw error;
    }
    throw releaseError;
  }
}
export {
  publishRetainedProduction,
  setRuntime
};
