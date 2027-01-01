import { PER_OWNER_TASKS } from "./concurrency";
import { sha256, uuid } from "../../lib/stage2-contracts";
import { requestHash, visualImageRef } from "../../lib/intake/primitives";
import type {
  ConfirmationReceipt,
  TaskWritePlan,
  CourseIdentity,
  TaskGatePredicate,
} from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";
import { largeUploadReservationSql } from "./large-upload-quota";
import {
  recordLargeUploadPublication,
  transferWindowMs,
  validateLargeUploadState,
  type LargeUploadState,
} from "./large-upload-state";
import {
  promotedLargeUploadMatches,
  type PromotedLargeUpload,
} from "./large-upload-storage";
import {
  DURABLE_SCAN_BATCH_SLOTS_KEY,
  type SettledScanSlotTransition,
} from "./durable-batch-slots";
import {
  AUTOMATIC_TASK_BACKOFF_PREFIX,
  AUTOMATIC_TASK_LEASE_PREFIX,
  parallelIntakeReady,
} from "./automatic-runner-lease";
import {
  coursePreferenceCheck,
  parseCoursePreference,
  readOwnedCoursePreferences,
} from "../materials/course-preferences";
import {
  automaticIntent,
  automaticConsent,
  automaticClaim,
  type AutomaticQueueCursor,
} from "./automatic-processing";
import {
  privateCourseScopeSchema,
  projectCourseCatalog,
} from "../../lib/materials/courses";
import type {
  IntakeRecord,
  MaterialReadRepository,
  StoredOriginal,
  StoredReceipt,
  StoredVersion,
} from "./ports";

export type Statement = {
  sql: string;
  bindings: readonly (string | number | null)[];
};
export type ConfirmationCourse = {
  course: CourseIdentity;
  payload: string;
  scopePayload: string | null;
  preferenceRevision: string | null;
  preferencePayload: string | null;
  preferenceTablePresent: boolean;
};
function ownedCourseScope(
  scopePayload: string | null,
  ownerId: string | undefined,
  courseId: string,
): boolean {
  if (scopePayload === null) return true;
  try {
    const scope = privateCourseScopeSchema.parse(JSON.parse(scopePayload));
    return scope.courseId === courseId && scope.ownerId === ownerId;
  } catch {
    return false;
  }
}
export type IntakeOperation = {
  actorId: string;
  route: string;
  operationId: string;
  requestHash: string;
  state: "pending" | "complete";
  receipt: unknown;
  intakeId?: string | null;
};
export type VisualUploadArtifact = Readonly<{
  artifactId: string;
  privateRef: string;
}>;
const json = (value: unknown) => JSON.stringify(value);
export const MAX_PENDING_INTAKES = 20;
export const MAX_EXECUTING_INTAKES = 5;
const activeStates = [
  "staged",
  "validating",
  "parsing",
  "awaiting_confirmation",
];
// Read-only capacity projection: expiry never reclaims originals, changes jobs,
// releases fees, or authorizes a model replay. Invalid legacy work stays bounded.
const activeCapacitySql = `state IN ('staged','validating','parsing','awaiting_confirmation')
  AND COALESCE(
    json_extract(payload,'$.status.state')=state
    AND COALESCE(json_type(payload,'$.draft'),'null')='null'
    AND COALESCE(json_type(payload,'$.status.draft'),'null')='null'
    AND (
      (state='awaiting_confirmation'
        AND json_extract(payload,'$.status.modelJob.state')='running'
        AND json_type(payload,'$.workDeadline')='text'
        AND length(json_extract(payload,'$.workDeadline'))=24
        AND strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(payload,'$.workDeadline'),'+0 seconds')=json_extract(payload,'$.workDeadline'))
      OR
      (state='staged'
        AND COALESCE(json_type(payload,'$.status.modelJob'),'null')='null'
        AND json_type(payload,'$.workDeadline')='null'
        AND json_type(payload,'$.status.retentionUntil')='text'
        AND retention_until=json_extract(payload,'$.status.retentionUntil')
        AND length(retention_until)=24
        AND strftime('%Y-%m-%dT%H:%M:%fZ',retention_until,'+0 seconds')=retention_until
        AND (json_type(payload,'$.autoProcess') IS NULL
          OR (json_extract(payload,'$.autoProcess.version')=1
            AND json_extract(payload,'$.autoProcess.state') IN ('queued','processing','paused','failed','cancelled')
            AND (json_type(payload,'$.autoProcess.lease')='null'
              OR (json_type(payload,'$.autoProcess.lease')='object'
                AND json_type(payload,'$.autoProcess.lease.token')='text'
                AND json_extract(payload,'$.autoProcess.lease.token') GLOB '????????-????-????-????-????????????'
                AND length(replace(json_extract(payload,'$.autoProcess.lease.token'),'-',''))=32
                AND replace(json_extract(payload,'$.autoProcess.lease.token'),'-','') NOT GLOB '*[^0-9a-fA-F]*'
                AND json_type(payload,'$.autoProcess.lease.until')='text'
                AND length(json_extract(payload,'$.autoProcess.lease.until'))=24
                AND strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(payload,'$.autoProcess.lease.until'),'+0 seconds')=json_extract(payload,'$.autoProcess.lease.until'))))))
    )
    AND CASE WHEN state='staged'
      THEN max(retention_until,COALESCE(json_extract(payload,'$.autoProcess.lease.until'),retention_until))
      ELSE json_extract(payload,'$.workDeadline') END<=capacity_now,
    0)=0`;
// Human review and uncertain delivery are retained outside the runnable queue.
// A live worker lease still reserves execution until its own deadline. A queued
// model job remains runnable even if an older editable draft is retained.
const canonicalDate = (expression: string) =>
  `json_type(payload,'${expression}')='text'
    AND length(json_extract(payload,'${expression}'))=24
    AND strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(payload,'${expression}'),'+0 seconds')=json_extract(payload,'${expression}')`;
const deadline = "json_extract(payload,'$.workDeadline')";
const leaseUntil = "json_extract(payload,'$.autoProcess.lease.until')";
const retainedDraftSql = (field: string) => `(
  COALESCE(json_type(payload,'${field}'),'null')='null'
  OR (json_type(payload,'${field}')='object'
    AND json_type(payload,'${field}.revision')='text'
    AND json_extract(payload,'${field}.value.schemaVersion')='unnc-stage2-v1'
    AND json_type(payload,'${field}.value.classification')='object'
    AND json_type(payload,'${field}.value.tasks')='array'))`;
const automaticArchivePendingSql = `COALESCE(
  json_extract(payload,'$.autoProcess.version')=1
  AND json_type(payload,'$.autoProcess.revokedAt')='null'
  AND json_extract(payload,'$.autoProcess.state') IN ('queued','processing')
  AND json_type(payload,'$.draft.value.tasks')='array'
  AND json_array_length(payload,'$.draft.value.tasks')=0,0)`;
const parkedCapacitySql = `COALESCE(state='awaiting_confirmation'
  AND json_extract(payload,'$.status.state')=state
  AND (
    json_extract(payload,'$.status.modelJob.state')='unknown'
    OR (json_extract(payload,'$.status.modelJob.state')='running'
      AND (${canonicalDate("$.workDeadline")}) AND ${deadline}<=capacity_now
      AND ${retainedDraftSql("$.draft")} AND ${retainedDraftSql("$.status.draft")})
    OR (json_type(payload,'$.workDeadline')='null'
      AND ((json_extract(payload,'$.status.modelJob.state')='complete'
          AND NOT (${automaticArchivePendingSql}))
        OR (json_extract(payload,'$.status.modelJob.state')='failed'
          AND (COALESCE(json_type(payload,'$.autoProcess'),'null')='null'
            OR (json_extract(payload,'$.autoProcess.state')='failed'
              AND json_type(payload,'$.autoProcess.lease')='null')))
        OR (COALESCE(json_type(payload,'$.status.modelJob'),'null')='null'
          AND json_type(payload,'$.status.receipt')='object')))
  ),0)`;
const executionCapacitySql = `(state IN ('staged','validating','parsing','awaiting_confirmation')
  OR (state='committed' AND json_extract(payload,'$.status.modelJob.intent')='recall_questions'))
  AND (
    (NOT (${parkedCapacitySql}) AND (
      (COALESCE(json_type(payload,'$.workDeadline'),'null')!='null'
        AND (NOT COALESCE((${canonicalDate("$.workDeadline")}),0) OR ${deadline}>capacity_now))
      OR (json_extract(payload,'$.status.modelJob.state')='running'
        AND NOT COALESCE((${canonicalDate("$.workDeadline")}) AND ${deadline}<=capacity_now,0))
    ))
    OR (COALESCE(json_type(payload,'$.autoProcess.lease'),'null')!='null'
      AND (NOT COALESCE((${canonicalDate("$.autoProcess.lease.until")}),0)
        OR ${leaseUntil}>capacity_now))
  )`;
// One clock parameter and owner predicate for all counters, including atomic
// create/CAS guards. Pending includes running work, so the retained queue is
// bounded by 20 total runnable records. A sixth execution requires a live task lease.
const capacityColumnsSql = `payload,
  (((${activeCapacitySql}) AND NOT (${parkedCapacitySql}))
    OR (state IN ('staged','validating','parsing','awaiting_confirmation') AND (${executionCapacitySql}))) pending,
  (${executionCapacitySql}) executing`;
const capacityProjectionSql = `SELECT ${capacityColumnsSql}
  FROM material_intakes CROSS JOIN (SELECT ? AS capacity_now) WHERE owner_id=?`;
// Reserve a queue position while the multipart transfer is in progress.
// Abandoned transfers release only their position after 20 minutes. Keep
// uncertain attempts counted too, as they can resume. Publication
// replaces the position with its intake inside the same D1 transaction.
function queueProjection(
  ownerId: string,
  now: string,
  largeUploads = false,
  exceptOperation = "",
): Statement {
  if (!largeUploads)
    return { sql: capacityProjectionSql, bindings: [now, ownerId] };
  return {
    sql: `${capacityProjectionSql}
      UNION ALL SELECT NULL,1,0 FROM material_large_upload_operations
      WHERE owner_id=? AND operation_id<>? AND state NOT IN ('published','failed')
        AND COALESCE(json_extract(payload,'$.queueReservedAt'),json_extract(payload,'$.createdAt'))>?`,
    bindings: [
      now,
      ownerId,
      ownerId,
      exceptOperation,
      new Date(Date.parse(now) - transferWindowMs).toISOString(),
    ],
  };
}

export function largeUploadAdmission(
  ownerId: string,
  operationId: string,
  now: string,
): Statement {
  const queue = queueProjection(ownerId, now, true, operationId);
  return {
    sql: `SELECT count(*) < ${MAX_PENDING_INTAKES} AS available FROM (${queue.sql}) WHERE pending`,
    bindings: queue.bindings,
  };
}
// An assertion error inside D1.batch aborts the whole batch. A zero-row CAS
// alone does not. This must also be exercised against the target D1 runtime.
// Append pre-check and commit checkpoint must stay the same predicate.
// One owner bind. A text ref counts its byteLength unless this owner has at
// least one artifact row for that ref and every such row is reclaimed. No row
// is an unregistered object and still counts. Duplicate refs charge MAX once.
// Reservations are the pre-put bytes; they use the same rule. Non-text refs
// have no artifact identity and always count.
const derivedImageBudgetSumSql = `WITH owner(id) AS (SELECT ?),
owner_prep AS MATERIALIZED (
  SELECT json_extract(i.payload,'$.largePdfPreparation') AS prep
  FROM material_intakes i, owner
  WHERE i.owner_id=owner.id
    AND json_type(i.payload,'$.largePdfPreparation')='object'
),
claims AS (
  SELECT ref, max(bytes) AS bytes FROM (
    SELECT json_extract(img.value,'$.privateRef') AS ref,
      CASE WHEN json_type(img.value,'$.byteLength')='integer'
        THEN json_extract(img.value,'$.byteLength') ELSE 250000 END AS bytes
    FROM owner_prep p, json_each(p.prep,'$.images') img
    WHERE json_type(img.value,'$.privateRef')='text'
    UNION ALL
    SELECT json_extract(r.value,'$.privateRef'),
      CASE WHEN json_type(r.value,'$.byteLength')='integer'
        THEN json_extract(r.value,'$.byteLength') ELSE 250000 END
    FROM owner_prep p, json_each(p.prep,'$.reservations') r
    WHERE json_type(r.value,'$.privateRef')='text'
  ) GROUP BY ref
),
reclaimed_refs AS (
  SELECT a.private_ref AS ref
  FROM material_intake_artifacts a, owner
  WHERE a.owner_id=owner.id
    AND a.private_ref IS NOT NULL
    AND EXISTS (SELECT 1 FROM claims)
  GROUP BY a.private_ref
  HAVING max(CASE WHEN a.state!='reclaimed' THEN 1 ELSE 0 END)=0
)
SELECT COALESCE((SELECT sum(claims.bytes)
  FROM claims
  LEFT JOIN reclaimed_refs rr ON rr.ref=claims.ref
  WHERE rr.ref IS NULL),0)
+ COALESCE((SELECT sum(CASE WHEN json_type(img.value,'$.byteLength')='integer'
    THEN json_extract(img.value,'$.byteLength') ELSE 250000 END)
  FROM owner_prep p, json_each(p.prep,'$.images') img
  WHERE json_type(img.value,'$.privateRef') IS NULL
    OR json_type(img.value,'$.privateRef')!='text'),0)
+ COALESCE((SELECT sum(CASE WHEN json_type(r.value,'$.byteLength')='integer'
    THEN json_extract(r.value,'$.byteLength') ELSE 250000 END)
  FROM owner_prep p, json_each(p.prep,'$.reservations') r
  WHERE json_type(r.value,'$.privateRef') IS NULL
    OR json_type(r.value,'$.privateRef')!='text'),0)
FROM owner`;
export const RECLAIM_CRON_OBJECT_LIMIT = 80;
export const RECLAIM_ON_DEMAND_OBJECT_LIMIT = 80;
const verifiedCleanRefFence = (table: string) =>
  `NOT EXISTS(SELECT 1 FROM material_versions v,json_each(v.payload,'$.manifest.pages') p WHERE json_extract(p.value,'$.state')='verified' AND json_extract(p.value,'$.cleanRef')=${table}.private_ref)`;
