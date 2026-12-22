import { IntakeError } from "../../lib/intake/errors";
import { coursePreferenceCheck } from "../materials/course-preferences";
import {
  CONTRACT_VERSION,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { requestHash } from "../../lib/intake/primitives";
import { automaticIntent } from "../intake/automatic-processing";
import type { IntakeRecord } from "../intake/ports";
import type { IntakeRepository, Statement } from "../intake/repository";
import { automaticRunnerChecks } from "../intake/automatic-runner-lease";
import { readAccountAuthority } from "./grants";
import { accountLifecycleChecks } from "./account-lifecycle";
import {
  assertMaintenanceOpen,
  maintenanceOpenChecks,
} from "./release-maintenance";

declare const automaticAuthorityBrand: unique symbol;
export type AutomaticIntakeAuthority = Readonly<{
  [automaticAuthorityBrand]: true;
}>;
type BoundAuthority = Readonly<{
  db: D1Database;
  payload: string;
  ownerId: string;
  intakeId: string;
  courseId: string;
  principal: TrustedPrincipal;
  checks: readonly Statement[];
  currentChecks: readonly Statement[];
  executionChecks: readonly Statement[];
}>;
const authorities = new WeakMap<object, BoundAuthority>();
const denied = (): never => {
  throw new IntakeError("FORBIDDEN", 403);
};

// No HTTP registration and no saved session. The uploaded consent must already
// exist in D1; a copied object is never an authority to archive another intake.
export async function authorizeAutomaticIntake(
  repository: IntakeRepository,
  record: IntakeRecord,
  now = new Date(),
): Promise<AutomaticIntakeAuthority> {
  await assertMaintenanceOpen(repository.db);
  const intent = automaticIntent(record);
  if (
    !intent ||
    intent.state !== "processing" ||
    intent.revokedAt ||
    !intent.lease ||
    Date.parse(intent.lease.until) <= now.getTime() ||
    Date.parse(intent.requestedAt) > now.getTime() ||
    Date.parse(record.status.retentionUntil) <= now.getTime()
  )
    return denied();
  const persisted = await repository.load(record.status.intakeId);
  const payload = JSON.stringify(record);
  if (!persisted || JSON.stringify(persisted) !== payload) return denied();
  const consentRoute = intent.authorizationRoute ?? "/intake/upload";
  const expectedUploadHash = await requestHash(
    intent.authorizationRoute
      ? {
          contractVersion: CONTRACT_VERSION,
          operationId: intent.uploadOperationId,
          intakeId: record.status.intakeId,
          expectedRevision: intent.consentBaseRevision,
          autoProcess: {
            courseId: intent.courseId,
            generateExercises: intent.generateExercises,
      ...(intent.extractText ? { extractText: true as const } : {}),
            ...(intent.reviewBeforeArchive
              ? { reviewBeforeArchive: true }
              : {}),
          },
        }
      : {
          contractVersion: CONTRACT_VERSION,
          operationId: intent.uploadOperationId,
          filename: record.filename,
          serverSha256: record.original.serverSha256,
          byteLength: record.byteLength,
          ...(record.images?.length &&
          !record.derivedLargePdfVisual &&
          !record.largePdfPreparation
            ? { images: record.images }
            : {}),
          ...(record.visualPreparation?.version === 1 &&
          record.visualPreparation.uploadOperationId ===
            intent.uploadOperationId
            ? { visualContinuation: true }
            : {}),
          autoProcess: {
            courseId: intent.courseId,
            generateExercises: intent.generateExercises,
      ...(intent.extractText ? { extractText: true as const } : {}),
            ...(intent.reviewBeforeArchive
              ? { reviewBeforeArchive: true }
              : {}),
          },
        },
  );
  const upload = await repository.operation(
    record.ownerId,
    consentRoute,
    intent.uploadOperationId,
  );
  const original = await repository.original(record.original.originalId);
  if (
    expectedUploadHash !== intent.uploadRequestHash ||
    !upload ||
    upload.state !== "complete" ||
    upload.requestHash !== expectedUploadHash ||
    upload.intakeId !== record.status.intakeId ||
    !original ||
    original.intakeId !== record.status.intakeId ||
    JSON.stringify(original.original) !== JSON.stringify(record.original)
  )
    return denied();
  const actor = await readAccountAuthority(repository.db, record.ownerId);
  if (
    !actor ||
    actor.principal.grantRevision !== intent.grantRevision ||
    !actor.principal.capabilities.includes("own:uploads:write") ||
    !actor.principal.capabilities.includes("own:intake:confirm")
  )
    return denied();
  const course = await repository.confirmationCourse(
    record.ownerId,
    intent.courseId,
  );
  const intakeCheck: Statement = {
    sql: `SELECT CASE WHEN EXISTS(SELECT 1 FROM material_intakes
    WHERE intake_id=? AND owner_id=? AND revision=? AND payload=?
    AND julianday(retention_until)>julianday('now')
    AND json_extract(payload,'$.autoProcess.revokedAt') IS NULL
    AND julianday(json_extract(payload,'$.autoProcess.lease.until'))>julianday('now')) THEN 1 ELSE 0 END`,
    bindings: [
      record.status.intakeId,
      record.ownerId,
      record.status.revision,
      payload,
    ],
  };
  const checks: Statement[] = [
    ...(intent.lease.runnerToken
      ? await automaticRunnerChecks(repository.db, intent.lease.runnerToken)
      : []),
    ...(await maintenanceOpenChecks(repository.db)),
    ...(await accountLifecycleChecks(repository.db, record.ownerId)),
    {
      sql: `SELECT CASE WHEN EXISTS(SELECT 1 FROM material_intake_operations
      WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=?
      AND intake_id=? AND state='complete') AND EXISTS(SELECT 1 FROM material_originals
      WHERE original_id=? AND owner_id=? AND intake_id=? AND payload=?) THEN 1 ELSE 0 END`,
      bindings: [
        record.ownerId,
        consentRoute,
        intent.uploadOperationId,
        intent.uploadRequestHash,
        record.status.intakeId,
        record.original.originalId,
        record.ownerId,
        record.status.intakeId,
        JSON.stringify(original),
      ],
    },
    {
      sql: `SELECT CASE WHEN EXISTS(SELECT 1 FROM auth_users u WHERE u.id=? AND u.role='user'
      AND ('g:'||COALESCE((SELECT revision FROM account_grant_state WHERE user_id=u.id),'ungranted')
      ||'.o:'||COALESCE((SELECT revision FROM platform_owner WHERE singleton=1 AND user_id=u.id),'-'))=?) THEN 1 ELSE 0 END`,
      bindings: [record.ownerId, intent.grantRevision],
    },
    intakeCheck,
    {
      sql: `SELECT CASE WHEN EXISTS(SELECT 1 FROM course_catalog WHERE course_id=? AND payload=?)
      AND ((? IS NULL AND NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?)) OR
        (? IS NOT NULL AND EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?
          AND json_extract(payload,'$.courseId')=? AND json_extract(payload,'$.ownerId')=?)))
      THEN 1 ELSE 0 END`,
      bindings: [
        intent.courseId,
        course.payload,
        course.scopePayload,
        "private-course:" + intent.courseId,
        course.scopePayload,
        "private-course:" + intent.courseId,
        course.scopePayload,
        intent.courseId,
        record.ownerId,
      ],
    },
    coursePreferenceCheck(
      record.ownerId,
      intent.courseId,
      course.preferenceRevision,
      course.preferencePayload,
      course.preferenceTablePresent,
    ),
  ];
  const token = Object.freeze({}) as AutomaticIntakeAuthority;
  const leaseCheck: Statement = {
    sql: `SELECT CASE WHEN EXISTS(SELECT 1 FROM material_intakes WHERE intake_id=? AND owner_id=?
    AND json_extract(payload,'$.autoProcess.authorizationRevision')=?
    AND json_extract(payload,'$.autoProcess.lease.token')=?
    AND COALESCE(json_extract(payload,'$.autoProcess.lease.runnerToken'),'')=?
    AND json_extract(payload,'$.autoProcess.sourceSha256')=?
    AND json_extract(payload,'$.original.serverSha256')=?
    AND json_extract(payload,'$.autoProcess.state')='processing'
    AND json_extract(payload,'$.autoProcess.revokedAt') IS NULL
    AND julianday(json_extract(payload,'$.autoProcess.lease.until'))>julianday('now')) THEN 1 ELSE 0 END`,
    bindings: [
      record.status.intakeId,
      record.ownerId,
      intent.authorizationRevision,
      intent.lease.token,
      intent.lease.runnerToken ?? "",
      intent.sourceSha256,
      record.original.serverSha256,
    ],
  };
  authorities.set(
    token,
    Object.freeze({
      db: repository.db,
      payload,
      ownerId: record.ownerId,
      intakeId: record.status.intakeId,
      courseId: intent.courseId,
      principal: actor.principal,
      checks: Object.freeze(
        checks.map((check) =>
          Object.freeze({
            sql: check.sql,
            bindings: Object.freeze([...check.bindings]),
          }),
        ),
      ),
      // Successful archive replaces the exact old intake row. Postcommit
      // readback still checks every independent authority/source predicate.
      currentChecks: Object.freeze(
        checks
          .filter((check) => check !== intakeCheck)
          .map((check) =>
            Object.freeze({
              sql: check.sql,
              bindings: Object.freeze([...check.bindings]),
            }),
          ),
      ),
      executionChecks: Object.freeze(
        [...checks.filter((check) => check !== intakeCheck), leaseCheck].map(
          (check) =>
            Object.freeze({
              sql: check.sql,
              bindings: Object.freeze([...check.bindings]),
            }),
        ),
      ),
    }),
  );
  return token;
}

export function automaticAuthorityContext(
  authority: AutomaticIntakeAuthority,
  repository: IntakeRepository,
  record: IntakeRecord,
): BoundAuthority {
  const bound = authority && authorities.get(authority);
  if (
    !bound ||
    bound.db !== repository.db ||
    bound.payload !== JSON.stringify(record)
  )
    return denied();
  return bound;
}
