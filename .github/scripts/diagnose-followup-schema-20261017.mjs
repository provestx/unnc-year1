// Fixed runner-only SELECT. No source/answer rows, DDL, model calls or writes.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query";
export const migrationSha256 =
  "71be3a308dae3d55fa571ce62abb8153f409152ff0e4e877b69802cdd6165caf";
export const zeroUuid = "00000000-0000-0000-0000-000000000000";
const objects = [
  ["private_learning_sessions", "table", "sessionsMatch"],
  ["private_learning_mastery", "table", "masteryMatch"],
  ["private_learning_operations", "table", "operationsMatch"],
  ["private_learning_history", "index", "historyIndexMatch"],
  [
    "private_learning_operations_immutable_replace",
    "trigger",
    "immutableReplaceMatch",
  ],
  [
    "private_learning_operations_immutable_update",
    "trigger",
    "immutableUpdateMatch",
  ],
  [
    "private_learning_operations_immutable_delete",
    "trigger",
    "immutableDeleteMatch",
  ],
];
export const passedSql = `SELECT 1 found FROM private_learning_sessions
  WHERE owner_id=? AND json_extract(payload,'$.mode')='drill'
  AND json_extract(payload,'$.guided.basis.sessionId')=?
  AND json_extract(payload,'$.guided.basis.answerId')=?
  AND json_extract(payload,'$.guided.state')='passed' LIMIT 1`;
export const basesSql = `SELECT s.session_id AS sessionId,
  json_extract(m.payload,'$.answerId') AS answerId
  FROM private_learning_mastery m JOIN private_learning_sessions s
  ON s.owner_id=m.owner_id AND s.session_id=m.session_id
  WHERE m.owner_id=? AND json_extract(m.payload,'$.mastery')!='掌握'
  AND COALESCE(json_extract(s.payload,'$.mode'),'mastery')='mastery'
  AND NOT EXISTS(SELECT 1 FROM private_learning_sessions done WHERE done.owner_id=m.owner_id
    AND json_extract(done.payload,'$.mode')='drill' AND json_extract(done.payload,'$.guided.state')='passed'
    AND json_extract(done.payload,'$.guided.basis.sessionId')=s.session_id
    AND json_extract(done.payload,'$.guided.basis.answerId')=json_extract(m.payload,'$.answerId'))
  ORDER BY s.updated_at DESC,s.session_id,m.mastery_key LIMIT 20`;
const normalize = (sql) =>
  sql
    .replace(/--[^\n]*/g, "")
    .replace(/\s+/gu, "")
    .replace(/;$/u, "")
    .toLowerCase();
const digest = (value) => createHash("sha256").update(value).digest("hex");
export const schemaSql = `WITH expected(name,kind,ddl) AS (VALUES ${objects.map(() => "(?,?,?)").join(",")}),
actual AS (SELECT name,type,lower(replace(replace(replace(replace(sql,' ',''),char(9),''),char(13),''),char(10),'')) normalized
  FROM sqlite_schema WHERE name IN (SELECT name FROM expected)),
probe AS (SELECT '{"mode":"drill","guided":{"basis":{"sessionId":"${zeroUuid}","answerId":"${zeroUuid}"},"questionId":"synthetic","prompt":"Synthetic?","state":"needs_correction"},"grade":{"keyPoints":["Synthetic only"]}}' payload)
SELECT
${objects.map(([name, , flag]) => `  COALESCE(MAX(CASE WHEN e.name='${name}' AND a.type=e.kind AND a.normalized=e.ddl THEN 1 ELSE 0 END),0) AS ${flag}`).join(",\n")},
  CASE WHEN (SELECT json_extract(payload,'$.mode')='drill' AND json_extract(payload,'$.guided.basis.sessionId')='${zeroUuid}' AND json_extract(payload,'$.guided.basis.answerId')='${zeroUuid}' AND json_extract(payload,'$.guided.questionId')='synthetic' AND json_extract(payload,'$.guided.prompt')='Synthetic?' AND json_extract(payload,'$.guided.state')='needs_correction' AND json_extract(payload,'$.grade.keyPoints[0]')='Synthetic only' FROM probe) AND COALESCE(json_extract('{}','$.mode'),'mastery')='mastery' THEN 1 ELSE 0 END AS jsonLiteralPaths,
  (SELECT COUNT(*) FROM expected) AS expectedObjectCount,
  (SELECT COUNT(*) FROM actual) AS actualObjectCount,
  (SELECT COUNT(*) FROM (${passedSql})) AS passedProbeCount,
  (SELECT COUNT(*) FROM (${basesSql})) AS basesProbeCount
FROM expected e LEFT JOIN actual a ON a.name=e.name`;
export function fixedSchemaRequest() {
  const migration = fs.readFileSync(
    new URL(
      "../../90-System/workbench/cloud/migrations/0009-private-learning.sql",
      import.meta.url,
    ),
    "utf8",
  );
  if (digest(migration) !== migrationSha256) stop("LOCAL_SCHEMA_MISMATCH");
  const statements = migration.match(/CREATE[\s\S]*?(?=\nCREATE|$)/g) ?? [];
  const params = [],
    hashes = {};
  for (const [name, kind] of objects) {
    const statement = statements.find((sql) =>
      new RegExp(`^CREATE\\s+${kind}\\s+${name}\\b`, "i").test(sql),
    );
    if (!statement) stop("LOCAL_SCHEMA_MISMATCH");
    const normalized = normalize(statement);
    params.push(name, kind, normalized);
    hashes[name] = digest(normalized);
  }
  params.push(zeroUuid, zeroUuid, zeroUuid, zeroUuid);
  return { body: { sql: schemaSql, params }, hashes };
}
const flags = [...objects.map(([, , flag]) => flag), "jsonLiteralPaths"];
const counts = [
  "expectedObjectCount",
  "actualObjectCount",
  "passedProbeCount",
  "basesProbeCount",
];
class SafeFailure extends Error {}
const stop = (code) => {
  throw new SafeFailure(code);
};
export async function followupSchemaPreflight(env, fetchImpl) {
  const report = {
    scope: "fixed-followup-schema-20261017",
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
      env.DIAGNOSTIC_MODE !== "followup-schema" ||
      !env.RUNNER_TEMP ||
      !env.CLOUDFLARE_API_TOKEN
    )
      stop("RUNNER_SCOPE_REQUIRED");
    const request = fixedSchemaRequest();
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
        body: JSON.stringify(request.body),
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
      expectedMigrationSha256: migrationSha256,
      expectedNormalizedDdlSha256: request.hashes,
      allPredicatesPass:
        flags.every((key) => row[key] === 1) &&
        row.expectedObjectCount === 7 &&
        row.actualObjectCount === 7 &&
        row.passedProbeCount === 0 &&
        row.basesProbeCount === 0,
      readOnly: { rowsWritten: 0, changedDb: false },
    });
    report.status = "success";
    report.code = "FIXED_FOLLOWUP_SCHEMA_READ";
  } catch (error) {
    report.code = error instanceof SafeFailure ? error.message : "UNAVAILABLE";
  }
  return report;
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const report = await followupSchemaPreflight(process.env, globalThis.fetch);
  if (report.status !== "success" || !report.allPredicatesPass)
    process.exitCode = 1;
  try {
    const output = JSON.stringify(report, null, 2) + "\n";
    if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_TEMP) {
      const file = path.join(
        process.env.RUNNER_TEMP,
        "followup-schema-20261017",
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
