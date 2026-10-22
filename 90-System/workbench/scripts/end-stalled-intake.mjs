// One user-authorized maintenance action, never a generic upload repair tool.
// Preserve source objects, receipts, model operations and billing evidence.
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { requireDispatch, accountId, databaseId } from "./release-backup.mjs";

export const RESOLUTION_REVISION = "6df5e793-246f-419b-a004-fb2b2d28fef6";
const target = ["provest", "check-1.png", "2026-10-16T19:23:"];
const targetWhere = `owner_id=(SELECT id FROM auth_users WHERE username=? COLLATE NOCASE)
  AND json_extract(payload,'$.filename')=?
  AND substr(json_extract(payload,'$.uploadedAt'),1,17)=?`;
const safeWhere = `state='awaiting_confirmation'
  AND EXISTS(SELECT 1 FROM auth_users u WHERE u.id=owner_id AND u.username='provest' COLLATE NOCASE AND u.role='user'
    AND NOT EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id=u.id AND state<>'active'))
  AND json_extract(payload,'$.status.state')=state
  AND json_extract(payload,'$.status.revision')=revision
  AND json_extract(payload,'$.status.attempt')=attempt
  AND COALESCE(json_type(payload,'$.draft'),'null')='null'
  AND COALESCE(json_type(payload,'$.status.draft'),'null')='null'
  AND json_extract(payload,'$.status.receipt.materialVersionId') IS NULL
  AND COALESCE(json_type(payload,'$.autoProcess'),'null')='null'
  AND (json_extract(payload,'$.status.modelJob.state')='unknown'
    OR (json_extract(payload,'$.status.modelJob.state')='running'
      AND length(json_extract(payload,'$.workDeadline'))=24
      AND strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(payload,'$.workDeadline'),'+0 seconds')=json_extract(payload,'$.workDeadline')
      AND json_extract(payload,'$.workDeadline')<=?))`;

export class StalledIntakeError extends Error {}
const fail = (code) => {
  throw new StalledIntakeError(code);
};
async function rows(query, sql, params) {
  const result = await query(sql, params);
  if (result?.success !== true || !Array.isArray(result.results))
    fail("D1_RESPONSE_INVALID");
  return result.results;
}
async function inspect(query, now) {
  const users = await rows(
    query,
    "SELECT id FROM auth_users WHERE username=? COLLATE NOCASE AND role='user' AND NOT EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id=auth_users.id AND state<>'active')",
    [target[0]],
  );
  if (users.length !== 1) fail("TARGET_ACCOUNT_NOT_UNIQUE_ACTIVE");
  const records = await rows(
    query,
    `SELECT intake_id,owner_id,revision,attempt,state,
    json_extract(payload,'$.original') AS original,
    retention_until,
    json_extract(payload,'$.status.modelJob') AS model_job,
    (SELECT count(*) FROM material_intake_operations op WHERE op.actor_id=owner_id AND op.intake_id=material_intakes.intake_id
      AND op.route='/maintenance/end-stalled-intake' AND op.operation_id='${RESOLUTION_REVISION}'
      AND op.state='complete' AND json_extract(op.receipt,'$.revision')='${RESOLUTION_REVISION}'
      AND json_extract(op.receipt,'$.state')='cancelled') AS resolution_receipts,
    CASE WHEN ${safeWhere} THEN 1 ELSE 0 END AS safe
    FROM material_intakes WHERE ${targetWhere} LIMIT 2`,
    [now, ...target],
  );
  if (records.length !== 1 || records[0].owner_id !== users[0].id)
    fail("TARGET_UPLOAD_NOT_UNIQUE");
  const record = records[0];
  if (
    !record.original ||
    !record.model_job ||
    !Number.isSafeInteger(record.attempt)
  )
    fail("TARGET_STRUCTURE_INVALID");
  return record;
}

