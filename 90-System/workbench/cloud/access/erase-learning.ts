import { z } from "zod";
import { uuid } from "../../lib/stage2-contracts";
import { AccessError } from "./grants";
import { commitSiteWrites } from "./site-writes";

export type ErasureStorage = {
  MATERIAL_ORIGINALS?: R2Bucket;
  MATERIAL_CLEAN?: R2Bucket;
};

// Capture object identifiers before removing the owning rows. Never accept
// storage paths from a browser or from an uploaded document.
export function eraseLearning(
  db: D1Database,
  id: string,
  actor: string,
  operation: string,
  revision: string,
  now: string,
) {
  const owned = (table: string, column = "owner_id") =>
    db.prepare(`DELETE FROM ${table} WHERE ${column}=?`).bind(id);
  const versions =
    "SELECT value FROM account_erasure e,json_each(e.files,'$.versions') WHERE e.user_id=?";
  const privateCourse =
    "id GLOB 'private-course:*' AND CASE WHEN json_valid(payload) THEN id='private-course:'||json_extract(payload,'$.courseId') AND json_extract(payload,'$.ownerId')=? ELSE 0 END";
  return [
    db
      .prepare(
        `INSERT INTO account_erasure(user_id,actor_id,operation_id,revision,created_at,files)
    SELECT ?,?,?,?,?,json_object('versions',(
      SELECT json_group_array(DISTINCT r.version_id) FROM material_upload_receipts r
      WHERE r.owner_id=? AND r.version_id IS NOT NULL AND NOT EXISTS(
        SELECT 1 FROM material_upload_receipts other WHERE other.version_id=r.version_id AND other.owner_id<>r.owner_id
      )), 'uploads', (SELECT json_group_array(json_object('operation',operation_id,'attempt',json_extract(payload,'$.attemptId'),'upload',json_extract(payload,'$.uploadId')))
      FROM material_large_upload_operations WHERE owner_id=? AND state NOT IN ('published','complete') AND json_extract(payload,'$.uploadId') IS NOT NULL))`,
      )
      .bind(id, actor, operation, revision, now, id, id),
    db
      .prepare(
        "SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM account_file_writes WHERE user_id=? AND expires_at>unixepoch()) THEN 1 ELSE json('file-write-active') END",
      )
      .bind(id),
    owned("account_file_writes", "user_id"),
    db
      .prepare(
        `INSERT INTO account_erasure_billing(user_id,source,attempt_id,state,accounting)
      SELECT ?,'execution',id,json_extract(payload,'$.state'),json_object(
        'attemptId',json_extract(payload,'$.attemptId'),
        'usage',COALESCE(json_extract(payload,'$.result.usage'),json_extract(payload,'$.returnedLearningCapture.usage')),
        'settlementRef',COALESCE(json_extract(payload,'$.receipt.capture.settlementRef'),json_extract(payload,'$.returnedLearningCapture.settlement.settlementRef')),
        'chargedCostMicros',COALESCE(json_extract(payload,'$.receipt.capture.chargedCostMicros'),json_extract(payload,'$.returnedLearningCapture.settlement.chargedCostMicros')))
      FROM workbench_snapshot WHERE instr(id,?)=1`,
      )
      .bind(id, "stage2-budget:execution." + id + "."),
    db
      .prepare("DELETE FROM workbench_snapshot WHERE instr(id,?)=1")
      .bind("stage2-budget:execution." + id + "."),
    db
      .prepare(
        `INSERT INTO account_erasure_billing(user_id,source,attempt_id,state,accounting)
    SELECT ?,source,attempt_id,state,json_object(
      'model',json_extract(record,'$.model'),'provider',json_extract(record,'$.provider'),
      'startedAt',json_extract(record,'$.startedAt'),'finishedAt',json_extract(record,'$.finishedAt'),
      'billing',json_extract(record,'$.billing'),'usage',json_extract(record,'$.usage'),
      'providerRequestId',json_extract(record,'$.providerRequestId'),'outcome',json_extract(record,'$.outcome'),
      'priceRevision',json_extract(record,'$.priceRevision'),'fxRevision',json_extract(record,'$.fxRevision'),
      'fxCnyMicrosPerUsdUpper',json_extract(record,'$.fxCnyMicrosPerUsdUpper'),
      'reservedCostMicros',json_extract(record,'$.reservedCostMicros'))
    FROM (
      SELECT 'learning' source,attempt_id,state,COALESCE(json_extract(payload,'$.result'),json_extract(payload,'$.start')) record FROM private_learning_model_calls WHERE owner_id=?
      UNION ALL SELECT 'intake',attempt_id,state,payload FROM material_model_calls WHERE intake_id IN (SELECT intake_id FROM material_intakes WHERE owner_id=?)
      UNION ALL SELECT 'exam',attempt_id,CASE WHEN result IS NULL THEN 'pending' ELSE 'complete' END,COALESCE(result,started) FROM exam_attempts WHERE owner_id=?
    )`,
      )
      .bind(id, id, id, id),
    ...[
      "exam_steps",
      "exam_attempts",
      "exam_batches",
      "exam_ocr_pages",
      "private_learning_tutorial_completion",
      "private_learning_mastery",
      "private_learning_model_calls",
      "private_learning_operations",

      "private_learning_review_preferences",
      "private_learning_review_preference_ops",
      "private_course_preference_receipts",
      "private_course_preferences",
      "account_task_content",
      "task_manual_material_unlinks",
      "task_manual_material_links",
      "material_task_links",
      "material_ocr_artifacts",
      "material_ocr_revisions",
      "material_lifecycle_operations",
      "material_lifecycle",
      "material_name_operations",
      "material_display_names",
      "material_legacy_ids",
      "material_large_upload_operations",
    ].map((table) => owned(table)),
    // Earlier audited erasures protect their exact, content-free tombstones
    // against deletion. An erased flag alone must never preserve user content.
    db
      .prepare(
        `DELETE FROM private_learning_sessions WHERE owner_id=? AND NOT (
      state='archived' AND payload=json_object('ownerId',owner_id,'sessionId',session_id,
      'revision',revision,'state','archived','createdAt',created_at,'updatedAt',updated_at,'erased',json('true'))
    )`,
      )
      .bind(id),
    db
      .prepare(
        "DELETE FROM workbench_snapshot WHERE id=? OR instr(id,?)=1 OR instr(id,?)=1",
      )
      .bind(
        "site-tasks:" + id,
        "site-task-op:" + id + ":",
        "site-task-confirm-op:" + id + ":",
      ),
    owned("user_files", "user_id"),
    owned("user_workbench_snapshots", "user_id"),
    db
      .prepare(
        "DELETE FROM material_model_calls WHERE intake_id IN (SELECT intake_id FROM material_intakes WHERE owner_id=?)",
      )
      .bind(id),
    owned("material_intake_operations", "actor_id"),
    owned("material_intake_artifacts"),
    owned("material_intakes"),
    owned("material_contributors", "account_id"),
    owned("material_upload_receipts"),
    owned("material_originals"),
    ...[
      "material_initial_questions",
      "material_question_proofs",
      "material_versions",
    ].map((table) =>
      db
        .prepare(`DELETE FROM ${table} WHERE version_id IN (${versions})`)
        .bind(id),
    ),
    db
      .prepare(
        `DELETE FROM course_catalog WHERE course_id IN (SELECT json_extract(payload,'$.courseId') FROM workbench_snapshot WHERE ${privateCourse})`,
      )
      .bind(id),
    db
      .prepare(`DELETE FROM workbench_snapshot WHERE ${privateCourse}`)
      .bind(id),
  ];
}

