import { z } from "zod";
import {
  CONTRACT_VERSION,
  uuid,
  sha256,
  type CourseIdentity,
  type DataOwner,
} from "../stage2-contracts";
import { IntakeError } from "../intake/errors";

type Term = CourseIdentity["term"];
type AliasSource = CourseIdentity["aliases"][number]["source"];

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
    code: z.union([
      z.literal(""),
      originalText(40)
        .transform((value) => value.trim())
        .pipe(z.string().regex(/^[A-Za-z0-9]+$/))
        .transform((value) => value.toUpperCase()),
    ]),
    aliases: z.array(aliasSchema).max(100),
  })
  .strict()
  .refine((course) => {
    const keys = course.aliases.map((alias) =>
      JSON.stringify([alias.source, alias.value]),
    );
    return new Set(keys).size === keys.length;
  });

// 1.0 reads every course_catalog row. Keep only an opaque, valid placeholder
// there; actual private metadata is stored in a namespace 1.0 never reads.
export function privateCourseCatalog(courseId: string): CourseIdentity {
  return courseSchema.parse({
    courseId,
    academicYear: "2000-2001",
    term: "other",
    name: "Private course",
    code: "PRIVATE",
    aliases: [],
  });
}
export function isPrivateCourseCatalog(course: CourseIdentity): boolean {
  const placeholder = privateCourseCatalog(course.courseId);
  return (
    course.academicYear === placeholder.academicYear &&
    course.term === placeholder.term &&
    course.name === placeholder.name &&
    course.code === placeholder.code &&
    course.aliases.length === 0
  );
}
export const privateCourseScopeSchema = z
  .object({
    courseId: canonicalUuid,
    ownerId: canonicalUuid,
    requestHash: sha256,
    course: courseSchema,
  })
  .strict()
  .refine((scope) => scope.courseId === scope.course.courseId);

// A placeholder never becomes a legacy course when its private row is absent
// or malformed. A genuine legacy catalog entry keeps its existing DTO.
export function projectCourseCatalog(
  catalog: unknown,
  scopePayload: string | null,
  ownerId?: string,
): CourseIdentity | null {
  const course = courseSchema.parse(catalog);
  if (scopePayload === null)
    return isPrivateCourseCatalog(course) ? null : course;
  try {
    const scope = privateCourseScopeSchema.parse(JSON.parse(scopePayload));
    return isPrivateCourseCatalog(course) &&
      scope.courseId === course.courseId &&
      scope.ownerId === ownerId
      ? scope.course
      : null;
  } catch {
    return null;
  }
}

export const courseCreationSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    operationId: canonicalUuid,
    name: originalText(200),
    code: z
      .string()
      .max(40)
      .regex(/^[A-Za-z0-9]*$/)
      .optional(),
    academicYear: academicYearSchema,
    term: termSchema,
  })
  .strict();
export type CourseCreation = z.infer<typeof courseCreationSchema>;

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new IntakeError("INVALID_INPUT");
  return result.data;
}

function aliasKey(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

// This is an explicit vocabulary, not a season/date/filename inference rule.
const termAliases = new Map<string, Term>([
  ["semester_1", "semester_1"],
  ["semester 1", "semester_1"],
  ["第一学期", "semester_1"],
  ["semester_2", "semester_2"],
  ["semester 2", "semester_2"],
  ["第二学期", "semester_2"],
  ["summer", "summer"],
  ["暑期", "summer"],
  ["other", "other"],
  ["其他", "other"],
]);

export function canonicalTerm(input: unknown): Term {
  const value = parse(originalText(200), input);
  const term = termAliases.get(aliasKey(value));
  if (!term) throw new IntakeError("INVALID_INPUT");
  return term;
}

export function validateAcademicYear(input: unknown): string {
  return parse(academicYearSchema, input);
}

export function validateCourseIdentity(input: unknown): CourseIdentity {
  return parse(courseSchema, input);
}

export type CourseAliasQuery = {
  source: AliasSource;
  value: string;
  academicYear?: string;
  term?: Term;
};
export type CourseAliasResult =
  | { status: "matched"; course: CourseIdentity }
  | { status: "ambiguous"; courses: readonly CourseIdentity[] }
  | { status: "not_found" };
const aliasQuerySchema = z
  .object({
    source: z.enum(["legacy", "display"]),
    value: originalText(200),
    academicYear: academicYearSchema.optional(),
    term: termSchema.optional(),
  })
  .strict();

export function resolveCourseAlias(
  courses: readonly CourseIdentity[],
  input: CourseAliasQuery,
): CourseAliasResult {
  const query = parse(aliasQuerySchema, input);
  const key = aliasKey(query.value);
  const identities = courses.map(validateCourseIdentity);
  if (
    new Set(identities.map((course) => course.courseId)).size !==
    identities.length
  )
    throw new IntakeError("INVALID_INPUT");
  const matches = identities
    .filter(
      (course) =>
        (!query.academicYear || course.academicYear === query.academicYear) &&
        (!query.term || course.term === query.term) &&
        course.aliases.some(
          (alias) =>
            alias.source === query.source && aliasKey(alias.value) === key,
        ),
    )
    .sort((a, b) =>
      a.courseId < b.courseId ? -1 : a.courseId > b.courseId ? 1 : 0,
    );
  if (matches.length === 0) return { status: "not_found" };
  if (matches.length > 1) return { status: "ambiguous", courses: matches };
  return { status: "matched", course: matches[0] };
}

export type LegacyMapping = {
  source: string;
  ownerId: DataOwner;
  legacyId: string;
  targetId: string;
  evidenceRef: string;
};
export type LegacyMappingKey = Pick<
  LegacyMapping,
  "source" | "ownerId" | "legacyId"
>;
const legacyOwnerSchema = z.union([canonicalUuid, z.literal("legacy:admin")]);
const legacyKeySchema = z
  .object({
    source: originalText(120),
    ownerId: legacyOwnerSchema,
    legacyId: originalText(500),
  })
  .strict();
const legacyMappingSchema = legacyKeySchema
  .extend({ targetId: canonicalUuid, evidenceRef: originalText(500) })
  .strict();

export function validateLegacyMapping(input: unknown): LegacyMapping {
  return parse(legacyMappingSchema, input);
}

// The caller supplies evidence-verified mappings and a server-resolved owner.
// This helper neither authenticates the caller nor verifies evidence contents.
export function resolveLegacyMapping(
  mappings: readonly LegacyMapping[],
  input: LegacyMappingKey,
): LegacyMapping | null {
  const query = parse(legacyKeySchema, input);
  const identities = mappings.map(validateLegacyMapping);
  const keys = identities.map((mapping) =>
    JSON.stringify([mapping.source, mapping.ownerId, mapping.legacyId]),
  );
  if (new Set(keys).size !== keys.length)
    throw new IntakeError("INVALID_INPUT");
  return (
    identities.find(
      (mapping) =>
        mapping.source === query.source &&
        mapping.ownerId === query.ownerId &&
        mapping.legacyId === query.legacyId,
    ) ?? null
  );
}
