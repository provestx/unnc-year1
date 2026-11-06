import { z } from "zod";
import { sha256, uuid } from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";
import { MAX_CUTOVER_LEGACY_EXPOSURES } from "../../lib/intake/dispatch-cutover-limits.mjs";

// The marker is installed only by the reviewed maintenance cutover. It does
// not itself enable parallel workers; the separate rollout gate stays closed.
export const DISPATCH_FENCE_ID = "model-dispatch-fence:v1";
export const DISPATCH_FENCE_PAYLOAD = JSON.stringify({ version: 1 });
export const DISPATCH_PERMIT_PREFIX = "model-dispatch-permit:";
export const DISPATCH_LEGACY_PREFIX = "model-dispatch-legacy:";
// Historical unknown outcomes remain reserved and are not equivalent to live
// requests; the separate scheduler continues to limit concurrent scan work.
export { MAX_CUTOVER_LEGACY_EXPOSURES };
export const DISPATCH_FENCE_TRIGGERS = Object.freeze({
  model_dispatch_permit_precedes_attempt: `CREATE TRIGGER model_dispatch_permit_precedes_attempt BEFORE INSERT ON workbench_snapshot
      WHEN NEW.id LIKE 'model-dispatch-permit:%' AND EXISTS
        (SELECT 1 FROM ai_daily_usage WHERE attempt_id=substr(NEW.id,23))
      BEGIN SELECT RAISE(ABORT,'LEGACY_ATTEMPT'); END`,
  model_dispatch_fence_update: `CREATE TRIGGER model_dispatch_fence_update BEFORE UPDATE OF state ON ai_daily_usage
      WHEN OLD.state='reserved' AND NEW.state='sent' AND NOT EXISTS
        (SELECT 1 FROM workbench_snapshot p WHERE p.id='model-dispatch-permit:'||NEW.attempt_id
          AND CASE WHEN json_valid(p.payload) THEN json_extract(p.payload,'$.requestHash')=NEW.request_hash
            AND json_extract(p.payload,'$.principalKey')=NEW.principal_key ELSE 0 END)
      BEGIN SELECT RAISE(ABORT,'LEGACY_DISPATCH_FENCED'); END`,
  model_dispatch_fence_insert: `CREATE TRIGGER model_dispatch_fence_insert BEFORE INSERT ON ai_daily_usage
      WHEN NEW.state='sent' AND NOT EXISTS
        (SELECT 1 FROM workbench_snapshot p WHERE p.id='model-dispatch-permit:'||NEW.attempt_id
          AND CASE WHEN json_valid(p.payload) THEN json_extract(p.payload,'$.requestHash')=NEW.request_hash
            AND json_extract(p.payload,'$.principalKey')=NEW.principal_key ELSE 0 END)
      BEGIN SELECT RAISE(ABORT,'LEGACY_DISPATCH_FENCED'); END`,
  model_dispatch_permit_finish: `CREATE TRIGGER model_dispatch_permit_finish AFTER UPDATE OF state ON ai_daily_usage
      WHEN NEW.state IN ('settled','unknown')
      BEGIN DELETE FROM workbench_snapshot WHERE id='model-dispatch-permit:'||NEW.attempt_id; END`,
});
export const dispatchPermitSchema = z
  .object({
    version: z.literal(1),
    attemptId: uuid,
    principalKey: z.union([
      z.enum(["legacy:admin", "legacy:preview"]),
      z.string().regex(/^native:[a-f0-9-]{36}$/),
    ]),
    requestHash: sha256,
  })
  .strict();
export const dispatchLegacySchema = z
  .object({
    version: z.literal(1),
    attemptId: z.string().min(1).max(128),
    principalKey: z.string().min(1).max(128),
    requestHash: z.string().length(64),
    state: z.enum(["sent", "unknown"]),
    reservedCostMicros: z.number().int().nonnegative().safe(),
  })
  .strict();

