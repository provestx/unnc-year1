// Read only the minimum release metadata needed to reconcile an interrupted run.
import { pathToFileURL } from "node:url";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { cloudflare, requireDispatch, workerName } from "./release-backup.mjs";
import { closedRangeCandidateConfiguration } from "./release-range-browser-binding.mjs";
import { assertClosedRangeCandidate } from "./serialize-range-activation.mjs";
import { personalReleaseTargets as target } from "./personal-release-targets.mjs";
import { createHash } from "node:crypto";
import { dispatchFenceDefinitionHashes } from "./confirm-scan-cutover.mjs";

const sql = `SELECT json_extract(payload,'$.phase') AS phase,
 json_extract(payload,'$.sourceSha') AS source_sha,
 json_extract(payload,'$.activeVersionId') AS active_version,
 json_extract(payload,'$.candidateVersionId') AS candidate_version,
 json_extract(payload,'$.runId') AS run_id,
 json_extract(payload,'$.activationRunId') AS activation_run_id,
 json_extract(payload,'$.activationVersionId') AS activation_version,
 (SELECT count(*) FROM workbench_snapshot WHERE id='model-dispatch-fence:v1') AS fence_count,
 (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN ('model_dispatch_permit_precedes_attempt','model_dispatch_fence_update','model_dispatch_fence_insert','model_dispatch_permit_finish')) AS fence_trigger_count,
 (SELECT count(*) FROM workbench_snapshot WHERE id LIKE 'model-dispatch-legacy:%') AS fence_inventory_count,
 (SELECT count(*) FROM ai_daily_usage WHERE state IN ('sent','unknown')) AS open_dispatch_count,
 (SELECT count(*) FROM study_writer_lease WHERE id='study' AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AS lease_active
 FROM task_sync_state WHERE id='release:large-container-provision:v1' AND json_valid(payload)`;
