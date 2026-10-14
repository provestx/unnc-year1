import { z } from "zod";
import { uuid } from "../stage2-contracts";
import type { BodyTarget, TrustedPrincipal } from "../stage2-contracts";

const revision = z.string().regex(/^[A-Za-z0-9_-]{1,50}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const ownerId = z.union([uuid, z.literal("legacy:admin")]);
export const legacyOwnerBindingSchema = z
  .object({
    bindingRevision: revision,
    formerProvestAccountId: uuid,
    destinyAccountId: uuid,
    evidenceRef: z.string().min(1).max(200),
    aliasEnabled: z.literal(true),
  })
  .strict()
  .refine((value) => value.formerProvestAccountId !== value.destinyAccountId);
export const legacyOwnerBridgeSchema = z
  .object({
    mode: z.literal("isolated-development"),
    bindingRevision: revision,
    formerProvestAccountId: uuid,
    destinyAccountId: uuid,
    evidenceRef: z.string().min(1).max(200),
  })
  .strict()
  .refine((value) => value.formerProvestAccountId !== value.destinyAccountId);
export type LegacyOwnerBridge = z.infer<typeof legacyOwnerBridgeSchema>;
export type LegacyOwnerBinding = z.infer<typeof legacyOwnerBindingSchema>;
export const LEGACY_OWNER_CAPABILITIES = Object.freeze([
  "business:manage",
  "business:body:read",
  "platform:admins:assign",
] as const);
export type LegacyOwnerPrincipal = {
  kind: "legacy_admin";
  accountId: null;
  dataOwner: "legacy:admin";
  username: "Provest";
  role: "platform_owner";
  capabilities: typeof LEGACY_OWNER_CAPABILITIES;
  grantRevision: `lo:${string}`;
};
export type LegacyOwnerSqlCheck = {
  sql: string;
  bindings: readonly (string | number | null)[];
};
export type LegacyOwnerIdentity = {
  revalidateLegacyOwner(
    principal: TrustedPrincipal | LegacyOwnerPrincipal,
  ): Promise<LegacyOwnerPrincipal>;
  legacyOwnerTransactionChecks(
    principal: TrustedPrincipal | LegacyOwnerPrincipal,
  ): Promise<readonly LegacyOwnerSqlCheck[]>;
};
export class LegacyOwnerError extends Error {
  constructor(
    public readonly code:
      | "AUTH_REQUIRED"
      | "FORBIDDEN"
      | "UNAVAILABLE"
      | "INVALID_INPUT"
      | "NOT_FOUND"
      | "IDEMPOTENCY_CONFLICT"
      | "REVISION_CONFLICT",
    public readonly status = 403,
    public readonly retryable = false,
  ) {
    super(code);
  }
}
export const legacyOwnerActivationSchema = z
  .object({
    operationId: uuid,
    expectedFormerLogin: z.enum(["provest", "provestx"]),
    expectedFormerDisplay: z
      .string()
      .regex(/^[A-Za-z0-9_]{1,32}$/)
      .nullable(),
    expectedDestinyDisplay: z
      .string()
      .regex(/^[A-Za-z0-9_]{1,32}$/)
      .nullable(),
  })
  .strict();
export type LegacyOwnerActivation = z.infer<typeof legacyOwnerActivationSchema>;
export const legacyOwnerActivationReceiptSchema = z
  .object({
    contractVersion: z.literal("unnc-stage2-v1"),
    operationId: uuid,
    subject: z.literal("legacy:admin"),
    bindingRevision: revision,
    formerAccountId: uuid,
    formerLogin: z.literal("provestx"),
    formerDisplay: z.literal("Provestx"),
    destinyAccountId: uuid,
    requestHash: hash,
  })
  .strict();
export type LegacyOwnerActivationReceipt = z.infer<
  typeof legacyOwnerActivationReceiptSchema
>;
export const legacyOwnerAssignmentReceiptSchema = z
  .object({
    contractVersion: z.literal("unnc-stage2-v1"),
    operationId: uuid,
    targetAccountId: uuid,
    administrator: z.boolean(),
    grantRevision: z.string().regex(/^g:[A-Za-z0-9_-]{1,50}\.o:-$/),
    requestHash: hash,
  })
  .strict();
export type LegacyOwnerAssignmentReceipt = z.infer<
  typeof legacyOwnerAssignmentReceiptSchema
>;
export const legacyOwnerAuditSchema = z
  .object({
    eventId: uuid,
    requestId: uuid,
    action: z.enum([
      "owner_activation",
      "administrator_assignment",
      "body_read",
      "password_reset",
    ]),
    phase: z.enum(["approved", "denied", "succeeded", "failed"]),
    actorSubject: z.literal("legacy:admin"),
    bindingRevision: revision,
    targetOwner: ownerId.nullable(),
    targetKind: z
      .enum([
        "task_body",
        "material_original",
        "material_clean_page",
        "practice_body",
        "account",
      ])
      .nullable(),
    targetId: uuid.nullable(),
    targetRevision: z
      .string()
      .regex(/^[A-Za-z0-9:._-]{1,120}$/)
      .refine(
        (value) =>
          !/^[a-f0-9]{64}$/i.test(value) && !/^v2\.[a-f0-9]{64}$/i.test(value),
      )
      .nullable(),
    page: z.number().int().min(1).max(2000).nullable(),
    purpose: z.enum(["support", "moderation", "integrity_review"]).nullable(),
    reason: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]{0,80}$/)
      .nullable(),
    createdAt: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
      .refine((value) => Number.isFinite(Date.parse(value))),
  })
  .strict()
  .superRefine((event, context) => {
    if (event.action === "body_read") {
      if (event.targetKind === "account")
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "INVALID_AUDIT_METADATA",
        });
    } else if (
      event.targetKind !== "account" ||
      event.page !== null ||
      event.purpose !== null
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "INVALID_AUDIT_METADATA",
      });
    }
  });
export type LegacyOwnerAuditEvent = z.infer<typeof legacyOwnerAuditSchema> & {
  targetKind: BodyTarget["kind"] | "account" | null;
};
