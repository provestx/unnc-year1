// Retained 1.0 course schema and reader method bodies from
// 53ae713d14d40202ebfe6c1bc4a970d597020685. Class names/constructors are
// local harnesses; the global SQL and list projection are the original bodies.
import { z } from "zod";
import {
  uuid,
  type CourseIdentity,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";
import { account } from "../../lib/intake/primitives";

const forbiddenControls = /[\p{Cc}\p{Cf}]/u;
const originalText = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .refine(
      (value) => value.trim().length > 0 && !forbiddenControls.test(value),
    );
const canonicalUuid = uuid.transform((value) => value.toLowerCase());
const termSchema = z.enum(["semester_1", "semester_2", "summer", "other"]);
const academicYearSchema = z
  .string()
  .regex(/^\d{4}-\d{4}$/)
  .refine((value) => Number(value.slice(5)) === Number(value.slice(0, 4)) + 1);
const aliasSchema = z
  .object({
    source: z.enum(["legacy", "display"]),
    // Provenance includes the original spelling; normalization is lookup-only.
    value: originalText(200),
  })
  .strict();
const courseSchema = z
  .object({
    courseId: canonicalUuid,
    academicYear: academicYearSchema,
    term: termSchema,
    name: originalText(200).transform((value) =>
      value.normalize("NFC").trim().replace(/\s+/gu, " "),
    ),
    code: originalText(40)
      .transform((value) => value.trim())
      .pipe(z.string().regex(/^[A-Za-z0-9]+$/))
      .transform((value) => value.toUpperCase()),
    aliases: z.array(aliasSchema).max(100),
  })
  .strict()
  .refine((course) => {
    const keys = course.aliases.map((alias) =>
      JSON.stringify([alias.source, alias.value]),
    );
    return new Set(keys).size === keys.length;
  });

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new IntakeError("INVALID_INPUT");
  return result.data;
}

export function validateCourseIdentity(input: unknown): CourseIdentity {
  return parse(courseSchema, input);
}

export class LegacyIntakeRepository {
  constructor(private readonly db: D1Database) {}
  async courses(): Promise<readonly CourseIdentity[]> {
    const result = await this.db
      .prepare("SELECT payload FROM course_catalog ORDER BY course_id")
      .all<{ payload: string }>();
    return result.results.map((row) => JSON.parse(row.payload));
  }
}
export class LegacyMaterialService {
  constructor(private readonly repository: LegacyIntakeRepository) {}
  async listCourses(principal: TrustedPrincipal) {
    account(principal);
    try {
      const courses = (await this.repository.courses()).map(
        validateCourseIdentity,
      );
      if (
        new Set(courses.map((course) => course.courseId)).size !==
        courses.length
      )
        throw new Error("INVALID_CATALOG");
      return courses;
    } catch {
      throw new IntakeError("UNAVAILABLE", 503, true);
    }
  }
}
