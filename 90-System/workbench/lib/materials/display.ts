import { z } from "zod";
import {
  uuid,
  contributorSchema,
  type Eligibility,
  type CourseIdentity,
} from "../stage2-contracts";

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
    // Absent on older responses; unknown affiliation is never inferred.
    courseId: uuid.nullable().optional(),
    committedAt: z.string().datetime({ offset: true }),
    uploadedAt: z.string().datetime({ offset: true }).optional(),
    originalId: uuid.optional(),
    contributor: contributorSchema.nullable(),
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
    initialReady: qualified && access.initialQuestions === "ready",
  };
}

// A legacy route may use an explicit catalog alias. Display names and filenames
// never establish a course association; ambiguous aliases match no course.
export function resolveMaterialCourseId(
  selected: string | undefined,
  courses: readonly CourseIdentity[],
): string | null {
  if (!selected) return null;
  const exact = courses.find((course) => course.courseId === selected);
  if (exact) return exact.courseId;
  const matches = courses.filter((course) =>
    course.aliases.some(
      (alias) => alias.source === "legacy" && alias.value === selected,
    ),
  );
  return matches.length === 1 ? matches[0].courseId : null;
}

export function materialsForCourse(
  materials: readonly OwnedMaterial[],
  courseId: string | null,
): OwnedMaterial[] {
  return courseId
    ? materials.filter((material) => material.courseId === courseId)
    : [];
}
