// User-dispatched production release. CI owns the build and all tests; this
// runner changes traffic only after the complete recovery artifact is saved.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { bindNativeOwner } from "./bind-native-owner.mjs";
import { verifiedBuild } from "./release-ci-status.mjs";
import {
  requireDispatch,
  releaseConfig,
  productionOrigin,
  ReleaseOperationError,
} from "./release-backup.mjs";
import {
  readActiveVersion,
  uploadRetained,
  selectVersion,
} from "./release-retained-upload.mjs";
import { setReleaseMaintenance } from "./release-maintenance-setting.mjs";
import { prepareSmokeAccount, smokeRelease } from "./release-smoke.mjs";
import { cleanupSmokeAccount } from "./release-smoke-account.mjs";

export const EMERGENCY_KEY = "release:emergency-1.0";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const revision = (active) =>
  active.version.annotations?.["workers/message"]?.match(
    /^UNNC Study 1\.1 ([a-f0-9]{40})$/,
  )?.[1];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function verifyTestedBuild({
  sha,
  evidence = "outputs/release-build/regression/build.json",
  root = process.cwd(),
}) {
  const record = JSON.parse(fs.readFileSync(evidence, "utf8"));
  if (
    record.actualCheckout !== sha ||
    record.githubSha !== sha ||
    record.packageLockSha256 !==
      digest(fs.readFileSync(path.join(root, "package-lock.json"))) ||
    !record.buildHashes ||
    !Object.keys(record.buildHashes).length
  )
    throw new Error("Tested build does not belong to the release commit");
  const actual = {};
  const walk = (directory) => {
    for (const entry of fs.readdirSync(path.join(root, directory), {
      withFileTypes: true,
    })) {
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile())
        actual[file] = digest(fs.readFileSync(path.join(root, file)));
      else throw new Error("Unexpected entry in tested build");
    }
  };
  walk("dist/server");
  walk("dist/client");
  const entries = (value) =>
    JSON.stringify(
      Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
    );
  if (entries(actual) !== entries(record.buildHashes))
    throw new Error("Downloaded build differs from the CI manifest");
  return { commit: sha, files: Object.keys(actual).length };
}

export async function publicVersion({
  request = fetch,
  expectedCommit,
  attempts = 1,
  wait = pause,
} = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await request(
        `${productionOrigin}/api/public/app-version`,
        {
          headers: { "Cache-Control": "no-cache" },
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        },
      );
      const result = await response.json();
      if (
        response.ok &&
        /^[a-f0-9]{40}$/.test(result.commit ?? "") &&
        (!expectedCommit || result.commit === expectedCommit)
      )
        return result;
    } catch {
      /* A lost response is inconclusive; a later read checks live state. */
    }
    if (attempt + 1 < attempts) await wait(5000);
  }
  throw new Error("Public release version did not read back");
}

export async function rememberEmergencyVersion({
  active,
  query = d1,
  readPublic = publicVersion,
}) {
  const existing = await query(
    "SELECT payload FROM task_sync_state WHERE id=?",
    [EMERGENCY_KEY],
  );
  if (existing.results?.length) return;
  if (revision(active)) return; // Never replace the 1.0 recovery point with 1.1.
  const visible = await readPublic();
  if (visible.version !== "1.0")
    throw new Error("The first recovery point must be the live 1.0 release");
  const message = active.version.annotations?.["workers/message"];
  if (typeof message !== "string" || !message.endsWith(` ${visible.commit}`))
    throw new Error("Live 1.0 version and public commit disagree");
  const payload = JSON.stringify({
    versionId: active.id,
    commit: visible.commit,
    version: "1.0",
    capturedAt: new Date().toISOString(),
  });
  await query(
    "INSERT INTO task_sync_state(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
    [EMERGENCY_KEY, payload],
  );
  const read = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    EMERGENCY_KEY,
  ]);
  if (read.results?.[0]?.payload !== payload)
    throw new Error("Emergency recovery point did not read back");
}

