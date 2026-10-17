// Prepared for review only: this new case needs new user authorization to run.
// Two fixed read-only telemetry POSTs: key discovery, then dry aggregate query.
// Never tail/save a query, change logging, call the app/AI, or print raw logs.
// Official keys/query schemas checked 2026-10-17; both require the existing
// Workers Observability Write permission. Do not add or expand token privileges.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/workers/observability/telemetry";
export const logTimeframe = Object.freeze({
  from: Date.parse("2026-10-17T15:11:28Z"),
  to: Date.parse("2026-10-17T15:11:31Z"),
});
// Context from the fixed D1 proof, not fabricated telemetry filter fields:
// logExecutionFailure does not log these UUIDs. Matching is time/Worker/route.
export const logTarget = Object.freeze({
  operationId: "a3aa5212-4178-4e1f-9656-b313fcbbd9b0",
  attemptId: "89b30b27-566f-4c99-ac6c-ef45332aaa27",
});
const fields = Object.freeze({
  service: "$metadata.service",
  trigger: "$metadata.trigger",
  message: "$metadata.message",
});
const worker = "unncstudy-workbench";
const triggerPattern =
  "^POST (?:https://unncstudy[.]online)?/api/local/v2/learning/grade$";
const messagePattern =
  '^\\{"step":"model_execution","phase":"response_validation",';
const stages = new Set([
  "outer_json",
  "usage",
  "settlement",
  "envelope",
  "inner_json",
  "business",
  "output_bound",
]);
const codes = new Set([
  "AUTH_REQUIRED",
  "FORBIDDEN",
  "NOT_FOUND",
  "INVALID_INPUT",
  "REVISION_CONFLICT",
  "IDEMPOTENCY_CONFLICT",
  "UPLOAD_REQUIRED",
  "UNSAFE_OUTPUT",
  "MODEL_DISABLED",
  "USAGE_LIMIT",
  "RECLAIMED",
  "UNAVAILABLE",
  "SOURCE_UNAVAILABLE",
  "GRADE_UNCERTAIN",
]);
const reasons = new Set([
  "json_structure",
  "json_size",
  "json_depth",
  "json_duplicate_key",
  "json_number",
  "json_root",
  "response_encoding",
  "envelope_root_fields",
  "envelope_model",
  "envelope_metadata",
  "envelope_choices",
  "envelope_choice_fields",
  "envelope_finish",
  "envelope_message",
  "envelope_message_fields",
  "envelope_reasoning",
  "envelope_tools",
  "envelope_content",
  "output_structure",
  "output_bound",
  "forbidden_text",
  "business_schema",
  "business_course",
  "business_title",
  "evidence_blank",
  "evidence_page",
  "evidence_excerpt",
  "evidence_unit",
  "business_confidence",
  "business_task",
  "business_deadline",
  "business_question",
  "visual_schema",
  "visual_context",
  "visual_pages",
]);
const logKeys = new Set([
  "step",
  "phase",
  "code",
  "status",
  "validationStage",
  "reason",
  "schemaPath",
  "schemaIssue",
]);
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const boundedString = (v) =>
  typeof v === "string" && v.length > 0 && v.length <= 1000;
