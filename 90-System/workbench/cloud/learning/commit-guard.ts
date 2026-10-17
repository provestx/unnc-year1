import { z } from "zod";
import { uuid, sha256 } from "../../lib/stage2-contracts";
import { validateCourseIdentity } from "../../lib/materials/courses";
import {
  LearningError,
  selectionSchema,
  type LearningCommitGuard,
  type SqlCheck,
} from "../../lib/learning/domain";
import type { AccessIdentityPort } from "../access/identity";
import type {
  MaterialReadRepository,
  PrivateStorage,
  StoredOriginal,
  StoredReceipt,
  StoredVersion,
} from "../intake/ports";
import {
  MaterialService,
  questionEvidenceVerifier,
  type TrustedInitialQuestionEvidence,
} from "../materials/service";
import { resolveLearningSource, learningSourceFingerprint } from "./source";
import {
  isPrivateOriginalSelection,
  readPrivateOriginalSnapshot,
  privateOriginalQuestionSet,
  privateOriginalSnapshotChecks,
} from "./private-source";

const revision = z.string().min(1).max(120);
const payload = z.string().min(1);
const snapshotSchema = z
  .object({
    versionId: uuid,
    versionRevision: revision,
    versionPayload: payload,
    courseId: uuid,
    coursePayload: payload,
    receiptId: uuid,
    receiptPayload: payload,
    originalId: uuid,
    originalRevision: revision,
    originalPayload: payload,
    questionRevision: revision,
    questionPayload: payload,
    proofId: uuid,
    proofRevision: uuid,
    proofPayload: payload,
  })
  .strict();

// A single statement observes every source/eligibility/proof row. Validating
// this snapshot and later freezing its exact bytes prevents mixing revisions.
const readSnapshot = `WITH receipt AS (
  SELECT receipt_id,owner_id,version_id,original_id,intake_id,payload
  FROM material_upload_receipts
  WHERE owner_id=? AND version_id=? AND committed_at IS NOT NULL AND revoked_at IS NULL
  ORDER BY committed_at,receipt_id LIMIT 1
)
SELECT v.version_id AS versionId,v.revision AS versionRevision,v.payload AS versionPayload,
  c.course_id AS courseId,c.payload AS coursePayload,
  r.receipt_id AS receiptId,r.payload AS receiptPayload,
  o.original_id AS originalId,o.revision AS originalRevision,o.payload AS originalPayload,
  q.revision AS questionRevision,q.payload AS questionPayload,
  p.proof_id AS proofId,p.revision AS proofRevision,p.payload AS proofPayload
FROM receipt r
JOIN material_versions v ON v.version_id=r.version_id
JOIN course_catalog c ON c.course_id=v.course_id
JOIN material_originals o ON o.original_id=r.original_id AND o.owner_id=r.owner_id AND o.intake_id=r.intake_id
JOIN material_initial_questions q ON q.version_id=v.version_id AND q.revision=? AND json_extract(q.payload,'$.setId')=?
JOIN material_question_proofs p ON p.version_id=v.version_id
  AND p.manifest_revision=json_extract(v.payload,'$.manifest.revision')
  AND p.set_revision=q.revision AND p.state='verified'`;

// No source bytes are needed to validate already persisted, verified question
// evidence. Accidentally reaching a storage method must still fail closed.
const unavailableStorage: PrivateStorage = {
  async put() {
    throw new LearningError("UNAVAILABLE", 503);
  },
  async get() {
    throw new LearningError("UNAVAILABLE", 503);
  },
  async remove() {
    throw new LearningError("UNAVAILABLE", 503);
  },
};

