import { requestHash } from "../intake/primitives";
import { z } from "zod";
import { uuid, sha256, type TrustedPrincipal } from "../stage2-contracts";
export const materialDisplayNameSchema = z.string().trim().min(1).max(200);
export const materialNameMutationSchema = z
  .object({
    operationId: uuid,
    materialVersionId: uuid,
    expectedRevision: uuid.nullable(),
    displayName: materialDisplayNameSchema,
  })
  .strict();
export const materialNameViewSchema = z
  .object({
    materialVersionId: uuid,
    displayName: materialDisplayNameSchema,
    originalFilename: z.string().min(1).max(200),
    revision: uuid.nullable(),
  })
  .strict();
export const materialNameReceiptSchema = z
  .object({
    operationId: uuid,
    requestHash: sha256,
    material: materialNameViewSchema,
  })
  .strict();
export type MaterialNameView = z.infer<typeof materialNameViewSchema>;
export interface MaterialNamePort {
  read(actor: TrustedPrincipal, versionId: string): Promise<MaterialNameView>;
  rename(
    actor: TrustedPrincipal,
    input: z.infer<typeof materialNameMutationSchema>,
  ): Promise<z.infer<typeof materialNameReceiptSchema>>;
}

export function materialNameRequestHash(
  ownerId: string,
  input: z.infer<typeof materialNameMutationSchema>,
) {
  return requestHash({
    ownerId: uuid.parse(ownerId),
    input: materialNameMutationSchema.parse(input),
  });
}

export const materialNameRejectionSchema = z
  .object({
    contractVersion: z.literal("unnc-stage2-v1"),
    error: z
      .object({
        code: z.enum([
          "REVISION_CONFLICT",
          "IDEMPOTENCY_CONFLICT",
          "INVALID_INPUT",
          "FORBIDDEN",
          "NOT_FOUND",
        ]),
        retryable: z.literal(false),
        requestId: uuid,
      })
      .strict(),
  })
  .strict();
