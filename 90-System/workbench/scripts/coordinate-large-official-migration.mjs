// Cloudflare's script deployment API supports DO lifecycle migrations. Unlike
// version upload, this selects the closed Worker immediately. Never call it
// while an earlier upload outcome is unknown.
import {
  accountId,
  cloudflare,
  requireDispatch,
  workerName,
} from "./release-backup.mjs";
import { serializeRetainedLargeWorker } from "./serialize-large-worker-candidate.mjs";
import { compareLargeUploadBindingTransition } from "./large-upload-resource-check.mjs";
import { bindingDeclarations } from "./release-candidate-config.mjs";
import { releasePhase } from "./release-safe-diagnostics.mjs";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const canonical = (value) => JSON.stringify(value);
export async function coordinateOfficialLargeMigration({
  env = process.env,
  sha,
  checkpoint,
  assertLease,
  verifySource,
  verifyBackup,
  assertMaintenance,
  verifyImages,
  verifyContainers,
  readState,
  serialize = serializeRetainedLargeWorker,
  deploy,
} = {}) {
  const state = await releasePhase("checkpoint-validate", async () => {
    requireDispatch(env);
    if (
      !/^[a-f0-9]{40}$/.test(sha ?? "") ||
      env.GITHUB_SHA !== sha ||
      env.EXPECTED_RELEASE_SHA !== sha ||
      !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? "") ||
      env.GITHUB_RUN_ATTEMPT !== "1" ||
      !/^[a-zA-Z0-9_:.-]{1,120}$/.test(env.UNNC_LEASE_OWNER ?? "") ||
      [
        assertLease,
        verifySource,
        verifyBackup,
        assertMaintenance,
        verifyImages,
        verifyContainers,
        readState,
        serialize,
      ].some((f) => typeof f !== "function") ||
      typeof checkpoint?.state !== "function" ||
      typeof checkpoint?.update !== "function"
    )
      throw Error("Migration authority unavailable");
    const state = checkpoint.state();
    if (
      state.phase !== "images-staged" ||
      state.sourceSha !== sha ||
      state.runId !== env.GITHUB_RUN_ID ||
      state.owner !== env.UNNC_LEASE_OWNER ||
      !state.images ||
      Object.keys(state.images).sort().join(",") !== "image,office,pdf"
    )
      throw Error("Unknown or incomplete prior upload blocks migration");
    for (const kind of ["pdf", "office", "image"])
      if (
        !new RegExp(
          `^registry\\.cloudflare\\.com/${accountId}/unnc-${kind}@sha256:[a-f0-9]{64}$`,
        ).test(state.images[kind] ?? "")
      )
        throw Error("Image digest invalid");
    return state;
  });
  await releasePhase("lease", assertLease);
  await releasePhase("source", () => verifySource(sha));
  await releasePhase("backup", verifyBackup);
  await releasePhase("maintenance", assertMaintenance);
  await releasePhase("image-verification", async () => {
    if ((await verifyImages(state.images)) !== true)
      throw Error("Image verification unconfirmed");
  });
  await releasePhase("container-inventory", async () => {
    if ((await verifyContainers()) !== true)
      throw Error("Container inventory unconfirmed");
  });
  const before = await releasePhase("baseline-read", readState);
  await releasePhase("baseline-read", async () => {
    if (
      !uuid.test(before.active?.id ?? "") ||
      before.latestVersionId !== before.active.id ||
      typeof before.migrationTag !== "string" ||
      !before.migrationTag
    )
      throw Error("Exact active baseline unavailable");
    if (
      state.recoveredUnknownUpload &&
      (state.recoveredUnknownUpload.outcome !== "unknown" ||
        state.recoveredUnknownUpload.decision !==
          "user-approved-distinct-official-migration" ||
        state.recoveredUnknownUpload.priorActiveVersionId !==
          before.active.id ||
        state.recoveredUnknownUpload.priorMigrationTag !== before.migrationTag)
    )
      throw Error("Recovered upload baseline changed");
  });
  const artifact = await releasePhase("migration-prepare", () =>
    serialize({
      active: before.active,
      sha,
      latestVersionId: before.latestVersionId,
      observedMigrationTag: before.migrationTag,
    }),
  );
  await releasePhase("migration-validate", async () => {
    if (
      artifact?.deployable !== false ||
      artifact.activeVersionId !== before.active.id ||
      !(artifact.bytes instanceof Uint8Array) ||
      !/^multipart\/form-data; boundary=[A-Za-z0-9_-]+$/.test(
        artifact.contentType ?? "",
      )
    )
      throw Error("Migration artifact invalid");
    const form = await new Response(artifact.bytes, {
      headers: { "Content-Type": artifact.contentType },
    }).formData();
    if (
      form.getAll("metadata").length !== 1 ||
      typeof form.get("metadata") !== "string"
    )
      throw Error("Migration metadata unavailable");
    const metadata = JSON.parse(form.get("metadata"));
    const classes = [
      "LargePdfContainer",
      "LargeOfficeContainer",
      "LargeImageContainer",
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
          ...classes.map((class_name, index) => ({
            name: [
              "LARGE_PDF_CONTAINER",
              "LARGE_OFFICE_CONTAINER",
              "LARGE_IMAGE_CONTAINER",
            ][index],
            type: "durable_object_namespace",
            class_name,
          })),
        ]) ||
      canonical(metadata.migrations) !==
        canonical({
          old_tag: before.migrationTag,
          new_tag: "v4-large-image",
          steps: classes.map((name) => ({ new_sqlite_classes: [name] })),
        }) ||
      !Array.isArray(metadata.bindings) ||
      [
        "LARGE_UPLOADS_ENABLED",
        "LARGE_OFFICE_UPLOADS_ENABLED",
        "LARGE_IMAGE_UPLOADS_ENABLED",
      ].some((name) =>
        metadata.bindings.some(
          (b) =>
            b.name === name && b.type === "plain_text" && b.text === "true",
        ),
      )
    )
      throw Error("Unsafe direct migration metadata");
  });
  await releasePhase("lease", assertLease);
  await releasePhase("source", () => verifySource(sha));
  await releasePhase("backup", verifyBackup);
  await releasePhase("maintenance", assertMaintenance);
  const again = await releasePhase("baseline-recheck", readState);
  await releasePhase("baseline-recheck", async () => {
    if (
      again.active?.id !== before.active.id ||
      again.latestVersionId !== before.latestVersionId ||
      again.migrationTag !== before.migrationTag ||
      canonical(again.active.version.resources) !==
        canonical(before.active.version.resources)
    )
      throw Error("Migration baseline changed");
  });
  await releasePhase("checkpoint-write", () =>
    checkpoint.update({
      phase: "official-migration-starting",
      activeVersionId: before.active.id,
      migrationTag: before.migrationTag,
    }),
  );
  await releasePhase("lease", assertLease);
  await releasePhase("maintenance", assertMaintenance);
  const send =
    deploy ??
    ((bytes, contentType) =>
      cloudflare(`/workers/scripts/${workerName}?bindings_inherit=strict`, {
        method: "PUT",
        body: bytes,
        headers: { "Content-Type": contentType },
      }));
  // One official deployment call. No retry and no rollback on uncertain result.
  await releasePhase("migration-deploy", () =>
    send(artifact.bytes, artifact.contentType),
  );
  const after = await releasePhase("migration-readback", readState);
  await releasePhase("migration-readback", async () => {
    if (
      !uuid.test(after.active?.id ?? "") ||
      after.active.id === before.active.id ||
      after.latestVersionId !== after.active.id ||
      after.migrationTag !== "v4-large-image" ||
      after.active.version?.annotations?.["workers/message"] !==
        `UNNC Study 1.1 ${sha}`
    )
      throw Error("Official migration readback unconfirmed");
    const comparison = compareLargeUploadBindingTransition(
      before.active.version,
      after.active.version,
    );
    const oldAssets = before.active.version.resources?.script_runtime?.assets,
      newAssets = after.active.version.resources?.script_runtime?.assets;
    const retained = (x) =>
      Object.fromEntries(
        Object.entries(x ?? {}).filter(
          ([key]) =>
            !["run_worker_first", "raw_run_worker_first"].includes(key),
        ),
      );
    if (
      !comparison.noUnexpectedAdditions ||
      !comparison.existingNamesAndTypesRetained ||
      !comparison.knownResourceCoordinatesRetained ||
      !comparison.bindingsReady ||
      !comparison.switchesDisabled ||
      canonical(
        before.active.version.resources.bindings.find(
          (b) => b.name === "STAGE2_MAINTENANCE_ENABLED",
        ) ?? null,
      ) !==
        canonical(
          after.active.version.resources.bindings.find(
            (b) => b.name === "STAGE2_MAINTENANCE_ENABLED",
          ) ?? null,
        ) ||
      !oldAssets ||
      !newAssets ||
      canonical(retained(oldAssets)) !== canonical(retained(newAssets)) ||
      !(
        newAssets.run_worker_first === true ||
        newAssets.raw_run_worker_first === true
      )
    )
      throw Error("Migrated Worker resources unconfirmed");
  });
  await releasePhase("lease", assertLease);
  await releasePhase("maintenance", assertMaintenance);
  await releasePhase("checkpoint-write", () =>
    checkpoint.update({
      phase: "official-migration-selected",
      candidateVersionId: after.active.id,
      activeVersionId: before.active.id,
    }),
  );
  return {
    candidateVersionId: after.active.id,
    previousActive: before.active,
    featureEnabled: false,
    trafficSelected: true,
  };
}
