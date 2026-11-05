// Existing release authority only; callers must first upload the private backup
// artifact and keep the shared study lease. This module performs no IO on import.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { requireDispatch, databaseId } from "./release-backup.mjs";
import { readZeroTrafficCandidate } from "./release-retained-upload.mjs";
import { verifyScanBackupArtifact } from "./verify-scan-backup-artifact.mjs";

export async function verifyScanCutoverBackup({
  env = process.env,
  directory,
  artifactId,
  lock = lease,
  verifyArtifact = verifyScanBackupArtifact,
} = {}) {
  requireDispatch(env);
  const sourceSha = env.GITHUB_SHA,
    runId = env.GITHUB_RUN_ID,
    leaseOwner = env.UNNC_LEASE_OWNER;
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    env.EXPECTED_RELEASE_SHA !== sourceSha ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    !/^[1-9][0-9]*$/.test(artifactId ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "") ||
    typeof verifyArtifact !== "function"
  )
    throw Error("Backup authority unavailable");
  if (typeof directory !== "string" || !directory)
    throw Error("Backup directory required");
  const recovery = JSON.parse(
    fs.readFileSync(path.join(directory, "recovery.json"), "utf8"),
  );
  const backupPath = path.join(directory, "database.sql");
  const backupStat = fs.statSync(backupPath);
  const capturedAt = Date.parse(recovery.capturedAt);
  if (
    !backupStat.isFile() ||
    backupStat.size < 1 ||
    recovery.databaseId !== databaseId ||
    recovery.sha !== sourceSha ||
    typeof recovery.recovery?.bookmark !== "string" ||
    !recovery.recovery.bookmark ||
    !Number.isFinite(capturedAt) ||
    capturedAt > Date.now() ||
    Date.now() - capturedAt > 45 * 60 * 1000
  )
    throw Error("Backup receipt unavailable");
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(backupPath)) hash.update(chunk);
  const backupSha256 = hash.digest("hex");
  await lock("assert", leaseOwner);
  if (
    (await verifyArtifact({
      artifactId,
      runId,
      sourceSha,
      backupSha256,
      directory,
      env,
    })) !== true
  )
    throw Error("Uploaded backup artifact not confirmed");
  return backupSha256;
}

export async function recordScanCutoverEvidence({
  env = process.env,
  directory,
  activeId,
  candidateId,
  artifactId,
  query = d1,
  lock = lease,
  staged = readZeroTrafficCandidate,
  verifyArtifact = verifyScanBackupArtifact,
} = {}) {
  requireDispatch(env);
  const sourceSha = env.GITHUB_SHA,
    runId = env.GITHUB_RUN_ID,
    leaseOwner = env.UNNC_LEASE_OWNER;
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    env.EXPECTED_RELEASE_SHA !== sourceSha ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    !/^[1-9][0-9]*$/.test(artifactId ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "")
  )
    throw Error("Exact first-run release authority required");
  if (typeof verifyArtifact !== "function")
    throw Error("Artifact verification required");
  const backupSha256 = await verifyScanCutoverBackup({
    env,
    directory,
    artifactId,
    lock,
    verifyArtifact,
  });
  const current = await staged(activeId, candidateId);
  if (
    current.candidate.version.annotations?.["workers/message"] !==
      `UNNC Study 1.1 ${sourceSha}` ||
    !current.candidate.version.resources.bindings.some(
      (b) =>
        b.name === "WORKER_VERSION_METADATA" && b.type === "version_metadata",
    )
  )
    throw Error("Candidate source or version metadata unconfirmed");
  const payload = JSON.stringify({
    version: 1,
    candidateId,
    sourceSha,
    backupSha256,
    artifactId,
    runId,
    leaseOwner,
  });
  await lock("assert", leaseOwner);
  // A single guarded statement is atomic. Existing different evidence is not replaced.
  await query(
    `INSERT INTO task_sync_state(id,payload) SELECT ?,?
    WHERE EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
    AND EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.enabled')=1 ELSE 0 END)
    ON CONFLICT(id) DO NOTHING`,
    [`scan-cutover:release-evidence:v1:${runId}`, payload, leaseOwner],
  );
  const readback = await query(
    "SELECT payload FROM task_sync_state WHERE id=?",
    [`scan-cutover:release-evidence:v1:${runId}`],
  );
  if (readback.results?.length !== 1 || readback.results[0].payload !== payload)
    throw Error("Cutover evidence not confirmed");
  return {
    candidateId,
    sourceSha,
    backupSha256,
    artifactId,
    runId,
    leaseOwner,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const result = await recordScanCutoverEvidence({
      directory: process.env.RELEASE_BACKUP_DIR,
      activeId: process.env.CUTOVER_ACTIVE_VERSION,
      candidateId: process.env.CUTOVER_CANDIDATE_VERSION,
      artifactId: process.env.RELEASE_BACKUP_ARTIFACT_ID,
    });
    console.log(
      JSON.stringify({
        candidateId: result.candidateId,
        sourceSha: result.sourceSha,
        artifactId: result.artifactId,
      }),
    );
  } catch {
    console.error(
      "Cutover evidence was not confirmed; do not install the fence or change traffic.",
    );
    process.exitCode = 1;
  }
}