class SafeFailure extends Error {}
const stop = (code) => {
  throw new SafeFailure(code);
};
function diagnostic(message) {
  if (typeof message !== "string" || message.length > 8192)
    stop("LOG_SCHEMA_UNCONFIRMED");
  let row;
  try {
    row = JSON.parse(message);
  } catch {
    stop("LOG_SCHEMA_UNCONFIRMED");
  }
  // The source uses JSON.stringify. This also rejects duplicate/escaped keys;
  // never salvage a prefix, accept unknown fields, or echo malformed content.
  if (
    !object(row) ||
    JSON.stringify(row) !== message ||
    Object.keys(row).some((k) => !logKeys.has(k)) ||
    row.step !== "model_execution" ||
    row.phase !== "response_validation" ||
    !boundedString(row.code)
  )
    stop("LOG_SCHEMA_UNCONFIRMED");
  if (
    Object.hasOwn(row, "status") &&
    (!Number.isInteger(row.status) || row.status < 100 || row.status > 599)
  )
    stop("LOG_SCHEMA_UNCONFIRMED");
  for (const key of ["validationStage", "reason", "schemaPath", "schemaIssue"])
    if (Object.hasOwn(row, key) && !boundedString(row[key]))
      stop("LOG_SCHEMA_UNCONFIRMED");
  return {
    phase: "response_validation",
    code: codes.has(row.code) ? row.code : "unknown",
    validationStage:
      row.validationStage === undefined
        ? "none"
        : stages.has(row.validationStage)
          ? row.validationStage
          : "unknown",
    reason:
      row.reason === undefined
        ? "none"
        : reasons.has(row.reason)
          ? row.reason
          : "unknown",
  };
}
const filter = (name, operation, value) => ({
  key: fields[name],
  type: "string",
  operation,
  value,
});
export async function gradeValidationLog(env, fetchImpl) {
  const report = {
    scope: "fixed-grade-validation-log-20261017",
    status: "failed",
    code: "UNAVAILABLE",
    requestCount: 0,
    checks: [],
  };
  try {
    if (
      env.GITHUB_ACTIONS !== "true" ||
      env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      env.GITHUB_REF !== "refs/heads/codex/diagnose-intake-quota-20261017" ||
      env.DIAGNOSTIC_MODE !== "grade-validation-log" ||
      !env.RUNNER_TEMP
    )
      stop("RUNNER_SCOPE_REQUIRED");
    const token = env.CLOUDFLARE_API_TOKEN;
    if (typeof token !== "string" || !token) stop("TOKEN_UNAVAILABLE");
    const post = async (route, label, body) => {
      if (report.requestCount >= 2 || !["keys", "query"].includes(route))
        stop("REQUEST_LIMIT");
      const check = { stage: label, httpStatus: null };
      report.checks.push(check);
      report.requestCount++;
      let response;
      try {
        response = await fetchImpl(`${endpoint}/${route}`, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(20000),
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(body),
        });
      } catch {
        stop("TELEMETRY_UNAVAILABLE");
      }
      if (
        !Number.isInteger(response.status) ||
        response.status < 100 ||
        response.status > 599
      )
        stop("TELEMETRY_SHAPE_UNKNOWN");
      check.httpStatus = response.status;
      if ([401, 403].includes(response.status)) stop("PERMISSION_DENIED");
      if (!response.ok) stop("TELEMETRY_HTTP_FAILED");
      let envelope;
      try {
        envelope = await response.json();
      } catch {
        stop("TELEMETRY_JSON_INVALID");
      }
      if (!object(envelope) || envelope.success !== true)
        stop("TELEMETRY_SHAPE_UNKNOWN");
      return envelope.result;
    };
    const keys = await post("keys", "keys", {
      from: logTimeframe.from,
      to: logTimeframe.to,
      limit: 10,
      filters: [filter("service", "eq", worker)],
      keyNeedle: {
        value: "^\\$metadata[.](?:service|trigger|message)$",
        isRegex: true,
        matchCase: false,
      },
    });
    if (
      !Array.isArray(keys) ||
      keys.length > 10 ||
      keys.some(
        (row) =>
          !object(row) ||
          typeof row.key !== "string" ||
          row.key.length > 200 ||
          !["string", "number", "boolean"].includes(row.type),
      )
    )
      stop("TELEMETRY_SHAPE_UNKNOWN");
    report.confirmedKeyCount = Object.values(fields).filter(
      (key) =>
        keys.filter((row) => row.key === key && row.type === "string")
          .length === 1,
    ).length;
    if (report.confirmedKeyCount !== 3) stop("REQUIRED_KEYS_UNCONFIRMED");
    const result = await post("query", "validation-aggregate", {
      queryId: "unnc-grade-validation-20261017",
      timeframe: logTimeframe,
      dry: true,
      chartType: "aggregate",
      ignoreSeries: true,
      limit: 2,
      view: "calculations",
      parameters: {
        filterCombination: "and",
        limit: 2,
        filters: [
          filter("service", "eq", worker),
          filter("trigger", "regex", triggerPattern),
          filter("message", "regex", messagePattern),
        ],
        calculations: [{ operator: "count", alias: "eventCount" }],
        groupBys: [{ type: "string", value: fields.message }],
      },
    });
    if (!object(result) || !object(result.run) || result.run.dry !== true)
      stop("QUERY_DRY_UNCONFIRMED");
    if (result.run.status !== "COMPLETED") stop("QUERY_NOT_COMPLETE");
    if (!Array.isArray(result.calculations) || result.calculations.length !== 1)
      stop("QUERY_AGGREGATES_UNKNOWN");
    const calculation = result.calculations[0];
    if (
      !object(calculation) ||
      calculation.alias !== "eventCount" ||
      !Array.isArray(calculation.aggregates)
    )
      stop("QUERY_AGGREGATES_UNKNOWN");
    if (calculation.aggregates.length !== 1)
      stop(
        calculation.aggregates.length === 0
          ? "LOG_NOT_FOUND"
          : "LOG_NOT_UNIQUE",
      );
    const aggregate = calculation.aggregates[0];
    if (
      !object(aggregate) ||
      aggregate.count !== 1 ||
      aggregate.value !== 1 ||
      aggregate.sampleInterval !== 1
    )
      stop("SINGLE_UNSAMPLED_LOG_UNCONFIRMED");
    if (
      !Array.isArray(aggregate.groups) ||
      aggregate.groups.length !== 1 ||
      aggregate.groups[0]?.key !== fields.message
    )
      stop("QUERY_AGGREGATES_UNKNOWN");
    const parsed = diagnostic(aggregate.groups[0].value);
    report.status = "completed";
    report.code = "FIXED_GRADE_VALIDATION_LOG_READ";
    report.matchedLogCount = 1;
    report.unsampledLogCount = 1;
    report.diagnostic = parsed;
    report.uuidCorrelationVerified = false;
  } catch (error) {
    report.code =
      error instanceof SafeFailure ? error.message : "TELEMETRY_UNAVAILABLE";
  }
  return report;
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const report = await gradeValidationLog(process.env, globalThis.fetch);
  if (report.status !== "completed") process.exitCode = 1;
  try {
    const output = JSON.stringify(report, null, 2) + "\n";
    if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_TEMP) {
      const file = path.join(
        process.env.RUNNER_TEMP,
        "grade-validation-log-20261017",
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
