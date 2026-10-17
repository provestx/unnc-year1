// Fixed runner-only aggregate SELECT for the published performance acceptance.
// Reuse reviewed runner/redaction checks; no AI, writes, retries or free SQL.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  acceptanceSql as previousSql,
  fixedParams as previousParams,
  guidedRetest as previousRead,
} from "./diagnose-guided-retest-20261017.mjs";

export const targetBinding = Object.freeze({
  sessionId: "326387be-51ef-4ef5-a262-8a22db602366",
  questionId: "PRIVATE-aedcf7eb0b302556-2",
});
export const fixedParams = Object.freeze([
  "provestx",
  "4da6a7b9b63bc39bfa889d0d92c9f63403a3d83bc63060e97a7107e59734def0",
  "2026-10-17T15:07:00.000Z",
  "2026-10-17T16:00:00.000Z",
  "2026-10-17T08:00:00.000Z",
  "2026-10-17T13:10:00.000Z",
  targetBinding.sessionId,
  targetBinding.questionId,
  "2681bf10-43ad-4e69-86ef-25c8183de307",
  "d3a1d691-7f7a-4fd3-b316-e294b8d00bee",
  "1402c217b560df651a556e42ac2cc1e0fa35758e95a9b5c841eadbdd09c1005e",
  "f6038179-5cec-4837-838f-7de83f891f53",
  "2026-10-17T15:07:42.176Z",
]);
function fixedReplace(source, from, to) {
  if (source.split(from).length !== 2)
    throw new Error("FIXED_QUERY_TEMPLATE_CHANGED");
  return source.replace(from, to);
}
const sourceMatch = (alias) =>
  `json_extract(${alias},'$.source.fingerprint')=b.expected_fingerprint
    AND json_extract(${alias},'$.source.selection.materialVersionId')=b.expected_version
    AND json_array_length(${alias},'$.source.selection.questionIds')=1
    AND json_extract(${alias},'$.source.selection.questionIds[0]')=b.expected_question
    AND json_array_length(${alias},'$.source.questions')=1
    AND json_extract(${alias},'$.source.questions[0].questionId')=b.expected_question`;
const stepCalls = `step_evidence AS (
  SELECT 'mastery' step,o.* FROM original_evidence o
  UNION ALL SELECT 'dontKnow' step,o.* FROM drill_evidence o
    WHERE json_array_length(o.evidence,'$.session.answers')=1
      AND json_extract(o.evidence,'$.session.guided.state')='needs_correction'
  UNION ALL SELECT 'supplement' step,o.* FROM drill_evidence o
    WHERE json_array_length(o.evidence,'$.session.answers')=2
      AND json_extract(o.evidence,'$.session.guided.state')='passed'),
step_calls AS (SELECT e.step,c.* FROM calls c JOIN step_evidence e
  ON c.owner_id=e.owner_id AND c.session_id=e.session_id
  AND c.attempt_id=json_extract(e.evidence,'$.session.job.attemptId')
  AND json_extract(c.payload,'$.start.operationId')=e.operation_id),
window_calls AS (SELECT c.* FROM private_learning_model_calls c
  JOIN owners o ON o.id=c.owner_id
  JOIN private_learning_sessions s ON s.owner_id=c.owner_id AND s.session_id=c.session_id
  JOIN boundary b WHERE (json_extract(c.payload,'$.start.startedAt')>=b.since
    AND json_extract(c.payload,'$.start.startedAt')<b.until)
    OR (s.created_at>=b.since AND s.created_at<b.until)),
window_usage AS (SELECT a.* FROM ai_daily_usage a JOIN owners o
  ON a.principal_key='native:'||o.id JOIN boundary b WHERE
  (a.reserved_at>=b.since AND a.reserved_at<b.until)
  OR (a.sent_at>=b.since AND a.sent_at<b.until)
  OR EXISTS(SELECT 1 FROM window_calls c WHERE c.attempt_id=a.attempt_id)),
`;
const perStepSql = ["mastery", "dontKnow", "supplement"]
  .flatMap((step) => [
    `(SELECT CASE WHEN COUNT(*)=1 AND COUNT(CASE WHEN a.state='settled'
      AND a.charged_cost_micros IS NOT NULL THEN 1 END)=1
      THEN SUM(a.charged_cost_micros) ELSE NULL END FROM usage a JOIN step_calls c
      ON c.attempt_id=a.attempt_id WHERE c.step='${step}') ${step}SettledCostMicros`,
    `(SELECT CASE WHEN COUNT(*)=1 AND COUNT(CASE WHEN json_type(payload,'$.result.durationMs')='integer'
      AND json_extract(payload,'$.result.durationMs')>=0 THEN 1 END)=1
      THEN SUM(json_extract(payload,'$.result.durationMs')) ELSE NULL END
      FROM step_calls WHERE step='${step}') ${step}DurationMs`,
  ])
  .join(",\n  ");
