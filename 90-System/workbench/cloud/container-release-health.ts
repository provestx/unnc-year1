// Fixed, one-shot internal release health proof; called only after native owner
// authentication. No credentials, user records or document content are stored.
const checkpointKey = "release:large-container-deploy:v1";
const healthKey = "release:large-container-health:v1";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{40}$/;
const unavailable = () => { throw new Error("Container release health unavailable"); };

export async function confirmContainerReleaseHealth(
  db: D1Database,
  sourceRevision: string | undefined,
  probe: () => Promise<true>,
): Promise<true> {
  if (!db || !sha.test(sourceRevision ?? "") || typeof probe !== "function") return unavailable();
  const checkpoint = await db.prepare("SELECT payload FROM task_sync_state WHERE id=?").bind(checkpointKey).first<{payload: string}>();
  if (!checkpoint || typeof checkpoint.payload !== "string") return unavailable();
  let item: Record<string, unknown>;
  try { item = JSON.parse(checkpoint.payload); } catch { return unavailable(); }
  if (!item || Object.keys(item).sort().join(",") !== "candidateVersionId,phase,previousVersionId,runId,sha,tree,version" ||
      item.version !== 1 || item.phase !== "container-probe-requested" || item.sha !== sourceRevision ||
      typeof item.runId !== "string" || !/^\d+-\d+$/.test(item.runId) ||
      typeof item.tree !== "string" || !sha.test(item.tree) ||
      typeof item.previousVersionId !== "string" || !uuid.test(item.previousVersionId) ||
      typeof item.candidateVersionId !== "string" || !uuid.test(item.candidateVersionId) || item.candidateVersionId === item.previousVersionId)
    return unavailable();
  const base = { version: 1, runId: item.runId, sha: item.sha, tree: item.tree, candidateVersionId: item.candidateVersionId };
  const pending = JSON.stringify({ ...base, state: "pending" });
  const completed = JSON.stringify({ ...base, state: "ready" });
  const failed = JSON.stringify({ ...base, state: "failed" });
  const allowed = `EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND json_valid(payload) AND json_extract(payload,'$.enabled')=1) AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))`;
  const owner = `publish-${item.runId}`;
  const claim = await db.prepare(`INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE ${allowed} ON CONFLICT(id) DO NOTHING`)
    .bind(healthKey, pending, checkpointKey, checkpoint.payload, owner).run();
  if (!claim.success || claim.meta.changes !== 1) {
    const existing = await db.prepare(`SELECT payload FROM task_sync_state WHERE id=? AND ${allowed}`).bind(healthKey, checkpointKey, checkpoint.payload, owner).first<{payload: string}>();
    if (existing?.payload === completed) return true;
    return unavailable();
  }
  let success = false;
  try { success = (await probe()) === true; } catch { /* Preserve the fixed failure state. */ }
  const final = success ? completed : failed;
  const update = await db.prepare(`UPDATE task_sync_state SET payload=? WHERE id=? AND payload=? AND ${allowed}`)
    .bind(final, healthKey, pending, checkpointKey, checkpoint.payload, owner).run();
  if (!update.success || update.meta.changes !== 1 || !success) return unavailable();
  return true;
}
