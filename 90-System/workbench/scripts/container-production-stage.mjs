// Production stage for the existing release workflow. Never migrates or
// enables uploads. A lost deploy response is not retried or rolled back.
import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { requireDispatch, cloudflare, wrangler, releaseConfig } from "./release-backup.mjs";
import { assertBackup, publicVersion } from "./release-1-1.mjs";
import { verifyTestedBuild } from "./release-tested-build.mjs";
import { verifiedReleaseSource } from "./release-ci-status.mjs";
import { readActiveVersion, uploadRetained, selectVersion } from "./release-retained-upload.mjs";
import { setReleaseMaintenance } from "./release-maintenance-setting.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
import { migrateLargeUploads } from "./large-upload-0024.mjs";
import { largeUploadSchemaPlan } from "./large-upload-schema-plan.mjs";
import { prepareContainerRelease } from "./prepare-container-release.mjs";
import { assertContainerOperationalConfig } from "./container-operational-config.mjs";
import { createContainerCheckpoint, createContainerActivationCheckpoint, readContainerHealthProof } from "./container-deploy-checkpoint.mjs";
import { deployContainersOnce } from "./container-deploy-once.mjs";
import { activateContainersOnce } from "./container-activation-once.mjs";
import { readOnlyReleaseSmoke } from "./release-smoke.mjs";

const worker = "/workers/scripts/unncstudy-workbench";
const environment = "/workers/services/unncstudy-workbench/environments/production";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const closed = () => { throw Error("Container release stage unavailable; no automatic retry"); };
const registryCredentialsForbidden = () => true;

