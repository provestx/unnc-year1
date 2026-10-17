// Fixed runner-only SELECT for the newly authorized retest; no AI or writes.
// Reuse the reviewed aggregate/redaction contract without widening the old scope.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  acceptanceSql as previousSql,
  fixedParams as previousParams,
  guidedAcceptance as previousRead,
} from "./diagnose-guided-acceptance-20261017.mjs";

// Filled only from the new session returned by the legitimate frontend.
// A missing binding stops before network; no environment-provided target/SQL.
export const targetBinding = Object.freeze({
  sessionId: "d3a1d691-7f7a-4fd3-b316-e294b8d00bee",
  questionId: "PRIVATE-aedcf7eb0b302556-2",
});
export const fixedParams = Object.freeze([
  "provestx",
  "4da6a7b9b63bc39bfa889d0d92c9f63403a3d83bc63060e97a7107e59734def0",
  "2026-10-17T09:53:00.000Z",
  "2026-10-18T00:00:00.000Z",
  "2026-10-17T08:00:00.000Z",
  "2026-10-17T09:53:00.000Z",
  targetBinding.sessionId,
  targetBinding.questionId,
  "2681bf10-43ad-4e69-86ef-25c8183de307",
]);
const oldBoundary =
  "WITH boundary AS (SELECT ? username,? source_hash,? since,? until),";
const newBoundary =
  "WITH boundary AS (SELECT ? username,? source_hash,? since,? until,? old_since,? old_until,? expected_session,? expected_question,? old_expected_session),";
const oldGate = "gate AS (SELECT 1 ok WHERE (SELECT COUNT(*) FROM owners)=1";
const newGate = `fixed_target AS (SELECT s.* FROM mastery_matches s,boundary b
  WHERE s.session_id=b.expected_session
  AND json_array_length(s.payload,'$.source.selection.questionIds')=1
  AND json_extract(s.payload,'$.source.selection.questionIds[0]')=b.expected_question
  AND json_array_length(s.payload,'$.source.questions')=1
  AND json_extract(s.payload,'$.source.questions[0].questionId')=b.expected_question),
gate AS (SELECT 1 ok WHERE (SELECT COUNT(*) FROM fixed_target)=1 AND (SELECT COUNT(*) FROM owners)=1`;
const oldAmounts =
  "amounts AS (SELECT day,purpose,state,reserved_cost_micros,charged_cost_micros,";
const newAmounts = `old_sessions AS (SELECT s.* FROM private_learning_sessions s JOIN versions v
  ON s.owner_id=v.owner_id AND json_extract(s.payload,'$.source.selection.materialVersionId')=v.version_id
  JOIN boundary b ON s.created_at>=b.old_since AND s.created_at<b.old_until
  WHERE COALESCE(json_extract(s.payload,'$.mode'),'mastery')='mastery'
    AND s.session_id=b.old_expected_session),
old_calls AS (SELECT c.* FROM private_learning_model_calls c JOIN old_sessions s
  ON c.owner_id=s.owner_id AND c.session_id=s.session_id),
old_usage AS (SELECT a.* FROM ai_daily_usage a JOIN old_sessions s
  ON a.principal_key='native:'||s.owner_id AND
  (a.attempt_id=json_extract(s.payload,'$.job.attemptId') OR EXISTS(
    SELECT 1 FROM old_calls c WHERE c.session_id=s.session_id AND c.attempt_id=a.attempt_id))),
amounts AS (SELECT day,purpose,state,reserved_cost_micros,charged_cost_micros,`;
const oldSelect = "SELECT\n  (SELECT COUNT(*) FROM owners) ownerCount,";
const newSelect = `SELECT
  (SELECT COUNT(*) FROM fixed_target) fixedTargetMatchCount,
  (SELECT COUNT(*) FROM old_sessions) oldMasterySessionCount,
  (SELECT COUNT(*) FROM old_sessions WHERE json_extract(payload,'$.job.state')='unknown'
    AND json_extract(payload,'$.job.delivery')='possibly_sent') oldUnknownSessionCount,
  (SELECT COUNT(*) FROM old_calls) oldModelCallCount,
  (SELECT COUNT(*) FROM old_calls WHERE state='unknown') oldUnknownCallCount,
  (SELECT COUNT(*) FROM old_usage) oldUsageRecordCount,
  (SELECT COUNT(*) FROM old_usage WHERE state='unknown' AND charged_cost_micros IS NULL) oldUnknownUsageCount,
  (SELECT COALESCE(SUM(reserved_cost_micros),0) FROM old_usage WHERE state='unknown') oldUnknownReservedMicros,
  (SELECT COUNT(*) FROM owners) ownerCount,`;
