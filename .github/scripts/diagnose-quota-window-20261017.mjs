// One fixed SELECT: no task execution, model call, DDL, or data writes.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query";
// Fixed timestamps match the reviewed server-side automatic expiry helper.
const start = 1792247537;
const end = 1792281600;
export const quotaWindowSql = `SELECT
  CASE WHEN typeof(unixepoch('now'))='integer' THEN 1 ELSE 0 END AS currentEpochIsInteger,
  CASE WHEN unixepoch('2026-10-17T14:32:17.000Z')=${start} THEN 1 ELSE 0 END AS fixedStartMatches,
  CASE WHEN unixepoch('2026-10-18T00:00:00.000Z')=${end} THEN 1 ELSE 0 END AS fixedEndMatches,
  CASE WHEN ${end-1}>=${start} AND ${end-1}<${end} THEN 1 ELSE 0 END AS beforeEndActive,
  CASE WHEN NOT (${end}>=${start} AND ${end}<${end}) THEN 1 ELSE 0 END AS atEndInactive,
  CASE WHEN NOT (${end+1}>=${start} AND ${end+1}<${end}) THEN 1 ELSE 0 END AS afterEndInactive,
  CASE WHEN unixepoch('now')>=${start} AND unixepoch('now')<${end} THEN 1 ELSE 0 END AS currentlyActive,
  ${end-start} AS windowDurationSeconds`;
const flags = ["currentEpochIsInteger", "fixedStartMatches", "fixedEndMatches", "beforeEndActive", "atEndInactive", "afterEndInactive", "currentlyActive"];
const counts = ["windowDurationSeconds"];
class SafeFailure extends Error {}
const stop = (code) => {
  throw new SafeFailure(code);
};
export async function quotaWindowPreflight(env, fetchImpl) {
  const report = {
    scope: "fixed-quota-expiry-predicates-20261017",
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
        body: JSON.stringify({ sql: quotaWindowSql }),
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
      row.windowDurationSeconds !== end-start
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
        row.windowDurationSeconds === end-start,
      readOnly: { rowsWritten: 0, changedDb: false },
    });
    report.status = "success";
    report.code = "FIXED_QUOTA_EXPIRY_READ";
  } catch (error) {
    report.code = error instanceof SafeFailure ? error.message : "UNAVAILABLE";
  }
  return report;
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const report = await quotaWindowPreflight(process.env, globalThis.fetch);
  if (report.status !== "success" || !report.allPredicatesPass)
    process.exitCode = 1;
  try {
    const output = JSON.stringify(report, null, 2) + "\n";
    if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_TEMP) {
      const file = path.join(
        process.env.RUNNER_TEMP,
        "quota-window-20261017",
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
