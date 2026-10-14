// Concrete server-only owner operations. An independently loaded action and
// the existing assembly evidence authorize this exact database and plan.
import { z } from "zod";
import { sha256, uuid } from "../lib/stage2-contracts";
import { canonical, requestHash } from "../lib/intake/primitives";
import {
  releaseSourceRef,
  releaseSymbol,
} from "../lib/access/release-maintenance";
import {
  LegacyOwnerError,
  legacyOwnerActivationSchema,
  legacyOwnerBindingSchema,
} from "../lib/access/legacy-owner";
import {
  ownerRollbackManifestSchema,
  ownerRollbackManifestHash,
} from "../lib/access/owner-rollback";
import {
  productionAssemblyReview,
  productionAssemblyDigest,
  type ProductionAssemblyAuthority,
} from "./production-authority";
import {
  assertProductionOwnerMaintenancePort,
  type ProductionOwnerMaintenancePort,
} from "./access/release-maintenance";
import {
  activateLegacyOwnerBridge,
  bindProductionLegacyOwnerBridge,
  unbindLegacyOwnerBridge,
} from "./access/legacy-owner";
import {
  bindProductionOwnerRollbackAuthority,
  createOwnerRollbackExecutor,
  readOwnerRollbackAuthorityMetadata,
} from "./access/owner-rollback";

const coordinates = z
  .object({
    revision: uuid,
    manifestHash: sha256,
    deploymentRevision: releaseSymbol,
  })
  .strict();
const recordSchema = z
  .object({
    format: z.literal("unnc-production-owner-operation-v1"),
    approvalId: releaseSourceRef,
    assemblyApprovalId: releaseSourceRef,
    assemblyDigest: sha256,
    sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
    databaseResourceId: releaseSourceRef,
    permissionAuditDigest: sha256,
    nativeIdentityDigest: sha256,
    completeBackupRestoreDigest: sha256,
    verifiedBackupDigest: sha256,
    binding: legacyOwnerBindingSchema,
    maintenance: coordinates,
    expiresAt: z.number().int().safe().positive(),
    action: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("activate"),
          input: legacyOwnerActivationSchema,
          requestHash: sha256,
        })
        .strict(),
      z
        .object({
          kind: z.literal("rollback"),
          manifest: ownerRollbackManifestSchema,
        })
        .strict(),
    ]),
  })
  .strict();
export type ProductionOwnerOperationRecord = z.infer<typeof recordSchema>;
export type ProductionOwnerOperationRoot = {
  read(approvalId: string): Promise<unknown>;
};
declare const operationBrand: unique symbol;
export type ProductionOwnerOperationAuthority = {
  readonly [operationBrand]: true;
};
type Saved = {
  database: D1Database;
  assemblyAuthority: ProductionAssemblyAuthority;
  record: Readonly<ProductionOwnerOperationRecord>;
  root: ProductionOwnerOperationRoot;
  maintenance: ProductionOwnerMaintenancePort;
  now: () => number;
};
const operations = new WeakMap<object, Saved>();
const forbidden = () => new LegacyOwnerError("FORBIDDEN", 403);
const freeze = <T>(value: T): T => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};
function saved(
  database: D1Database,
  authority: ProductionOwnerOperationAuthority,
): Saved {
  const value =
    authority && typeof authority === "object"
      ? operations.get(authority)
      : undefined;
  if (!value || value.database !== database) throw forbidden();
  const review = productionAssemblyReview(value.assemblyAuthority, database);
  const r = value.record;
  assertProductionOwnerMaintenancePort(
    database,
    value.assemblyAuthority,
    value.maintenance,
  );
  if (
    r.assemblyApprovalId !== review.approvalId ||
    r.assemblyDigest !==
      productionAssemblyDigest(value.assemblyAuthority, database) ||
    r.sourceRevision !== review.sourceRevision ||
    r.databaseResourceId !== review.resourceIds.database ||
    r.maintenance.deploymentRevision !== review.deploymentRevision ||
    r.permissionAuditDigest !== review.evidence.permissionAudit ||
    r.nativeIdentityDigest !== review.evidence.nativeIdentity ||
    r.completeBackupRestoreDigest !== review.evidence.completeBackupRestore ||
    r.expiresAt > review.expiresAt
  )
    throw forbidden();
  return value;
}

