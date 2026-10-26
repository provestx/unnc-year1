// Server-owned functions/opaque handles only. No JSON/env module discovery,
// credentials, resources, approval creation, weak fallback or public SQL route.
import { personalReleaseTargets as target } from "./personal-release-targets.mjs";
import { prepareReviewedPersonalMigrationExecution } from "./reviewed-migration-execution.mjs";
import { createRetainedPersonalPublication } from "./personal-release-publication.mjs";
import { createReviewedPersonalReleaseProvider } from "./personal-release-provider.mjs";
import { z } from "zod";
const required = Object.freeze({
  resources: ["assertResources", "verifySource"],
  maintenance: ["read", "freeze", "assertFrozen", "restore", "retainFailure"],
  protection: ["assertReady", "captureAndRestore", "verify"],
  migration: ["preparePorts"],
});
export function missingPersonalRuntimeHandles(handles) {
  return Object.entries(required)
    .filter(([group, methods]) =>
      methods.some(
        (method) => typeof handles?.[group]?.[method] !== "function",
      ),
    )
    .map(([group]) => group);
}
export function createPersonalReleaseWorkflowRuntime({
  handles,
  root,
  evidence,
  publication,
} = {}) {
  const missing = missingPersonalRuntimeHandles(handles);
  if (
    missing.length ||
    !z.string().uuid().safeParse(handles?.backupOperationId).success
  ) {
    const error = Error(
      "Verified native release handles unavailable; no production action started",
    );
    error.code = "PERSONAL_NATIVE_HANDLES_MISSING";
    error.missing = missing.length ? missing : ["backupOperationId"];
    throw error;
  }
  // Snapshot selected methods. Later caller mutations cannot substitute a port.
  const ports = Object.fromEntries(
    Object.entries(required).map(([group, methods]) => [
      group,
      Object.fromEntries(
        methods.map((method) => [
          method,
          handles[group][method].bind(handles[group]),
        ]),
      ),
    ]),
  );
  const backupOperationId = handles.backupOperationId;
  const assertResources = async (binding) => {
    if (
      binding?.resourceIds?.database !== target.databaseId ||
      binding.resourceIds.restoreDatabase !== target.restoreDatabaseId
    )
      throw Error("PERSONAL_RESOURCE_ID_MISMATCH");
    await ports.resources.assertResources(binding);
    await ports.protection.assertReady(binding);
  };
  let runtime;
  const retained =
    publication ??
    createRetainedPersonalPublication({
      root,
      evidence,
      assertFrozen: ports.maintenance.assertFrozen,
      assertSource: (binding) =>
        createReviewedPersonalReleaseProvider({
          runtime,
          root,
          evidence,
        }).verifyCandidate(binding),
    });
  runtime = Object.freeze({
    assertResources,
    verifySource: ports.resources.verifySource,
    readMaintenance: ports.maintenance.read,
    freeze: ports.maintenance.freeze,
    assertFrozen: ports.maintenance.assertFrozen,
    restoreMaintenance: ports.maintenance.restore,
    retainFailure: ports.maintenance.retainFailure,
    backupOperationId,
    backup: Object.freeze({
      captureAndRestore: ports.protection.captureAndRestore,
      verify: ports.protection.verify,
    }),
    prepareMigration: async (input) =>
      prepareReviewedPersonalMigrationExecution(
        await ports.migration.preparePorts(input),
      ),
    deploy: retained.deploy.bind(retained),
    verifyPublished: retained.verifyPublished.bind(retained),
  });
  return runtime;
}
