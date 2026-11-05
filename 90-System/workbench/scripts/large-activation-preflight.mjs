// Read-only building block: the caller must supply trusted production readers
// and hold the shared lease. This does not authorize or select a version.
import { isDeepStrictEqual } from "node:util";
import { inspectLargeUploadResourceBindings } from "./large-upload-resource-check.mjs";
import { closedWorkerSource } from "./large-closed-source.mjs";

export async function checkLargeActivation({
  sha,
  assertLease,
  verifySource,
  readActive,
  readCheckpoint,
  readMigration,
  verifyApps,
  checkHealth,
  closedSource = closedWorkerSource,
} = {}) {
  if (
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
    [
      assertLease,
      verifySource,
      readActive,
      readCheckpoint,
      readMigration,
      verifyApps,
      checkHealth,
    ].some((f) => typeof f !== "function")
  )
    throw Error("Activation preflight dependencies unavailable");
  await assertLease();
  await verifySource(sha);
  const active = await readActive(),
    checkpoint = await readCheckpoint();
  const id = active?.id;
  if (
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id ?? "") ||
    checkpoint?.phase !== "container-health-verified" ||
    checkpoint.candidateVersionId !== id ||
    !checkpoint.images ||
    !Array.isArray(checkpoint.applications) ||
    checkpoint.applications.length !== 3
  )
    throw Error("Closed active candidate or health checkpoint unconfirmed");
  const workerSha = closedSource(checkpoint, sha);
  if (
    active.version?.annotations?.["workers/message"] !==
    `UNNC Study 1.1 ${workerSha}`
  )
    throw Error("Closed active source unconfirmed");
  const bindings = inspectLargeUploadResourceBindings(active.version);
  const originals = active.version.resources.bindings.find(
    (row) => row.name === "MATERIAL_ORIGINALS",
  );
  if (
    !bindings.bindingsReady ||
    !bindings.switchesDisabled ||
    originals?.type !== "r2_bucket" ||
    !originals.bucket_name
  )
    throw Error("Closed candidate bindings unconfirmed");
  const migration = await readMigration();
  if (
    migration?.state !== "already-applied-readback-confirmed" ||
    migration.migration !== "0024" ||
    migration.sourceRevision !== sha
  )
    throw Error("0024 readback unconfirmed for this source");
  await verifyApps({
    version: active.version,
    images: checkpoint.images,
    applications: checkpoint.applications,
  });
  const health = await checkHealth();
  if (
    health?.allPrivateContainersReady !== true ||
    health.uploadEnabled !== false ||
    health.fullUploadVerified !== false
  )
    throw Error("Private health unconfirmed");
  await assertLease();
  await verifySource(sha);
  const current = await readActive(),
    currentCheckpoint = await readCheckpoint();
  if (
    current?.id !== id ||
    !isDeepStrictEqual(current.version?.resources, active.version.resources) ||
    !isDeepStrictEqual(currentCheckpoint, checkpoint)
  )
    throw Error("Activation baseline changed during preflight");
  return Object.freeze({
    sourceSha: sha,
    activeVersionId: id,
    readyForCandidatePreparation: true,
  });
}