export async function loadProductionOwnerOperationAuthority(options: {
  database: D1Database;
  assemblyAuthority: ProductionAssemblyAuthority;
  approvalId: string;
  root: ProductionOwnerOperationRoot;
  maintenance: ProductionOwnerMaintenancePort;
  now?: () => number;
}): Promise<ProductionOwnerOperationAuthority> {
  if (typeof options.root?.read !== "function") throw forbidden();
  productionAssemblyReview(options.assemblyAuthority, options.database);
  assertProductionOwnerMaintenancePort(
    options.database,
    options.assemblyAuthority,
    options.maintenance,
  );
  const parsed = recordSchema.safeParse(
    await options.root.read(options.approvalId),
  );
  if (!parsed.success || parsed.data.approvalId !== options.approvalId)
    throw forbidden();
  const record = freeze(structuredClone(parsed.data));
  if (record.action.kind === "activate") {
    if (
      (await requestHash({
        input: record.action.input,
        binding: record.binding,
      })) !== record.action.requestHash
    )
      throw forbidden();
  } else if (
    canonical(record.action.manifest.binding) !== canonical(record.binding) ||
    canonical(record.action.manifest.maintenance) !==
      canonical(record.maintenance) ||
    record.action.manifest.verifiedBackupDigest !==
      record.verifiedBackupDigest ||
    (await ownerRollbackManifestHash(record.action.manifest)) !==
      record.maintenance.manifestHash
  )
    throw forbidden();
  const last = recordSchema.safeParse(
    await options.root.read(options.approvalId),
  );
  if (!last.success || canonical(last.data) !== canonical(record))
    throw forbidden();
  const token = Object.freeze({}) as ProductionOwnerOperationAuthority;
  operations.set(token, { ...options, record, now: options.now ?? Date.now });
  try {
    saved(options.database, token);
  } catch (error) {
    operations.delete(token);
    throw error;
  }
  return token;
}

// Metadata reads may validate a committed action after its write deadline.
// New writes always re-read the immutable approval and enforce that deadline.
export function productionOwnerOperationBinding(
  database: D1Database,
  authority: ProductionOwnerOperationAuthority,
) {
  const value = saved(database, authority);
  return Object.freeze({
    record: value.record,
    async revalidate(write = false) {
      saved(database, authority);
      const current = recordSchema.safeParse(
        await value.root.read(value.record.approvalId),
      );
      if (
        !current.success ||
        canonical(current.data) !== canonical(value.record) ||
        (write && value.record.expiresAt <= value.now())
      )
        throw forbidden();
      saved(database, authority);
    },
    async checks() {
      await this.revalidate(true);
      return value.maintenance.checks(value.record.maintenance);
    },
    async batch<T = unknown>(
      statements: readonly D1PreparedStatement[],
    ): Promise<D1Result<T>[]> {
      await this.revalidate(true);
      return value.maintenance.batch<T>(value.record.maintenance, statements);
    },
  });
}

export function createProductionOwnerOperations(
  database: D1Database,
  authority: ProductionOwnerOperationAuthority,
) {
  const bound = productionOwnerOperationBinding(database, authority);
  if (bound.record.action.kind === "activate") {
    const input = bound.record.action.input;
    return Object.freeze({
      kind: "activate" as const,
      async activate() {
        bindProductionLegacyOwnerBridge(database, authority);
        return activateLegacyOwnerBridge(database, input);
      },
    });
  }
  const manifest = bound.record.action.manifest;
  const rollbackAuthority = bindProductionOwnerRollbackAuthority(
    database,
    authority,
  );
  const executor = createOwnerRollbackExecutor(database, rollbackAuthority);
  return Object.freeze({
    kind: "rollback" as const,
    rollback: Object.freeze({
      metadata: () =>
        readOwnerRollbackAuthorityMetadata(database, rollbackAuthority),
      inspect: () => executor.inspect(manifest),
      dryRun: () => executor.dryRun(manifest),
      async revoke() {
        const receipt = await executor.revoke(manifest);
        unbindLegacyOwnerBridge(database);
        return receipt;
      },
      async restore() {
        const receipt = await executor.restore(manifest);
        unbindLegacyOwnerBridge(database);
        return receipt;
      },
    }),
  });
}
