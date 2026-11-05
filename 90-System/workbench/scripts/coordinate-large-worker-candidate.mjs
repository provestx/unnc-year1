// Adapter for the existing coordinated release. No CLI entry point and no
// network or production credentials are selected by this module.
import { serializeRetainedLargeWorker } from "./serialize-large-worker-candidate.mjs";
import { compareLargeUploadBindingTransition } from "./large-upload-resource-check.mjs";
import { ReleaseOperationError } from "./release-backup.mjs";
import {
  bindingDeclarations,
  requiredFlags,
} from "./release-candidate-config.mjs";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const canonical = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
        )
      : item,
  );
const required = (value) => {
  if (typeof value !== "function")
    throw Error("Coordinated release adapter unavailable");
};

export async function coordinateLargeWorkerCandidate({
  sha,
  configPath,
  run,
  readState,
  assertLease,
  verifySource,
  checkpoint,
  postCandidate,
  readCandidate,
  serialize = serializeRetainedLargeWorker,
} = {}) {
  for (const callback of [
    readState,
    assertLease,
    verifySource,
    checkpoint,
    postCandidate,
    readCandidate,
    serialize,
  ])
    required(callback);
  if (!/^[a-f0-9]{40}$/.test(sha ?? ""))
    throw Error("Exact reviewed source required");
  await assertLease();
  await verifySource(sha);
  const before = await readState();
  if (
    !uuid.test(before?.active?.id ?? "") ||
    before.active.id !== before.latestVersionId ||
    typeof before.migrationTag !== "string" ||
    !Array.isArray(before.active.version?.resources?.bindings)
  )
    throw Error("Worker baseline not confirmed");
  const artifact = await serialize({
    active: before.active,
    sha,
    configPath,
    run,
    latestVersionId: before.latestVersionId,
    observedMigrationTag: before.migrationTag,
  });
  if (
    artifact.activeVersionId !== before.active.id ||
    artifact.deployable !== false ||
    !(artifact.bytes instanceof Uint8Array)
  )
    throw Error("Prepared Worker candidate does not match baseline");
  if (
    !/^multipart\/form-data; boundary=[A-Za-z0-9_-]+$/.test(
      artifact.contentType ?? "",
    )
  )
    throw Error("Invalid Worker multipart");
  const form = await new Response(artifact.bytes, {
    headers: { "Content-Type": artifact.contentType },
  }).formData();
  if (
    form.getAll("metadata").length !== 1 ||
    typeof form.get("metadata") !== "string"
  )
    throw Error("Invalid Worker metadata");
  const metadata = JSON.parse(form.get("metadata"));
  const added = [
    ["LARGE_PDF_CONTAINER", "LargePdfContainer"],
    ["LARGE_OFFICE_CONTAINER", "LargeOfficeContainer"],
    ["LARGE_IMAGE_CONTAINER", "LargeImageContainer"],
  ];
  if (
    metadata.keep_assets !== true ||
    metadata.assets?.config?.run_worker_first !== true ||
    metadata.annotations?.["workers/message"] !== `UNNC Study 1.1 ${sha}` ||
    canonical(metadata.keep_bindings) !==
      canonical(["plain_text", "json", "secret_text", "secret_key"]) ||
    canonical(metadata.bindings) !==
      canonical([
        ...bindingDeclarations(before.active.version.resources.bindings, {
          preserveMaintenance: true,
        }),
        ...added.map(([name, class_name]) => ({
          name,
          type: "durable_object_namespace",
          class_name,
        })),
      ]) ||
    canonical(metadata.migrations) !==
      canonical({
        old_tag: before.migrationTag,
        new_tag: "v4-large-image",
        steps: added.map(([, class_name]) => ({
          new_sqlite_classes: [class_name],
        })),
      })
  )
    throw Error("Prepared Worker metadata changed before upload");
  await assertLease();
  await verifySource(sha);
  const current = await readState();
  if (
    current?.active?.id !== before.active.id ||
    current.latestVersionId !== before.latestVersionId ||
    current.migrationTag !== before.migrationTag ||
    canonical(current.active?.version?.resources) !==
      canonical(before.active.version.resources)
  )
    throw Error("Worker baseline changed before upload");
  await checkpoint({
    phase: "upload-starting",
    sourceSha: sha,
    activeVersionId: before.active.id,
  });
  await assertLease();
  // A rejection or lost response is not retried here. The durable checkpoint
  // remains upload-starting until an authorized operator reconciles the result.
  let result;
  try {
    result = await postCandidate({
      bytes: artifact.bytes,
      contentType: artifact.contentType,
      strictInheritance: true,
    });
  } catch (error) {
    // Preserve a concrete provider rejection for operator reconciliation.
    // Timeouts, network errors and 5xx remain unknown and are never retried.
    if (
      error instanceof ReleaseOperationError &&
      [400, 401, 403, 404, 422].includes(error.httpStatus)
    ) {
      await checkpoint({
        phase: "upload-rejected",
        sourceSha: sha,
        activeVersionId: before.active.id,
        httpStatus: error.httpStatus,
        serviceCodes: Array.isArray(error.serviceCodes)
          ? error.serviceCodes.filter(Number.isSafeInteger).slice(0, 10)
          : [],
      });
    }
    throw error;
  }
  if (!uuid.test(result?.id ?? ""))
    throw Error("Worker upload outcome unconfirmed");
  await checkpoint({
    phase: "uploaded",
    sourceSha: sha,
    activeVersionId: before.active.id,
    candidateVersionId: result.id,
  });
  await assertLease();
  const candidate = await readCandidate(result.id);
  const comparison = compareLargeUploadBindingTransition(
    before.active.version,
    candidate,
  );
  const maintenance = (version) =>
    version.resources.bindings.find(
      (row) => row.name === "STAGE2_MAINTENANCE_ENABLED",
    );
  if (
    canonical(maintenance(before.active.version) ?? null) !==
    canonical(maintenance(candidate) ?? null)
  )
    throw Error("Candidate changed the maintenance binding");
  const originalAssets = before.active.version.resources.script_runtime?.assets;
  const candidateAssets = candidate?.resources?.script_runtime?.assets;
  const retainedAssets = (assets) =>
    Object.fromEntries(
      Object.entries(assets).filter(
        ([key]) => !["run_worker_first", "raw_run_worker_first"].includes(key),
      ),
    );
  if (
    !comparison.noUnexpectedAdditions ||
    !comparison.existingNamesAndTypesRetained ||
    !comparison.knownResourceCoordinatesRetained ||
    !comparison.bindingsReady ||
    !comparison.switchesDisabled ||
    !originalAssets ||
    !candidateAssets ||
    canonical(retainedAssets(originalAssets)) !==
      canonical(retainedAssets(candidateAssets)) ||
    !(
      candidateAssets.run_worker_first === true ||
      candidateAssets.raw_run_worker_first === true
    ) ||
    !Object.values(
      requiredFlags(candidate, { preserveMaintenance: true }),
    ).every((item) => item.present && item.plainText && item.satisfiesDesired)
  )
    throw Error(
      "Uploaded Worker bindings did not read back; do not select traffic",
    );
  await checkpoint({
    phase: "candidate-bindings-verified",
    sourceSha: sha,
    activeVersionId: before.active.id,
    candidateVersionId: result.id,
  });
  return {
    candidateVersionId: result.id,
    featureEnabled: false,
    containerHealthVerified: false,
    trafficSelected: false,
  };
}