function fixedReplace(source, from, to) {
  if (source.split(from).length !== 2)
    throw new Error("FIXED_QUERY_TEMPLATE_CHANGED");
  return source.replace(from, to);
}
export const acceptanceSql = [
  [oldBoundary, newBoundary],
  [oldGate, newGate],
  [oldAmounts, newAmounts],
  [oldSelect, newSelect],
].reduce((sql, [from, to]) => fixedReplace(sql, from, to), previousSql);
const extraKeys = [
  "fixedTargetMatchCount",
  "oldMasterySessionCount",
  "oldUnknownSessionCount",
  "oldModelCallCount",
  "oldUnknownCallCount",
  "oldUsageRecordCount",
  "oldUnknownUsageCount",
  "oldUnknownReservedMicros",
];
const safeCount = (value) => Number.isSafeInteger(value) && value >= 0;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const baseFailure = (code) => ({
  scope: "fixed-guided-retest-20261017",
  status: "failed",
  code,
  queryCount: 0,
  httpStatus: null,
});
export function summarizeRetest(report, extras) {
  const result = { ...report, scope: "fixed-guided-retest-20261017" };
  if (report.code !== "FIXED_GUIDED_ACCEPTANCE_READ") return result;
  if (!extras || extras.fixedTargetMatchCount !== 1) {
    delete result.totals;
    delete result.checks;
    result.code = "TARGET_NOT_UNIQUE_DETAILS_SKIPPED";
    result.allPredicatesPass = false;
    return result;
  }
  result.code = "FIXED_GUIDED_RETEST_READ";
  result.totals = { ...report.totals, ...extras };
  result.checks = {
    ...report.checks,
    fixedNewSingleQuestionSession: extras.fixedTargetMatchCount === 1,
    oldUnknownPreserved:
      extras.oldMasterySessionCount === 1 &&
      extras.oldUnknownSessionCount === 1 &&
      extras.oldModelCallCount === 1 &&
      extras.oldUnknownCallCount === 1 &&
      extras.oldUsageRecordCount === 1 &&
      extras.oldUnknownUsageCount === 1 &&
      extras.oldUnknownReservedMicros === 1000000,
  };
  result.allPredicatesPass = Object.values(result.checks).every(Boolean);
  result.semantics = {
    ...report.semantics,
    newAuthorizationWindowSeparate: true,
    oldUnknownIncludedOnlyInSeparatePreservationCounts: true,
  };
  return result;
}
export async function guidedRetest(env, fetchImpl) {
  if (env.DIAGNOSTIC_MODE !== "guided-retest")
    return baseFailure("RUNNER_SCOPE_REQUIRED");
  if (
    !uuid.test(targetBinding.sessionId || "") ||
    typeof targetBinding.questionId !== "string" ||
    targetBinding.questionId.length < 1 ||
    targetBinding.questionId.length > 120
  )
    return baseFailure("TARGET_BINDING_REQUIRED");
  let extras;
  const report = await previousRead(
    { ...env, DIAGNOSTIC_MODE: "guided-acceptance" },
    async (url, options) => {
      const body = JSON.parse(options.body);
      if (
        body.sql !== previousSql ||
        JSON.stringify(body.params) !== JSON.stringify(previousParams)
      )
        throw new Error("FIXED_QUERY_TEMPLATE_CHANGED");
      const response = await fetchImpl(url, {
        ...options,
        body: JSON.stringify({ sql: acceptanceSql, params: fixedParams }),
      });
      if (!response.ok || [401, 403].includes(response.status)) return response;
      let payload;
      try {
        payload = await response.json();
      } catch {
        return {
          ...response,
          json: async () => {
            throw new Error("RESPONSE_INVALID");
          },
        };
      }
      const row = payload?.result?.[0]?.results?.[0];
      if (
        row &&
        extraKeys.every((key) => Object.hasOwn(row, key) && safeCount(row[key]))
      ) {
        extras = Object.fromEntries(extraKeys.map((key) => [key, row[key]]));
        const redacted = { ...row };
        for (const key of extraKeys) delete redacted[key];
        payload = {
          ...payload,
          result: [
            {
              ...payload.result[0],
              results: [redacted, ...payload.result[0].results.slice(1)],
            },
            ...payload.result.slice(1),
          ],
        };
      }
      return {
        status: response.status,
        ok: response.ok,
        json: async () => payload,
      };
    },
  );
  return summarizeRetest(report, extras);
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const report = await guidedRetest(process.env, globalThis.fetch);
  if (report.status !== "success") process.exitCode = 1;
  try {
    const output = JSON.stringify(report, null, 2) + "\n";
    if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_TEMP) {
      const file = path.join(
        process.env.RUNNER_TEMP,
        "guided-retest-20261017",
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
