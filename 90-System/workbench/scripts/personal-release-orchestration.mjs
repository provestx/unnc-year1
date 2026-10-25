// Minimal release order over trusted, already-bound server ports. No discovery,
// credential access, resource creation, SQL endpoint or approval writer exists.
import { z } from "zod";
const sha = z.string().regex(/^[a-f0-9]{40}$/),
  digest = z.string().regex(/^[a-f0-9]{64}$/);
const bindingSchema = z
  .object({
    sourceRevision: sha,
    sourceTree: sha,
    artifactSha256: digest,
    runId: z.string().regex(/^[0-9]+-[0-9]+$/),
    resourceIds: z
      .object({
        database: z.string().min(1).max(200),
        restoreDatabase: z.string().min(1).max(200),
      })
      .strict(),
  })
  .strict();
const same = (a, b) =>
  a &&
  Object.keys(a).length === 3 &&
  ["sourceRevision", "sourceTree", "artifactSha256"].every(
    (k) => a[k] === b[k],
  );
function closed(stage, maintenance = "unconfirmed") {
  return Object.assign(
    new Error(
      `Personal release stopped during ${stage}; maintenance ${maintenance}; no automatic rollback or retry`,
    ),
    { code: "PERSONAL_RELEASE_CLOSED", stage, maintenance },
  );
}
export async function runReviewedPersonalRelease({
  sourceRevision,
  sourceTree,
  artifactSha256,
  runId,
  resourceIds,
  restoreOriginalMaintenance = true,
  provider,
} = {}) {
  const parsed = bindingSchema.safeParse({
    sourceRevision,
    sourceTree,
    artifactSha256,
    runId,
    resourceIds,
  });
  if (
    !parsed.success ||
    typeof restoreOriginalMaintenance !== "boolean" ||
    !provider ||
    parsed.data.resourceIds.database === parsed.data.resourceIds.restoreDatabase
  )
    throw closed("configuration");
  const binding = Object.freeze({
    ...parsed.data,
    resourceIds: Object.freeze({ ...parsed.data.resourceIds }),
  });
  const names = [
    "verifyCandidate",
    "readMaintenance",
    "freeze",
    "assertFrozen",
    "prepareMigration",
    "deploy",
    "verifyPublished",
    "restoreMaintenance",
    "retainFailure",
  ];
  if (
    names.some((n) => typeof provider[n] !== "function") ||
    typeof provider.backup?.captureAndRestore !== "function" ||
    typeof provider.backup?.verify !== "function" ||
    !z.string().uuid().safeParse(provider.backupOperationId).success
  )
    throw closed("configuration");
  // Retain the selected functions; later caller option replacement grants nothing.
  const p = Object.freeze(
    Object.fromEntries(names.map((n) => [n, provider[n].bind(provider)])),
  );
  const capture = provider.backup.captureAndRestore.bind(provider.backup),
    verify = provider.backup.verify.bind(provider.backup),
    operationId = provider.backupOperationId;
  let stage = "verify-candidate",
    freeze,
    original;
  try {
    const identity = { sourceRevision, sourceTree, artifactSha256 };
    const confirmed = await p.verifyCandidate(binding);
    if (!same(confirmed, identity)) throw closed(stage);
    stage = "read-original-maintenance";
    original = await p.readMaintenance();
    if (!original || typeof original.enabled !== "boolean") throw closed(stage);
    // Preserve the exact original settings for a conditional final restoration.
    original = Object.freeze(structuredClone(original));
    stage = "freeze-writers";
    freeze = await p.freeze(binding);
    if (
      !freeze ||
      freeze.lease?.runId !== runId ||
      freeze.lease.owner !== "publish-" + runId ||
      freeze.closedEpoch?.state !== "closed" ||
      freeze.closedEpoch.resourceId !== binding.resourceIds.database ||
      !z.string().uuid().safeParse(freeze.closeOperationId).success
    )
      throw closed(stage);
    await p.assertFrozen(freeze);
    stage = "protect-and-restore";
    const proof = await capture({ sourceRevision, operationId });
    const summary = await verify(proof);
    if (
      !summary ||
      summary.sourceRevision !== sourceRevision ||
      summary.operationId !== operationId ||
      summary.application?.complete !== true ||
      summary.application.schemaProfile !== "daily-0012-v1" ||
      summary.core?.actualIndependentReadback !== true ||
      summary.core.protectedArtifactPersisted !== true ||
      !summary.core.protectedArtifact ||
      !summary.core.sourceResourceIds.includes(binding.resourceIds.database) ||
      !summary.core.targetResourceIds.includes(
        binding.resourceIds.restoreDatabase,
      ) ||
      summary.core.closedRevision !== freeze.closedEpoch.revision ||
      summary.core.manifestHash !== freeze.closedEpoch.manifestHash ||
      summary.core.deploymentRevision !== freeze.closedEpoch.deploymentRevision
    )
      throw closed(stage);
    await p.assertFrozen(freeze);
    stage = "prepare-migration";
    const migration = await p.prepareMigration({
      binding,
      freeze,
      proof,
      summary,
    });
    if (
      typeof migration?.inspect !== "function" ||
      typeof migration.apply !== "function"
    )
      throw closed(stage);
    const inspect = migration.inspect.bind(migration),
      apply = migration.apply.bind(migration);
    const before = await inspect();
    if (
      before.resourceId !== binding.resourceIds.database ||
      before.sourceRevision !== sourceRevision ||
      (!before.complete && before.next !== "0013")
    )
      throw closed(stage);
    stage = "migrate-0013";
    const receipt = await apply();
    if (
      receipt?.migrationId !== "0013" ||
      receipt.closedRevision !== freeze.closedEpoch.revision
    )
      throw closed(stage);
    const after = await inspect();
    if (
      after.complete !== true ||
      after.resourceId !== binding.resourceIds.database ||
      after.sourceRevision !== sourceRevision
    )
      throw closed(stage);
    await p.assertFrozen(freeze);
    // Migration may have committed. No failure path selects an old shared build
    // or restores a pre0013 database over newer writes.
    stage = "deploy-tested-artifact";
    const reconfirmed = await p.verifyCandidate(binding);
    if (!same(reconfirmed, identity)) throw closed(stage);
    const deployment = await p.deploy({ binding, freeze, receipt });
    if (
      deployment?.sourceRevision !== sourceRevision ||
      deployment.artifactSha256 !== artifactSha256
    )
      throw closed(stage);
    await p.assertFrozen(freeze);
    stage = "read-only-verification";
    const observed = await p.verifyPublished({
      binding,
      freeze,
      receipt,
      deployment,
    });
    if (
      observed?.sourceRevision !== sourceRevision ||
      observed.artifactSha256 !== artifactSha256 ||
      observed.readOnly !== true
    )
      throw closed(stage);
    await p.assertFrozen(freeze);
    let maintenance = { enabled: true },
      restored = false;
    if (restoreOriginalMaintenance) {
      stage = "restore-original-maintenance";
      maintenance = await p.restoreMaintenance({ original, freeze });
      if (!maintenance || maintenance.enabled !== original.enabled)
        throw closed(stage);
      const current = await p.readMaintenance();
      if (
        current.enabled !== original.enabled ||
        (Object.hasOwn(original, "payload") &&
          current.payload !== original.payload)
      )
        throw closed(stage);
      restored = true;
    }
    return Object.freeze({
      sourceRevision,
      sourceTree,
      artifactSha256,
      runId,
      migrationId: "0013",
      migrationOperationHash: receipt.operationHash,
      backupOperationId: operationId,
      protectedArtifactSha256: summary.core.protectedArtifact.ciphertextSha256,
      restoreEvidenceSha256: summary.aggregateSha256,
      maintenanceRestored: restored,
      maintenanceEnabled: maintenance.enabled,
      productionRpoZeroEstablished: false,
    });
  } catch {
    let retained = "unconfirmed";
    try {
      const result = await p.retainFailure({ freeze, stage });
      if (result?.closed === true) retained = "closed";
    } catch {
      /* Unknown state is reported; no synthetic rollback or reopen. */
    }
    throw closed(stage, retained);
  }
}