const filesSchema = z.object({
  versions: z.array(uuid),
  uploads: z.array(
    z.object({
      operation: uuid,
      attempt: uuid,
      upload: z.string().min(1).max(1024),
    }),
  ),
});
async function emptyPrefix(bucket: R2Bucket, prefix: string) {
  for (;;) {
    const page = await bucket.list({ prefix, limit: 500 });
    if (!page.objects.length) {
      if (page.truncated) throw new Error();
      return;
    }
    if (page.objects.some((o) => !o.key.startsWith(prefix))) throw new Error();
    await bucket.delete(page.objects.map((o) => o.key));
  }
}

// Permanent D1 removal and R2 cannot share a transaction. Retain the pending
// manifest across interrupted requests. A completion receipt requires both.
export async function finishErasure(
  db: D1Database,
  storage: ErasureStorage,
  id: string,
  revision: string,
) {
  const row = await db
    .prepare(
      "SELECT files,completed_at FROM account_erasure WHERE user_id=? AND revision=?",
    )
    .bind(id, revision)
    .first<{ files: string; completed_at: string | null }>();
  if (!row) throw new AccessError("UNAVAILABLE", 503);
  if (row.completed_at) return;
  const originals = storage.MATERIAL_ORIGINALS,
    clean = storage.MATERIAL_CLEAN;
  if (!originals || !clean) throw new AccessError("UNAVAILABLE", 503);
  try {
    const files = filesSchema.parse(JSON.parse(row.files));
    let prior = row.files;
    async function checkpoint() {
      const next = JSON.stringify(files);
      const [saved] = await commitSiteWrites(db, [
        db
          .prepare(
            "UPDATE account_erasure SET files=? WHERE user_id=? AND revision=? AND files=? AND completed_at IS NULL",
          )
          .bind(next, id, revision, prior),
      ]);
      if (saved.meta.changes !== 1) throw Error();
      prior = next;
    }
    while (files.uploads.length) {
      const part = files.uploads.at(-1)!;
      const key = `upload-staging/${id}/${part.operation}/${part.attempt}`;
      try {
        await originals.resumeMultipartUpload(key, part.upload).abort();
      } catch (error) {
        if (!(
          error instanceof Error &&
          /NoSuchUpload|10024|specified multipart upload does not exist/i.test(
            error.message,
          )
        ))
          throw error;
      }
      files.uploads.pop();
      if (files.uploads.length % 10 === 0) await checkpoint();
    }
    for (const prefix of [
      "original",
      "original/large",
      "visual",
      "upload-parts",
      "upload-staging",
    ])
      await emptyPrefix(originals, `${prefix}/${id}/`);
    while (files.versions.length) {
      await emptyPrefix(clean, `clean/${files.versions.pop()!}/`);
      if (files.versions.length && files.versions.length % 10 === 0)
        await checkpoint();
    }
    await commitSiteWrites(db, [
      db
        .prepare(
          "UPDATE account_erasure SET completed_at=?,files='{}' WHERE user_id=? AND revision=? AND completed_at IS NULL",
        )
        .bind(new Date().toISOString(), id, revision),
      db
        .prepare(
          "SELECT CASE WHEN EXISTS(SELECT 1 FROM account_erasure WHERE user_id=? AND revision=? AND completed_at IS NOT NULL) THEN 1 ELSE json('incomplete-erasure') END",
        )
        .bind(id, revision),
    ]);
  } catch {
    throw new AccessError("UNAVAILABLE", 503, true);
  }
}