export function createD1LearningCommitGuard(
  db: D1Database,
  identity: AccessIdentityPort,
  options: { materialLifecycle?: boolean } = {},
): LearningCommitGuard {
  return {
    async checks(principal, source, signal) {
      const active = () => {
        if (signal?.aborted) throw new LearningError("UNAVAILABLE", 503);
      };
      active();
      const identityChecks = await identity.transactionChecks(
        principal,
        signal,
      );
      active();
      if (!identityChecks.length) throw new LearningError("UNAVAILABLE", 503);
      if (source === null) return identityChecks;
      if (
        principal.kind !== "account" ||
        principal.dataOwner !== principal.accountId ||
        !uuid.safeParse(principal.accountId).success ||
        !selectionSchema.safeParse(source.selection).success ||
        !sha256.safeParse(source.fingerprint).success
      )
        throw new LearningError("SOURCE_UNAVAILABLE", 403);

      if (isPrivateOriginalSelection(source.selection.setRevision)) {
        const snapshot = await readPrivateOriginalSnapshot(
          db,
          principal.accountId,
          source.selection.materialVersionId,
          { ...options, preferQuestions: true, signal },
        );
        active();
        if (!snapshot) throw new LearningError("SOURCE_UNAVAILABLE", 403);
        const set = await privateOriginalQuestionSet(snapshot);
        active();
        const verified = await resolveLearningSource(
          {
            async eligibility() {
              return {
                materialVersionId: snapshot.version.materialVersionId,
                receiptId: snapshot.receipt.receiptId,
                eligible: true,
                reason: "verified_upload",
                cleanState: "failed",
                availablePages: [],
                initialQuestions: set ? "ready" : "unavailable",
              };
            },
            async initialQuestions() {
              return set;
            },
            async learningSourceRevision() {
              return snapshot.lifecycleRevision;
            },
          },
          principal,
          source.selection,
          signal,
        );
        active();
        if (
          verified.fingerprint !== source.fingerprint ||
          (await learningSourceFingerprint(
            source.selection,
            source.questions,
            source.qualificationRevision ?? null,
          )) !== source.fingerprint
        )
          throw new LearningError("SOURCE_UNAVAILABLE", 403);
        return [
          ...identityChecks,
          ...privateOriginalSnapshotChecks(snapshot, options),
        ];
      }

      const lifecycle = options.materialLifecycle
        ? await db
            .prepare(
              "SELECT revision,state FROM material_lifecycle WHERE owner_id=? AND version_id=?",
            )
            .bind(principal.accountId, source.selection.materialVersionId)
            .first<{ revision: string; state: string }>()
        : null;
      active();
      if (
        lifecycle &&
        (lifecycle.state !== "active" ||
          !uuid.safeParse(lifecycle.revision).success)
      )
        throw new LearningError("SOURCE_UNAVAILABLE", 403);
      const lifecycleChecks: SqlCheck[] = options.materialLifecycle
        ? [
            {
              sql: "SELECT CASE WHEN COALESCE((SELECT revision FROM material_lifecycle WHERE owner_id=? AND version_id=?),'-')=? AND NOT EXISTS(SELECT 1 FROM material_lifecycle WHERE owner_id=? AND version_id=? AND state!='active') THEN 1 ELSE 0 END",
              bindings: [
                principal.accountId,
                source.selection.materialVersionId,
                lifecycle?.revision ?? "-",
                principal.accountId,
                source.selection.materialVersionId,
              ],
            },
          ]
        : [];
      let raw: unknown;
      try {
        active();
        raw = await db
          .prepare(readSnapshot)
          .bind(
            principal.accountId,
            source.selection.materialVersionId,
            source.selection.setRevision,
            source.selection.setId,
          )
          .first();
      } catch {
        throw new LearningError("UNAVAILABLE", 503, true);
      }
      active();
      const parsed = snapshotSchema.safeParse(raw);
      if (!parsed.success) throw new LearningError("SOURCE_UNAVAILABLE", 403);
      const snapshot = parsed.data;
      try {
        const version = JSON.parse(snapshot.versionPayload) as StoredVersion;
        const original = JSON.parse(snapshot.originalPayload) as StoredOriginal;
        const receipt = JSON.parse(snapshot.receiptPayload) as StoredReceipt;
        const question: unknown = JSON.parse(snapshot.questionPayload);
        const proof = JSON.parse(
          snapshot.proofPayload,
        ) as TrustedInitialQuestionEvidence;
        const course = validateCourseIdentity(
          JSON.parse(snapshot.coursePayload),
        );
        if (
          snapshot.versionId !== source.selection.materialVersionId ||
          snapshot.questionRevision !== source.selection.setRevision ||
          version.version.materialVersionId !== snapshot.versionId ||
          version.version.revision !== snapshot.versionRevision ||
          version.version.courseId !== snapshot.courseId ||
          course.courseId !== snapshot.courseId ||
          original.original.originalId !== snapshot.originalId ||
          original.revision !== snapshot.originalRevision ||
          receipt.receiptId !== snapshot.receiptId ||
          receipt.originalId !== snapshot.originalId ||
          receipt.accountId !== principal.accountId
        )
          throw new LearningError("SOURCE_UNAVAILABLE", 403);
        const repository: MaterialReadRepository = {
          async lifecycleRevision() {
            return lifecycle?.revision ?? null;
          },
          async courses() {
            return [structuredClone(course)];
          },
          async version(id) {
            return id === snapshot.versionId ? structuredClone(version) : null;
          },
          async original(id) {
            return id === snapshot.originalId
              ? structuredClone(original)
              : null;
          },
          async receipt(ownerId, versionId) {
            return ownerId === principal.accountId &&
              versionId === snapshot.versionId
              ? structuredClone(receipt)
              : null;
          },
          async initialCandidates(versionId) {
            return versionId === snapshot.versionId
              ? [structuredClone(question)]
              : [];
          },
        };
        const materials = new MaterialService(repository, unavailableStorage, {
          questionEvidence: questionEvidenceVerifier(
            async (versionId, manifestRevision) =>
              versionId === snapshot.versionId &&
              manifestRevision === version.manifest.revision
                ? structuredClone(proof)
                : null,
          ),
        });
        const verified = await resolveLearningSource(
          materials,
          principal,
          source.selection,
          signal,
        );
        active();
        if (
          verified.fingerprint !== source.fingerprint ||
          (await learningSourceFingerprint(
            source.selection,
            source.questions,
            lifecycle?.revision ?? null,
          )) !== source.fingerprint
        )
          throw new LearningError("SOURCE_UNAVAILABLE", 403);
      } catch {
        throw new LearningError("SOURCE_UNAVAILABLE", 403);
      }

      const materialCheck: SqlCheck = {
        sql: `SELECT CASE WHEN EXISTS(
          SELECT 1 FROM material_versions v
          JOIN course_catalog c ON c.course_id=v.course_id
          JOIN material_upload_receipts r ON r.version_id=v.version_id
          JOIN material_originals o ON o.original_id=r.original_id AND o.owner_id=r.owner_id AND o.intake_id=r.intake_id
          JOIN material_initial_questions q ON q.version_id=v.version_id
          JOIN material_question_proofs p ON p.version_id=v.version_id
            AND p.manifest_revision=json_extract(v.payload,'$.manifest.revision') AND p.set_revision=q.revision
          WHERE v.version_id=? AND v.revision=? AND v.payload=?
            AND c.course_id=? AND c.payload=?
            AND r.receipt_id=? AND r.owner_id=? AND r.committed_at IS NOT NULL AND r.revoked_at IS NULL AND r.payload=?
            AND r.original_id=? AND o.revision=? AND o.payload=?
            AND q.revision=? AND q.payload=? AND json_extract(q.payload,'$.setId')=?
            AND p.proof_id=? AND p.revision=? AND p.state='verified' AND p.payload=?
        ) THEN 1 ELSE 0 END AS learning_source_guard`,
        bindings: [
          snapshot.versionId,
          snapshot.versionRevision,
          snapshot.versionPayload,
          snapshot.courseId,
          snapshot.coursePayload,
          snapshot.receiptId,
          principal.accountId,
          snapshot.receiptPayload,
          snapshot.originalId,
          snapshot.originalRevision,
          snapshot.originalPayload,
          snapshot.questionRevision,
          snapshot.questionPayload,
          source.selection.setId,
          snapshot.proofId,
          snapshot.proofRevision,
          snapshot.proofPayload,
        ],
      };
      // D1LearningRepository wraps false/null checks in a SQL exception, so
      // revoked rows roll back session, mastery and receipt in the same batch.
      return [...identityChecks, ...lifecycleChecks, materialCheck];
    },
  };
}
