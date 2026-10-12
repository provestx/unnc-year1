import { z } from "zod";
import { sha256, uuid } from "../stage2-contracts";
import { requestHash } from "../intake/primitives";
import { legacyOwnerAuditSchema } from "./legacy-owner";

const bindingRevision = z.string().regex(/^[A-Za-z0-9_-]{1,50}$/);
const display = z
  .string()
  .regex(/^[A-Za-z0-9_]{5,15}$/)
  .nullable();
export const ownerRollbackManifestSchema = z
  .object({
    schemaVersion: z.literal("unnc-owner-rollback-v1"),
    operationId: uuid,
    planRevision: uuid,
    maintenance: z
      .object({
        revision: uuid,
        manifestHash: sha256,
        deploymentRevision: z.string().regex(/^[A-Za-z0-9_-]{1,50}$/),
      })
      .strict(),
    binding: z
      .object({
        bindingRevision,
        formerProvestAccountId: uuid,
        destinyAccountId: uuid,
        evidenceRef: z.string().min(1).max(200),
        aliasEnabled: z.literal(true),
      })
      .strict(),
    forward: z.object({ operationId: uuid, requestHash: sha256 }).strict(),
    before: z
      .object({
        formerLogin: z.enum(["provest", "provestx"]),
        formerProfileExists: z.boolean(),
        formerDisplay: display,
        destinyProfileExists: z.boolean(),
        destinyDisplay: display,
      })
      .strict(),
    verifiedBackupDigest: sha256,
    authorityMetadataFingerprint: sha256,
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.binding.formerProvestAccountId === value.binding.destinyAccountId ||
      value.operationId === value.forward.operationId ||
      value.before.formerProfileExists !==
        (value.before.formerDisplay !== null) ||
      value.before.destinyProfileExists !==
        (value.before.destinyDisplay !== null)
    )
      context.addIssue({
        code: "custom",
        message: "INVALID_ROLLBACK_MANIFEST",
      });
  });
export type OwnerRollbackManifest = z.infer<typeof ownerRollbackManifestSchema>;
export type OwnerRollbackPhase = "revoke" | "restore";

// Maintenance coordinates are assigned after this digest is fixed. The phase
// request hashes below include every coordinate and are distinct for H1/H2.
export async function ownerRollbackManifestHash(raw: OwnerRollbackManifest) {
  const {
    operationId: _operation,
    maintenance,
    ...metadata
  } = ownerRollbackManifestSchema.parse(raw);
  void _operation;
  return requestHash({
    ...metadata,
    deploymentRevision: maintenance.deploymentRevision,
  });
}
export async function ownerRollbackPhaseRequestHash(
  phase: OwnerRollbackPhase,
  raw: OwnerRollbackManifest,
) {
  return requestHash({
    phase: z.enum(["revoke", "restore"]).parse(phase),
    manifest: ownerRollbackManifestSchema.parse(raw),
  });
}
export const ownerRollbackReceiptSchema = z
  .object({
    schemaVersion: z.literal("unnc-owner-rollback-v1"),
    operationId: uuid,
    planRevision: uuid,
    phase: z.enum(["revoke", "restore"]),
    requestHash: sha256,
    manifestHash: sha256,
    bindingRevision,
    formerAccountId: uuid,
    destinyAccountId: uuid,
    remainingEnrollments: z.literal(0),
    ownerAuthorized: z.literal(false),
    namesRestored: z.boolean(),
    completedAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .refine((value) => value.namesRestored === (value.phase === "restore"));
export const ownerRollbackEnvelopeSchema = z
  .object({
    manifest: ownerRollbackManifestSchema,
    receipt: ownerRollbackReceiptSchema,
    auditEvent: legacyOwnerAuditSchema,
  })
  .strict();
export type OwnerRollbackReceipt = z.infer<typeof ownerRollbackReceiptSchema>;
export type OwnerRollbackEnvelope = z.infer<typeof ownerRollbackEnvelopeSchema>;

// This is a server-owned port, never an HTTP DTO. A verified artifact must be
// read by the trusted adapter, with byte/schema/metadata coverage and an actual
// local restore rehearsal; flags supplied by a caller do not constitute proof.
export type OwnerRollbackSqlCheck = {
  sql: string;
  bindings: readonly (string | number | null)[];
};
export interface OwnerRollbackPreflightPort {
  checks(expected: {
    manifestHash: string;
    backupDigest: string;
  }): Promise<readonly OwnerRollbackSqlCheck[]>;
}