export async function runContainerProductionStage({ env = process.env } = {}) {
  requireDispatch(env);
  const sha = env.RELEASE_SOURCE_SHA, tree = env.RELEASE_SOURCE_TREE, mainSha = env.GITHUB_SHA;
  const runId = `${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`, owner = env.UNNC_LEASE_OWNER;
  if (!/^[a-f0-9]{40}$/.test(sha ?? "") || !/^[a-f0-9]{40}$/.test(tree ?? "") ||
      !/^[a-f0-9]{40}$/.test(mainSha ?? "") || !/^\d+-\d+$/.test(runId) || owner !== `publish-${runId}` ||
      env.RELEASE_0024_SQL_HASH !== largeUploadSchemaPlan().sha256 ||
      typeof env.RELEASE_MAINTENANCE_ETA !== "string" || !env.RELEASE_MAINTENANCE_ETA.trim() || env.RELEASE_MAINTENANCE_ETA.length > 100) closed();
  // Wrangler 4.92 creates temporary registry credentials for container pushes.
  // Production execution stays disabled while creating credentials is forbidden.
  if (registryCredentialsForbidden()) throw Error("Container release disabled: Wrangler creates temporary registry credentials");
  // This input must come from independently obtained migration evidence; it
  // does not substitute for the runner's own receipt/schema inspection.
  verifyTestedBuild({ sha, tree }); assertBackup(env.RELEASE_BACKUP_DIR, mainSha);
  const assertLease = async () => { await lease("renew", owner); };
  const assertMain = async () => {
    const current = await verifiedReleaseSource({ sha: mainSha, repository: env.GITHUB_REPOSITORY, token: env.GH_TOKEN }, env);
    if (current.sha !== sha || current.tree !== tree || current.mainSha !== mainSha) closed();
  };
  const query = async (...args) => { await assertLease(); return d1(...args); };
  const database = await personalDatabase();
  const inspectMigration = () => migrateLargeUploads(database, { leaseOwner: owner, sourceRevision: sha, inspectOnly: true });
  const readLatest = async () => (await cloudflare(`${worker}/versions`))?.items?.[0]?.id;
  const assertMaintenance = async () => {
    const row = await query("SELECT payload FROM task_sync_state WHERE id=?", ["site:maintenance"]);
    let state; try { state = JSON.parse(row.results?.[0]?.payload); } catch { closed(); }
    if (state?.enabled !== true) closed();
  };
  await assertLease(); await assertMain();
  const migration = await inspectMigration();
  if (migration.state !== "already-applied-readback-confirmed") closed();
  const active = await readActiveVersion(), latest = await readLatest();
  if (active.id !== latest) closed();
  if (!active.version.resources.bindings.some((row) => row.name === "MODEL_PROVIDER" && row.type === "plain_text" && row.text === "openai") || !env.OPENAI_RECORDS_PATH) closed();
  // The existing record writer verifies exact current main, reads existing
  // objects and refuses to overwrite different bytes. No model call is made.
  await assertLease(); await assertMain();
  try {
    execFileSync(process.execPath, ["scripts/release-openai-records.mjs"], { stdio: "pipe", env: { ...env, RELEASE_VALIDATION_SCOPE: "large-upload-container-once", RELEASE_ADD_EMAIL_BINDING: "false", RELEASE_SOURCE_SHA: sha } });
  } catch { closed(); }
  // Observe existing maintenance before changing it. An already-maintained
  // site is not automatically reopened by this staged operation.
  const maintenanceRead = await query("SELECT payload FROM task_sync_state WHERE id=?", ["site:maintenance"]);
  let original; try { original = JSON.parse(maintenanceRead.results?.[0]?.payload ?? "{}"); } catch { closed(); }
  if (typeof original.enabled !== "boolean") closed();
  let prepared;
  let operationalBefore;
  try {
    prepared = await prepareContainerRelease({ active, latestVersionId: latest });
    const config = JSON.parse(fs.readFileSync("dist/server/wrangler.json", "utf8"));
    const observation = async () => {
      const [settings, subdomain, schedules, routes, domains] = await Promise.all([
        cloudflare(`${worker}/settings`), cloudflare(`${environment}/subdomain`), cloudflare(`${worker}/schedules`),
        cloudflare(`${environment}/routes?show_zonename=true`), cloudflare("/workers/domains?service=unncstudy-workbench&environment=production"),
      ]);
      return { settings, subdomain, schedules, routes, domains };
    };
    const assertOperationalConfiguration = async ({ phase }) => {
      const current = await observation();
      assertContainerOperationalConfig(config, current);
      // Wrangler is configured to omit route and cron changes. Recheck exact
      // non-binding settings, routes and schedules after the full deployment.
      const stable = { ...current, settings: Object.fromEntries(Object.entries(current.settings).filter(([key]) => !["bindings", "migration_tag"].includes(key))) };
      if (phase === "before") operationalBefore = stable;
      else if (!operationalBefore || !isDeepStrictEqual(operationalBefore, stable)) closed();
    };
    await assertOperationalConfiguration({ phase: "before" });
    if (!original.enabled) await setReleaseMaintenance(query, true, { message: "正在更新资料上传服务，已保存资料和用量记录保留。", estimatedRestoreAt: env.RELEASE_MAINTENANCE_ETA });
    await assertMaintenance();
    const checkpoint = createContainerCheckpoint({ query, assertLease, runId, source: sha, tree });
    const result = await deployContainersOnce({
      sha, tree, assertLease, assertMain, assertMaintenance, assertOperationalConfiguration,
      inspectMigration, readActive: readActiveVersion, readLatest, checkpoint,
      prepare: async () => prepared,
      deploy: ({ configPath }) => wrangler(["deploy", "--config", configPath, "--message", `UNNC Study 1.1 ${sha}`]),
      verifyImages: async ({ active: candidate }) => {
        console.log("Container health requires the existing signed-in owner to call the maintenance endpoint with X-Workbench-Container-Health: ready-v1.");
        for (let attempt = 0; attempt < 120; attempt++) {
          if (await readContainerHealthProof({ query, assertLease, runId, source: sha, tree, candidateVersionId: candidate.id })) return true;
          await wait(5000);
        }
        closed();
      },
      readPublic: publicVersion,
    });
    const stageId = result.versionId;
    const activationCheckpoint = createContainerActivationCheckpoint({ query, assertLease, runId, source: sha, tree });
    const activation = await activateContainersOnce({
      sha, tree, stageVersionId: stageId, originalMaintenance: original.enabled,
      assertLease, assertMain, assertMaintenance, inspectMigration,
      verifyHealth: (candidateVersionId) => readContainerHealthProof({ query, assertLease, runId, source: sha, tree, candidateVersionId }),
      assertModelSource: async (source) => source === sha,
      readActive: readActiveVersion, readLatest,
      restoreBuild: async () => { execFileSync("tar", ["-xzf", "outputs/release-build/workbench-build.tar.gz"]); verifyTestedBuild({ sha, tree }); },
      upload: uploadRetained,
      select: (id) => selectVersion(id, releaseConfig(`${env.RELEASE_BACKUP_DIR}/container-selection`)),
      readPublic: publicVersion, checkpoint: activationCheckpoint,
      reopen: () => setReleaseMaintenance(query, false),
      verifyOpen: ({ expectedCommit }) => readOnlyReleaseSmoke({ expectedCommit, maintenance: false }),
    });
    return { ...activation, stagedVersionId: stageId, originalMaintenance: original.enabled, uploadsEnabled: true };
  } finally { prepared?.cleanup?.(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await runContainerProductionStage())); }
  catch (error) { console.error("Container stage failed or is unconfirmed; maintenance and deployment require readback before any retry."); process.exitCode = 1; }
}
