// Fixed account-capacity SELECT only. No retry, cleanup, quota change, or AI.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query";
const active = `state IN ('staged','validating','parsing','awaiting_confirmation')
  AND COALESCE(
    state='awaiting_confirmation'
    AND json_extract(payload,'$.status.state')=state
    AND json_extract(payload,'$.status.modelJob.state')='running'
    AND COALESCE(json_type(payload,'$.draft'),'null')='null'
    AND COALESCE(json_type(payload,'$.status.draft'),'null')='null'
    AND json_type(payload,'$.workDeadline')='text'
    AND length(json_extract(payload,'$.workDeadline'))=24
    AND strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(payload,'$.workDeadline'),'+0 seconds')=json_extract(payload,'$.workDeadline')
    AND json_extract(payload,'$.workDeadline')<=b.stamp,
    0)=0`;
const states = [
  "queued",
  "processing",
  "archived",
  "deleted",
  "cancelled",
  "needs_review",
  "failed",
  "unknown",
  "paused",
];
const eligible = `json_extract(payload,'$.autoProcess.version')=1
 AND json_extract(payload,'$.autoProcess.revokedAt') IS NULL
 AND json_extract(payload,'$.autoProcess.state') IN ('queued','processing')
 AND state IN ('staged','validating','parsing','awaiting_confirmation')
 AND retention_until>b.stamp
 AND COALESCE(json_extract(payload,'$.status.modelJob.state'),'') NOT IN ('running','unknown')
 AND (json_extract(payload,'$.autoProcess.lease.until') IS NULL OR json_extract(payload,'$.autoProcess.lease.until')<=b.stamp)`;
export const queueSql = `WITH boundary AS(SELECT ? AS username,? AS stamp,? AS dayStart),
 target AS(SELECT id FROM auth_users WHERE username=(SELECT username FROM boundary)),
 owned AS(SELECT m.state,m.retention_until,CASE WHEN json_valid(m.payload) THEN m.payload ELSE '{}' END payload,
 CASE WHEN json_valid(m.payload) THEN 0 ELSE 1 END invalid_payload
 FROM material_intakes m JOIN target t ON m.owner_id=t.id WHERE (SELECT COUNT(*) FROM target)=1),
 usage AS(SELECT COUNT(CASE WHEN ${active} THEN 1 END) active,
 COALESCE(SUM(CASE WHEN json_extract(payload,'$.uploadedAt')>=b.dayStart THEN COALESCE(json_extract(payload,'$.uploadByteLength'),json_extract(payload,'$.byteLength')) ELSE 0 END),0) bytes FROM owned CROSS JOIN boundary b),
 runner AS(SELECT CASE WHEN json_valid(payload) THEN payload ELSE '{}' END payload FROM workbench_snapshot WHERE id='automatic-upload-runner:v1')
 SELECT (SELECT COUNT(*) FROM target) accountMatchedCount,
 CASE WHEN substr((SELECT stamp FROM boundary),1,10)=date('now') THEN 1 ELSE 0 END clockUtcDayMatches,
 (SELECT COUNT(*) FROM owned) ownedIntakeCount,(SELECT COALESCE(SUM(invalid_payload),0) FROM owned) invalidPayloadCount,
 (SELECT active FROM usage) activeCount,(SELECT bytes FROM usage) utcDayBytes,
 5 activeLimit,104857600 byteLimit,104592 sampleBytes,
 CASE WHEN (SELECT active FROM usage)>=5 THEN 1 ELSE 0 END activeWouldReject,
 CASE WHEN (SELECT bytes FROM usage)+104592>104857600 THEN 1 ELSE 0 END bytesWouldReject,
 CASE WHEN (SELECT active FROM usage)>=5 OR (SELECT bytes FROM usage)+104592>104857600 THEN 1 ELSE 0 END sampleWouldReject,
 ${states.map((state) => `(SELECT COUNT(*) FROM owned WHERE json_extract(payload,'$.autoProcess.version')=1 AND json_extract(payload,'$.autoProcess.state')='${state}') auto_${state}`).join(",\n")},
 (SELECT COUNT(*) FROM owned WHERE json_extract(payload,'$.autoProcess.version')=1 AND COALESCE(json_extract(payload,'$.autoProcess.state'),'') NOT IN (${states.map((s) => `'${s}'`).join(",")})) auto_unrecognized,
 (SELECT COUNT(*) FROM owned CROSS JOIN boundary b WHERE ${eligible}) eligibleCandidateCount,
 (SELECT COUNT(*) FROM owned CROSS JOIN boundary b WHERE ${eligible} AND json_extract(payload,'$.autoProcess.state')='queued') eligibleQueuedCount,
 (SELECT COUNT(*) FROM runner) globalRunnerLeaseCount,
 CASE WHEN EXISTS(SELECT 1 FROM runner WHERE json_extract(payload,'$.schemaVersion')='automatic-upload-runner-v1' AND julianday(json_extract(payload,'$.until'))>julianday((SELECT stamp FROM boundary))) THEN 1 ELSE 0 END globalRunnerLeaseActive,
 (SELECT COUNT(*) FROM runner WHERE COALESCE(json_extract(payload,'$.schemaVersion'),'')<>'automatic-upload-runner-v1' OR julianday(json_extract(payload,'$.until')) IS NULL) globalRunnerLeaseMalformedCount`;