// Expired unlinked/cleanup rows, expired visual/clean objects, and visual
// objects belonging to cancelled/reclaim_pending intakes (including unlinked
// reservations whose key encodes that intake) may be claimed. Formal originals
// and verified clean pages stay outside this predicate.
function orphanArtifactPredicate(table: string): string {
  return `${table}.formal_ref IS NULL AND ${table}.state!='reclaimed'
    AND NOT (${table}.intake_id IS NULL AND ${table}.private_ref LIKE 'original/large/%')
    AND (
      (${table}.intake_id IS NULL AND (${table}.retention_until<=? OR ${table}.state='cleanup_pending'))
      OR ((${table}.private_ref LIKE 'clean/%' OR ${table}.private_ref LIKE 'visual/%') AND ${table}.retention_until<=?)
      OR (${table}.private_ref LIKE 'visual/%' AND EXISTS (
        SELECT 1 FROM material_intakes i
        WHERE i.state IN ('cancelled','reclaim_pending')
          AND (
            i.intake_id=${table}.intake_id
            OR (${table}.intake_id IS NULL AND ${table}.owner_id=i.owner_id
              AND ${table}.private_ref LIKE 'visual/' || i.owner_id || '/' || i.intake_id || '/%')
          )
      ))
    )
    AND ${verifiedCleanRefFence(table)}`;
}
function orphanScopePredicate(table: string): string {
  return `(?=1 OR ${table}.owner_id=?) AND (?=1 OR ${table}.intake_id=? OR (${table}.intake_id IS NULL AND ${table}.private_ref LIKE ?))`;
}
function orphanClaimFence(): string {
  return `artifact_id=? AND private_ref=? AND ${orphanArtifactPredicate("material_intake_artifacts")} AND NOT EXISTS(SELECT 1 FROM material_originals o WHERE o.original_id=material_intake_artifacts.artifact_id) AND NOT EXISTS(SELECT 1 FROM material_upload_receipts r WHERE r.original_id=material_intake_artifacts.artifact_id AND r.committed_at IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM material_intakes i WHERE i.intake_id=material_intake_artifacts.intake_id AND (i.state IN ('validating','parsing') OR json_extract(i.payload,'$.workDeadline')>?))`;
}
function orphanScopeBindings(scope?: { ownerId?: string; intakeId?: string }) {
  const ownerId = scope?.ownerId ?? "";
  const intakeId = scope?.intakeId ?? "";
  return [
    scope?.ownerId ? 0 : 1,
    ownerId,
    scope?.intakeId ? 0 : 1,
    intakeId,
    ownerId && intakeId ? `visual/${ownerId}/${intakeId}/%` : "visual/",
  ] as const;
}
// A stored image is not assumed to live in the payload forever. Every payload
// rewrite has to keep each still-charged text ref at its charged byteLength,
// unless this owner has at least one artifact for that ref and every such row
// is reclaimed. Non-text refs have no artifact identity and cannot shrink.
// Binds, in order: next JSON, next JSON, owner, owner, next JSON, next JSON.
const retainedDerivedManifestSql = `NOT EXISTS (
  SELECT 1 FROM (
    SELECT ref, max(bytes) AS bytes FROM (
      SELECT json_extract(value,'$.privateRef') AS ref,
        CASE WHEN json_type(value,'$.byteLength')='integer'
          THEN json_extract(value,'$.byteLength') ELSE 250000 END AS bytes
      FROM json_each(material_intakes.payload,'$.largePdfPreparation.images')
      WHERE json_type(value,'$.privateRef')='text'
      UNION ALL
      SELECT json_extract(value,'$.privateRef'),
        CASE WHEN json_type(value,'$.byteLength')='integer'
          THEN json_extract(value,'$.byteLength') ELSE 250000 END
      FROM json_each(material_intakes.payload,'$.largePdfPreparation.reservations')
      WHERE json_type(value,'$.privateRef')='text'
    ) GROUP BY ref
  ) charged
  LEFT JOIN (
    SELECT ref, max(bytes) AS bytes FROM (
      SELECT json_extract(value,'$.privateRef') AS ref,
        CASE WHEN json_type(value,'$.byteLength')='integer'
          THEN json_extract(value,'$.byteLength') ELSE 250000 END AS bytes
      FROM json_each(?,'$.largePdfPreparation.images')
      WHERE json_type(value,'$.privateRef')='text'
      UNION ALL
      SELECT json_extract(value,'$.privateRef'),
        CASE WHEN json_type(value,'$.byteLength')='integer'
          THEN json_extract(value,'$.byteLength') ELSE 250000 END
      FROM json_each(?,'$.largePdfPreparation.reservations')
      WHERE json_type(value,'$.privateRef')='text'
    ) GROUP BY ref
  ) next_charged ON next_charged.ref=charged.ref
  WHERE CASE
    WHEN COALESCE(next_charged.bytes, -1) < charged.bytes
    THEN NOT (
      EXISTS (
        SELECT 1 FROM material_intake_artifacts a
        WHERE a.owner_id=? AND a.private_ref=charged.ref)
      AND NOT EXISTS (
        SELECT 1 FROM material_intake_artifacts a
        WHERE a.owner_id=? AND a.private_ref=charged.ref AND a.state!='reclaimed')
    )
    ELSE 0 END
) AND COALESCE((
  SELECT sum(CASE WHEN json_type(value,'$.byteLength')='integer'
    THEN json_extract(value,'$.byteLength') ELSE 250000 END)
  FROM (
    SELECT value FROM json_each(?,'$.largePdfPreparation.images')
    WHERE json_type(value,'$.privateRef') IS NULL
      OR json_type(value,'$.privateRef')!='text'
    UNION ALL
    SELECT value FROM json_each(?,'$.largePdfPreparation.reservations')
    WHERE json_type(value,'$.privateRef') IS NULL
      OR json_type(value,'$.privateRef')!='text'
  )
), 0) >= COALESCE((
  SELECT sum(CASE WHEN json_type(value,'$.byteLength')='integer'
    THEN json_extract(value,'$.byteLength') ELSE 250000 END)
  FROM (
    SELECT value FROM json_each(material_intakes.payload,'$.largePdfPreparation.images')
    WHERE json_type(value,'$.privateRef') IS NULL
      OR json_type(value,'$.privateRef')!='text'
    UNION ALL
    SELECT value FROM json_each(material_intakes.payload,'$.largePdfPreparation.reservations')
    WHERE json_type(value,'$.privateRef') IS NULL
      OR json_type(value,'$.privateRef')!='text'
  )
), 0)`;
const checkpoint = (
  condition: string,
  bindings: Statement["bindings"],
): Statement => ({
  sql: `SELECT CASE WHEN (${condition}) THEN 1 ELSE json('stage2-transaction-guard-failed') END AS stage2_guard`,
  bindings,
});
async function continuationArtifact(
  record: IntakeRecord,
  page: number,
  digest: string,
  derivedLargePdf: boolean,
): Promise<VisualUploadArtifact> {
  if (
    !Number.isSafeInteger(page) ||
    page < (derivedLargePdf ? 1 : 9) ||
    page > 2000 ||
    !sha256.safeParse(digest).success
  )
    throw new IntakeError("INVALID_INPUT");
  const hash = await requestHash({
    namespace: "unnc-visual-continuation-artifact-v1",
    ownerId: record.ownerId,
    intakeId: record.status.intakeId,
    page,
    digest,
  });
  return {
    artifactId: `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`,
    privateRef: `visual/${record.ownerId}/${record.status.intakeId}/continuation/${page}-${digest}`,
  };
}
function sameReservation(
  record: IntakeRecord,
  artifact: VisualUploadArtifact,
  byteLength: number,
): boolean {
  const reservations = record.largePdfPreparation?.reservations ?? [];
  const hits = reservations.filter(
    (item) => item.privateRef === artifact.privateRef,
  );
  return (
    hits.length === 1 &&
    hits[0].byteLength === byteLength &&
    hits[0].artifactId === artifact.artifactId
  );
}
// Existing work may complete even if legacy rows already exceed a new bound.
// A new upload acquires a queue slot without acquiring an execution slot.
// Only a capacity increase must acquire a free slot. Project both versions at
// the same clock, so expired lease renewal cannot masquerade as an old claim.
function persistWriteError(error: unknown): IntakeError {
  if (error instanceof IntakeError) return error;
  const text = error instanceof Error ? error.message : String(error ?? "");
  if (
    /too (?:long|large)|max(?:imum)?(?: sql)?(?: statement| query| row| string)? size|SQLITE_TOOBIG|payload too large|row size/i.test(
      text,
    )
  )
    return new IntakeError("UNAVAILABLE", 503, false, "persist_payload");
  return new IntakeError("UNAVAILABLE", 503, true);
}

function capacityProjectionRecord(record: IntakeRecord) {
  // Capacity SQL never reads page text or visual manifests. Binding two full
  // intake payloads is what made 100-page saves fail after text was on disk.
  // Absent keys must stay absent: JSON null is not json_type IS NULL.
  const status: Record<string, unknown> = {
    state: record.status.state,
    retentionUntil: record.status.retentionUntil,
  };
  if (record.status.modelJob != null) status.modelJob = record.status.modelJob;
  if (record.status.draft != null) status.draft = record.status.draft;
  const payload: Record<string, unknown> = { status };
  if ("workDeadline" in record) payload.workDeadline = record.workDeadline;
  if (record.draft != null) payload.draft = record.draft;
  if (record.autoProcess != null) payload.autoProcess = record.autoProcess;
  return payload;
}

function capacityChangeCheckpoint(
  previous: IntakeRecord | null,
  next: IntakeRecord,
  largeUploads: boolean | undefined,
  cas = false,
): Statement {
  const queue = queueProjection(next.ownerId, next.touchedAt, largeUploads);
  // This SELECT must run after UPDATE so intake_capacity already includes next.
  // The live row is then the after-image. The before-image is a slim previous
  // record, not a second copy of the full pages payload.
  if (previous)
    return checkpoint(
      `${cas ? "changes()=0 OR " : ""}(WITH
    intake_capacity AS (${queue.sql}),
    mutation_capacity AS (SELECT before,${capacityColumnsSql} FROM (
      SELECT ? AS state,? AS retention_until,? AS payload,1 AS before
      UNION ALL SELECT state,retention_until,payload,0 FROM material_intakes
        WHERE intake_id=? AND owner_id=?
    ) CROSS JOIN (SELECT ? AS capacity_now))
    SELECT (count(CASE WHEN pending THEN 1 END)<=${MAX_PENDING_INTAKES}
      OR (SELECT COALESCE(pending,0) FROM mutation_capacity WHERE before=0)
        <=(SELECT COALESCE(pending,0) FROM mutation_capacity WHERE before=1))
    AND (count(CASE WHEN executing THEN 1 END)<=${MAX_EXECUTING_INTAKES}
      OR (count(CASE WHEN executing THEN 1 END)<=${PER_OWNER_TASKS}
        AND EXISTS (SELECT 1 FROM material_intakes t JOIN workbench_snapshot l
          ON l.id='${AUTOMATIC_TASK_LEASE_PREFIX}'||t.intake_id
          WHERE t.intake_id=? AND json_extract(l.payload,'$.token')=json_extract(t.payload,'$.autoProcess.lease.runnerToken')
          AND julianday(json_extract(l.payload,'$.until'))>julianday('now')))
      OR (SELECT COALESCE(executing,0) FROM mutation_capacity WHERE before=0)
        <=(SELECT COALESCE(executing,0) FROM mutation_capacity WHERE before=1))
    FROM intake_capacity)`,
      [
        ...queue.bindings,
        previous.status.state,
        previous.status.retentionUntil,
        json(capacityProjectionRecord(previous)),
        previous.status.intakeId,
        previous.ownerId,
        next.touchedAt,
        next.status.intakeId,
      ],
    );
  return checkpoint(
    `${cas ? "changes()=0 OR " : ""}(WITH
    intake_capacity AS (${queue.sql}),
    mutation_capacity AS (SELECT before,${capacityColumnsSql} FROM (
      SELECT ? AS state,? AS retention_until,? AS payload,1 AS before
      UNION ALL SELECT ?,?,?,0
    ) CROSS JOIN (SELECT ? AS capacity_now))
    SELECT (count(CASE WHEN pending THEN 1 END)<=${MAX_PENDING_INTAKES}
      OR (SELECT COALESCE(pending,0) FROM mutation_capacity WHERE before=0)
        <=(SELECT COALESCE(pending,0) FROM mutation_capacity WHERE before=1))
    AND (count(CASE WHEN executing THEN 1 END)<=${MAX_EXECUTING_INTAKES}
      OR (SELECT COALESCE(executing,0) FROM mutation_capacity WHERE before=0)
        <=(SELECT COALESCE(executing,0) FROM mutation_capacity WHERE before=1))
    FROM intake_capacity)`,
    [
      ...queue.bindings,
      "reclaimed",
      next.status.retentionUntil,
      json(next),
      next.status.state,
      next.status.retentionUntil,
      json(next),
      next.touchedAt,
    ],
  );
}

