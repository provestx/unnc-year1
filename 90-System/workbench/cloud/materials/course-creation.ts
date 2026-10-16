import {
  CONTRACT_VERSION,
  uuid,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import {
  courseCreationSchema,
  privateCourseCatalog,
  validateCourseIdentity,
} from "../../lib/materials/courses";
import { IntakeError } from "../../lib/intake/errors";
import type { AccessIdentityPort } from "../access/identity";

async function hash(value: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function createCourseCreation(
  db: D1Database,
  identity: AccessIdentityPort,
) {
  return async (principal: TrustedPrincipal, input: unknown) => {
    const actor = await identity.revalidate(principal, "own:uploads:write");
    if (
      actor.kind !== "account" ||
      !uuid.safeParse(actor.accountId).success ||
      actor.dataOwner !== actor.accountId
    )
      throw new IntakeError("FORBIDDEN", 403);
    const parsed = courseCreationSchema.safeParse(input);
    if (!parsed.success) throw new IntakeError("INVALID_INPUT");
    const requestHash = await hash(JSON.stringify(parsed.data));
    const idHash = await hash(actor.accountId + ":" + parsed.data.operationId);
    const courseId = `${idHash.slice(0, 8)}-${idHash.slice(8, 12)}-4${idHash.slice(13, 16)}-8${idHash.slice(17, 20)}-${idHash.slice(20, 32)}`;
    const course = validateCourseIdentity({
      courseId,
      name: parsed.data.name,
      code: parsed.data.code ?? "",
      academicYear: parsed.data.academicYear,
      term: parsed.data.term,
      aliases: [],
    });
    const markerId = "private-course:" + courseId;
    const marker = JSON.stringify({
      courseId,
      ownerId: actor.accountId,
      requestHash,
      course,
    });
    const payload = JSON.stringify(privateCourseCatalog(courseId));
    const checks = await identity.transactionChecks(principal);
    // Identity predicates and both rows commit together. A failed assertion aborts
    // the batch, including a concurrent replay with different request content.
    await db
      .batch([
        ...checks.map((check) =>
          db
            .prepare(
              `SELECT CASE WHEN (${check.sql})=1 THEN 1 ELSE json('course-identity-changed') END`,
            )
            .bind(...check.bindings),
        ),
        db
          .prepare(
            "INSERT INTO course_catalog(course_id,payload) VALUES(?,?) ON CONFLICT(course_id) DO NOTHING",
          )
          .bind(courseId, payload),
        db
          .prepare(
            "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
          )
          .bind(markerId, marker),
        db
          .prepare(
            `SELECT CASE WHEN EXISTS(SELECT 1 FROM course_catalog c JOIN workbench_snapshot p ON p.id=? WHERE c.course_id=? AND c.payload=? AND p.payload=?) THEN 1 ELSE json('course-operation-conflict') END`,
          )
          .bind(markerId, courseId, payload, marker),
      ])
      .catch(async () => {
        const previous = await db
          .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .bind(markerId)
          .first<{ payload: string }>();
        if (previous && previous.payload !== marker)
          throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
        throw new IntakeError("UNAVAILABLE", 503, true);
      });
    await identity.revalidate(principal, "own:uploads:write");
    const saved = await db
      .prepare(
        "SELECT c.payload FROM course_catalog c JOIN workbench_snapshot p ON p.id=? WHERE c.course_id=? AND p.payload=?",
      )
      .bind(markerId, courseId, marker)
      .first<{ payload: string }>();
    if (!saved || saved.payload !== payload)
      throw new IntakeError("UNAVAILABLE", 503, true);
    return { contractVersion: CONTRACT_VERSION, course };
  };
}
