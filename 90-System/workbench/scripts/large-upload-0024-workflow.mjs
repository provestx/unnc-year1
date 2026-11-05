// The caller must save a current D1 backup before invoking this migration.
import { pathToFileURL } from "node:url";
import { requireDispatch } from "./release-backup.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
import { migrateLargeUploads } from "./large-upload-0024.mjs";
import { readActiveVersion } from "./release-retained-upload.mjs";
import { inspectLargeUploadResourceBindings } from "./large-upload-resource-check.mjs";
import {
  assertNoUnfinishedLargeRelease,
  largeReleaseCheckpointKey,
} from "./large-release-interlock.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { verifyMain } from "./run-large-provision-release.mjs";
import { closedWorkerSource } from "./large-closed-source.mjs";
import { assertClosedRangeCandidate } from "./serialize-range-activation.mjs";
import { verifyScanCutoverBackup } from "./record-scan-cutover-evidence.mjs";

export async function runLargeMigration({
  env = process.env,
  active = readActiveVersion,
  assertInterlock = assertNoUnfinishedLargeRelease,
  lock = lease,
  database = personalDatabase,
  migrate = migrateLargeUploads,
  verifySource = verifyMain,
  query = d1,
  closedSource = closedWorkerSource,
  verifyBackup = verifyScanCutoverBackup,
} = {}) {
  requireDispatch(env);
  const sourceRevision = env.EXPECTED_RELEASE_SHA,
    owner = env.UNNC_LEASE_OWNER;
  if (
    !/^[a-f0-9]{40}$/.test(sourceRevision ?? "") ||
    env.GITHUB_SHA !== sourceRevision ||
    !owner ||
    !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? "") ||
    !/^[1-9][0-9]*$/.test(env.RELEASE_BACKUP_ARTIFACT_ID ?? "") ||
    env.GITHUB_RUN_ATTEMPT !== "1"
  )
    throw Error("Exact first-run source and lease required");
  await lock("assert", owner);
  await verifySource(sourceRevision, env);
  const backupSha256 = await verifyBackup({
    env,
    directory: env.RELEASE_BACKUP_DIR,
    artifactId: env.RELEASE_BACKUP_ARTIFACT_ID,
    lock,
  });
  if (!/^[a-f0-9]{64}$/.test(backupSha256 ?? ""))
    throw Error("Migration backup unconfirmed");
  const rangeMode = env.RANGE_MIGRATION_ENABLED === "true";
  if (!rangeMode) await assertInterlock();
  const before = await active();
  if (rangeMode) assertClosedRangeCandidate(before, sourceRevision);
  else {
    const bindings = inspectLargeUploadResourceBindings(before.version);
    if (!bindings.bindingsReady || !bindings.switchesDisabled)
      throw Error("Closed candidate not confirmed");
  }
  const db = await database(undefined, { diagnostics: true });
  await lock("assert", owner);
  await verifySource(sourceRevision, env);
  if ((await active()).id !== before.id)
    throw Error("Active candidate changed");
  const read = async () => {
    const row = await query("SELECT payload FROM task_sync_state WHERE id=?", [
      largeReleaseCheckpointKey,
    ]);
    if (
      row?.results?.length !== 1 ||
      typeof row.results[0].payload !== "string"
    )
      throw Error("Migration checkpoint unavailable");
    return row.results[0].payload;
  };
  const previous = await read();
  let record;
  try {
    record = JSON.parse(previous);
  } catch {
    throw Error("Migration checkpoint invalid");
  }
  const assertMaintenance = async () => {
    const maintenance = await query(
      "SELECT payload FROM task_sync_state WHERE id='site:maintenance'",
    );
    let value;
    try {
      value = JSON.parse(maintenance?.results?.[0]?.payload ?? "null");
    } catch {
      /* fail closed */
    }
    if (value?.enabled !== true) throw Error("Site maintenance unconfirmed");
  };
  if (rangeMode) {
    const prior = record?.rangeHandoff?.priorCheckpoint;
    if (
      record?.phase !== "range-ready" ||
      record.sourceSha !== sourceRevision ||
      record.candidateVersionId !== before.id ||
      prior?.phase !== "container-create-rejected" ||
      prior.httpStatus !== 400 ||
      !/^[1-9][0-9]*$/.test(prior.runId ?? "") ||
      !/^[a-f0-9]{40}$/.test(prior.sourceSha ?? "")
    )
      throw Error(
        "Closed range checkpoint with rejected-container history required",
      );
    await assertMaintenance();
  } else if (
    record?.phase !== "container-health-verified" ||
    record.candidateVersionId !== before.id
  )
    throw Error("Closed healthy candidate checkpoint required");
  const workerSha = rangeMode
    ? sourceRevision
    : closedSource(record, sourceRevision);
  if (
    before.version.annotations?.["workers/message"] !==
    `UNNC Study 1.1 ${workerSha}`
  )
    throw Error("Closed candidate source unconfirmed");
  const write = async (old, value) => {
    const payload = JSON.stringify(value);
    await query(
      "UPDATE task_sync_state SET payload=? WHERE id=? AND payload=? AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))",
      [payload, largeReleaseCheckpointKey, old, owner],
    );
    if ((await read()) !== payload) throw Error("Migration checkpoint changed");
    return payload;
  };
  const starting = await write(previous, {
    ...record,
    phase: "migration-0024-starting",
    migrationOwner: owner,
    migrationRunId: env.GITHUB_RUN_ID,
    migrationBackupSha256: backupSha256,
    migrationBackupArtifactId: env.RELEASE_BACKUP_ARTIFACT_ID,
  });
  await lock("assert", owner);
  if (rangeMode) await assertMaintenance();
  if (
    (await verifyBackup({
      env,
      directory: env.RELEASE_BACKUP_DIR,
      artifactId: env.RELEASE_BACKUP_ARTIFACT_ID,
      lock,
    })) !== backupSha256
  )
    throw Error("Migration backup changed before execution");
  const result = await migrate(db, {
    sourceRevision,
    leaseOwner: owner,
    requireNew: true,
  });
  if (
    result?.state !== "applied-readback-confirmed" ||
    result.migration !== "0024" ||
    result.sourceRevision !== sourceRevision
  )
    throw Error("Migration outcome unconfirmed");
  await lock("assert", owner);
  await write(starting, {
    ...record,
    phase: rangeMode ? "range-ready" : "container-health-verified",
    migration0024Verified: true,
    migrationRunId: env.GITHUB_RUN_ID,
    migrationBackupSha256: backupSha256,
    migrationBackupArtifactId: env.RELEASE_BACKUP_ARTIFACT_ID,
  });
  return result;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(JSON.stringify(await runLargeMigration()));
  } catch {
    console.error(
      "0024 migration stopped or outcome unconfirmed; inspect the durable receipt before any retry.",
    );
    process.exitCode = 1;
  }
}