export async function endStalledIntake({
  query,
  batch,
  apply = false,
  now = new Date().toISOString(),
}) {
  const before = await inspect(query, now);
  const resolved = (record) =>
    record.state === "cancelled" &&
    record.revision === RESOLUTION_REVISION &&
    record.resolution_receipts === 1;
  if (resolved(before))
    return {
      operation: "end-stalled-intake",
      status: "already-ended",
      originalPreserved: true,
    };
  if (before.safe !== 1) fail("TARGET_NO_LONGER_STALLED_OR_HAS_SAVED_WORK");
  if (!apply)
    return { operation: "end-stalled-intake", status: "ready", matched: 1 };
  if (typeof batch !== "function") fail("ATOMIC_BATCH_REQUIRED");
  const requestHash = createHash("sha256")
    .update(
      JSON.stringify({
        target,
        owner: before.owner_id,
        intake: before.intake_id,
        revision: before.revision,
      }),
    )
    .digest("hex");
  // Native D1.batch commits cancellation and receipt reconciliation together.
  // No content body is read, and recognition/billing tables are never written.
  try {
    await batch([
      {
        sql: `UPDATE material_intakes SET state='cancelled',revision=?,attempt=attempt+1,
      payload=json_set(payload,'$.status.state','cancelled','$.status.revision',?,
        '$.status.attempt',attempt+1,'$.status.failure',NULL,
        '$.status.modelJob.state','unknown','$.status.modelJob.revision',?,
        '$.workDeadline',NULL,'$.touchedAt',?)
      WHERE intake_id=? AND owner_id=? AND revision=? AND attempt=?
        AND ${targetWhere} AND ${safeWhere}
      RETURNING 1 AS ended`,
        params: [
          RESOLUTION_REVISION,
          RESOLUTION_REVISION,
          RESOLUTION_REVISION,
          now,
          before.intake_id,
          before.owner_id,
          before.revision,
          before.attempt,
          ...target,
          now,
        ],
      },
      {
        sql: "SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('','$.concurrent_change') END",
        params: [],
      },
      {
        sql: `UPDATE material_intake_operations SET state='complete',receipt=(SELECT json_extract(payload,'$.status') FROM material_intakes WHERE intake_id=? AND owner_id=?)
          WHERE actor_id=? AND intake_id=? AND route IN ('/intake/draft','/materials/regenerate-questions') AND state='pending'`,
        params: [
          before.intake_id,
          before.owner_id,
          before.owner_id,
          before.intake_id,
        ],
      },
      {
        sql: `INSERT INTO material_intake_operations(actor_id,route,operation_id,request_hash,state,receipt,intake_id)
          SELECT owner_id,'/maintenance/end-stalled-intake',?,?, 'complete',json_extract(payload,'$.status'),intake_id
          FROM material_intakes WHERE intake_id=? AND owner_id=? AND revision=?`,
        params: [
          RESOLUTION_REVISION,
          requestHash,
          before.intake_id,
          before.owner_id,
          RESOLUTION_REVISION,
        ],
      },
    ]);
  } catch {
    // A lost response is reconciled by reading this exact resolution revision.
  }
  const after = await inspect(query, now);
  if (!resolved(after)) fail("CANCELLATION_NOT_CONFIRMED");
  if (
    after.original !== before.original ||
    after.retention_until !== before.retention_until ||
    after.attempt !== before.attempt + 1
  )
    fail("PRESERVATION_NOT_CONFIRMED");
  const oldJob = JSON.parse(before.model_job),
    newJob = JSON.parse(after.model_job);
  if (
    newJob.state !== "unknown" ||
    newJob.revision !== RESOLUTION_REVISION ||
    JSON.stringify({
      ...oldJob,
      state: "unknown",
      revision: RESOLUTION_REVISION,
    }) !== JSON.stringify(newJob)
  )
    fail("MODEL_HISTORY_NOT_PRESERVED");
  return {
    operation: "end-stalled-intake",
    status: "ended",
    originalPreserved: true,
    historyPreserved: true,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    requireDispatch();
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== "--apply"))
      fail("INVALID_ARGUMENT");
    if (args[0] !== "--apply") {
      const { d1 } = await import("../../cloud-backup/cloud-api.mjs");
      console.log(JSON.stringify(await endStalledIntake({ query: d1 })));
    } else {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), "end-stalled-intake-"),
      );
      let proxy;
      try {
        const configPath = path.join(directory, "wrangler.json");
        fs.writeFileSync(
          configPath,
          JSON.stringify({
            name: "unnc-intake-maintenance",
            account_id: accountId,
            compatibility_date: "2026-05-15",
            d1_databases: [
              {
                binding: "DB",
                database_name: "unncstudy",
                database_id: databaseId,
                remote: true,
              },
            ],
          }),
        );
        const { getPlatformProxy } = await import("wrangler");
        proxy = await getPlatformProxy({
          configPath,
          envFiles: [],
          persist: false,
          remoteBindings: true,
        });
        const db = proxy.env.DB;
        const prepare = ({ sql, params }) => db.prepare(sql).bind(...params);
        console.log(
          JSON.stringify(
            await endStalledIntake({
              query: (sql, params) => prepare({ sql, params }).all(),
              batch: (statements) => db.batch(statements.map(prepare)),
              apply: true,
            }),
          ),
        );
      } finally {
        await proxy?.dispose();
        fs.rmSync(directory, { recursive: true, force: true });
      }
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        operation: "end-stalled-intake",
        status: "failed",
        code:
          error instanceof StalledIntakeError
            ? error.message
            : "STALLED_INTAKE_OPERATION_FAILED",
      }),
    );
    process.exitCode = 1;
  }
}
