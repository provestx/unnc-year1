import {
  ProductionBackupError,
  productionBackupCanonicalJson as canonical,
  productionBackupDigest as digest,
  type BackupMutationGate,
} from "./production-backup";
import {
  verifyLargeOriginalBackup,
  verifyLargeOriginalRestored,
  type LargeOriginalBackupContext,
} from "./production-backup-large";
import {
  largeOriginalKey,
  type LargeOriginal,
} from "./intake/large-upload-storage";
import type {
  LegacyAssetsNativeWrite,
  LegacyAssetsProducerScope,
} from "./production-legacy-assets-producer";
import {
  releaseSnapshotSchema,
  type ReleaseMaintenanceSnapshot,
} from "../lib/access/release-maintenance";

const encode = (v: unknown) => new TextEncoder().encode(canonical(v));
const fail = (
  code: ConstructorParameters<typeof ProductionBackupError>[0],
): never => {
  throw new ProductionBackupError(code);
};
export type OriginalRestoreInput = {
  write: LegacyAssetsNativeWrite;
  scope: LegacyAssetsProducerScope;
  scopeHash: string;
};
export type NativeOriginalRestoreIntent = {
  format: "unnc-original-restore-intent-v1";
  operationId: string;
  scopeHash: string;
  writeId: string;
  resourceId: string;
  namespace: LegacyAssetsNativeWrite["namespace"];
  requestHash: string;
  key: string;
  sha256: string;
  byteLength: number;
  backupScope: string;
  backupRef: string;
  epoch: ReleaseMaintenanceSnapshot;
};

// `resolve` is installed by the server from the independently authenticated
// backup graph, never supplied through RPC. The verifier has no write or
// admission capability and does not create a key or a bucket.
export function createProductionBackupOriginalVerifier(config: {
  target: {
    bucket: R2Bucket;
    resourceId: string;
    namespace: LegacyAssetsNativeWrite["namespace"];
  };
  epoch(): Promise<ReleaseMaintenanceSnapshot>;
  gate: BackupMutationGate;
  resolve(
    requestHash: string,
    scope: LegacyAssetsProducerScope,
  ): Promise<{
    original: LargeOriginal;
    context: Omit<LargeOriginalBackupContext, "gate">;
  }>;
}) {
  if (
    !config?.target?.bucket ||
    typeof config.target.bucket.head !== "function" ||
    typeof config.target.bucket.get !== "function" ||
    !config.target.resourceId ||
    typeof config.epoch !== "function" ||
    typeof config.gate?.run !== "function" ||
    typeof config.resolve !== "function"
  )
    fail("INVALID_PORT");
  const { target, gate } = config;
  async function context(input: OriginalRestoreInput) {
    if (
      !input ||
      !/^[a-f0-9]{64}$/.test(input.scopeHash ?? "") ||
      (await digest(encode(input.scope))) !== input.scopeHash ||
      input.scope.epoch.state !== "closed" ||
      !input.scope.epoch.manifestHash ||
      input.write.condition !== "create-only" ||
      input.write.resourceId !== target.resourceId ||
      canonical(input.write.namespace) !== canonical(target.namespace) ||
      !input.scope.resources.some(
        (r) =>
          r.role === "target-originals" &&
          r.resourceId === target.resourceId &&
          canonical(r.namespace ?? null) === canonical(target.namespace),
      )
    )
      fail("INVALID_PORT");
    const epoch = releaseSnapshotSchema.parse(
      await gate.run(() => config.epoch()),
    );
    if (canonical(epoch) !== canonical(input.scope.epoch))
      fail("OPEN_OR_CHANGED_EPOCH");
    const resolved = await gate.run(() =>
      config.resolve(input.write.requestHash, input.scope),
    );
    if (
      !resolved?.original ||
      resolved.original.partNumber !== undefined ||
      !resolved.context
    )
      fail("INVALID_PORT");
    const original = structuredClone(resolved.original),
      key = largeOriginalKey(original);
    if (target.namespace && !key.startsWith(target.namespace.prefix))
      fail("INVALID_PORT");
    const requestHash = await digest(
      encode({ key, sha256: original.serverSha256 }),
    );
    if (
      requestHash !== input.write.requestHash ||
      input.write.writeId !== `restore-large-original:${requestHash}`
    )
      fail("ARTIFACT_MISMATCH");
    const backup = { ...resolved.context, gate };
    const intent: NativeOriginalRestoreIntent = {
      format: "unnc-original-restore-intent-v1",
      operationId: input.scope.operationId,
      scopeHash: input.scopeHash,
      writeId: input.write.writeId,
      resourceId: target.resourceId,
      namespace: target.namespace,
      requestHash,
      key,
      sha256: original.serverSha256,
      byteLength: original.byteLength,
      backupScope: backup.scope,
      backupRef: backup.ref,
      epoch,
    };
    return { original, backup, intent };
  }
  return Object.freeze({
    async prepare(
      input: OriginalRestoreInput,
    ): Promise<NativeOriginalRestoreIntent> {
      const c = await context(input);
      await verifyLargeOriginalBackup(c.backup, c.original);
      if (await gate.run(() => target.bucket.head(c.intent.key)))
        fail("TARGET_NOT_EMPTY");
      if (canonical((await context(input)).intent) !== canonical(c.intent))
        fail("OPEN_OR_CHANGED_EPOCH");
      return Object.freeze(structuredClone(c.intent));
    },
    async verify(
      intent: NativeOriginalRestoreIntent,
      input: OriginalRestoreInput,
    ) {
      const c = await context(input);
      if (canonical(intent) !== canonical(c.intent)) fail("ARTIFACT_MISMATCH");
      await verifyLargeOriginalRestored(c.backup, target.bucket, c.original);
      if (canonical((await context(input)).intent) !== canonical(c.intent))
        fail("OPEN_OR_CHANGED_EPOCH");
      return {
        ...c.intent,
        format: "unnc-original-restored-v1" as const,
        outcome: "applied" as const,
        grantsProductionAdmission: false as const,
      };
    },
  });
}