export class IntakeRepository implements MaterialReadRepository {
  constructor(
    readonly db: D1Database,
    readonly options: {
      materialLifecycle?: boolean;
      largeUploads?: boolean;
    } = {},
  ) {}
  private statement(s: Statement) {
    return this.db.prepare(s.sql).bind(...s.bindings);
  }
  private async batch(statements: readonly Statement[]) {
    try {
      const result = await this.db.batch(
        statements.map((s) => this.statement(s)),
      );
      if (result.some((r) => !r.success))
        throw new IntakeError("UNAVAILABLE", 503, true);
    } catch (error) {
      throw persistWriteError(error);
    }
  }
  async load(intakeId: string): Promise<IntakeRecord | null> {
    const row = await this.db
      .prepare("SELECT payload FROM material_intakes WHERE intake_id=?")
      .bind(intakeId)
      .first<{ payload: string }>();
    return row ? JSON.parse(row.payload) : null;
  }
  // Read the persisted record and both admission predicates in one snapshot.
  // UI state labels must never substitute for the actual capacity projection.
  async metadataRecord(ownerId: string, intakeId: string, now: string) {
    const row = await this.db
      .prepare(
        `SELECT intake_id,${capacityColumnsSql} FROM material_intakes
        CROSS JOIN (SELECT ? AS capacity_now) WHERE owner_id=? AND intake_id=?`,
      )
      .bind(now, ownerId, intakeId)
      .first<{
        intake_id: string;
        payload: string;
        pending: number;
        executing: number;
      }>();
    return row
      ? {
          intakeId: row.intake_id,
          record: JSON.parse(row.payload) as IntakeRecord,
          capacity: {
            pending: row.pending === 1,
            executing: row.executing === 1,
          },
        }
      : null;
  }
  async automaticPage(
    ownerId: string,
    cursor: AutomaticQueueCursor | null,
    limit: number,
  ) {
    if (
      !uuid.safeParse(ownerId).success ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50
    )
      throw new IntakeError("INVALID_INPUT", 422);
    const rows = await this.db
      .prepare(
        `SELECT json_remove(payload,'$.pages','$.pdfAnnotations','$.sourceWarnings') AS payload,
        COALESCE(json_array_length(payload,'$.pages'),0) AS page_count
      FROM material_intakes WHERE owner_id=?
      AND json_extract(payload,'$.autoProcess.version')=1
      AND (? IS NULL OR json_extract(payload,'$.uploadedAt')<? OR
        (json_extract(payload,'$.uploadedAt')=? AND intake_id<?))
      ORDER BY json_extract(payload,'$.uploadedAt') DESC,intake_id DESC LIMIT ?`,
      )
      .bind(
        ownerId,
        cursor?.uploadedAt ?? null,
        cursor?.uploadedAt ?? null,
        cursor?.uploadedAt ?? null,
        cursor?.intakeId ?? null,
        limit + 1,
      )
      .all<{ payload: string; page_count: number }>();
    return rows.results.map(({ payload, page_count }) => {
      const record = JSON.parse(payload) as IntakeRecord;
      const count = Number.isSafeInteger(page_count) ? page_count : 0;
      record.pages = Array.from({ length: Math.max(0, count) }, (_, index) => ({
        page: index + 1,
        text: "",
      }));
      Object.defineProperty(record, "pageTextsOmitted", {
        value: true,
        enumerable: false,
      });
      if (record.ownerId !== ownerId || !automaticIntent(record))
        throw new IntakeError("UNAVAILABLE", 503);
      return record;
    });
  }
  // Use the admission counter's exact projection, including legacy/manual
  // uploads. No course or automatic-intent filter may hide a counted record.
  async pendingPage(
    ownerId: string,
    cursor: AutomaticQueueCursor | null,
    limit: number,
    now: string,
  ) {
    if (
      !uuid.safeParse(ownerId).success ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50
    )
      throw new IntakeError("INVALID_INPUT", 422);
    const rows = await this.db
      .prepare(
        `WITH intake_capacity AS (
      SELECT intake_id,${capacityColumnsSql} FROM material_intakes
      CROSS JOIN (SELECT ? AS capacity_now) WHERE owner_id=?
    ) SELECT intake_id,payload,pending,executing FROM intake_capacity WHERE pending
      AND (? IS NULL OR json_extract(payload,'$.uploadedAt')<? OR
        (json_extract(payload,'$.uploadedAt')=? AND intake_id<?))
      ORDER BY json_extract(payload,'$.uploadedAt') DESC,intake_id DESC LIMIT ?`,
      )
      .bind(
        now,
        ownerId,
        cursor?.uploadedAt ?? null,
        cursor?.uploadedAt ?? null,
        cursor?.uploadedAt ?? null,
        cursor?.intakeId ?? null,
        limit + 1,
      )
      .all<{
        intake_id: string;
        payload: string;
        pending: number;
        executing: number;
      }>();
    return rows.results.map((row) => ({
      intakeId: row.intake_id,
      record: JSON.parse(row.payload) as IntakeRecord,
      capacity: { pending: row.pending === 1, executing: row.executing === 1 },
    }));
  }
  async legacyPage(
    ownerId: string,
    cursor: AutomaticQueueCursor | null,
    limit: number,
    now: string,
    actionable = false,
  ) {
    if (
      !uuid.safeParse(ownerId).success ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50
    )
      throw new IntakeError("INVALID_INPUT", 422);
    const rows = await this.db
      .prepare(
        `WITH intake_capacity AS (SELECT intake_id,state,retention_until,${capacityColumnsSql} FROM material_intakes
      CROSS JOIN (SELECT ? AS capacity_now) WHERE owner_id=?
      ) SELECT intake_id,payload,pending,executing FROM intake_capacity
      WHERE COALESCE(json_extract(payload,'$.autoProcess.version')=1,0)=0
      ${
        actionable
          ? `AND NOT pending AND state IN ('staged','validating','parsing','awaiting_confirmation','failed')
      AND json_extract(payload,'$.status.receipt.materialVersionId') IS NULL
      AND (retention_until>? OR json_type(payload,'$.draft')='object' OR json_type(payload,'$.status.draft')='object'
        OR json_extract(payload,'$.status.modelJob.state') IN ('running','unknown'))`
          : ""
      }
      AND (? IS NULL OR json_extract(payload,'$.uploadedAt')<? OR
        (json_extract(payload,'$.uploadedAt')=? AND intake_id<?))
      ORDER BY json_extract(payload,'$.uploadedAt') DESC,intake_id DESC LIMIT ?`,
      )
      .bind(
        now,
        ownerId,
        ...(actionable ? [now] : []),
        cursor?.uploadedAt ?? null,
        cursor?.uploadedAt ?? null,
        cursor?.uploadedAt ?? null,
        cursor?.intakeId ?? null,
        limit + 1,
      )
      .all<{
        intake_id: string;
        payload: string;
        pending: number;
        executing: number;
      }>();
    return rows.results.map((row) => ({
      intakeId: row.intake_id,
      record: JSON.parse(row.payload) as IntakeRecord,
      capacity: { pending: row.pending === 1, executing: row.executing === 1 },
    }));
  }
  async automaticCandidates(
    now: Date,
    limit = 4,
    verifiedFence?: boolean,
    scope?: { ownerId: string; intakeId: string },
  ): Promise<readonly IntakeRecord[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 24)
      throw new IntakeError("INVALID_INPUT", 422);
    const fenceReady = verifiedFence ?? (await parallelIntakeReady(this.db));
    const paidSingle = fenceReady
      ? `(
      json_type(material_intakes.payload,'$.textBatches') IS NULL AND json_type(material_intakes.payload,'$.visualBatches') IS NULL AND
      EXISTS(SELECT 1 FROM workbench_snapshot s, json_each(s.payload,'$.slots') slot
        JOIN workbench_snapshot e ON e.id='stage2-budget:execution.' || json_extract(slot.value,'$.ownerId') || '.' || json_extract(slot.value,'$.operationId')
        JOIN material_model_calls c ON c.attempt_id=json_extract(slot.value,'$.attemptId') AND c.intake_id=material_intakes.intake_id
        WHERE s.id='stage2-budget:scan-batch-slots-v1' AND json_valid(s.payload) AND json_valid(e.payload)
        AND json_extract(slot.value,'$.state') IN ('held','unknown')
        AND json_extract(slot.value,'$.ownerId')=json_extract(material_intakes.payload,'$.ownerId')
        AND json_extract(slot.value,'$.intakeId')=material_intakes.intake_id
        AND json_extract(slot.value,'$.operationId')=json_extract(material_intakes.payload,'$.status.modelJob.operationId')
        AND json_extract(e.payload,'$.attemptId')=json_extract(slot.value,'$.attemptId')
        AND json_extract(e.payload,'$.state')='unknown' AND json_extract(e.payload,'$.result.billing')='reported'))`
      : "0";
    const completedSingle = fenceReady
      ? `(
      json_type(material_intakes.payload,'$.textBatches') IS NULL AND json_type(material_intakes.payload,'$.visualBatches') IS NULL AND
      EXISTS(SELECT 1 FROM workbench_snapshot e WHERE e.id='stage2-budget:execution.' || json_extract(material_intakes.payload,'$.ownerId') || '.' || json_extract(material_intakes.payload,'$.status.modelJob.operationId')
        AND json_valid(e.payload) AND json_extract(e.payload,'$.state')='complete' AND json_type(e.payload,'$.receipt')='object'))`
      : "0";
    const checkpoint = `(
        (
          json_extract(payload,'$.textParse.totalPages') IS NOT NULL
          AND json_array_length(material_intakes.payload,'$.pages')<=json_extract(payload,'$.textParse.totalPages')
          AND (
            json_extract(payload,'$.textParse.originalSha256') IS NULL
            OR json_extract(payload,'$.textParse.originalSha256')=json_extract(payload,'$.original.serverSha256')
          )
        )
        OR (
          json_extract(payload,'$.status.document.unitCount') IS NOT NULL
          AND json_array_length(material_intakes.payload,'$.pages')<=json_extract(payload,'$.status.document.unitCount')
        )
      )`;
    const staleLeaseGone = `NOT EXISTS (
        SELECT 1 FROM workbench_snapshot s
        WHERE json_valid(s.payload)
        AND (
          json_extract(s.payload,'$.token')=json_extract(material_intakes.payload,'$.autoProcess.lease.runnerToken')
          OR json_extract(s.payload,'$.token')=json_extract(material_intakes.payload,'$.autoProcess.lease.token')
        )
        AND (s.id IN ('automatic-upload-runner:v1','automatic-upload-runner:v1:slot:1')
          OR s.id='${AUTOMATIC_TASK_LEASE_PREFIX}'||material_intakes.intake_id)
        AND julianday(json_extract(s.payload,'$.until'))>julianday('now'))`;
    const assembleCompleted = `(
      state='awaiting_confirmation'
      AND json_type(payload,'$.textBatches')='object'
      AND json_array_length(payload,'$.textBatches.batches')>=1
      AND json_type(payload,'$.draft') IS NULL
      AND json_extract(payload,'$.status.draft') IS NULL
      AND json_extract(payload,'$.status.receipt.materialVersionId') IS NULL
      AND json_extract(payload,'$.status.modelJob.operationId')=json_extract(payload,'$.textBatches.parentOperationId')
      AND json_extract(payload,'$.status.modelJob.state') IN ('failed','unknown','queued')
      AND NOT EXISTS (
        SELECT 1 FROM json_each(payload,'$.textBatches.batches') AS batch
        WHERE json_extract(batch.value,'$.state')!='complete'))`;
    const eligible = `
      json_extract(payload,'$.autoProcess.version')=1
      AND json_extract(payload,'$.autoProcess.revokedAt') IS NULL
      AND state!='failed'
      AND (
        (
          json_extract(payload,'$.autoProcess.state')!='failed'
          AND (json_extract(payload,'$.autoProcess.state') IN ('queued','processing') OR
            (json_extract(payload,'$.autoProcess.state')='unknown' AND (json_type(payload,'$.textBatches')='object' OR json_type(payload,'$.visualBatches')='object' OR ${paidSingle} OR ${completedSingle} OR ${checkpoint}) AND (json_extract(payload,'$.status.modelJob.state') IN ('unknown','running') OR ${checkpoint})) OR
            (json_extract(payload,'$.autoProcess.state')='paused' AND COALESCE(json_extract(payload,'$.autoProcess.errorCode'),'')!='CANCELLED' AND ${checkpoint}))
        ) OR ${assembleCompleted}
      )
      AND (
        state IN ('staged','validating','parsing','awaiting_confirmation')
      )
      AND retention_until>?
      AND (state!='awaiting_confirmation' OR json_extract(payload,'$.autoProcess.generateExercises')=0 OR ((json_type(payload,'$.visualPreparation') IS NULL OR json_extract(payload,'$.visualPreparation.state') IN ('unneeded','ready')) AND (json_type(payload,'$.largePdfPreparation') IS NULL OR json_extract(payload,'$.largePdfPreparation.state')='ready')))
      AND (COALESCE(json_extract(payload,'$.status.modelJob.state'),'') NOT IN ('running','unknown') OR
        ((json_type(payload,'$.textBatches')='object' OR json_type(payload,'$.visualBatches')='object' OR ${paidSingle} OR ${completedSingle}) AND
         (json_extract(payload,'$.status.modelJob.state')='unknown' OR
          (json_extract(payload,'$.status.modelJob.state')='running' AND json_extract(payload,'$.workDeadline')<=?))))
      AND (json_extract(payload,'$.autoProcess.lease.until') IS NULL OR json_extract(payload,'$.autoProcess.lease.until')<=? OR ${staleLeaseGone})
      AND NOT EXISTS (
        SELECT 1 FROM workbench_snapshot b
        WHERE b.id='${AUTOMATIC_TASK_BACKOFF_PREFIX}'||material_intakes.intake_id
        AND json_valid(b.payload)
        AND julianday(json_extract(b.payload,'$.until'))>julianday('now'))`;
    const rows = await this.db
      .prepare(
        scope
          ? `SELECT payload FROM material_intakes WHERE ${eligible}
      AND intake_id=? AND json_extract(payload,'$.ownerId')=?
      ORDER BY json_extract(payload,'$.uploadedAt'),intake_id LIMIT ?`
          : `SELECT payload FROM (
      SELECT payload, intake_id, json_extract(payload,'$.uploadedAt') AS uploaded_at,
        ROW_NUMBER() OVER (
          PARTITION BY owner_id
          ORDER BY json_extract(payload,'$.uploadedAt'), intake_id
        ) AS turn
      FROM material_intakes WHERE ${eligible}
    ) ORDER BY turn, uploaded_at, intake_id LIMIT ?`,
      )
      .bind(
        now.toISOString(),
        now.toISOString(),
        now.toISOString(),
        ...(scope ? [scope.intakeId, scope.ownerId] : []),
        limit,
      )
      .all<{ payload: string }>();
    return rows.results.map(
      ({ payload }) => JSON.parse(payload) as IntakeRecord,
    );
  }
  async compareAutomatic(
    previous: IntakeRecord,
    next: IntakeRecord,
    checks: readonly Statement[] = [],
  ): Promise<boolean> {
    const before = automaticIntent(previous),
      after = automaticIntent(next);
    const unchanged = (record: IntakeRecord) => {
      const { autoProcess, touchedAt, ...rest } = record;
      void autoProcess;
      void touchedAt;
      return json(rest);
    };
    if (
      !before ||
      !after ||
      automaticConsent(before) !== automaticConsent(after) ||
      (before.revokedAt !== null && after.revokedAt !== before.revokedAt) ||
      unchanged(previous) !== unchanged(next) ||
      !Number.isFinite(Date.parse(next.touchedAt))
    )
      throw new IntakeError("INVALID_INPUT", 422);
    const update = this.db
      .prepare(
        "UPDATE material_intakes SET payload=? WHERE intake_id=? AND owner_id=? AND revision=? AND COALESCE(json_extract(payload,'$.autoProcess'),'null')=?",
      )
      .bind(
        json(next),
        previous.status.intakeId,
        previous.ownerId,
        previous.status.revision,
        json(previous.autoProcess ?? null),
      );
    const capacity = activeStates.includes(next.status.state)
      ? this.statement(
          capacityChangeCheckpoint(
            previous,
            next,
            this.options.largeUploads,
            true,
          ),
        )
      : null;
    try {
      const result =
        checks.length || capacity
          ? (
              await this.db.batch([
                ...checks.map((check) =>
                  this.statement(
                    checkpoint(`(${check.sql})=1`, check.bindings),
                  ),
                ),
                update,
                ...(capacity ? [capacity] : []),
              ])
            )[checks.length]
          : await update.run();
      if (!result.success || !Number.isInteger(result.meta.changes))
        throw new IntakeError("UNAVAILABLE", 503, true);
      return result.meta.changes === 1;
    } catch (error) {
      throw persistWriteError(error);
    }
  }
  async claimAutomatic(
    previous: IntakeRecord,
    now: Date,
  ): Promise<IntakeRecord | null> {
    const next = automaticClaim(
      previous,
      now,
      await parallelIntakeReady(this.db),
    );
    return next && (await this.compareAutomatic(previous, next)) ? next : null;
  }
  async operation(
    actorId: string,
    route: string,
    operationId: string,
  ): Promise<IntakeOperation | null> {
    const row = await this.db
      .prepare(
        "SELECT request_hash,state,receipt,intake_id FROM material_intake_operations WHERE actor_id=? AND route=? AND operation_id=?",
      )
      .bind(actorId, route, operationId)
      .first<{
        request_hash: string;
        state: IntakeOperation["state"];
        receipt: string | null;
        intake_id: string | null;
      }>();
    return row
      ? {
          actorId,
          route,
          operationId,
          requestHash: row.request_hash,
          state: row.state,
          receipt: row.receipt ? JSON.parse(row.receipt) : null,
          intakeId: row.intake_id,
        }
      : null;
  }
  async envelopeParentSendConflict(
    ownerId: string,
    intakeId: string,
    operationId: string,
  ): Promise<boolean> {
    const op = await this.operation(ownerId, "/intake/draft", operationId);
    if (op && op.state !== "complete") return true;
    const execution = await this.db
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .bind(`stage2-budget:execution.${ownerId}.${operationId}`)
      .first<{ payload: string }>();
    if (execution?.payload) {
      try {
        const parsed = JSON.parse(execution.payload) as {
          state?: string;
          result?: { billing?: string };
        };
        if (
          parsed.state !== "not_sent" ||
          parsed.result?.billing !== "not_sent"
        )
          return true;
      } catch {
        return true;
      }
    }
    const table = await this.db
      .prepare(
        "SELECT 1 AS n FROM sqlite_master WHERE type='table' AND name='material_model_calls'",
      )
      .first<{ n: number }>();
    if (table) {
      const call = await this.db
        .prepare(
          "SELECT 1 AS n FROM material_model_calls WHERE intake_id=? AND (json_extract(payload,'$.operationId')=? OR attempt_id=?) LIMIT 1",
        )
        .bind(intakeId, operationId, operationId)
        .first<{ n: number }>();
      if (call) return true;
    }
    if (await this.db.prepare("SELECT 1 FROM workbench_snapshot WHERE id=?")
      .bind(`stage2-budget:scan-reconcile-operation.${ownerId}.${operationId}`).first()) return true;
    const slots = await this.db
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .bind("stage2-budget:scan-batch-slots-v1")
      .first<{ payload: string }>();
    if (!slots?.payload) return false;
    try {
      const parsed = JSON.parse(slots.payload) as {
        slots?: readonly {
          state?: string;
          ownerId?: string;
          intakeId?: string;
          operationId?: string;
        }[];
      };
      return (parsed.slots ?? []).some(
        (slot) =>
          slot &&
          (slot.state === "held" || slot.state === "unknown") &&
          slot.ownerId === ownerId &&
          slot.intakeId === intakeId &&
          slot.operationId === operationId,
      );
    } catch {
      return true;
    }
  }
  private writeOperation(op: IntakeOperation): Statement {
    return {
      sql: "INSERT INTO material_intake_operations(actor_id,route,operation_id,request_hash,state,receipt,intake_id) VALUES(?,?,?,?,?,?,?) ON CONFLICT(actor_id,route,operation_id) DO NOTHING",
      bindings: [
        op.actorId,
        op.route,
        op.operationId,
        op.requestHash,
        op.state,
        op.receipt === null ? null : json(op.receipt),
        op.intakeId || null,
      ],
    };
  }
  private async visualUploadArtifacts(
    record: IntakeRecord,
  ): Promise<readonly VisualUploadArtifact[]> {
    if (record.images === undefined) return [];
    if (
      !Array.isArray(record.images) ||
      !record.images.length ||
      record.images.length > 8 ||
      record.status.document?.mediaType !== "application/pdf" ||
      record.images.some(
        (image) =>
          !image ||
          !sha256.safeParse(image.sha256).success ||
          !Number.isSafeInteger(image.byteLength) ||
          image.byteLength < 1 ||
          !["image/png", "image/jpeg"].includes(image.mediaType),
      ) ||
      record.images.reduce((bytes, image) => bytes + image.byteLength, 0) >
        8 * 1024 * 1024
    )
      throw new IntakeError("INVALID_INPUT");
    const manifestHash = await requestHash({
      domain: "unnc-visual-upload-artifacts-v1",
      ownerId: record.ownerId,
      intakeId: record.status.intakeId,
      original: record.original,
      retentionUntil: record.status.retentionUntil,
      images: record.images,
    });
    return Promise.all(
      record.images.map(async (_, index) => {
        const hash = await requestHash({ manifestHash, page: index + 1 });
        return {
          artifactId: `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`,
          privateRef: visualImageRef(
            record.ownerId,
            record.status.intakeId,
            index + 1,
          ),
        };
      }),
    );
  }
  async create(
    record: IntakeRecord,
    op: IntakeOperation,
    visualArtifacts: readonly VisualUploadArtifact[] = [],
    checks: readonly Statement[] = [],
    largePublication?: { state: LargeUploadState; proof: PromotedLargeUpload },
  ): Promise<void> {
    const s = record.status;
    let publication: Statement[] = [];
    if (largePublication) {
      const previous = validateLargeUploadState(largePublication.state),
        proof = largePublication.proof;
      if (
        !this.options.largeUploads ||
        previous.state !== "complete" ||
        !previous.uploadId ||
        previous.ownerId !== record.ownerId ||
        previous.operationId !== op.operationId ||
        op.actorId !== record.ownerId ||
        op.route !== "/intake/upload" ||
        previous.originalSha256 !== record.original.serverSha256 ||
        previous.byteLength !== record.byteLength ||
        previous.filename !== record.filename ||
        !record.autoProcess ||
        previous.courseId !== record.autoProcess.courseId ||
        previous.extractText !== record.autoProcess.extractText ||
        previous.generateExercises !== record.autoProcess.generateExercises ||
        previous.reviewBeforeArchive !==
          Boolean(record.autoProcess.reviewBeforeArchive) ||
        proof.originalId !== record.original.originalId ||
        proof.privateStorageKey !== record.original.privateStorageKey ||
        proof.serverSha256 !== previous.originalSha256 ||
        proof.byteLength !== previous.byteLength ||
        !promotedLargeUploadMatches(proof, {
          ownerId: previous.ownerId,
          operationId: previous.operationId,
          attemptId: previous.attemptId,
          uploadId: previous.uploadId,
          byteLength: previous.byteLength,
          originalSha256: previous.originalSha256,
        })
      )
        throw new IntakeError("INVALID_INPUT", 422);
      const published = recordLargeUploadPublication(previous, s.intakeId);
      publication = [
        {
          sql: "UPDATE material_large_upload_operations SET revision=?,state=?,payload=? WHERE owner_id=? AND operation_id=? AND request_hash=? AND revision=? AND state='complete' AND payload=?",
          bindings: [
            published.revision,
            published.state,
            JSON.stringify(published),
            previous.ownerId,
            previous.operationId,
            previous.requestHash,
            previous.revision,
            JSON.stringify(previous),
          ],
        },
        checkpoint("changes()=1", []),
      ];
    }
    const expected = await this.visualUploadArtifacts(record);
    if (
      expected.length !== visualArtifacts.length ||
      expected.some(
        (artifact, index) =>
          artifact.artifactId !== visualArtifacts[index].artifactId ||
          artifact.privateRef !== visualArtifacts[index].privateRef,
      )
    )
      throw new IntakeError("INVALID_INPUT");
    const prefix = `visual/${record.ownerId}/${s.intakeId}/`;
    await this.batch([
      ...checks.map((check) => checkpoint(`(${check.sql})=1`, check.bindings)),
      ...publication,
      {
        sql: "INSERT INTO material_intakes(intake_id,owner_id,state,revision,attempt,retention_until,payload,confirm_gate) VALUES(?,?,?,?,?,?,?,NULL)",
        bindings: [
          s.intakeId,
          record.ownerId,
          s.state,
          s.revision,
          s.attempt,
          s.retentionUntil,
          json(record),
        ],
      },
      capacityChangeCheckpoint(null, record, this.options.largeUploads),
      this.writeOperation(op),
      checkpoint(
        "EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=? AND json_extract(receipt,'$.intakeId')=?)",
        [op.actorId, op.route, op.operationId, op.requestHash, s.intakeId],
      ),
      {
        sql: "INSERT INTO material_originals(original_id,owner_id,intake_id,revision,payload) VALUES(?,?,?,?,?)",
        bindings: [
          record.original.originalId,
          record.ownerId,
          s.intakeId,
          s.revision,
          json({
            original: record.original,
            intakeId: s.intakeId,
            mediaType: record.status.document?.mediaType ?? "application/pdf",
            revision: s.revision,
          }),
        ],
      },
      {
        sql: "UPDATE material_intake_artifacts SET intake_id=?,state='temporary' WHERE artifact_id=? AND owner_id=? AND private_ref=? AND formal_ref IS NULL AND intake_id IS NULL AND state='pending'",
        bindings: [
          s.intakeId,
          record.original.originalId,
          record.ownerId,
          record.original.privateStorageKey,
        ],
      },
      checkpoint(
        "EXISTS(SELECT 1 FROM material_intake_artifacts WHERE artifact_id=? AND intake_id=? AND owner_id=? AND private_ref=? AND state='temporary' AND formal_ref IS NULL)",
        [
          record.original.originalId,
          s.intakeId,
          record.ownerId,
          record.original.privateStorageKey,
        ],
      ),
      // The namespace count detects omitted/extra intents. Only the exact
      // manifest-bound IDs below may be adopted; a prefix never grants ownership.
      checkpoint(
        "(SELECT count(*) FROM material_intake_artifacts WHERE substr(private_ref,1,?)=?)=?",
        [prefix.length, prefix, expected.length],
      ),
      ...expected.flatMap((artifact): Statement[] => [
        {
          sql: "UPDATE material_intake_artifacts SET intake_id=?,state='temporary' WHERE artifact_id=? AND owner_id=? AND private_ref=? AND retention_until=? AND intake_id IS NULL AND state='pending' AND formal_ref IS NULL",
          bindings: [
            s.intakeId,
            artifact.artifactId,
            record.ownerId,
            artifact.privateRef,
            s.retentionUntil,
          ],
        },
        checkpoint(
          "changes()=1 AND EXISTS(SELECT 1 FROM material_intake_artifacts WHERE artifact_id=? AND intake_id=? AND owner_id=? AND private_ref=? AND retention_until=? AND state='temporary' AND formal_ref IS NULL)",
          [
            artifact.artifactId,
            s.intakeId,
            record.ownerId,
            artifact.privateRef,
            s.retentionUntil,
          ],
        ),
      ]),
    ]);
  }
  private cas(previous: IntakeRecord, next: IntakeRecord): Statement {
    return {
      // own() validates legacy status with Zod, which may reorder its keys.
      // Fence the persisted consent/lease without comparing that status JSON.
      sql: `UPDATE material_intakes SET state=?,revision=?,attempt=?,retention_until=?,payload=? WHERE intake_id=? AND owner_id=? AND revision=? AND attempt=? AND state=? AND COALESCE(json_extract(payload,'$.autoProcess'),'null')=? AND ${retainedDerivedManifestSql}`,
      bindings: [
        next.status.state,
        next.status.revision,
        next.status.attempt,
        next.status.retentionUntil,
        json(next),
        previous.status.intakeId,
        previous.ownerId,
        previous.status.revision,
        previous.status.attempt,
        previous.status.state,
        json(previous.autoProcess ?? null),
        json(next),
        json(next),
        previous.ownerId,
        previous.ownerId,
        json(next),
        json(next),
      ],
    };
  }
  private recordCheckpoint(next: IntakeRecord): Statement {
    return checkpoint(
      "EXISTS(SELECT 1 FROM material_intakes WHERE intake_id=? AND owner_id=? AND revision=? AND attempt=? AND state=? AND COALESCE(json_extract(payload,'$.autoProcess'),'null')=?)",
      [
        next.status.intakeId,
        next.ownerId,
        next.status.revision,
        next.status.attempt,
        next.status.state,
        json(next.autoProcess ?? null),
      ],
    );
  }
  async change(
    previous: IntakeRecord,
    next: IntakeRecord,
    op?: IntakeOperation,
    checks: readonly Statement[] = [],
    settledSlot?: SettledScanSlotTransition,
    extraWrites: readonly Statement[] = [],
  ): Promise<boolean> {
    // extraWrites run in the same D1.batch as CAS. Cross-isolate duplicates
    // are stopped by INSERT WHERE NOT EXISTS plus the following SELECT guard.
    // Zero-row INSERT does not abort the batch; the SELECT CASE must fail the
    // transaction when the dispatch identity differs.
    const writes = [
      ...checks.map((check) => checkpoint(`(${check.sql})=1`, check.bindings)),
      ...extraWrites,
      ...(settledSlot
        ? [
            {
              sql: "UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=?",
              bindings: [
                settledSlot.after,
                `stage2-budget:${DURABLE_SCAN_BATCH_SLOTS_KEY}`,
                settledSlot.before,
              ],
            },
            checkpoint(
              "EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?)",
              [
                `stage2-budget:${DURABLE_SCAN_BATCH_SLOTS_KEY}`,
                settledSlot.after,
              ],
            ),
          ]
        : []),
      this.cas(previous, next),
      this.recordCheckpoint(next),
    ];
    // Fence both queue admission and execution claims, including regeneration
    // of an already committed material. Completion never replays model work.
    // Capacity runs after CAS so the live row is the after-image.
    const checksCapacity =
      activeStates.includes(next.status.state) ||
      next.status.modelJob?.intent === "recall_questions";
    if (checksCapacity)
      writes.push(
        capacityChangeCheckpoint(previous, next, this.options.largeUploads),
      );
    if (next.status.receipt && !next.status.receipt.materialVersionId) {
      const r = next.status.receipt;
      writes.push({
        sql: "INSERT INTO material_upload_receipts(receipt_id,owner_id,intake_id,original_id,version_id,committed_at,revoked_at,payload) VALUES(?,?,?,?,NULL,NULL,NULL,?) ON CONFLICT(receipt_id) DO NOTHING",
        bindings: [
          r.receiptId,
          r.accountId,
          r.intakeId,
          r.originalId,
          json({ ...r, revokedAt: null }),
        ],
      });
    }
    if (op) {
      writes.push(this.writeOperation(op));
      writes.push(
        checkpoint(
          "EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=?)",
          [op.actorId, op.route, op.operationId, op.requestHash],
        ),
      );
      if (op.state === "complete")
        writes.push({
          sql: "UPDATE material_intake_operations SET state='complete',receipt=? WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=?",
          bindings: [
            json(op.receipt),
            op.actorId,
            op.route,
            op.operationId,
            op.requestHash,
          ],
        });
    }
    if (previous.workDeadline && !next.workDeadline)
      writes.push({
        sql: "UPDATE material_intake_operations SET state='complete',receipt=? WHERE actor_id=? AND route IN ('/intake/draft','/materials/regenerate-questions') AND intake_id=? AND state='pending'",
        bindings: [json(next.status), next.ownerId, next.status.intakeId],
      });
    try {
      await this.batch(writes);
      return true;
    } catch (error) {
      if (op) {
        const existing = await this.operation(
          op.actorId,
          op.route,
          op.operationId,
        );
        if (existing && existing.requestHash !== op.requestHash)
          throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      }
      const current = await this.load(previous.status.intakeId);
      if (current?.status.revision !== previous.status.revision) return false;
      if (checksCapacity) {
        const usage = await this.usage(
          next.ownerId,
          next.uploadedAt.slice(0, 10),
          next.touchedAt,
        );
        if (usage.executing >= MAX_EXECUTING_INTAKES)
          throw new IntakeError("UNAVAILABLE", 503, true);
        if (usage.active >= MAX_PENDING_INTAKES)
          throw new IntakeError("INVALID_INPUT", 413);
      }
      throw persistWriteError(error);
    }
  }
  async confirm(input: {
    previous: IntakeRecord;
    next: IntakeRecord;
    version: StoredVersion;
    receipt: StoredReceipt;
    confirmation: ConfirmationReceipt;
    operation: IntakeOperation;
    taskPlan: TaskWritePlan;
    taskChecks: readonly Statement[];
    course: ConfirmationCourse;
    identityChecks?: readonly Statement[];
    taskGate?: (
      plan: TaskWritePlan,
      prerequisite: TaskGatePredicate,
    ) => Statement;
    taskGateBeforeState?: boolean;
  }): Promise<ConfirmationReceipt> {
    const {
      previous,
      next,
      version: v,
      receipt: r,
      confirmation: c,
      operation: op,
      taskPlan: plan,
    } = input;
    if (
      v.initial !== null ||
      v.manifest.pages.some(
        (page) => page.state !== "blocked" || page.cleanRef !== null,
      ) ||
      plan.ownerId !== previous.ownerId ||
      plan.operationId !== op.operationId ||
      plan.requestHash !== op.requestHash ||
      input.course.course.courseId !== v.version.courseId ||
      !ownedCourseScope(
        input.course.scopePayload,
        previous.ownerId,
        v.version.courseId,
      ) ||
      (plan.taskIds.length > 0 && input.taskChecks.length === 0)
    )
      throw new IntakeError("UNAVAILABLE", 503);
    const s = next.status;
    const gate = op.actorId + ":" + op.operationId;
    const lifecycle = this.options.materialLifecycle
      ? await this.db
          .prepare(
            "SELECT revision,state FROM material_lifecycle WHERE owner_id=? AND version_id=?",
          )
          .bind(previous.ownerId, v.version.materialVersionId)
          .first<{ revision: string; state: string }>()
      : null;
    if (lifecycle?.state === "withdrawn")
      throw new IntakeError("REVISION_CONFLICT", 409);
    if (
      lifecycle &&
      (lifecycle.state !== "active" ||
        !uuid.safeParse(lifecycle.revision).success)
    )
      throw new IntakeError("UNAVAILABLE", 503);
    const operations = [
      checkpoint(
        "EXISTS(SELECT 1 FROM material_personal_schema WHERE version=1)",
        [],
      ),
      ...(input.identityChecks ?? []).map((check) =>
        checkpoint(`(${check.sql})=1`, check.bindings),
      ),
      checkpoint(
        `EXISTS(SELECT 1 FROM course_catalog WHERE course_id=? AND payload=?) AND
        ((? IS NULL AND NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?)) OR
         (? IS NOT NULL AND EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?
           AND json_extract(payload,'$.courseId')=? AND json_extract(payload,'$.ownerId')=?)))`,
        [
          v.version.courseId,
          input.course.payload,
          input.course.scopePayload,
          "private-course:" + v.version.courseId,
          input.course.scopePayload,
          "private-course:" + v.version.courseId,
          input.course.scopePayload,
          v.version.courseId,
          previous.ownerId,
        ],
      ),
      (() => {
        const check = coursePreferenceCheck(
          previous.ownerId,
          v.version.courseId,
          input.course.preferenceRevision,
          input.course.preferencePayload,
          input.course.preferenceTablePresent,
        );
        return checkpoint(`(${check.sql})=1`, check.bindings);
      })(),
      ...(this.options.materialLifecycle
        ? [
            checkpoint(
              "COALESCE((SELECT revision FROM material_lifecycle WHERE owner_id=? AND version_id=?),'-')=? AND NOT EXISTS(SELECT 1 FROM material_lifecycle WHERE owner_id=? AND version_id=? AND state!='active')",
              [
                previous.ownerId,
                v.version.materialVersionId,
                lifecycle?.revision ?? "-",
                previous.ownerId,
                v.version.materialVersionId,
              ],
            ),
          ]
        : []),
      this.writeOperation({
        ...op,
        state: "pending",
        receipt: null,
        intakeId: s.intakeId,
      }),
      checkpoint(
        "EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=? AND state='pending')",
        [op.actorId, op.route, op.operationId, op.requestHash],
      ),
      checkpoint(
        "EXISTS(SELECT 1 FROM material_intakes WHERE intake_id=? AND owner_id=? AND retention_until>?)",
        [s.intakeId, next.ownerId, r.committedAt],
      ),
      ...(input.taskGate && input.taskGateBeforeState
        ? [
            input.taskGate(plan, {
              sql: "EXISTS(SELECT 1 FROM material_intakes WHERE intake_id=? AND owner_id=? AND revision=? AND payload=?)",
              bindings: [
                previous.status.intakeId,
                previous.ownerId,
                previous.status.revision,
                json(previous),
              ],
            }),
          ]
        : []),
      this.cas(previous, next),
      this.recordCheckpoint(next),
      {
        sql: "UPDATE material_intakes SET confirm_gate=? WHERE intake_id=? AND owner_id=? AND revision=?",
        bindings: [gate, s.intakeId, next.ownerId, s.revision],
      },
      checkpoint(
        "EXISTS(SELECT 1 FROM material_intakes WHERE intake_id=? AND owner_id=? AND revision=? AND confirm_gate=?)",
        [s.intakeId, next.ownerId, s.revision, gate],
      ),
      ...(input.taskGate && !input.taskGateBeforeState
        ? [
            input.taskGate(plan, {
              sql: "EXISTS(SELECT 1 FROM material_intakes WHERE intake_id=? AND owner_id=? AND revision=? AND state='committed' AND confirm_gate=? AND retention_until>?)",
              bindings: [
                s.intakeId,
                next.ownerId,
                s.revision,
                gate,
                r.committedAt,
              ],
            }),
          ]
        : []),
      {
        sql: "INSERT INTO material_versions(version_id,material_id,course_id,server_hash,revision,payload) VALUES(?,?,?,?,?,?) ON CONFLICT(version_id) DO NOTHING",
        bindings: [
          v.version.materialVersionId,
          v.version.materialId,
          v.version.courseId,
          v.version.serverSha256,
          v.version.revision,
          json(v),
        ],
      },
      checkpoint(
        "EXISTS(SELECT 1 FROM material_versions WHERE version_id=? AND course_id=? AND server_hash=?)",
        [
          v.version.materialVersionId,
          v.version.courseId,
          v.version.serverSha256,
        ],
      ),
      ...plan.statements,
      ...input.taskChecks,
      {
        sql: "UPDATE material_upload_receipts SET version_id=?,committed_at=?,payload=? WHERE receipt_id=? AND owner_id=? AND intake_id=? AND committed_at IS NULL AND revoked_at IS NULL",
        bindings: [
          r.materialVersionId,
          r.committedAt,
          json(r),
          r.receiptId,
          r.accountId,
          r.intakeId,
        ],
      },
      checkpoint(
        "EXISTS(SELECT 1 FROM material_upload_receipts WHERE receipt_id=? AND owner_id=? AND intake_id=? AND version_id=? AND committed_at=? AND revoked_at IS NULL)",
        [
          r.receiptId,
          r.accountId,
          r.intakeId,
          r.materialVersionId,
          r.committedAt,
        ],
      ),
      {
        sql: "UPDATE material_intake_artifacts SET formal_ref=?,state='formal' WHERE artifact_id=? AND intake_id=? AND owner_id=? AND formal_ref IS NULL",
        bindings: [
          v.version.materialVersionId,
          r.originalId,
          s.intakeId,
          next.ownerId,
        ],
      },
      checkpoint(
        "EXISTS(SELECT 1 FROM material_intake_artifacts WHERE artifact_id=? AND intake_id=? AND owner_id=? AND formal_ref=? AND state='formal')",
        [r.originalId, s.intakeId, next.ownerId, v.version.materialVersionId],
      ),
      // Expire only this archived intake's temporary page copies in the
      // confirmation transaction. The regular reclaimer rechecks references,
      // and bytes remain charged until object deletion actually succeeds.
      ...(next.largePdfPreparation?.state === "ready" &&
      next.status.modelJob?.state === "complete" &&
      next.pages.some((page) => page.text.trim())
        ? [
            {
              sql: `UPDATE material_intake_artifacts SET retention_until=?
              WHERE intake_id=? AND owner_id=? AND state='temporary'
                AND formal_ref IS NULL AND retention_until>?
                AND substr(private_ref,1,length(?))=?`,
              bindings: [
                r.committedAt,
                s.intakeId,
                next.ownerId,
                r.committedAt,
                `visual/${next.ownerId}/${s.intakeId}/continuation/`,
                `visual/${next.ownerId}/${s.intakeId}/continuation/`,
              ],
            },
          ]
        : []),
      ...(input.taskGate
        ? []
        : plan.taskIds.map((taskId) => ({
            sql: "INSERT INTO material_task_links(owner_id,task_id,version_id) VALUES(?,?,?) ON CONFLICT(owner_id,task_id,version_id) DO NOTHING",
            bindings: [next.ownerId, taskId, v.version.materialVersionId],
          }))),
      {
        sql: "UPDATE material_intake_operations SET state='complete',receipt=? WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=? AND state='pending'",
        bindings: [
          json(c),
          op.actorId,
          op.route,
          op.operationId,
          op.requestHash,
        ],
      },
      checkpoint(
        "EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=? AND state='complete' AND json_extract(receipt,'$.intakeId')=? AND json_extract(receipt,'$.materialVersionId')=? AND json_extract(receipt,'$.uploadReceiptId')=?)",
        [
          op.actorId,
          op.route,
          op.operationId,
          op.requestHash,
          s.intakeId,
          v.version.materialVersionId,
          r.receiptId,
        ],
      ),
    ];
    try {
      await this.batch(operations);
    } catch {
      const replay = await this.operation(op.actorId, op.route, op.operationId);
      if (replay && replay.requestHash !== op.requestHash)
        throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      if (replay?.state === "complete")
        return this.confirmationReadback(replay, input);
      const current = await this.load(previous.status.intakeId);
      if (current?.status.revision !== previous.status.revision)
        throw new IntakeError("REVISION_CONFLICT", 409);
      const latestCourse = await this.confirmationCourse(
        previous.ownerId,
        v.version.courseId,
      );
      if (
        latestCourse.preferenceRevision !== input.course.preferenceRevision ||
        latestCourse.preferencePayload !== input.course.preferencePayload
      )
        throw new IntakeError("REVISION_CONFLICT", 409);
      throw new IntakeError("UNAVAILABLE", 503, true);
    }
    const replay = await this.operation(op.actorId, op.route, op.operationId);
    if (!replay) throw new IntakeError("UNAVAILABLE", 503, true);
    return this.confirmationReadback(replay, input);
  }
  private async confirmationReadback(
    op: IntakeOperation,
    input: {
      next: IntakeRecord;
      version: StoredVersion;
      receipt: StoredReceipt;
      taskPlan: TaskWritePlan;
    },
  ): Promise<ConfirmationReceipt> {
    const c = op.receipt as ConfirmationReceipt;
    const current = await this.load(input.next.status.intakeId);
    if (
      op.state !== "complete" ||
      !c ||
      c.saved !== true ||
      c.operationId !== op.operationId ||
      c.requestHash !== op.requestHash ||
      c.intakeId !== input.next.status.intakeId ||
      c.materialVersionId !== input.version.version.materialVersionId ||
      c.uploadReceiptId !== input.receipt.receiptId ||
      c.intakeRevision !== current?.status.revision ||
      current.status.state !== "committed" ||
      json(c.taskIds) !== json(input.taskPlan.taskIds)
    )
      throw new IntakeError("UNAVAILABLE", 503, true);
    return c;
  }
  async courses(
    ownerId?: string,
    courseIds?: readonly string[],
  ): Promise<readonly CourseIdentity[]> {
    if (ownerId !== undefined && !uuid.safeParse(ownerId).success)
      throw new IntakeError("INVALID_INPUT");
    const ids = [
      ...new Set((courseIds ?? []).filter((id) => uuid.safeParse(id).success)),
    ];
    if (courseIds && !ids.length) return [];
    const result = await this.db
      .prepare(
        ids.length
          ? `SELECT c.course_id AS courseId,c.payload,p.payload AS scopePayload,
        (SELECT name FROM sqlite_schema WHERE type='table' AND name='private_course_preferences') AS preferencesTable
        FROM course_catalog c
        LEFT JOIN workbench_snapshot p ON p.id='private-course:'||c.course_id
        WHERE c.course_id IN (${ids.map(() => "?").join(",")})
        ORDER BY c.course_id`
          : `SELECT c.course_id AS courseId,c.payload,p.payload AS scopePayload FROM course_catalog c
        LEFT JOIN workbench_snapshot p ON p.id='private-course:'||c.course_id
        ORDER BY c.course_id`,
      )
      .bind(...ids)
      .all<{
        courseId: string;
        payload: string;
        scopePayload: string | null;
        preferencesTable?: string | null;
      }>();
    const courses = result.results.flatMap((row) => {
      const course = projectCourseCatalog(
        JSON.parse(row.payload),
        row.scopePayload,
        ownerId,
      );
      if (course && course.courseId !== row.courseId)
        throw new IntakeError("UNAVAILABLE", 503);
      return course ? [course] : [];
    });
    if (!ownerId) return courses;
    if (ids.length) {
      if (!result.results.some((row) => row.preferencesTable)) return courses;
      const preferences = await this.db
        .prepare(
          `SELECT p.course_id AS courseId,p.revision,p.payload FROM private_course_preferences p
        WHERE p.owner_id=? AND p.course_id IN (${ids.map(() => "?").join(",")})
        ORDER BY p.course_id`,
        )
        .bind(ownerId, ...ids)
        .all<{ courseId: string; revision: string; payload: string }>();
      const values = new Map(
        preferences.results.map((row) => [
          row.courseId,
          parseCoursePreference(row.payload, row.courseId, row.revision).course,
        ]),
      );
      return courses.map((course) => values.get(course.courseId) ?? course);
    }
    const { preferences } = await readOwnedCoursePreferences(
      this.db,
      ownerId,
      false,
    );
    const values = new Map(
      preferences.map((item) => [item.course.courseId, item.course]),
    );
    return courses.map((course) => values.get(course.courseId) ?? course);
  }

  async confirmationCourse(
    ownerId: string,
    courseId: string,
  ): Promise<ConfirmationCourse> {
    if (!uuid.safeParse(ownerId).success || !uuid.safeParse(courseId).success)
      throw new IntakeError("INVALID_INPUT");
    const preferenceTable = await this.db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name='private_course_preferences'",
      )
      .first<{ name: string }>();
    const row = await this.db
      .prepare(
        preferenceTable
          ? `SELECT c.payload,p.payload AS scopePayload, pref.revision AS preferenceRevision, pref.payload AS preferencePayload FROM course_catalog c
      LEFT JOIN workbench_snapshot p ON p.id='private-course:'||c.course_id
      LEFT JOIN private_course_preferences pref ON pref.owner_id=? AND pref.course_id=c.course_id WHERE c.course_id=?`
          : `SELECT c.payload,p.payload AS scopePayload, NULL AS preferenceRevision, NULL AS preferencePayload FROM course_catalog c
      LEFT JOIN workbench_snapshot p ON p.id='private-course:'||c.course_id WHERE ? IS NOT NULL AND c.course_id=?`,
      )
      .bind(ownerId, courseId)
      .first<{
        payload: string;
        scopePayload: string | null;
        preferenceRevision: string | null;
        preferencePayload: string | null;
      }>();
    if (!row || !ownedCourseScope(row.scopePayload, ownerId, courseId))
      throw new IntakeError("FORBIDDEN", 403);
    const course = projectCourseCatalog(
      JSON.parse(row.payload),
      row.scopePayload,
      ownerId,
    );
    if (!course || course.courseId !== courseId)
      throw new IntakeError("UNAVAILABLE", 503);
    if ((row.preferenceRevision === null) !== (row.preferencePayload === null))
      throw new IntakeError("UNAVAILABLE", 503);
    if (row.preferencePayload !== null && row.scopePayload === null)
      throw new IntakeError("UNAVAILABLE", 503);
    const projected =
      row.preferencePayload === null
        ? course
        : parseCoursePreference(
            row.preferencePayload,
            courseId,
            row.preferenceRevision!,
          ).course;
    return {
      course: projected,
      payload: row.payload,
      scopePayload: row.scopePayload,
      preferenceRevision: row.preferenceRevision,
      preferencePayload: row.preferencePayload,
      preferenceTablePresent: Boolean(preferenceTable),
    };
  }
  async version(id: string): Promise<StoredVersion | null> {
    const row = await this.db
      .prepare("SELECT payload FROM material_versions WHERE version_id=?")
      .bind(id)
      .first<{ payload: string }>();
    return row ? JSON.parse(row.payload) : null;
  }
  async requirePersonalSchema(): Promise<void> {
    try {
      const row = await this.db
        .prepare("SELECT version FROM material_personal_schema WHERE version=1")
        .first();
      if (!row) throw new Error("MISSING_PERSONAL_SCHEMA");
    } catch {
      throw new IntakeError("UNAVAILABLE", 503);
    }
  }
  async stageVisualUploadArtifact(
    record: IntakeRecord,
    page: number,
  ): Promise<VisualUploadArtifact> {
    const artifact = (await this.visualUploadArtifacts(record))[page - 1];
    if (!Number.isSafeInteger(page) || !artifact)
      throw new IntakeError("INVALID_INPUT");
    await this.db
      .prepare(
        "INSERT INTO material_intake_artifacts(artifact_id,intake_id,owner_id,private_ref,retention_until,state,formal_ref) VALUES(?,NULL,?,?,?,'pending',NULL)",
      )
      .bind(
        artifact.artifactId,
        record.ownerId,
        artifact.privateRef,
        record.status.retentionUntil,
      )
      .run();
    return artifact;
  }
  async stageContinuationArtifact(
    record: IntakeRecord,
    page: number,
    digest: string,
    derivedLargePdf = false,
  ): Promise<VisualUploadArtifact> {
    const artifact = await continuationArtifact(
      record,
      page,
      digest,
      derivedLargePdf,
    );
    await this.db
      .prepare(
        "INSERT INTO material_intake_artifacts(artifact_id,intake_id,owner_id,private_ref,retention_until,state,formal_ref) VALUES(?,NULL,?,?,?,'pending',NULL) ON CONFLICT(artifact_id) DO NOTHING",
      )
      .bind(
        artifact.artifactId,
        record.ownerId,
        artifact.privateRef,
        record.status.retentionUntil,
      )
      .run();
    const existing = await this.db
      .prepare(
        "SELECT owner_id ownerId,private_ref privateRef,retention_until retentionUntil,state,intake_id intakeId,formal_ref formalRef FROM material_intake_artifacts WHERE artifact_id=?",
      )
      .bind(artifact.artifactId)
      .first<{
        ownerId: string;
        privateRef: string;
        retentionUntil: string;
        state: string;
        intakeId: string | null;
        formalRef: string | null;
      }>();
    if (
      !existing ||
      existing.ownerId !== record.ownerId ||
      existing.privateRef !== artifact.privateRef ||
      existing.retentionUntil !== record.status.retentionUntil ||
      existing.state !== "pending" ||
      existing.intakeId !== null ||
      existing.formalRef !== null
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    return artifact;
  }
  async assertPendingContinuation(
    record: IntakeRecord,
    artifact: VisualUploadArtifact,
  ): Promise<void> {
    const existing = await this.db
      .prepare(
        "SELECT owner_id ownerId,private_ref privateRef,retention_until retentionUntil,state,intake_id intakeId,formal_ref formalRef FROM material_intake_artifacts WHERE artifact_id=?",
      )
      .bind(artifact.artifactId)
      .first<{
        ownerId: string;
        privateRef: string;
        retentionUntil: string;
        state: string;
        intakeId: string | null;
        formalRef: string | null;
      }>();
    if (!existing) {
      await this.db
        .prepare(
          "INSERT INTO material_intake_artifacts(artifact_id,intake_id,owner_id,private_ref,retention_until,state,formal_ref) VALUES(?,NULL,?,?,?,'pending',NULL)",
        )
        .bind(
          artifact.artifactId,
          record.ownerId,
          artifact.privateRef,
          record.status.retentionUntil,
        )
        .run();
      return;
    }
    if (
      existing.ownerId !== record.ownerId ||
      existing.privateRef !== artifact.privateRef ||
      existing.retentionUntil !== record.status.retentionUntil ||
      existing.state !== "pending" ||
      existing.intakeId !== null ||
      existing.formalRef !== null
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
  }
  // Persist the exact byteLength and the pending artifact before put. The
  // budget checkpoint sees that reservation. A failed put or a lost commit
  // leaves it occupied until the existing reclaim path marks the row reclaimed.
  // The same ref is idempotent. A different ref is a new charge and cannot
  // pass this batch once the cap is full. Artifact rows have no byte column;
  // this uses the payload and does not migrate.
  // A successful commit supplies the exact next input to the same writer.
  // Consume this hint only once. A retry or a detached record always probes
  // for a lost reservation receipt. Live authority, budget and CAS stay in SQL.
  private readonly committedVisualPages = new WeakSet<IntakeRecord>();
  async reserveLargePdfDerivedPage(
    previous: IntakeRecord,
    page: number,
    digest: string,
    byteLength: number,
    sourceHash: string,
    originalVersion: string,
    checks: readonly Statement[],
    reclaimOwnerDerived?: (
      ownerId: string,
      neededBytes: number,
    ) => Promise<void>,
  ): Promise<{ record: IntakeRecord; artifact: VisualUploadArtifact }> {
    if (
      previous.status.state !== "parsing" ||
      !Number.isSafeInteger(byteLength) ||
      byteLength < 1 ||
      byteLength > 250_000 ||
      !originalVersion ||
      originalVersion.length > 200 ||
      !sha256.safeParse(sourceHash).success
    )
      throw new IntakeError("INVALID_INPUT");
    const prep = previous.largePdfPreparation;
    if (
      prep &&
      (prep.version !== 1 ||
        prep.state !== "collecting" ||
        prep.originalVersion !== originalVersion ||
        prep.originalSha256 !== previous.original.serverSha256 ||
        prep.sourceHash !== sourceHash)
    )
      throw new IntakeError("INVALID_INPUT");
    const artifact = await continuationArtifact(previous, page, digest, true);
    const ready = async (record: IntakeRecord) => {
      if (!sameReservation(record, artifact, byteLength)) return false;
      await this.assertPendingContinuation(record, artifact);
      return true;
    };
    if (await ready(previous)) return { record: previous, artifact };
    if (!this.committedVisualPages.delete(previous)) {
      const stored = await this.load(previous.status.intakeId);
      if (stored && (await ready(stored))) return { record: stored, artifact };
    }
    // Share the preflight with reclamation. The transaction below still
    // enforces the live aggregate limit even when another writer races us.
    let available = await this.largePdfDerivedCapacity(
      previous.ownerId,
      byteLength,
    );
    if (!available && reclaimOwnerDerived) {
      await reclaimOwnerDerived(previous.ownerId, byteLength);
      available = await this.largePdfDerivedCapacity(
        previous.ownerId,
        byteLength,
      );
    }
    if (!available)
      throw new IntakeError(
        "INVALID_INPUT",
        413,
        false,
        "derived_image_budget",
      );
    const next = structuredClone(previous);
    next.status.revision = crypto.randomUUID();
    next.touchedAt = new Date().toISOString();
    const kept = (prep?.reservations ?? []).filter(
      (item) => item.privateRef !== artifact.privateRef,
    );
    next.largePdfPreparation = {
      ...(prep?.compactOcr ? { compactOcr: true as const } : {}),
      version: 1,
      originalSha256: previous.original.serverSha256,
      originalVersion,
      sourceHash,
      state: "collecting",
      images: prep?.images ?? [],
      reservations: [
        ...kept,
        {
          privateRef: artifact.privateRef,
          byteLength,
          artifactId: artifact.artifactId,
        },
      ],
    };
    try {
      await this.batch([
        ...checks.map((check) =>
          checkpoint(`(${check.sql})=1`, check.bindings),
        ),
        this.cas(previous, next),
        this.recordCheckpoint(next),
        checkpoint(`(${derivedImageBudgetSumSql})<=104857600`, [
          previous.ownerId,
        ]),
        {
          sql: "INSERT INTO material_intake_artifacts(artifact_id,intake_id,owner_id,private_ref,retention_until,state,formal_ref) VALUES(?,NULL,?,?,?,'pending',NULL) ON CONFLICT(artifact_id) DO NOTHING",
          bindings: [
            artifact.artifactId,
            previous.ownerId,
            artifact.privateRef,
            previous.status.retentionUntil,
          ],
        },
        checkpoint(
          "EXISTS(SELECT 1 FROM material_intake_artifacts WHERE artifact_id=? AND owner_id=? AND private_ref=? AND retention_until=? AND state='pending' AND intake_id IS NULL AND formal_ref IS NULL)",
          [
            artifact.artifactId,
            previous.ownerId,
            artifact.privateRef,
            previous.status.retentionUntil,
          ],
        ),
      ]);
    } catch {
      if (!(await this.largePdfDerivedCapacity(previous.ownerId, byteLength)))
        throw new IntakeError(
          "INVALID_INPUT",
          413,
          false,
          "derived_image_budget",
        );
      throw new IntakeError("REVISION_CONFLICT", 409);
    }
    return { record: next, artifact };
  }
  // Derived renderings have a separate bounded budget; they are not bytes
  // uploaded by the account. The object and its reservation become visible
  // together, before put. Count a manifest or reservation byte unless this
  // owner already has a row for that text ref and every such row is reclaimed.
  // No row still counts. pending, temporary, cleanup_pending and formal count
  // for every intake state. Duplicate refs count once. An image with no
  // privateRef stays counted. The commit checkpoint binds this same expression.
  // cas() is the only general payload rewrite. It refuses to drop or shrink a
  // still-charged ref. compareAutomatic cannot change this object, and the
  // touchedAt update only json_sets that field. Releasing a text ref is allowed
  // only after every same-owner artifact row for it is reclaimed.
  async largePdfDerivedCapacity(
    ownerId: string,
    added: number,
  ): Promise<boolean> {
    if (
      !uuid.safeParse(ownerId).success ||
      !Number.isSafeInteger(added) ||
      added < 1 ||
      added > 250_000
    )
      throw new IntakeError("INVALID_INPUT");
    const row = await this.db
      .prepare(`SELECT (${derivedImageBudgetSumSql}) AS bytes`)
      .bind(ownerId)
      .first<{ bytes: number }>();
    return (
      !!row &&
      Number.isSafeInteger(row.bytes) &&
      row.bytes + added <= 100 * 1024 * 1024
    );
  }
  async commitLargePdfVisualPage(
    previous: IntakeRecord,
    next: IntakeRecord,
    artifact: VisualUploadArtifact,
    checks: readonly Statement[],
  ): Promise<boolean> {
    const before = previous.largePdfPreparation,
      after = next.largePdfPreparation;
    const image = after?.images.at(-1);
    if (
      !after ||
      !image ||
      after.version !== 1 ||
      after.state !== "collecting" ||
      previous.status.state !== "parsing" ||
      next.status.state !== "parsing" ||
      next.ownerId !== previous.ownerId ||
      next.status.intakeId !== previous.status.intakeId ||
      after.originalSha256 !== previous.original.serverSha256 ||
      !after.originalVersion ||
      after.originalVersion.length > 200 ||
      !sha256.safeParse(after.sourceHash).success ||
      (before &&
        (before.version !== 1 ||
          before.state !== "collecting" ||
          before.originalVersion !== after.originalVersion ||
          before.originalSha256 !== after.originalSha256 ||
          before.sourceHash !== after.sourceHash)) ||
      after.images.length !== (before?.images.length ?? 0) + 1 ||
      after.images.length > 2000 ||
      JSON.stringify(after.images.slice(0, -1)) !==
        JSON.stringify(before?.images ?? []) ||
      image.page !== after.images.length ||
      image.mediaType !== "image/jpeg" ||
      !sha256.safeParse(image.sha256).success ||
      !Number.isSafeInteger(image.byteLength) ||
      image.byteLength < 1 ||
      image.byteLength > 250_000 ||
      after.images.reduce((sum, item) => sum + item.byteLength, 0) >
        32 * 1024 * 1024 ||
      image.privateRef !== artifact.privateRef ||
      image.artifactId !== artifact.artifactId ||
      image.privateRef !==
        `visual/${previous.ownerId}/${previous.status.intakeId}/continuation/${image.page}-${image.sha256}`
    )
      throw new IntakeError("INVALID_INPUT");
    const beforeReservations = before?.reservations ?? [];
    const spent = beforeReservations.filter(
      (item) => item.privateRef === image.privateRef,
    );
    if (
      spent.length > 1 ||
      (spent.length === 1 &&
        (spent[0].byteLength !== image.byteLength ||
          spent[0].artifactId !== image.artifactId)) ||
      JSON.stringify(
        beforeReservations.filter(
          (item) => item.privateRef !== image.privateRef,
        ),
      ) !== JSON.stringify(after.reservations ?? [])
    )
      throw new IntakeError("INVALID_INPUT");
    const statements: Statement[] = [
      ...checks.map((check) => checkpoint(`(${check.sql})=1`, check.bindings)),
      this.cas(previous, next),
      this.recordCheckpoint(next),
      checkpoint(`(${derivedImageBudgetSumSql})<=104857600`, [
        previous.ownerId,
      ]),
      {
        sql: "UPDATE material_intake_artifacts SET intake_id=?,state='temporary' WHERE artifact_id=? AND owner_id=? AND private_ref=? AND retention_until=? AND state='pending' AND intake_id IS NULL AND formal_ref IS NULL",
        bindings: [
          previous.status.intakeId,
          artifact.artifactId,
          previous.ownerId,
          artifact.privateRef,
          previous.status.retentionUntil,
        ],
      },
      checkpoint("changes()=1", []),
    ];
    try {
      await this.batch(statements);
      this.committedVisualPages.add(next);
      return true;
    } catch {
      return false;
    }
  }
  async completeLargePdfVisualPreparation(
    previous: IntakeRecord,
    next: IntakeRecord,
    checks: readonly Statement[],
  ): Promise<boolean> {
    const before = previous.largePdfPreparation,
      after = next.largePdfPreparation;
    if (
      !before ||
      !after ||
      before.state !== "collecting" ||
      after.state !== "ready" ||
      previous.status.state !== "parsing" ||
      next.status.state !== "parsing" ||
      !previous.pages.length ||
      before.images.length !== previous.pages.length ||
      before.sourceHash !== (await requestHash(previous.pages)) ||
      before.originalSha256 !== previous.original.serverSha256 ||
      JSON.stringify(after) !== JSON.stringify({ ...before, state: "ready" })
    )
      throw new IntakeError("INVALID_INPUT");
    try {
      await this.batch([
        ...checks.map((check) =>
          checkpoint(`(${check.sql})=1`, check.bindings),
        ),
        this.cas(previous, next),
        this.recordCheckpoint(next),
      ]);
      return true;
    } catch {
      return false;
    }
  }
  async commitVisualContinuation(
    previous: IntakeRecord,
    next: IntakeRecord,
    op: IntakeOperation,
    artifacts: readonly VisualUploadArtifact[],
    checks: readonly Statement[],
    day: string,
  ): Promise<boolean> {
    const writes: Statement[] = [
      ...checks.map((check) => checkpoint(`(${check.sql})=1`, check.bindings)),
      this.cas(previous, next),
      this.recordCheckpoint(next),
      ...artifacts.flatMap((artifact): Statement[] => [
        {
          sql: "UPDATE material_intake_artifacts SET intake_id=?,state='temporary' WHERE artifact_id=? AND owner_id=? AND private_ref=? AND retention_until=? AND state='pending' AND intake_id IS NULL AND formal_ref IS NULL",
          bindings: [
            previous.status.intakeId,
            artifact.artifactId,
            previous.ownerId,
            artifact.privateRef,
            previous.status.retentionUntil,
          ],
        },
        checkpoint("changes()=1", []),
      ]),
      this.writeOperation(op),
      checkpoint(
        "EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=? AND state='complete' AND intake_id=?)",
        [
          op.actorId,
          op.route,
          op.operationId,
          op.requestHash,
          previous.status.intakeId,
        ],
      ),
    ];
    try {
      await this.batch(writes);
      return true;
    } catch {
      return false;
    }
  }
  async original(id: string): Promise<StoredOriginal | null> {
    const row = await this.db
      .prepare("SELECT payload FROM material_originals WHERE original_id=?")
      .bind(id)
      .first<{ payload: string }>();
    return row ? JSON.parse(row.payload) : null;
  }
  async originalAvailable(
    ownerId: string,
    originalId: string,
  ): Promise<boolean> {
    if (!this.options.materialLifecycle) return true;
    const row = await this.db
      .prepare(
        `SELECT CASE WHEN
      NOT EXISTS(SELECT 1 FROM material_upload_receipts WHERE owner_id=? AND original_id=? AND committed_at IS NOT NULL)
      OR EXISTS(SELECT 1 FROM material_upload_receipts r WHERE r.owner_id=? AND r.original_id=? AND r.committed_at IS NOT NULL AND r.revoked_at IS NULL
        AND json_extract(r.payload,'$.revokedAt') IS NULL AND json_extract(r.payload,'$.accountId')=r.owner_id
        AND json_extract(r.payload,'$.originalId')=r.original_id AND json_extract(r.payload,'$.materialVersionId')=r.version_id
        AND NOT EXISTS(SELECT 1 FROM material_lifecycle l WHERE l.owner_id=r.owner_id AND l.version_id=r.version_id AND l.state!='active'))
      THEN 1 ELSE 0 END allowed`,
      )
      .bind(ownerId, originalId, ownerId, originalId)
      .first<{ allowed: number }>();
    return row?.allowed === 1;
  }
  async receipt(
    ownerId: string,
    versionId: string,
  ): Promise<StoredReceipt | null> {
    const row = await this.db
      .prepare(
        `SELECT r.payload FROM material_upload_receipts r WHERE r.owner_id=? AND r.version_id=? AND r.committed_at IS NOT NULL AND r.revoked_at IS NULL
        ${this.options.materialLifecycle ? "AND NOT EXISTS(SELECT 1 FROM material_lifecycle l WHERE l.owner_id=r.owner_id AND l.version_id=r.version_id AND l.state!='active')" : ""}
        ORDER BY r.committed_at,r.receipt_id LIMIT 1`,
      )
      .bind(ownerId, versionId)
      .first<{ payload: string }>();
    return row ? JSON.parse(row.payload) : null;
  }

  async due(
    now: string,
    scope?: { ownerId?: string; intakeId?: string },
  ): Promise<readonly IntakeRecord[]> {
    const result = await this.db
      .prepare(
        "SELECT payload FROM material_intakes WHERE state!='committed' AND state!='reclaimed' AND retention_until<=? AND (?=1 OR owner_id=?) AND (?=1 OR intake_id=?) LIMIT 100",
      )
      .bind(
        now,
        scope?.ownerId ? 0 : 1,
        scope?.ownerId ?? "",
        scope?.intakeId ? 0 : 1,
        scope?.intakeId ?? "",
      )
      .all<{ payload: string }>();
    return result.results.map((row) => JSON.parse(row.payload));
  }
  async hasFormalReference(originalId: string): Promise<boolean> {
    const row = await this.db
      .prepare(
        "SELECT 1 present FROM material_upload_receipts WHERE original_id=? AND committed_at IS NOT NULL LIMIT 1",
      )
      .bind(originalId)
      .first();
    return !!row;
  }
  async canPublishLarge(ownerId: string, operationId: string, now: string) {
    const check = largeUploadAdmission(ownerId, operationId, now);
    const result = await this.statement(check).first<{ available: number }>();
    if (result?.available !== 0 && result?.available !== 1)
      throw new IntakeError("UNAVAILABLE", 503, true);
    return result.available === 1;
  }

  // Active includes recent transfer reservations and runnable work.
  // Retained review and uncertain model deliveries remain parked.
  async usage(
    ownerId: string,
    day: string,
    now = new Date().toISOString(),
  ): Promise<{ active: number; executing: number; bytes: number }> {
    const queue = queueProjection(ownerId, now, this.options.largeUploads);
    const row = await this.db
      .prepare(
        `WITH intake_capacity AS (${queue.sql}) SELECT count(CASE WHEN pending THEN 1 END) active,count(CASE WHEN executing THEN 1 END) executing,COALESCE(sum(CASE WHEN json_extract(payload,'$.uploadedAt')>=? THEN COALESCE(json_extract(payload,'$.uploadByteLength'),json_extract(payload,'$.byteLength')) ELSE 0 END + COALESCE((SELECT sum(json_extract(img.value,'$.byteLength')) FROM json_each(payload,'$.visualPreparation.images') img WHERE json_extract(img.value,'$.stagedAt')>=?),0)),0)+(SELECT COALESCE(sum(byte_length),0) FROM material_ocr_artifacts WHERE owner_id=? AND created_at>=?)${this.options.largeUploads ? `+${largeUploadReservationSql}` : ""} bytes FROM intake_capacity`,
      )
      .bind(
        ...queue.bindings,
        day + "T00:00:00.000Z",
        day + "T00:00:00.000Z",
        ownerId,
        day + "T00:00:00.000Z",
        ...(this.options.largeUploads ? [ownerId, day + "T00:00:00.000Z"] : []),
      )
      .first<{ active: number; executing: number; bytes: number }>();
    return row || { active: 0, executing: 0, bytes: 0 };
  }
  async pendingJobs(): Promise<readonly IntakeRecord[]> {
    const result = await this.db
      .prepare(
        "SELECT payload FROM material_intakes WHERE state IN ('staged','validating') ORDER BY intake_id LIMIT 100",
      )
      .all<{ payload: string }>();
    return result.results.map((row) => JSON.parse(row.payload));
  }
  async expiredWork(now: string): Promise<readonly IntakeRecord[]> {
    const result = await this.db
      .prepare(
        "SELECT payload FROM material_intakes WHERE (state IN ('validating','parsing','awaiting_confirmation') OR (state='committed' AND json_extract(payload,'$.status.modelJob.intent')='recall_questions')) AND json_extract(payload,'$.workDeadline')<=? LIMIT 100",
      )
      .bind(now)
      .all<{ payload: string }>();
    return result.results.map((row) => JSON.parse(row.payload));
  }
  async stageArtifact(record: IntakeRecord): Promise<void> {
    await this.db
      .prepare(
        "INSERT INTO material_intake_artifacts(artifact_id,intake_id,owner_id,private_ref,retention_until,state,formal_ref) VALUES(?,NULL,?,?,?,'pending',NULL)",
      )
      .bind(
        record.original.originalId,
        record.ownerId,
        record.original.privateStorageKey,
        record.status.retentionUntil,
      )
      .run();
  }
  async stageLargeArtifact(
    record: IntakeRecord,
    checks: readonly Statement[] = [],
  ): Promise<void> {
    await this.batch([
      ...checks.map((check) => checkpoint(`(${check.sql})=1`, check.bindings)),
      {
        sql: "INSERT INTO material_intake_artifacts(artifact_id,intake_id,owner_id,private_ref,retention_until,state,formal_ref) VALUES(?,NULL,?,?,?,'pending',NULL) ON CONFLICT(artifact_id) DO NOTHING",
        bindings: [
          record.original.originalId,
          record.ownerId,
          record.original.privateStorageKey,
          record.status.retentionUntil,
        ],
      },
    ]);
    const row = await this.db
      .prepare(
        "SELECT owner_id,private_ref,retention_until,state,intake_id,formal_ref FROM material_intake_artifacts WHERE artifact_id=?",
      )
      .bind(record.original.originalId)
      .first<{
        owner_id: string;
        private_ref: string;
        retention_until: string;
        state: string;
        intake_id: string | null;
        formal_ref: string | null;
      }>();
    if (
      !row ||
      row.owner_id !== record.ownerId ||
      row.private_ref !== record.original.privateStorageKey ||
      row.retention_until !== record.status.retentionUntil ||
      row.formal_ref !== null ||
      !(
        (row.state === "pending" && row.intake_id === null) ||
        (row.state === "temporary" && row.intake_id === record.status.intakeId)
      )
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
  }
  async markArtifactCleanup(id: string): Promise<void> {
    await this.db
      .prepare(
        "UPDATE material_intake_artifacts SET state='cleanup_pending' WHERE artifact_id=? AND formal_ref IS NULL AND state!='reclaimed'",
      )
      .bind(id)
      .run();
  }
  // Fence a late create transaction before deleting speculative upload bytes.
  // The matching create can only promote a pending, unlinked artifact. If it
  // committed first this claim changes zero rows; if cleanup wins, create's
  // temporary-artifact assertion rolls its entire batch back.
  async claimUncreatedUpload(record: IntakeRecord): Promise<boolean> {
    const result = await this.db
      .prepare(
        "UPDATE material_intake_artifacts SET state='cleanup_pending' WHERE artifact_id=? AND owner_id=? AND private_ref=? AND state='pending' AND intake_id IS NULL AND formal_ref IS NULL AND NOT EXISTS(SELECT 1 FROM material_intakes WHERE intake_id=?) AND NOT EXISTS(SELECT 1 FROM material_originals WHERE original_id=?) AND NOT EXISTS(SELECT 1 FROM material_upload_receipts WHERE original_id=?)",
      )
      .bind(
        record.original.originalId,
        record.ownerId,
        record.original.privateStorageKey,
        record.status.intakeId,
        record.original.originalId,
        record.original.originalId,
      )
      .run();
    if (!result.success) throw new IntakeError("UNAVAILABLE", 503, true);
    return result.meta.changes === 1;
  }
  async markArtifactReclaimed(id: string): Promise<void> {
    await this.db
      .prepare(
        "UPDATE material_intake_artifacts SET state='reclaimed' WHERE artifact_id=? AND formal_ref IS NULL",
      )
      .bind(id)
      .run();
  }
  async orphanArtifacts(
    now: string,
    scope?: { ownerId?: string; intakeId?: string },
    limit = 100,
  ): Promise<readonly { artifactId: string; privateRef: string }[]> {
    if (limit <= 0) return [];
    const r = await this.db
      .prepare(
        `SELECT artifact_id,private_ref FROM material_intake_artifacts a WHERE ${orphanArtifactPredicate("a")} AND ${orphanScopePredicate("a")} LIMIT ?`,
      )
      .bind(now, now, ...orphanScopeBindings(scope), limit)
      .all<{ artifact_id: string; private_ref: string }>();
    return r.results.map((row) => ({
      artifactId: row.artifact_id,
      privateRef: row.private_ref,
    }));
  }
  async temporaryArtifacts(
    intakeId: string,
    options: { limit?: number; derivedVisualsOnly?: boolean } = {},
  ): Promise<readonly { artifactId: string; privateRef: string }[]> {
    const limit = options.limit ?? 100;
    if (limit <= 0) return [];
    const r = await this.db
      .prepare(
        `SELECT artifact_id,private_ref FROM material_intake_artifacts a WHERE a.intake_id=? AND a.formal_ref IS NULL AND a.state!='reclaimed' AND (?=0 OR a.private_ref LIKE 'visual/%') AND ${verifiedCleanRefFence("a")} LIMIT ?`,
      )
      .bind(intakeId, options.derivedVisualsOnly ? 1 : 0, limit)
      .all<{ artifact_id: string; private_ref: string }>();
    return r.results.map((row) => ({
      artifactId: row.artifact_id,
      privateRef: row.private_ref,
    }));
  }
  // A candidate SELECT is not permission to delete. Fence a late original
  // create and recheck clean-page publication/work before touching storage.
  // Only pending/temporary rows can be exclusively claimed; SQLite counts a
  // no-op UPDATE of cleanup_pending as a change, so retry uses a separate path.
  async claimOrphanArtifact(
    artifactId: string,
    privateRef: string,
    now: string,
  ): Promise<boolean> {
    const claimed = await this.db
      .prepare(
        `UPDATE material_intake_artifacts SET state='cleanup_pending' WHERE ${orphanClaimFence()} AND state IN ('pending','temporary')`,
      )
      .bind(artifactId, privateRef, now, now, now)
      .run();
    if (!claimed.success || ![0, 1].includes(claimed.meta.changes))
      throw new IntakeError("UNAVAILABLE", 503, true);
    return claimed.meta.changes === 1;
  }
  async retryCleanupPendingArtifact(
    artifactId: string,
    privateRef: string,
    now: string,
  ): Promise<boolean> {
    const row = await this.db
      .prepare(
        `SELECT 1 present FROM material_intake_artifacts WHERE ${orphanClaimFence()} AND state='cleanup_pending'`,
      )
      .bind(artifactId, privateRef, now, now, now)
      .first();
    return !!row;
  }
}
