// Read-only release checkpoint: never re-dispatch model work or mutate D1.
import { createHash } from "node:crypto";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { MAX_CUTOVER_LEGACY_EXPOSURES } from "../lib/intake/dispatch-cutover-limits.mjs";
export const dispatchFenceDefinitionHashes = Object.freeze({
  model_dispatch_permit_precedes_attempt:
    "72cadf9db3235ea4decd4da59226932f3d6b371a9df39547388084b00aaf0ce5",
  model_dispatch_fence_update:
    "1dc7e8cba8ca597ed276b4eb528cdfb103bc4affebd9ee442c9213d3c960f6ce",
  model_dispatch_fence_insert:
    "2cb25604c0d85637bd8ed06bf22feb25c322fbfab2bee81a91861688a4838480",
  model_dispatch_permit_finish:
    "bd0d4ecb05871c6f3270b8cd780b3d8b46e766f98d7e2997945ed1b5085517b8",
});
export async function verifyInstalledScanFence({ query = d1 } = {}) {
  const state = await query(
    `SELECT (SELECT payload FROM workbench_snapshot WHERE id='model-dispatch-fence:v1') AS marker, (SELECT count(*) FROM workbench_snapshot WHERE id LIKE 'model-dispatch-legacy:%') AS legacy_count`,
  );
  const row = state?.results?.[0];
  if (
    state?.results?.length !== 1 ||
    row.marker !== JSON.stringify({ version: 1 }) ||
    !Number.isInteger(row.legacy_count) ||
    row.legacy_count < 0 ||
    row.legacy_count > MAX_CUTOVER_LEGACY_EXPOSURES
  )
    return false;
  const result = await query(
    "SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND name IN ('model_dispatch_permit_precedes_attempt','model_dispatch_fence_update','model_dispatch_fence_insert','model_dispatch_permit_finish')",
  );
  return (
    result.results?.length === 4 &&
    result.results.every(
      ({ name, sql }) =>
        typeof sql === "string" &&
        Object.hasOwn(dispatchFenceDefinitionHashes, name) &&
        createHash("sha256")
          .update(sql.replace(/\s+/g, " ").replace(/;\s*$/, "").trim())
          .digest("hex") === dispatchFenceDefinitionHashes[name],
    )
  );
}
export async function confirmScanCutover(receipt, { query = d1 } = {}) {
  const expected = JSON.stringify({ version: 1, ...receipt });
  const state = await query(
    `SELECT
    (SELECT payload FROM workbench_snapshot WHERE id='model-dispatch-fence:v1') AS marker,
    (SELECT payload FROM task_sync_state WHERE id=?) AS evidence,
    (SELECT count(*) FROM workbench_snapshot WHERE id LIKE 'model-dispatch-legacy:%') AS legacy_count,
    EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AS lease_valid,
    EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.enabled')=1 ELSE 0 END) AS maintenance`,
    [`scan-cutover:release-evidence:v1:${receipt.runId}`, receipt.leaseOwner],
  );
  const row = state.results?.[0];
  if (
    state.results?.length !== 1 ||
    row.marker !== JSON.stringify({ version: 1 }) ||
    row.evidence !== expected ||
    row.lease_valid !== 1 ||
    row.maintenance !== 1 ||
    !Number.isInteger(row.legacy_count) ||
    row.legacy_count < 0 ||
    row.legacy_count > MAX_CUTOVER_LEGACY_EXPOSURES
  )
    return false;
  const result = await query(
    "SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND name IN ('model_dispatch_permit_precedes_attempt','model_dispatch_fence_update','model_dispatch_fence_insert','model_dispatch_permit_finish')",
  );
  return (
    result.results?.length === 4 &&
    result.results.every(
      ({ name, sql }) =>
        typeof sql === "string" &&
        Object.hasOwn(dispatchFenceDefinitionHashes, name) &&
        createHash("sha256")
          .update(sql.replace(/\s+/g, " ").replace(/;\s*$/, "").trim())
          .digest("hex") === dispatchFenceDefinitionHashes[name],
    )
  );
}