export async function verifiedDispatchFence(db: D1Database): Promise<boolean> {
  try {
    const marker = await db
      .prepare(
        `SELECT (SELECT payload FROM workbench_snapshot WHERE id=?) AS payload,
        (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN
        ('model_dispatch_permit_precedes_attempt','model_dispatch_fence_update','model_dispatch_fence_insert','model_dispatch_permit_finish')) AS trigger_count`,
      )
      .bind(DISPATCH_FENCE_ID)
      .first<{ payload: string | null; trigger_count: number }>();
    if (!marker) throw new Error("FENCE_STATE_UNAVAILABLE");
    if (marker.payload === null && marker.trigger_count === 0) return false;
    if (marker.payload !== DISPATCH_FENCE_PAYLOAD)
      throw new Error("INVALID_FENCE_MARKER");
    const rows = await db
      .prepare(
        "SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND name IN ('model_dispatch_permit_precedes_attempt','model_dispatch_fence_update','model_dispatch_fence_insert','model_dispatch_permit_finish')",
      )
      .all<{ name: string; sql: string }>();
    const normalize = (sql: string) =>
      sql.replace(/\s+/g, " ").replace(/;\s*$/, "").trim();
    if (
      !rows.success ||
      rows.results.length !== Object.keys(DISPATCH_FENCE_TRIGGERS).length ||
      rows.results.some(
        (row) =>
          !Object.hasOwn(DISPATCH_FENCE_TRIGGERS, row.name) ||
          normalize(row.sql) !==
            normalize(
              DISPATCH_FENCE_TRIGGERS[
                row.name as keyof typeof DISPATCH_FENCE_TRIGGERS
              ],
            ),
      )
    )
      throw new Error("INVALID_FENCE_TRIGGERS");
    const count = await db
      .prepare(
        "SELECT count(*) AS n FROM workbench_snapshot WHERE id LIKE 'model-dispatch-legacy:%'",
      )
      .first<{ n: number }>();
    if (
      !Number.isSafeInteger(count?.n) ||
      count!.n > MAX_CUTOVER_LEGACY_EXPOSURES
    )
      throw new Error("INVALID_FENCE_INVENTORY");
    return true;
  } catch {
    throw new IntakeError("UNAVAILABLE", 503, true);
  }
}

