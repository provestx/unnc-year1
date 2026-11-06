// Read only the minimum release metadata needed to reconcile an interrupted run.
import { pathToFileURL } from "node:url";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { cloudflare, requireDispatch, workerName } from "./release-backup.mjs";
import { closedRangeCandidateConfiguration } from "./release-range-browser-binding.mjs";
import { assertClosedRangeCandidate } from "./serialize-range-activation.mjs";

const sql = `SELECT json_extract(payload,'$.phase') AS phase,
 json_extract(payload,'$.sourceSha') AS source_sha,
 json_extract(payload,'$.activeVersionId') AS active_version,
 json_extract(payload,'$.candidateVersionId') AS candidate_version,
 json_extract(payload,'$.runId') AS run_id,
 (SELECT count(*) FROM workbench_snapshot WHERE id='model-dispatch-fence:v1') AS fence_count
 FROM task_sync_state WHERE id='release:large-container-provision:v1' AND json_valid(payload)`;
const uuid = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v);
export async function readLargeReleaseState({
  query = d1,
  read = cloudflare,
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
    ![0, 1].includes(row.fence_count) ||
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
    fence_count,
  } = row;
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
    candidate_checks = {
      closed_bindings_valid,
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
      fence_count,
    },
    versions: versions.map(({ version_id, percentage }) => ({
      version_id,
      percentage,
    })),
    candidate_checks,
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