export async function publishRelease({
  sha,
  backupDirectory,
  assertLease,
  query = d1,
  readActive = readActiveVersion,
  upload = uploadRetained,
  select = selectVersion,
  maintenance = setReleaseMaintenance,
  prepareSmoke = prepareSmokeAccount,
  cleanupSmoke = cleanupSmokeAccount,
  smoke = smokeRelease,
  readPublic = publicVersion,
  bindOwner = bindNativeOwner,
  recordEmergency = rememberEmergencyVersion,
  assertMain = async () =>
    verifiedBuild({
      sha,
      repository: process.env.GITHUB_REPOSITORY,
      token: process.env.GH_TOKEN,
    }),
}) {
  let active,
    candidate,
    selectionAttempted = false,
    result,
    failure;
  let phase = "read-current-release";
  const config = releaseConfig(path.join(backupDirectory, "selection"));
  const guardedQuery = async (...args) => {
    await assertLease();
    return query(...args);
  };
  try {
    await assertLease();
    active = await readActive();
    await recordEmergency({ active, query: guardedQuery, readPublic });
    phase = "enable-maintenance";
    await maintenance(guardedQuery, true);
    await assertLease();
    phase = "prepare-owner-and-smoke";
    await bindOwner({ query: guardedQuery, apply: true });
    const credentials = await prepareSmoke(guardedQuery);
    phase = "upload-retained-version";
    candidate = await upload({ active, sha });
    await assertLease();
    await assertMain();
    selectionAttempted = true;
    phase = "select-version";
    try {
      await select(candidate, config);
    } catch {
      // Cloudflare can apply traffic before the command response is lost.
      if ((await readActive()).id !== candidate)
        throw new Error("Candidate traffic selection was not confirmed");
    }
    if ((await readActive()).id !== candidate)
      throw new Error("Candidate traffic did not read back");
    phase = "public-version-readback";
    await readPublic({ expectedCommit: sha, attempts: 12 });
    await assertLease();
    phase = "ordinary-account-smoke";
    const smokeResult = await smoke({
      credentials,
      expectedCommit: sha,
      ai: !revision(active) || process.env.RELEASE_AI_SMOKE === "true",
    });
    // The registered ordinary account is the sole academic maintenance
    // exception. Owner acceptance and public reopening remain separate.
    phase = "confirm-maintenance";
    await maintenance(guardedQuery, true);
    result = {
      status: "published-awaiting-owner-acceptance",
      commit: sha,
      maintenance: "enabled",
      smoke: smokeResult,
    };
  } catch (cause) {
    // Never open public writes, including ordinary-account smoke failures.
    // Only the separate emergency workflow can select the old 1.0 release.
    let maintenanceConfirmed = false;
    try {
      await assertLease();
      await maintenance(guardedQuery, true);
      maintenanceConfirmed = true;
    } catch {
      /* Report explicitly below. */
    }
    let rollback = "not-attempted";
    if (active && candidate && selectionAttempted && revision(active)) {
      try {
        await assertLease();
        const current = await readActive();
        if (current.id === candidate) {
          try {
            await select(active.id, config);
          } catch {
            /* Confirm actual state even after a lost response. */
          }
          if ((await readActive()).id !== active.id)
            throw new Error("Rollback traffic not confirmed");
          await readPublic({ expectedCommit: revision(active), attempts: 12 });
          rollback = "previous-1.1-verified";
        } else if (current.id === active.id)
          rollback = "previous-1.1-already-active";
        else rollback = "unexpected-live-version-no-override";
      } catch {
        rollback = "unconfirmed";
      }
    }
    let live = "unconfirmed";
    try {
      const current = await readActive();
      if (candidate && current.id === candidate) {
        await readPublic({ expectedCommit: sha, attempts: 2 });
        live = "candidate-1.1-verified";
      } else if (active && current.id === active.id) {
        live = revision(active) ? "previous-1.1" : "previous-1.0";
      } else live = "unexpected-version-no-override";
    } catch {
      /* A missing response cannot establish whether traffic changed. */
    }
    failure = new Error(
      `Release failed during ${phase}; maintenance ${maintenanceConfirmed ? "enabled" : "unconfirmed"}; live ${live}; rollback ${rollback}${cause instanceof ReleaseOperationError ? `; ${cause.message}` : ""}`,
    );
    failure.release = {
      status: "failed",
      phase,
      maintenance: maintenanceConfirmed ? "enabled" : "unconfirmed",
      rollback,
      live,
    };
  }
  // Includes preparation/upload/selection/smoke errors. The preparation helper
  // also cleans internally if INSERT applied but credentials never returned.
  try {
    const cleanup = await cleanupSmoke(guardedQuery);
    if (failure) failure.release.cleanup = cleanup.status;
    else result.cleanup = cleanup.status;
  } catch {
    if (!failure) {
      failure = new Error(
        "Release failed during smoke-account-cleanup; maintenance enabled",
      );
      failure.release = {
        status: "failed",
        phase: "smoke-account-cleanup",
        maintenance: "enabled",
        live: "candidate-1.1-verified",
      };
    }
    failure.release.cleanup = "unconfirmed";
    failure.message += "; cleanup=unconfirmed";
  }
  if (failure) throw failure;
  return result;
}

function assertBackup(directory, sha) {
  const record = JSON.parse(
    fs.readFileSync(path.join(directory, "recovery.json"), "utf8"),
  );
  if (
    record.sha !== sha ||
    !record.recovery?.bookmark ||
    !fs.statSync(path.join(directory, "database.sql")).size
  )
    throw new Error("Complete current-release database backup is required");
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    requireDispatch();
    const sha = process.env.GITHUB_SHA;
    const build = verifyTestedBuild({ sha });
    if (process.argv[2] === "--verify-build")
      console.log(JSON.stringify(build));
    else {
      assertBackup(process.env.RELEASE_BACKUP_DIR, sha);
      const result = await publishRelease({
        sha,
        backupDirectory: process.env.RELEASE_BACKUP_DIR,
        assertLease: async () => {
          await lease("renew", process.env.UNNC_LEASE_OWNER);
        },
      });
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `1.1 已发布，等待 owner 验收：${result.commit}；维护全程开启。专用普通账号上传、识别及练习已回读，AI 批改：${result.smoke.ai}；账号已注销，审计关联保留。验收后由 owner 开放网站。\n`,
      );
      console.log(JSON.stringify(result));
    }
  } catch (error) {
    const message = error.release
      ? error.message
      : "Release preflight failed before traffic selection; inspect the saved CI and backup evidence";
    console.error(message);
    if (process.env.GITHUB_STEP_SUMMARY)
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `${message}\n首次 1.1 发布失败不会自动回 1.0；修复后重新发布，必要时运行“一键紧急恢复 1.0”。\n`,
      );
    process.exitCode = 1;
  }
}