const bits = [
  "clockUtcDayMatches",
  "activeWouldReject",
  "bytesWouldReject",
  "sampleWouldReject",
  "globalRunnerLeaseActive",
];
const counts = [
  "accountMatchedCount",
  "ownedIntakeCount",
  "invalidPayloadCount",
  "activeCount",
  "utcDayBytes",
  "activeLimit",
  "byteLimit",
  "sampleBytes",
  ...states.map((s) => `auto_${s}`),
  "auto_unrecognized",
  "eligibleCandidateCount",
  "eligibleQueuedCount",
  "globalRunnerLeaseCount",
  "globalRunnerLeaseMalformedCount",
];
class SafeFailure extends Error {}
const stop = (code) => {
  throw new SafeFailure(code);
};
export async function queuePreflight(env, fetchImpl, now = new Date()) {
  const report = {
    scope: "fixed-queue-preflight-20261017",
    status: "failed",
    code: "UNAVAILABLE",
    queryCount: 0,
    httpStatus: null,
  };
  try {
    if (
      env.GITHUB_ACTIONS !== "true" ||
      env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      env.GITHUB_REF !== "refs/heads/codex/diagnose-intake-quota-20261017" ||
      !env.RUNNER_TEMP ||
      !env.CLOUDFLARE_API_TOKEN
    )
      stop("RUNNER_SCOPE_REQUIRED");
    if (!["provest", "provestx"].includes(env.DIAGNOSTIC_USERNAME))
      stop("INPUT_INVALID");
    const stamp = now.toISOString();
    report.queryCount = 1;
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(30000),
        headers: {
          Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          sql: queueSql,
          params: [
            env.DIAGNOSTIC_USERNAME,
            stamp,
            stamp.slice(0, 10) + "T00:00:00.000Z",
          ],
        }),
      });
    } catch {
      stop("REQUEST_UNAVAILABLE");
    }
    if (
      !Number.isInteger(response.status) ||
      response.status < 100 ||
      response.status > 599
    )
      stop("RESPONSE_INVALID");
    report.httpStatus = response.status;
    if ([401, 403].includes(response.status)) stop("PERMISSION_DENIED");
    if (!response.ok) stop("HTTP_ERROR");
    let body;
    try {
      body = await response.json();
    } catch {
      stop("RESPONSE_INVALID");
    }
    if (
      body?.success !== true ||
      !Array.isArray(body.result) ||
      body.result.length !== 1 ||
      body.result[0]?.success !== true
    )
      stop("QUERY_REJECTED");
    const result = body.result[0];
    if (result.meta?.rows_written !== 0 || result.meta?.changed_db !== false)
      stop("READ_ONLY_UNCONFIRMED");
    const row = result.results?.[0];
    if (
      !Array.isArray(result.results) ||
      result.results.length !== 1 ||
      !row ||
      Object.keys(row).length !== bits.length + counts.length ||
      !bits.every((k) => row[k] === 0 || row[k] === 1) ||
      !counts.every((k) => Number.isSafeInteger(row[k]) && row[k] >= 0)
    )
      stop("STRUCTURE_INVALID");
    if (row.accountMatchedCount !== 1) stop("ACCOUNT_NOT_UNIQUE");
    Object.assign(report, {
      status: "success",
      code: "FIXED_QUEUE_CAPACITY_READ",
      counts: Object.fromEntries(counts.map((k) => [k, row[k]])),
      checks: Object.fromEntries(bits.map((k) => [k, row[k] === 1])),
      readOnly: { rowsWritten: 0, changedDb: false },
    });
  } catch (error) {
    report.code = error instanceof SafeFailure ? error.message : "UNAVAILABLE";
  }
  return report;
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const report = await queuePreflight(process.env, globalThis.fetch);
  if (report.status !== "success" || !report.checks?.clockUtcDayMatches)
    process.exitCode = 1;
  try {
    const output = JSON.stringify(report, null, 2) + "\n";
    if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_TEMP) {
      const file = path.join(
        process.env.RUNNER_TEMP,
        "queue-preflight-20261017",
        "structure.json",
      );
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, output);
    }
    console.log(output);
  } catch {
    console.log('{"status":"failed","code":"OUTPUT_UNAVAILABLE"}');
    process.exitCode = 1;
  }
}
