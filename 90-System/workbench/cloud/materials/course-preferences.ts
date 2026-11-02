import { z } from "zod";
import {
  CONTRACT_VERSION,
  uuid,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import {
  privateCourseScopeSchema,
  isPrivateCourseCatalog,
  validateCourseIdentity,
} from "../../lib/materials/courses";
import { IntakeError } from "../../lib/intake/errors";
import type { AccessIdentityPort } from "../access/identity";

const inputSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    operationId: uuid,
    courseId: uuid,
    expectedRevision: uuid.nullable(),
    name: z.string().min(1).max(200),
    code: z.string().max(40),
    academicYear: z.string(),
    term: z.enum(["semester_1", "semester_2", "summer", "other"]),
    hidden: z.boolean(),
  })
  .strict();
export type CoursePreferenceInput = z.infer<typeof inputSchema>;

type Receipt = { request_hash: string; result_payload: string };
const storedPreferenceSchema = z
  .object({ course: z.unknown(), hidden: z.boolean(), revision: uuid })
  .strict();
export function parseCoursePreference(
  payload: string,
  courseId: string,
  revision?: string,
) {
  try {
    const value = storedPreferenceSchema.parse(JSON.parse(payload));
    const course = validateCourseIdentity(value.course);
    if (
      course.courseId !== courseId ||
      (revision !== undefined && value.revision !== revision)
    )
      throw new Error();
    return { course, hidden: value.hidden, revision: value.revision };
  } catch {
    throw new IntakeError("UNAVAILABLE", 503, true);
  }
}
async function hash(value: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export type CoursePreference = ReturnType<typeof parseCoursePreference>;

// The exact snapshot is fenced in the same transaction as intake consent/commit.
export function coursePreferenceCheck(
  ownerId: string,
  courseId: string,
  revision: string | null,
  payload: string | null,
  tablePresent = true,
) {
  if (!tablePresent) {
    if (revision !== null || payload !== null)
      throw new IntakeError("UNAVAILABLE", 503, true);
    return {
      sql: "SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='private_course_preferences') THEN 1 ELSE 0 END",
      bindings: [],
    };
  }
  return {
    sql: `SELECT CASE WHEN ((? IS NULL AND ? IS NULL AND NOT EXISTS
      (SELECT 1 FROM private_course_preferences WHERE owner_id=? AND course_id=?))
      OR (? IS NOT NULL AND ? IS NOT NULL AND EXISTS
      (SELECT 1 FROM private_course_preferences WHERE owner_id=? AND course_id=? AND revision=? AND payload=?)))
      THEN 1 ELSE 0 END`,
    bindings: [
      revision,
      payload,
      ownerId,
      courseId,
      revision,
      payload,
      ownerId,
      courseId,
      revision,
      payload,
    ],
  };
}

// Callers must retain the original request ID after an unknown outcome.

export function createCoursePreferenceWriter(
  db: D1Database,
  identity: AccessIdentityPort,
) {
  return async (principal: TrustedPrincipal, raw: unknown) => {
    const actor = await identity.revalidate(principal, "own:uploads:write");
    if (
      actor.kind !== "account" ||
      actor.accountId !== actor.dataOwner ||
      !uuid.safeParse(actor.accountId).success
    )
      throw new IntakeError("FORBIDDEN", 403);
    const parsed = inputSchema.safeParse(raw);
    if (!parsed.success) throw new IntakeError("INVALID_INPUT");
    const input = parsed.data;
    let course;
    try {
      course = validateCourseIdentity({
        courseId: input.courseId,
        name: input.name,
        code: input.code,
        academicYear: input.academicYear,
        term: input.term,
        aliases: [],
      });
    } catch {
      throw new IntakeError("INVALID_INPUT");
    }
    const requestHash = await hash(JSON.stringify(input));
    const findReceipt = () =>
      db
        .prepare(
          "SELECT request_hash,result_payload FROM private_course_preference_receipts WHERE owner_id=? AND operation_id=?",
        )
        .bind(actor.accountId, input.operationId)
        .first<Receipt>();
    const replay = (row: Receipt) => {
      if (row.request_hash !== requestHash)
        throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      return parseCoursePreference(row.result_payload, input.courseId);
    };
    const existing = await findReceipt();
    if (existing) return replay(existing);
    const scopeId = "private-course:" + input.courseId;
    const row = await db
      .prepare(
        "SELECT c.payload AS catalog,p.payload AS scope FROM course_catalog c JOIN workbench_snapshot p ON p.id=? WHERE c.course_id=?",
      )
      .bind(scopeId, input.courseId)
      .first<{ catalog: string; scope: string }>();
    try {
      const scope = privateCourseScopeSchema.parse(
        JSON.parse(row?.scope ?? "null"),
      );
      if (
        !row ||
        scope.ownerId !== actor.accountId ||
        scope.courseId !== input.courseId ||
        !isPrivateCourseCatalog(validateCourseIdentity(JSON.parse(row.catalog)))
      )
        throw new Error();
    } catch {
      throw new IntakeError("FORBIDDEN", 403);
    }
    const revision = crypto.randomUUID();
    const result = { course, hidden: input.hidden, revision };
    const resultPayload = JSON.stringify(result);
    const checks = await identity.transactionChecks(principal);
    try {
      await db.batch([
        ...checks.map((check) =>
          db
            .prepare(
              `SELECT CASE WHEN (${check.sql})=1 THEN 1 ELSE json('course-identity-changed') END`,
            )
            .bind(...check.bindings),
        ),
        db
          .prepare(
            `SELECT CASE WHEN EXISTS(SELECT 1 FROM course_catalog c JOIN workbench_snapshot p ON p.id=? WHERE c.course_id=? AND c.payload=? AND p.payload=?) AND ((? IS NULL AND NOT EXISTS(SELECT 1 FROM private_course_preferences WHERE owner_id=? AND course_id=?)) OR (? IS NOT NULL AND EXISTS(SELECT 1 FROM private_course_preferences WHERE owner_id=? AND course_id=? AND revision=?))) THEN 1 ELSE json('course-preference-conflict') END`,
          )
          .bind(
            scopeId,
            input.courseId,
            row!.catalog,
            row!.scope,
            input.expectedRevision,
            actor.accountId,
            input.courseId,
            input.expectedRevision,
            actor.accountId,
            input.courseId,
            input.expectedRevision,
          ),
        db
          .prepare(
            `INSERT INTO private_course_preferences(owner_id,course_id,revision,payload) VALUES(?,?,?,?) ON CONFLICT(owner_id,course_id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload`,
          )
          .bind(actor.accountId, input.courseId, revision, resultPayload),
        db
          .prepare(
            "INSERT INTO private_course_preference_receipts(owner_id,operation_id,course_id,request_hash,result_payload) VALUES(?,?,?,?,?)",
          )
          .bind(
            actor.accountId,
            input.operationId,
            input.courseId,
            requestHash,
            resultPayload,
          ),
      ]);
    } catch {
      await identity.revalidate(principal, "own:uploads:write");
      const receipt = await findReceipt();
      if (receipt) return replay(receipt);
      const current = await db
        .prepare(
          "SELECT revision FROM private_course_preferences WHERE owner_id=? AND course_id=?",
        )
        .bind(actor.accountId, input.courseId)
        .first<{ revision: string }>();
      if ((current?.revision ?? null) !== input.expectedRevision)
        throw new IntakeError("REVISION_CONFLICT", 409);
      throw new IntakeError("UNAVAILABLE", 503, true);
    }
    await identity.revalidate(principal, "own:uploads:write");
    const receipt = await findReceipt();
    if (!receipt) throw new IntakeError("UNAVAILABLE", 503, true);
    return replay(receipt);
  };
}

// Internal caller supplies an already authenticated owner; scope is rechecked against each row.
export async function readOwnedCoursePreferences(
  db: D1Database,
  ownerId: string,
  includeCourses = true,
) {
  if (!uuid.safeParse(ownerId).success) throw new IntakeError("FORBIDDEN", 403);
  // Before the additive migration, there cannot be any saved preferences.
  // Keep existing course reads and uploads working during rollout.
  const available = await db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name='private_course_preferences'",
    )
    .first<{ name: string }>();
  const rows = available
    ? await db
        .prepare(
          `SELECT p.course_id AS courseId,p.revision,p.payload,c.payload AS catalog,s.payload AS scope
      FROM private_course_preferences p
      LEFT JOIN course_catalog c ON c.course_id=p.course_id
      LEFT JOIN workbench_snapshot s ON s.id='private-course:'||p.course_id
      WHERE p.owner_id=? ORDER BY p.course_id`,
        )
        .bind(ownerId)
        .all<{
          courseId: string;
          revision: string;
          payload: string;
          catalog: string | null;
          scope: string | null;
        }>()
    : { results: [] };
  const preferences = rows.results.map((row) => {
    try {
      const scope = privateCourseScopeSchema.parse(
        JSON.parse(row.scope ?? "null"),
      );
      const catalog = validateCourseIdentity(JSON.parse(row.catalog ?? "null"));
      if (
        scope.ownerId !== ownerId ||
        scope.courseId !== row.courseId ||
        !isPrivateCourseCatalog(catalog) ||
        catalog.courseId !== row.courseId
      )
        throw new Error();
      return parseCoursePreference(row.payload, row.courseId, row.revision);
    } catch {
      throw new IntakeError("UNAVAILABLE", 503, true);
    }
  });
  if (!includeCourses) return { preferences, courses: [] };
  const ownedRows = await db
    .prepare(
      `SELECT c.course_id AS courseId,c.payload AS catalog,s.payload AS scope FROM course_catalog c JOIN workbench_snapshot s ON s.id='private-course:'||c.course_id WHERE CASE WHEN json_valid(s.payload) THEN json_extract(s.payload,'$.ownerId')=? ELSE 0 END ORDER BY c.course_id`,
    )
    .bind(ownerId)
    .all<{ courseId: string; catalog: string; scope: string }>();
  const courses = ownedRows.results.map((row) => {
    try {
      const scope = privateCourseScopeSchema.parse(JSON.parse(row.scope));
      const catalog = validateCourseIdentity(JSON.parse(row.catalog));
      if (
        scope.ownerId !== ownerId ||
        scope.courseId !== row.courseId ||
        catalog.courseId !== row.courseId ||
        !isPrivateCourseCatalog(catalog)
      )
        throw new Error();
      return scope.course;
    } catch {
      throw new IntakeError("UNAVAILABLE", 503, true);
    }
  });
  return { preferences, courses };
}

export function createCoursePreferenceReader(
  db: D1Database,
  identity: AccessIdentityPort,
) {
  return async (principal: TrustedPrincipal) => {
    const actor = await identity.revalidate(principal);
    if (
      actor.kind !== "account" ||
      actor.accountId !== actor.dataOwner ||
      !uuid.safeParse(actor.accountId).success
    )
      throw new IntakeError("FORBIDDEN", 403);
    const result = await readOwnedCoursePreferences(db, actor.accountId);
    await identity.revalidate(principal);
    return result;
  };
}