// Operator-invoked only; not called by request handlers or deployment. The
// maintenance check, inventory, marker and SQLite triggers share one D1 batch.
export async function installDispatchFence(
  db: D1Database,
  guards: readonly D1PreparedStatement[] = [],
): Promise<void> {
  // Retry is read-only when an earlier attempt committed successfully. Never
  // infer success from a lost response or install over a partial fence.
  if (await verifiedDispatchFence(db)) {
    if (guards.length) {
      const results = await db.batch([...guards]);
      if (results.some((result) => !result.success))
        throw new Error("DISPATCH_FENCE_AUTHORITY_UNCONFIRMED");
    }
    return;
  }
  const statements = [
    ...guards,
    db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance'
      AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.enabled')=1 ELSE 0 END)
      THEN 1 ELSE json('MAINTENANCE_REQUIRED') END AS verified`),
    db.prepare(`SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM ai_daily_usage WHERE state IN ('sent','unknown') AND
      (length(attempt_id)<1 OR length(attempt_id)>128 OR length(principal_key)<1 OR length(principal_key)>128 OR length(request_hash)!=64))
      THEN 1 ELSE json('LEGACY_INVENTORY_INVALID') END AS verified`),
    db.prepare(`SELECT CASE WHEN (SELECT count(*) FROM ai_daily_usage WHERE state IN ('sent','unknown'))<=${MAX_CUTOVER_LEGACY_EXPOSURES}
      THEN 1 ELSE json('LEGACY_EXPOSURE_LIMIT') END AS verified`),
    db.prepare(`INSERT INTO workbench_snapshot(id,payload)
      SELECT 'model-dispatch-legacy:'||attempt_id,json_object('version',1,'attemptId',attempt_id,'principalKey',principal_key,
        'requestHash',request_hash,'state',state,'reservedCostMicros',reserved_cost_micros)
      FROM ai_daily_usage WHERE state IN ('sent','unknown')`),
    ...Object.values(DISPATCH_FENCE_TRIGGERS).map((sql) => db.prepare(sql)),
    db
      .prepare("INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)")
      .bind(DISPATCH_FENCE_ID, DISPATCH_FENCE_PAYLOAD),
  ];
  try {
    const results = await db.batch(statements);
    if (results.some((result) => !result.success))
      throw new Error("DISPATCH_FENCE_INSTALL_FAILED");
  } catch (error) {
    // The transaction may have committed despite a lost response, or a
    // concurrent installer may have won. Only exact readback is success.
    if (await verifiedDispatchFence(db)) {
      if (guards.length) {
        const results = await db.batch([...guards]);
        if (results.some((result) => !result.success)) throw error;
      }
      return;
    }
    throw error;
  }
  if (!(await verifiedDispatchFence(db)))
    throw new Error("DISPATCH_FENCE_INSTALL_UNCONFIRMED");
}

// This entry is only for a server-authenticated owner. The release evidence is
// written by the existing publisher while it holds the shared study lease. The
// session, exact evidence and lease are rechecked inside the D1 transaction.
export const DISPATCH_CUTOVER_EVIDENCE_ID = "scan-cutover:release-evidence:v1";
const cutoverHandoffSchema = z
  .object({
    candidateId: uuid,
    sourceSha: z.string().regex(/^[a-f0-9]{40}$/),
    backupSha256: sha256,
    artifactId: z.string().regex(/^[1-9][0-9]*$/),
    runId: z.string().regex(/^[1-9][0-9]*$/),
    leaseOwner: z.string().regex(/^[a-zA-Z0-9_:.-]{1,120}$/),
  })
  .strict();
export async function installOwnerDispatchFence(
  db: D1Database,
  actual: { versionId?: string; sourceSha?: string },
  raw: unknown,
  owner: { id: string; revision: string; sessionHash: string },
): Promise<void> {
  const parsed = cutoverHandoffSchema.safeParse(raw);
  if (
    !parsed.success ||
    actual.versionId !== parsed.data.candidateId ||
    actual.sourceSha !== parsed.data.sourceSha ||
    !uuid.safeParse(owner.id).success ||
    !z.string().min(1).max(128).safeParse(owner.revision).success ||
    !sha256.safeParse(owner.sessionHash).success
  )
    throw new IntakeError("FORBIDDEN", 403);
  const data = parsed.data;
  const payload = JSON.stringify({ version: 1, ...data });
  const now =
    "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
  const guard = db
    .prepare(
      `SELECT CASE WHEN EXISTS(
    SELECT 1 FROM platform_owner o JOIN auth_sessions s ON s.user_id=o.user_id
      JOIN auth_users u ON u.id=o.user_id
      JOIN task_sync_state r ON r.id=? AND r.payload=?
      JOIN study_writer_lease l ON l.id='study' AND l.owner=? AND l.expires_at>${now}
    WHERE o.singleton=1 AND o.user_id=? AND o.revision=? AND s.token_hash=?
      AND s.role='user' AND u.role='user' AND s.expires_at>${now}
      AND s.last_seen_at>${now}-86400000 AND s.created_at<=${now}
      AND s.expires_at<=s.created_at+604800000
    ) THEN 1 ELSE json('CUTOVER_AUTHORITY_UNCONFIRMED') END AS verified`,
    )
    .bind(
      `${DISPATCH_CUTOVER_EVIDENCE_ID}:${data.runId}`,
      payload,
      data.leaseOwner,
      owner.id,
      owner.revision,
      owner.sessionHash,
    );
  await installDispatchFence(db, [guard]);
}
