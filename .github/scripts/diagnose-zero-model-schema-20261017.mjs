// One fixed schema SELECT: no user data, task execution, model call, or writes.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query";
// Only fixed schema metadata is read; SQL and user rows never leave D1.
export const schemaSql = `WITH schema_rows AS (
  SELECT lower(replace(replace(replace(replace(sql,' ',''),char(9),''),char(13),''),char(10),'')) AS normalized
  FROM sqlite_schema WHERE type='table' AND name='ai_daily_usage'
), summary AS (
  SELECT COUNT(*) AS tableCount, COALESCE(MAX(normalized),'') AS ddl FROM schema_rows
), cols AS (
  SELECT name,lower(type) AS type,"notnull" AS required,pk FROM pragma_table_info('ai_daily_usage')
)
SELECT
  CASE WHEN tableCount=1 AND instr(ddl,'reserved_cost_microsintegernotnullcheck(reserved_cost_micros>=0)')>0 AND (SELECT COUNT(*) FROM cols WHERE name='reserved_cost_micros' AND type='integer' AND required=1 AND pk=0)=1 THEN 1 ELSE 0 END AS reservedCostConstraint,
  CASE WHEN tableCount=1 AND instr(ddl,'charged_cost_microsintegercheck(charged_cost_microsbetween0andreserved_cost_micros)')>0 AND (SELECT COUNT(*) FROM cols WHERE name='charged_cost_micros' AND type='integer' AND required=0 AND pk=0)=1 THEN 1 ELSE 0 END AS chargedCostConstraint,
  CASE WHEN tableCount=1 AND instr(ddl,'statetextnotnullcheck(statein(''prepared'',''reserved'',''sent'',''settled'',''unknown'',''not_sent'',''imported''))')>0 AND (SELECT COUNT(*) FROM cols WHERE name='state' AND type='text' AND required=1 AND pk=0)=1 THEN 1 ELSE 0 END AS stateConstraint,
  CASE WHEN tableCount=1 AND instr(ddl,'check(state!=''settled''orcharged_cost_microsisnotnull)')>0 THEN 1 ELSE 0 END AS settledRequiresCharge,
  CASE WHEN tableCount=1 AND instr(ddl,'questionsintegernotnullcheck(questionsbetween0and1000)')>0 AND (SELECT COUNT(*) FROM cols WHERE name='questions' AND type='integer' AND required=1 AND pk=0)=1 THEN 1 ELSE 0 END AS questionsConstraint,
  CASE WHEN tableCount=1 AND instr(ddl,'attempt_idtextprimarykeynotnull')>0 AND (SELECT COUNT(*) FROM cols WHERE name='attempt_id' AND type='text' AND required=1 AND pk=1)=1 THEN 1 ELSE 0 END AS attemptKeyConstraint,
  CASE WHEN tableCount=1 AND (SELECT COUNT(*) FROM cols WHERE (name='day' AND type='text' AND required=1 AND pk=0) OR (name='principal_key' AND type='text' AND required=1 AND pk=0) OR (name='purpose' AND type='text' AND required=1 AND pk=0) OR (name='request_hash' AND type='text' AND required=1 AND pk=0) OR (name='budget_binding' AND type='text' AND required=0 AND pk=0) OR (name='reserved_at' AND type='text' AND required=0 AND pk=0) OR (name='sent_at' AND type='text' AND required=0 AND pk=0) OR (name='settled_at' AND type='text' AND required=0 AND pk=0) OR (name='result_hash' AND type='text' AND required=0 AND pk=0))=9 AND instr(ddl,'purposetextnotnullcheck(purposein(''practice'',''upload''))')>0 AND instr(ddl,'check(length(day)=10andlength(request_hash)=64)')>0 THEN 1 ELSE 0 END AS remainingColumnsMatch,
  tableCount,
  (length(ddl)-length(replace(ddl,'check(','')))/6 AS checkCount,
  (SELECT COUNT(*) FROM cols) AS columnCount
FROM summary`;
const flags = [
  "reservedCostConstraint",
  "chargedCostConstraint",
  "stateConstraint",
  "settledRequiresCharge",
  "questionsConstraint",
  "attemptKeyConstraint",
  "remainingColumnsMatch",
];
const counts = ["tableCount", "checkCount", "columnCount"];
class SafeFailure extends Error {}
const stop = (code) => {
  throw new SafeFailure(code);
};
export async function zeroModelSchemaPreflight(env, fetchImpl) {
  const report = {
    scope: "fixed-zero-model-schema-20261017",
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
        body: JSON.stringify({ sql: schemaSql }),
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
      !counts.every((key) => Number.isSafeInteger(row[key]) && row[key] >= 0)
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
        row.tableCount === 1 &&
        row.checkCount === 7 &&
        row.columnCount === 14,
      readOnly: { rowsWritten: 0, changedDb: false },
    });
    report.status = "success";
    report.code = "FIXED_ZERO_MODEL_SCHEMA_READ";
  } catch (error) {
    report.code = error instanceof SafeFailure ? error.message : "UNAVAILABLE";
  }
  return report;
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const report = await zeroModelSchemaPreflight(process.env, globalThis.fetch);
  if (report.status !== "success" || !report.allPredicatesPass)
    process.exitCode = 1;
  try {
    const output = JSON.stringify(report, null, 2) + "\n";
    if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_TEMP) {
      const file = path.join(
        process.env.RUNNER_TEMP,
        "zero-model-schema-20261017",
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
