// One fixed SELECT: no task execution, model call, DDL, or data writes.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query";
// Only these local constants enter SQL; no environment/input/data interpolation.
const intent = {
  version: 1,
  state: "queued",
  enabled: true,
  revoked: false,
  label: "中文处理队列",
};
export const processingSql = `WITH fixture AS (
  SELECT '${JSON.stringify({ autoProcess: intent })}' AS payload,
    '${JSON.stringify(intent)}' AS compact
)
SELECT
  CASE WHEN json_extract(payload,'$.autoProcess')=compact THEN 1 ELSE 0 END AS jsonSubtreeMatchesJs,
  CASE WHEN typeof(json_extract(payload,'$.autoProcess'))='text' THEN 1 ELSE 0 END AS jsonSubtreeIsText,
  CASE WHEN COALESCE(json_extract('{}','$.autoProcess'),'null')='null' THEN 1 ELSE 0 END AS absentIntentIsNullString,
  CASE WHEN COALESCE(json_extract('{"autoProcess":null}','$.autoProcess'),'null')='null' THEN 1 ELSE 0 END AS nullIntentIsNullString,
  CASE WHEN typeof(json_extract(payload,'$.autoProcess.enabled'))='integer' AND json_extract(payload,'$.autoProcess.enabled')=1 THEN 1 ELSE 0 END AS jsonTrueIsIntegerOne,
  CASE WHEN typeof(json_extract(payload,'$.autoProcess.revoked'))='integer' AND json_extract(payload,'$.autoProcess.revoked')=0 THEN 1 ELSE 0 END AS jsonFalseIsIntegerZero,
  CASE WHEN typeof(json_extract(payload,'$.autoProcess.version'))='integer' AND json_extract(payload,'$.autoProcess.version')=1 THEN 1 ELSE 0 END AS jsonVersionIsInteger,
  CASE WHEN '2026-10-17T00:00:00.000Z'<'2026-10-17T00:00:01.000Z' AND julianday('2026-10-17T00:00:00.000Z')<julianday('2026-10-17T00:00:01.000Z') THEN 1 ELSE 0 END AS isoDateOrderValid,
  CASE WHEN julianday('2026-10-17T00:00:00.001Z')>julianday('2026-10-17T00:00:00.000Z') THEN 1 ELSE 0 END AS isoMillisecondsOrderValid,
  CASE WHEN typeof(julianday('now'))='real' AND julianday('now') IS NOT NULL THEN 1 ELSE 0 END AS currentJulianDayValid,
  (SELECT COUNT(*) FROM pragma_table_info('workbench_snapshot') WHERE name IN ('id','payload')) AS snapshotRequiredColumnCount,
  (SELECT COUNT(*) FROM material_intakes) AS intakeRowCount,
  (SELECT COUNT(*) FROM material_intakes WHERE COALESCE(json_valid(payload),0)<>1) AS intakeInvalidJsonRowCount
FROM fixture`;
const flags = [
  "jsonSubtreeMatchesJs",
  "jsonSubtreeIsText",
  "absentIntentIsNullString",
  "nullIntentIsNullString",
  "jsonTrueIsIntegerOne",
  "jsonFalseIsIntegerZero",
  "jsonVersionIsInteger",
  "isoDateOrderValid",
  "isoMillisecondsOrderValid",
  "currentJulianDayValid",
];
const counts = [
  "snapshotRequiredColumnCount",
  "intakeRowCount",
  "intakeInvalidJsonRowCount",
];
class SafeFailure extends Error {}
const stop = (code) => {
  throw new SafeFailure(code);
};
export async function d1ProcessingPreflight(env, fetchImpl) {
  const report = {
    scope: "fixed-d1-processing-predicates-20261017",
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
        body: JSON.stringify({ sql: processingSql }),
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
      Object.keys(row).length !== flags.length + counts.length ||
      !flags.every((key) => row[key] === 0 || row[key] === 1) ||
      !counts.every((key) => Number.isSafeInteger(row[key]) && row[key] >= 0) ||
      row.snapshotRequiredColumnCount > 2 ||
      row.intakeInvalidJsonRowCount > row.intakeRowCount
    )
      stop("STRUCTURE_INVALID");
    const checks = Object.fromEntries(
      flags.map((key) => [key, row[key] === 1]),
    );
    const totals = Object.fromEntries(counts.map((key) => [key, row[key]]));
    Object.assign(report, {
      checks,
      counts: totals,
      allPredicatesPass:
        flags.every((key) => row[key] === 1) &&
        row.snapshotRequiredColumnCount === 2 &&
        row.intakeInvalidJsonRowCount === 0,
      readOnly: { rowsWritten: 0, changedDb: false },
    });
    report.status = "success";
    report.code = "FIXED_D1_PROCESSING_READ";
  } catch (error) {
    report.code = error instanceof SafeFailure ? error.message : "UNAVAILABLE";
  }
  return report;
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const report = await d1ProcessingPreflight(process.env, globalThis.fetch);
  if (report.status !== "success" || !report.allPredicatesPass)
    process.exitCode = 1;
  try {
    const output = JSON.stringify(report, null, 2) + "\n";
    if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_TEMP) {
      const file = path.join(
        process.env.RUNNER_TEMP,
        "d1-processing-20261017",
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