const additionalSql = `(SELECT COUNT(*) FROM calls c JOIN mastery s ON c.session_id=s.session_id) masteryModelCallCount,
  (SELECT COUNT(*) FROM calls c JOIN drill s ON c.session_id=s.session_id) drillModelCallCount,
  (SELECT COUNT(*) FROM step_calls WHERE step='dontKnow') dontKnowModelCallCount,
  (SELECT COUNT(*) FROM step_calls WHERE step='supplement') supplementModelCallCount,
  (SELECT COALESCE(SUM(questions),0) FROM usage) usageQuestionCount,
  (SELECT COUNT(*) FROM usage WHERE questions!=1) nonSingleQuestionUsageCount,
  (SELECT COUNT(*) FROM window_calls WHERE attempt_id NOT IN (SELECT attempt_id FROM calls)) foreignWindowCallCount,
  (SELECT COUNT(*) FROM window_usage WHERE attempt_id NOT IN (SELECT attempt_id FROM usage)) foreignWindowUsageCount,
  (SELECT COUNT(*) FROM window_calls) newWindowModelCallCount,
  (SELECT COUNT(*) FROM window_usage) newWindowUsageCount,
  (SELECT COUNT(*) FROM sessions s,boundary b WHERE ${sourceMatch("s.payload")}) sourceFingerprintMatchCount,
  (SELECT COUNT(*) FROM sessions s,boundary b
    WHERE json_extract(s.payload,'$.source.selection.materialVersionId')=b.expected_version) sourceVersionMatchCount,
  (SELECT COUNT(*) FROM fixed_target s,boundary b WHERE s.created_at=b.expected_created) exactCreatedMatchCount,
  (SELECT COUNT(*) FROM step_evidence e,boundary b
    WHERE ${sourceMatch("json_extract(e.evidence,'$.session')")}) auditSourceMatchCount,
  (SELECT COUNT(*) FROM calls WHERE json_extract(payload,'$.result.billing')='reported'
    AND json_type(payload,'$.result.usage')='object') reportedCallCount,
  (SELECT MAX(CASE WHEN json_type(payload,'$.result.durationMs')='integer'
    AND json_extract(payload,'$.result.durationMs')>=0 THEN json_extract(payload,'$.result.durationMs') END)
    FROM calls) modelDurationMsMaximum,
  (SELECT CAST(ROUND((julianday(json_extract(e.payload,'$.result.finishedAt'))-julianday(b.since))*86400000) AS INTEGER)
    FROM executions e,boundary b) executionFinishedAfterWindowStartMs,
  ${perStepSql},`;
