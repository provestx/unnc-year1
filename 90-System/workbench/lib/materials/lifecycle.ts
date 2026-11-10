import { z } from "zod";
import { sha256, uuid } from "../stage2-contracts";
import { requestHash } from "../intake/primitives";

const instant = z.string().datetime({ offset: true });
export const materialLifecycleMutationSchema = z
  .object({
    operationId: uuid,
    materialVersionId: uuid,
    expectedRevision: uuid.nullable(),
  })
  .strict();
export const materialLifecycleViewSchema = z
  .object({
    materialVersionId: uuid,
    revision: uuid.nullable(),
    displayName: z.string().trim().min(1).max(200).optional(),
    state: z.enum(["active", "withdrawn"]),
    receiptIds: z.array(uuid).max(1000),
    withdrawnAt: instant.nullable(),
    retentionUntil: instant.nullable(),
    canRestore: z.boolean(),
    permanentCleanupRequiresConfirmation: z.literal(true),
    // Read-only impact preview. Historic mutation receipts omit this field.
    affectedQuestionCount: z.number().int().nonnegative().nullable().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.receiptIds).size !== value.receiptIds.length)
      context.addIssue({ code: "custom", message: "Duplicate receipt" });
    if (
      value.state === "withdrawn"
        ? !value.revision ||
          !value.withdrawnAt ||
          !value.retentionUntil ||
          !value.receiptIds.length ||
          Date.parse(value.retentionUntil) !==
            Date.parse(value.withdrawnAt) + MATERIAL_RETENTION_MS
        : value.withdrawnAt !== null ||
          value.retentionUntil !== null ||
          value.canRestore
    )
      context.addIssue({ code: "custom", message: "Inconsistent lifecycle" });
  });
export const materialLifecycleReceiptSchema = z
  .object({
    operationId: uuid,
    requestHash: sha256,
    action: z.enum(["withdraw", "restore"]),
    material: materialLifecycleViewSchema,
  })
  .strict()
  .refine((value) =>
    value.action === "withdraw"
      ? value.material.state === "withdrawn"
      : value.material.state === "active",
  );
export const MATERIAL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export type MaterialLifecycleMutation = z.infer<
  typeof materialLifecycleMutationSchema
>;
export type MaterialLifecycleView = z.infer<typeof materialLifecycleViewSchema>;
export type MaterialLifecycleReceipt = z.infer<
  typeof materialLifecycleReceiptSchema
>;
export type MaterialLifecycleAction = MaterialLifecycleReceipt["action"];
export const trashCursorSchema = z
  .object({
    withdrawnAt: instant.max(64),
    materialVersionId: uuid,
  })
  .strict();
export type TrashCursor = z.infer<typeof trashCursorSchema>;

// The router removes contractVersion before strict parsing. No username,
// client-supplied owner, clock, receipt set or storage reference is accepted.
export async function materialLifecycleRequestHash(
  ownerId: string,
  action: MaterialLifecycleAction,
  input: MaterialLifecycleMutation,
) {
  return requestHash({
    ownerId: uuid.parse(ownerId),
    action: z.enum(["withdraw", "restore"]).parse(action),
    input: materialLifecycleMutationSchema.parse(input),
  });
}

export interface MaterialLifecyclePort {
  read(
    principal: import("../stage2-contracts").TrustedPrincipal,
    materialVersionId: string,
    options?: { preview?: boolean },
  ): Promise<MaterialLifecycleView>;
  listTrash(
    principal: import("../stage2-contracts").TrustedPrincipal,
  ): Promise<readonly MaterialLifecycleView[]>;
  listTrashPage(
    principal: import("../stage2-contracts").TrustedPrincipal,
    cursor: TrashCursor | null,
    limit: number,
  ): Promise<{
    materials: readonly MaterialLifecycleView[];
    nextCursor: TrashCursor | null;
  }>;
  withdraw(
    principal: import("../stage2-contracts").TrustedPrincipal,
    input: MaterialLifecycleMutation,
  ): Promise<MaterialLifecycleReceipt>;
  restore(
    principal: import("../stage2-contracts").TrustedPrincipal,
    input: MaterialLifecycleMutation,
  ): Promise<MaterialLifecycleReceipt>;
}
