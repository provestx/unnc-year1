import { z } from "zod";
import { uuid, type Eligibility } from "../stage2-contracts";

// Only MaterialService.personalOriginal supplies this per-session descriptor.
// It is display metadata, never a grant to read the original endpoint.
export const personalOriginalSchema = z
  .object({
    materialVersionId: uuid,
    receiptId: uuid,
    originalId: uuid,
  })
  .strict();
export type PersonalOriginal = z.infer<typeof personalOriginalSchema>;
export const ownedMaterialSchema = z
  .object({
    materialVersionId: uuid,
    filename: z.string().min(1).max(200),
    committedAt: z.string().datetime({ offset: true }),
    contributor: z
      .object({ accountId: uuid, displayName: z.string().min(1).max(120) })
      .strict()
      .nullable(),
  })
  .strict();
export type OwnedMaterial = z.infer<typeof ownedMaterialSchema>;

export function selectMaterialPreview(
  materialVersionId: string,
  access: Eligibility | null,
  personalOriginal: PersonalOriginal | null = null,
) {
  const qualified =
    uuid.safeParse(materialVersionId).success &&
    access?.materialVersionId === materialVersionId &&
    access.eligible &&
    access.reason === "verified_upload" &&
    uuid.safeParse(access.receiptId).success;
  const parsed = personalOriginalSchema.safeParse(personalOriginal);
  const originalId =
    qualified &&
    parsed.success &&
    parsed.data.materialVersionId === materialVersionId &&
    parsed.data.receiptId === access.receiptId
      ? parsed.data.originalId
      : null;
  const cleanPages =
    qualified && ["partial", "ready"].includes(access.cleanState)
      ? access.availablePages
      : [];
  return {
    originalId,
    cleanPages,
    preferred: originalId
      ? ("private_original" as const)
      : cleanPages.length
        ? ("verified_clean" as const)
        : ("unavailable" as const),
    initialReady:
      qualified && cleanPages.length > 0 && access.initialQuestions === "ready",
  };
}