export const acceptanceSql = [
  [
    "? second_old_session,? expected_fingerprint),",
    "? second_old_session,? expected_fingerprint,? expected_version,? expected_created),",
  ],
  [
    "WHERE r.committed_at IS NOT NULL AND r.revoked_at IS NULL),",
    "WHERE r.committed_at IS NOT NULL AND r.revoked_at IS NULL AND v.version_id=b.expected_version),",
  ],
  [
    "WHERE s.session_id=b.expected_session\n  AND json_extract(s.payload,'$.source.fingerprint')=b.expected_fingerprint",
    "WHERE s.session_id=b.expected_session AND s.created_at=b.expected_created\n  AND json_extract(s.payload,'$.source.selection.materialVersionId')=b.expected_version\n  AND json_extract(s.payload,'$.source.fingerprint')=b.expected_fingerprint",
  ],
  [
    "amounts AS (SELECT day,purpose,state,",
    stepCalls + "amounts AS (SELECT day,purpose,state,",
  ],
  [
    "SELECT\n  (SELECT COUNT(*) FROM fixed_target) fixedTargetMatchCount,",
    "SELECT\n  " +
      additionalSql +
      "\n  (SELECT COUNT(*) FROM fixed_target) fixedTargetMatchCount,",
  ],
].reduce((sql, [from, to]) => fixedReplace(sql, from, to), previousSql);
const countKeys = [
  "masteryModelCallCount",
  "drillModelCallCount",
  "dontKnowModelCallCount",
  "supplementModelCallCount",
  "usageQuestionCount",
  "nonSingleQuestionUsageCount",
  "foreignWindowCallCount",
  "foreignWindowUsageCount",
  "newWindowModelCallCount",
  "newWindowUsageCount",
  "sourceFingerprintMatchCount",
  "sourceVersionMatchCount",
  "exactCreatedMatchCount",
  "auditSourceMatchCount",
  "reportedCallCount",
];
const stepKeys = ["mastery", "dontKnow", "supplement"].flatMap((step) => [
  `${step}SettledCostMicros`,
  `${step}DurationMs`,
]);
const nullableKeys = [
  ...stepKeys,
  "modelDurationMsMaximum",
  "executionFinishedAfterWindowStartMs",
];
const safeCount = (value) => Number.isSafeInteger(value) && value >= 0;
const validExtras = (row) =>
  row &&
  countKeys.every((key) => Object.hasOwn(row, key) && safeCount(row[key])) &&
  nullableKeys.every(
    (key) =>
      Object.hasOwn(row, key) && (row[key] === null || safeCount(row[key])),
  );
