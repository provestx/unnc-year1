import { z } from "zod";
import { uuid, sha256 } from "../stage2-contracts";

export const releaseSymbol = z.string().regex(/^[A-Za-z0-9_-]{1,50}$/);
export const releaseSourceRef = z.string().regex(/^[A-Za-z0-9:._-]{1,200}$/);
export const releaseBindingSchema = z
  .object({
    mode: z.literal("isolated-development"),
    syntheticAccountIds: z.array(uuid).min(1).max(100),
    deploymentRevision: releaseSymbol,
  })
  .strict()
  .refine(
    (value) =>
      new Set(value.syntheticAccountIds).size ===
      value.syntheticAccountIds.length,
  );
export type ReleaseMaintenanceBinding = Omit<
  z.infer<typeof releaseBindingSchema>,
  "syntheticAccountIds"
> & { syntheticAccountIds: readonly string[] };
export const releaseSnapshotSchema = z
  .object({
    state: z.enum(["open", "closed"]),
    revision: uuid,
    manifestHash: sha256.nullable(),
    deploymentRevision: releaseSymbol,
  })
  .strict();
export type ReleaseMaintenanceSnapshot = z.infer<typeof releaseSnapshotSchema>;
export type ReleaseSqlCheck = {
  sql: string;
  bindings: readonly (string | number | null)[];
};
declare const authorityBrand: unique symbol;
declare const providerBrand: unique symbol;
export type ReleaseOfflineAuthority = { readonly [authorityBrand]: true };
export type ReleaseBackupProvider = { readonly [providerBrand]: true };
export class ReleaseMaintenanceError extends Error {
  constructor(
    public readonly code:
      | "MAINTENANCE_CLOSED"
      | "UNAVAILABLE"
      | "FORBIDDEN"
      | "REVISION_CONFLICT"
      | "IDEMPOTENCY_CONFLICT"
      | "BACKUP_INCOMPLETE"
      | "INVALID_INPUT",
    public readonly status: 503 | 409 | 403 = 503,
    public readonly retryable = status === 503,
  ) {
    super(code);
  }
}
export const releaseInitializeSchema = z
  .object({
    operationId: uuid,
    revision: uuid,
    state: z.enum(["open", "closed"]),
    manifestHash: sha256.nullable(),
  })
  .strict();
export const releaseTransitionSchema = z
  .object({
    operationId: uuid,
    expectedRevision: uuid,
    revision: uuid,
    manifestHash: sha256.nullable(),
  })
  .strict();
export type ReleaseInitializeInput = z.infer<typeof releaseInitializeSchema>;
export type ReleaseTransitionInput = z.infer<typeof releaseTransitionSchema>;
export const releaseReceiptSchema = z
  .object({
    version: z.literal(1),
    operationId: uuid,
    action: z.enum(["initialize", "close", "open"]),
    expectedRevision: uuid.nullable(),
    newRevision: uuid,
    state: z.enum(["open", "closed"]),
    manifestHash: sha256.nullable(),
    deploymentRevision: releaseSymbol,
    requestHash: sha256,
  })
  .strict();
export type ReleaseMaintenanceReceipt = z.infer<typeof releaseReceiptSchema>;
export const releaseSchemaRowSchema = z
  .object({
    type: z.enum(["table", "index", "trigger", "view"]),
    name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/),
    tableName: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/),
    sql: z.string().min(1).max(64000),
  })
  .strict();
const scalar = z.union([z.string(), z.number().finite(), z.null()]);
export const releaseBackupArtifactSchema = z
  .object({
    format: z.literal("unnc-synthetic-db-backup-v1"),
    scope: z.enum(["synthetic_full", "safe_metadata"]),
    sourceRef: releaseSourceRef,
    schema: z.array(releaseSchemaRowSchema).max(500),
    tables: z
      .array(
        z
          .object({
            name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/),
            columns: z
              .array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/))
              .max(100),
            rows: z.array(z.record(scalar)).max(10000),
          })
          .strict(),
      )
      .max(200),
  })
  .strict();
export type ReleaseBackupArtifact = z.infer<typeof releaseBackupArtifactSchema>;
export type ReleaseBackupSummary = {
  scope: "synthetic_full" | "safe_metadata";
  backupDigest: string;
  schemaHash: string;
  metadataHash: string;
  coverageHash: string;
  rehearsalHash: string;
  providerId: string;
  sourceRef: string;
};
export const releaseBackupRequirementsSchema = z
  .object({
    manifestHash: sha256,
    schemaHash: sha256,
    backupDigest: sha256,
  })
  .strict();
export type ReleaseBackupRequirements = z.infer<
  typeof releaseBackupRequirementsSchema
>;
export type ReleaseBackupPreflight = {
  checks(expected: {
    manifestHash: string;
    backupDigest: string;
  }): Promise<readonly ReleaseSqlCheck[]>;
};
