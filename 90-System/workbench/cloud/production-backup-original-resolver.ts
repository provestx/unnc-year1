import {
  ProductionBackupError,
  productionBackupCanonicalJson as canonical,
  productionBackupDigest as digest,
  type ProductionBackupSummary,
} from "./production-backup";
import type { LegacyAssetsProducerScope } from "./production-legacy-assets-producer";
import type { LargeOriginalBackupContext } from "./production-backup-large";
import type { LargeOriginal } from "./intake/large-upload-storage";
import { createProductionBackupOriginalVerifier } from "./production-backup-original-verifier";
import type { BackupMutationGate } from "./production-backup";
import type { ReleaseMaintenanceSnapshot } from "../lib/access/release-maintenance";

const encode = (v: unknown) => new TextEncoder().encode(canonical(v));
const fail = (): never => {
  throw new ProductionBackupError("ARTIFACT_MISMATCH");
};

// Both dependencies are fixed server-owned handles. A durable aggregate record
// is only a claim: the coordinator independently opens and authenticates the
// encrypted graph before resolving its exact key and hash.
export function createAuthenticatedOriginalResolver(config: {
  readOperation(operationId: string): Promise<Uint8Array | null>;
  coordinator: {
    resolveProtectedLargeOriginal(
      summary: ProductionBackupSummary,
      requestHash: string,
      snapshotSha256: string,
    ): Promise<{
      original: LargeOriginal;
      context: Omit<LargeOriginalBackupContext, "gate">;
    }>;
  };
  maxRecordBytes: number;
}) {
  if (
    typeof config?.readOperation !== "function" ||
    typeof config.coordinator?.resolveProtectedLargeOriginal !== "function" ||
    !Number.isSafeInteger(config.maxRecordBytes) ||
    config.maxRecordBytes < 1 ||
    config.maxRecordBytes > 1024 * 1024
  )
    fail();
  return async (requestHash: string, scope: LegacyAssetsProducerScope) => {
    if (
      !/^[a-f0-9]{64}$/.test(requestHash ?? "") ||
      scope?.epoch?.state !== "closed" ||
      !scope.epoch.manifestHash
    )
      fail();
    const raw = await config.readOperation(scope.operationId);
    if (!(raw instanceof Uint8Array) || raw.length > config.maxRecordBytes)
      return fail();
    let value: Record<string, unknown>, text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
      value = JSON.parse(text);
    } catch {
      return fail();
    }
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      canonical(value) !== text
    )
      fail();
    const prepared = value.format === "unnc-production-backup-prepared-v1";
    const allowed = prepared
      ? [
          "format",
          "phase",
          "operationId",
          "sourceRevision",
          "scopeHash",
          "snapshotSha256",
          "core",
          "preparedSha256",
          "grantsProductionAdmission",
        ]
      : [
          "format",
          "operationId",
          "sourceRevision",
          "scopeHash",
          "snapshotSha256",
          "core",
          "application",
          "aggregateSha256",
          "grantsProductionAdmission",
        ];
    if (
      (!prepared && value.format !== "unnc-production-backup-aggregate-v1") ||
      (prepared && value.phase !== "core-prepared") ||
      canonical(Object.keys(value).sort()) !== canonical(allowed.sort()) ||
      value.operationId !== scope.operationId ||
      value.scopeHash !== (await digest(encode(scope))) ||
      value.snapshotSha256 !== scope.snapshotSha256 ||
      value.grantsProductionAdmission !== false ||
      typeof value.sourceRevision !== "string" ||
      !/^[a-f0-9]{40}$/.test(value.sourceRevision)
    )
      fail();
    const body = { ...value },
      claimed = prepared ? body.preparedSha256 : body.aggregateSha256;
    delete body.preparedSha256;
    delete body.aggregateSha256;
    if (
      (await digest(encode(body))) !== claimed ||
      !value.core ||
      typeof value.core !== "object" ||
      Array.isArray(value.core)
    )
      fail();
    const core = value.core as ProductionBackupSummary;
    if (
      core.sourceRevision !== value.sourceRevision ||
      core.closedRevision !== scope.epoch.revision ||
      core.manifestHash !== scope.epoch.manifestHash ||
      core.deploymentRevision !== scope.epoch.deploymentRevision ||
      core.grantsProductionAdmission !== false
    )
      fail();
    return config.coordinator.resolveProtectedLargeOriginal(
      core,
      requestHash,
      scope.snapshotSha256,
    );
  };
}

// Pass this server-owned factory to the native guard. It creates no bindings or
// credentials; the guard supplies the live exclusive gate for each operation.
export function createAuthenticatedOriginalVerifierFactory(config: {
  readOperation(operationId: string): Promise<Uint8Array | null>;
  coordinator: Parameters<
    typeof createAuthenticatedOriginalResolver
  >[0]["coordinator"];
  maxRecordBytes: number;
  target: {
    bucket: R2Bucket;
    resourceId: string;
    namespace: LegacyAssetsProducerScope["resources"][number]["namespace"];
  };
  epoch(): Promise<ReleaseMaintenanceSnapshot>;
}) {
  const resolve = createAuthenticatedOriginalResolver(config);
  if (!config.target || typeof config.epoch !== "function") fail();
  const target = {
    ...config.target,
    namespace: config.target.namespace ?? null,
  };
  return (gate: BackupMutationGate) =>
    createProductionBackupOriginalVerifier({
      target,
      epoch: config.epoch,
      gate,
      resolve,
    });
}