const uuid = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v);
export async function readCutoverDetails({
  activationRunId,
  activationVersion,
  sourceSha,
  query = d1,
} = {}) {
  if (
    !/^[1-9][0-9]*$/.test(activationRunId ?? "") ||
    !uuid(activationVersion) ||
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "")
  )
    throw Error("Cutover details identity invalid");
  const definitions = await query(
    "SELECT name,sql,strftime('%Y-%m-%dT%H:%M:%fZ','now') AS observed_at FROM sqlite_schema WHERE type='trigger' AND name IN ('model_dispatch_permit_precedes_attempt','model_dispatch_fence_update','model_dispatch_fence_insert','model_dispatch_permit_finish')",
    [],
  );
  if (!Array.isArray(definitions?.results) || definitions.results.length > 4)
    throw Error("Fence definitions unavailable");
  const names = new Set();
  const definitionsMatch =
    definitions.results.length === 4 &&
    definitions.results.every((row) => {
      if (
        typeof row.name !== "string" ||
        names.has(row.name) ||
        !Object.hasOwn(dispatchFenceDefinitionHashes, row.name) ||
        typeof row.sql !== "string"
      )
        return false;
      names.add(row.name);
      return (
        createHash("sha256")
          .update(row.sql.replace(/\s+/g, " ").replace(/;\s*$/, "").trim())
          .digest("hex") === dispatchFenceDefinitionHashes[row.name]
      );
    });
  const result = await query(
    `SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS observed_at,
    EXISTS(SELECT 1 FROM task_sync_state r JOIN task_sync_state m ON m.id=? JOIN task_sync_state s ON s.id='site:release-smoke' JOIN auth_users u ON u.id=json_extract(r.payload,'$.accountId') JOIN platform_owner p ON p.user_id=u.id AND p.singleton=1 JOIN task_sync_state e ON e.id=? WHERE r.id=? AND json_valid(r.payload) AND json_valid(m.payload) AND json_valid(s.payload) AND json_valid(e.payload) AND u.username='provest' AND u.role='user' AND json_extract(r.payload,'$.state')='active' AND json_extract(r.payload,'$.runId')=? AND json_extract(r.payload,'$.sourceSha')=? AND json_extract(r.payload,'$.candidateId')=? AND json_extract(m.payload,'$.runId')=? AND json_extract(m.payload,'$.sourceSha')=? AND json_extract(m.payload,'$.candidateId')=? AND json_extract(m.payload,'$.accountId')=u.id AND json_extract(m.payload,'$.leaseOwner')=json_extract(r.payload,'$.leaseOwner') AND json_extract(m.payload,'$.registration')=s.payload AND json_extract(s.payload,'$.accountId')=u.id AND json_extract(s.payload,'$.username')=u.username AND json_extract(e.payload,'$.runId')=? AND json_extract(e.payload,'$.sourceSha')=? AND json_extract(e.payload,'$.candidateId')=? AND json_extract(e.payload,'$.leaseOwner')=json_extract(r.payload,'$.leaseOwner')) AS registration_matches_owner,
    (SELECT count(*) FROM auth_users u JOIN platform_owner p ON p.user_id=u.id AND p.singleton=1 WHERE u.username='provest' AND u.role='user') AS owner_count,
    date('now','+8 hours') AS beijing_day,
    (SELECT COALESCE(SUM(CASE WHEN a.state IN ('reserved','sent','unknown','settled') THEN a.questions ELSE 0 END),0) FROM auth_users u JOIN platform_owner p ON p.user_id=u.id AND p.singleton=1 LEFT JOIN ai_daily_usage a ON a.principal_key='native:'||u.id AND a.day=date('now','+8 hours') WHERE u.username='provest' AND u.role='user') AS questions_used`,
    [
      `range-candidate:registration:${activationRunId}`,
      `scan-cutover:release-evidence:v1:${activationRunId}`,
      `range-candidate:run:${activationRunId}`,
      activationRunId,
      sourceSha,
      activationVersion,
      activationRunId,
      sourceSha,
      activationVersion,
      activationRunId,
      sourceSha,
      activationVersion,
    ],
  );
  const row = result?.results?.[0];
  if (
    result?.results?.length !== 1 ||
    ![0, 1].includes(row.registration_matches_owner) ||
    ![0, 1].includes(row.owner_count) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(row.beijing_day ?? "") ||
    !Number.isSafeInteger(row.questions_used) ||
    row.questions_used < 0 ||
    !Number.isFinite(Date.parse(row.observed_at ?? ""))
  )
    throw Error("Cutover identity or usage unavailable");
  return {
    fence_definitions_match: definitionsMatch,
    fence_observed_at: definitions.results[0]?.observed_at ?? null,
    registration_matches_owner: row.registration_matches_owner === 1,
    owner_found: row.owner_count === 1,
    beijing_day: row.beijing_day,
    questions_used: row.owner_count ? row.questions_used : null,
    questions_remaining: row.owner_count
      ? Math.max(0, 100 - row.questions_used)
      : null,
    usage_observed_at: row.observed_at,
  };
}
export async function readLargeReleaseState({
  query = d1,
  read = cloudflare,
  readDetails = readCutoverDetails,
} = {}) {
  const checkpoint = (await query(sql)).results;
  const deployments = (await read(`/workers/scripts/${workerName}/deployments`))
    .deployments;
  if (
    !Array.isArray(checkpoint) ||
    checkpoint.length !== 1 ||
    !Array.isArray(deployments) ||
    !Array.isArray(deployments[0]?.versions)
  )
    throw Error("Release metadata unavailable");
  const row = checkpoint[0],
    versions = deployments[0].versions;
  if (
    !/^[a-z0-9-]{1,80}$/.test(row.phase ?? "") ||
    !/^[a-f0-9]{40}$/.test(row.source_sha ?? "") ||
    !uuid(row.active_version) ||
    !(row.candidate_version == null || uuid(row.candidate_version)) ||
    !/^[0-9]{1,30}$/.test(String(row.run_id ?? "")) ||
    !(
      row.activation_run_id == null ||
      /^[0-9]{1,30}$/.test(String(row.activation_run_id))
    ) ||
    !(row.activation_version == null || uuid(row.activation_version)) ||
    ![0, 1].includes(row.fence_count) ||
    !Number.isSafeInteger(row.fence_trigger_count) ||
    row.fence_trigger_count < 0 ||
    row.fence_trigger_count > 4 ||
    !Number.isSafeInteger(row.fence_inventory_count) ||
    row.fence_inventory_count < 0 ||
    !Number.isSafeInteger(row.open_dispatch_count) ||
    row.open_dispatch_count < 0 ||
    ![0, 1].includes(row.lease_active) ||
    versions.length < 1 ||
    versions.length > 4 ||
    versions.some(
      (v) =>
        !uuid(v.version_id) ||
        !Number.isFinite(v.percentage) ||
        v.percentage < 0 ||
        v.percentage > 100,
    )
  )
    throw Error("Release metadata invalid");
  const {
    phase,
    source_sha,
    active_version,
    candidate_version,
    run_id,
    activation_run_id,
    activation_version,
    fence_count,
    fence_trigger_count,
    fence_inventory_count,
    open_dispatch_count,
    lease_active,
  } = row;
  let acceptance = null;
  if (activation_run_id != null) {
    const data = await query(
      `SELECT
      (SELECT count(*) FROM task_sync_state WHERE id=?) AS run_count,
      (SELECT CASE WHEN json_valid(payload) THEN json_extract(payload,'$.state') ELSE 'invalid' END FROM task_sync_state WHERE id=?) AS run_state,
      (SELECT count(*) FROM task_sync_state WHERE id=?) AS receipt_count,
      (SELECT count(*) FROM task_sync_state WHERE id=?) AS proof_count,
      (SELECT count(*) FROM material_large_upload_operations m JOIN task_sync_state r ON r.id=? AND json_valid(r.payload) AND m.owner_id=json_extract(r.payload,'$.accountId') AND m.operation_id=json_extract(r.payload,'$.operationId')) AS upload_count,
      (SELECT m.state FROM material_large_upload_operations m JOIN task_sync_state r ON r.id=? AND json_valid(r.payload) AND m.owner_id=json_extract(r.payload,'$.accountId') AND m.operation_id=json_extract(r.payload,'$.operationId')) AS upload_state,
      (SELECT CASE WHEN json_valid(m.payload) THEN CASE WHEN json_type(m.payload,'$.parts')='array' THEN json_array_length(m.payload,'$.parts') ELSE -1 END ELSE -1 END FROM material_large_upload_operations m JOIN task_sync_state r ON r.id=? AND json_valid(r.payload) AND m.owner_id=json_extract(r.payload,'$.accountId') AND m.operation_id=json_extract(r.payload,'$.operationId')) AS completed_parts,
      (SELECT CASE WHEN json_valid(m.payload) THEN CASE WHEN json_type(m.payload,'$.pending')='null' THEN NULL WHEN json_type(m.payload,'$.pending.partNumber')='integer' THEN json_extract(m.payload,'$.pending.partNumber') ELSE -1 END ELSE -1 END FROM material_large_upload_operations m JOIN task_sync_state r ON r.id=? AND json_valid(r.payload) AND m.owner_id=json_extract(r.payload,'$.accountId') AND m.operation_id=json_extract(r.payload,'$.operationId')) AS pending_part`,
      [
        `range-candidate:run:${activation_run_id}`,
        `range-candidate:run:${activation_run_id}`,
        `range-candidate:receipt:${activation_run_id}`,
        `range-candidate:original-proof:${activation_run_id}`,
        `range-candidate:run:${activation_run_id}`,
        `range-candidate:run:${activation_run_id}`,
        `range-candidate:run:${activation_run_id}`,
        `range-candidate:run:${activation_run_id}`,
      ],
    );
    if (!Array.isArray(data?.results) || data.results.length !== 1)
      throw Error("Acceptance state unavailable");
    const item = data.results[0];
    if (
      !["run_count", "receipt_count", "proof_count", "upload_count"].every(
        (key) => [0, 1].includes(item[key]),
      ) ||
      ![null, "active", "complete", "invalid"].includes(item.run_state) ||
      ![
        null,
        "starting",
        "uploading",
        "writing",
        "completing",
        "verifying",
        "complete",
        "published",
        "unknown",
        "failed",
      ].includes(item.upload_state) ||
      !(
        item.completed_parts === null ||
        (Number.isInteger(item.completed_parts) &&
          item.completed_parts >= 0 &&
          item.completed_parts <= 20)
      ) ||
      !(
        item.pending_part === null ||
        (Number.isInteger(item.pending_part) &&
          item.pending_part >= 1 &&
          item.pending_part <= 20)
      ) ||
      (item.upload_count === 1 && item.completed_parts === null)
    )
      throw Error("Acceptance state invalid");
    acceptance = {
      run_count: item.run_count,
      run_state: item.run_state,
      receipt_count: item.receipt_count,
      proof_count: item.proof_count,
      upload_count: item.upload_count,
      upload_state: item.upload_state,
      completed_parts: item.completed_parts,
      pending_part: item.pending_part,
    };
  }
  const cutover_details =
    activation_run_id && activation_version
      ? await readDetails({
          activationRunId: activation_run_id,
          activationVersion: activation_version,
          sourceSha: source_sha,
          query,
        })
      : null;
  let candidate_checks = null;
  if (phase === "range-closed-uploaded" && candidate_version) {
    const base = `/workers/scripts/${workerName}/versions/`;
    const [active, candidate] = await Promise.all([
      read(base + active_version),
      read(base + candidate_version),
    ]);
    let closed_bindings_valid = false;
    try {
      assertClosedRangeCandidate(
        { id: candidate_version, version: candidate },
        source_sha,
      );
      closed_bindings_valid = true;
    } catch {
      /* only the fixed Boolean is reported */
    }
    const entries = candidate?.resources?.bindings;
    const binding = (name) =>
      Array.isArray(entries)
        ? entries.find((row) => row?.name === name)
        : undefined;
    const closedFlags = [
      "LARGE_UPLOADS_ENABLED",
      "LARGE_OFFICE_UPLOADS_ENABLED",
      "LARGE_IMAGE_UPLOADS_ENABLED",
      "LARGE_RANGE_UPLOADS_ENABLED",
    ];
    const flagStates = (version) =>
      Object.fromEntries(
        closedFlags.map((name) => {
          const row = version?.resources?.bindings?.find(
            (item) => item?.name === name,
          );
          return [
            name,
            !row
              ? "missing"
              : row.type !== "plain_text"
                ? "wrong_type"
                : row.text === "true"
                  ? "true"
                  : row.text === "false"
                    ? "false"
                    : "other",
          ];
        }),
      );
    candidate_checks = {
      closed_bindings_valid,
      source_message_matches:
        candidate?.annotations?.["workers/message"] ===
        `UNNC Study 1.1 ${source_sha}`,
      unique_binding_names:
        Array.isArray(entries) &&
        entries.every((row) => typeof row?.name === "string") &&
        new Set(entries.map((row) => row.name)).size === entries.length,
      browser_binding_valid: binding("RANGE_BROWSER")?.type === "browser",
      version_metadata_valid:
        binding("WORKER_VERSION_METADATA")?.type === "version_metadata",
      active_upload_flags: flagStates(active),
      candidate_upload_flags: flagStates(candidate),
      database_binding_valid:
        binding("DB")?.type === "d1" &&
        binding("DB")?.id === target.databaseId &&
        binding("DB")?.database_id === target.databaseId,
      originals_binding_valid:
        binding("MATERIAL_ORIGINALS")?.type === "r2_bucket" &&
        binding("MATERIAL_ORIGINALS")?.bucket_name === target.originals,
      clean_binding_valid:
        binding("MATERIAL_CLEAN")?.type === "r2_bucket" &&
        binding("MATERIAL_CLEAN")?.bucket_name === target.clean,
      assets_binding_valid: binding("ASSETS")?.type === "assets",
      upload_flags_closed:
        closedFlags.every((name) => {
          const row = binding(name);
          return !row || (row.type === "plain_text" && row.text === "false");
        }) && binding("LARGE_RANGE_UPLOADS_ENABLED")?.text === "false",
      retained_configuration_matches: closedRangeCandidateConfiguration(
        active,
        candidate,
        { sourceSha: source_sha, preserveMaintenance: true },
      ),
    };
  }
  return {
    checkpoint: {
      phase,
      source_sha,
      active_version,
      candidate_version,
      run_id,
      activation_run_id,
      activation_version,
      fence_count,
      fence_trigger_count,
      fence_inventory_count,
      open_dispatch_count,
      lease_active,
    },
    versions: versions.map(({ version_id, percentage }) => ({
      version_id,
      percentage,
    })),
    candidate_checks,
    acceptance,
    cutover_details,
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    requireDispatch();
    console.log(JSON.stringify(await readLargeReleaseState()));
  } catch {
    console.error("Read-only release metadata unavailable");
    process.exitCode = 1;
  }
}