const extraKeys = [...countKeys, ...nullableKeys];
const scope = "fixed-performance-acceptance-20261017";
const errorBuckets = [
  [
    "permission",
    /not authorized|unauthori[sz]ed|permission denied|not permitted|authentication|access denied/i,
  ],
  [
    "bind",
    /\bbind(?:ing)?s?\b|bound parameter|parameter (?:count|number|index)|incorrect number of bindings/i,
  ],
  [
    "schema",
    /no such (?:table|column|function)|unknown (?:table|column)|ambiguous column name|(?:table|column).*(?:does not exist|not found)/i,
  ],
  ["syntax", /syntax error|incomplete input|unrecognized token|misuse of/i],
  [
    "complexity",
    /too many|expression tree|parser stack|query (?:is )?too complex|statement (?:is )?too long|exceed(?:s|ed)?.*(?:limit|maximum)|SQLITE_(?:TOOBIG|NOMEM)/i,
  ],
];
// Raw messages are used only inside this classifier, never returned or logged.
function summarizeQueryErrors(payload) {
  const errors = payload?.errors;
  if (!Array.isArray(errors) || errors.length < 1 || errors.length > 20)
    return {
      bodyState: "unrecognized",
      numericCodes: [],
      buckets: { other: 1 },
    };
  const numericCodes = new Set();
  const buckets = {};
  for (const error of errors) {
    if (
      Number.isSafeInteger(error?.code) &&
      error.code >= 0 &&
      error.code <= 999999999
    )
      numericCodes.add(error.code);
    const text =
      typeof error?.message === "string" && error.message.length <= 8192
        ? error.message
        : "";
    const bucket =
      errorBuckets.find(([, pattern]) => pattern.test(text))?.[0] ?? "other";
    buckets[bucket] = (buckets[bucket] ?? 0) + 1;
  }
  return {
    bodyState: "parsed",
    numericCodes: [...numericCodes].sort((a, b) => a - b),
    buckets,
  };
}
async function queryErrors(response) {
  try {
    return summarizeQueryErrors(await response.json());
  } catch {
    return {
      bodyState: "unavailable",
      numericCodes: [],
      buckets: { other: 1 },
    };
  }
}
export async function performanceAcceptance(env, fetchImpl) {
  if (env.DIAGNOSTIC_MODE !== "performance-acceptance")
    return {
      scope,
      status: "failed",
      code: "RUNNER_SCOPE_REQUIRED",
      queryCount: 0,
      httpStatus: null,
    };
  if (
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(
      targetBinding.sessionId,
    ) ||
    typeof targetBinding.questionId !== "string" ||
    targetBinding.questionId.length < 1 ||
    targetBinding.questionId.length > 120 ||
    fixedParams[6] !== targetBinding.sessionId ||
    fixedParams[7] !== targetBinding.questionId
  )
    return {
      scope,
      status: "failed",
      code: "TARGET_BINDING_REQUIRED",
      queryCount: 0,
      httpStatus: null,
    };
  let extras, queryError;
  const report = await previousRead(
    { ...env, DIAGNOSTIC_MODE: "guided-retest" },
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
      if ([401, 403].includes(response.status)) return response;
      if (!response.ok) {
        if (response.status === 400) queryError = await queryErrors(response);
        return response;
      }
      let payload;
      try {
        payload = await response.json();
      } catch {
        return {
          status: response.status,
          ok: response.ok,
          json: async () => {
            throw new Error("RESPONSE_INVALID");
          },
        };
      }
      const row = payload?.result?.[0]?.results?.[0];
      if (validExtras(row)) {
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
  const result = { ...report, scope };
  if (report.code === "HTTP_ERROR" && report.httpStatus === 400 && queryError)
    result.queryError = queryError;
  if (report.code !== "FIXED_GUIDED_TEMP13_ACCEPTANCE_READ") return result;
  result.code = "FIXED_PERFORMANCE_ACCEPTANCE_READ";
  result.totals = { ...report.totals, ...extras };
  const previousChecks = { ...report.checks };
  delete previousChecks.exactlyThreeSuccessfulCalls;
  delete previousChecks.platformLimitsPreserved;
  const t = result.totals;
  result.checks = {
    ...previousChecks,
    exactNewQuestionAndSource:
      t.sourceFingerprintMatchCount === 2 &&
      t.sourceVersionMatchCount === 2 &&
      t.exactCreatedMatchCount === 1 &&
      t.auditSourceMatchCount === 3,
    currentNativeCallsByStep:
      report.checks.exactlyThreeSuccessfulCalls &&
      t.masteryModelCallCount === 1 &&
      t.drillModelCallCount === 2 &&
      t.dontKnowModelCallCount === 1 &&
      t.supplementModelCallCount === 1 &&
      t.reportedCallCount === 3 &&
      stepKeys.every((key) => t[key] !== null),
    questionsAndPerCallBounded:
      t.usageQuestionCount === 3 &&
      t.nonSingleQuestionUsageCount === 0 &&
      t.maximumReservedMicros <= 1000000 &&
      t.invalidAcceptanceBudgetCount === 0,
    noUnfamiliarOwnerCalls:
      t.foreignWindowCallCount === 0 &&
      t.foreignWindowUsageCount === 0 &&
      t.newWindowModelCallCount === 3 &&
      t.newWindowUsageCount === 3,
    temporaryCumulativeWaiver: t.clockDayMatches === 1,
  };
  result.allPredicatesPass = Object.values(result.checks).every(Boolean);
  const previousSemantics = { ...report.semantics };
  delete previousSemantics.temporary13CeilingIsHistoricalAcceptanceBoundary;
  delete previousSemantics.currentConfiguredLimitMustBeReadSeparately;
  result.semantics = {
    ...previousSemantics,
    cumulativeMoneyAndQuestionsTemporarilyWaived: true,
    nativeDontKnowUsesModelInCurrentContract: true,
    legacyPr84ZeroModelPathIsSeparate: true,
    threeCallsIsThisFixedAcceptanceFlowNotPlatformCap: true,
    foreignCountsCoverOnlyFixedOwnerWindow: true,
    perStepDurationIsLedgerTimeNotBrowserLatency: true,
    storedSourceEvidenceComparedNotNewObjectRead: true,
    executionFinishedTimeIsModelResultNotReceiptIdentityCompletion: true,
  };
  return result;
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const report = await performanceAcceptance(process.env, globalThis.fetch);
  if (report.status !== "success") process.exitCode = 1;
  try {
    const output = JSON.stringify(report, null, 2) + "\n";
    if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_TEMP) {
      const file = path.join(
        process.env.RUNNER_TEMP,
        "performance-acceptance-20261017",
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
