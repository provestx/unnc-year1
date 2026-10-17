// Fixed runner-only aggregate SELECT. Never sends AI or changes production data.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query";
export const fixedParams = Object.freeze([
  "provestx",
  "4da6a7b9b63bc39bfa889d0d92c9f63403a3d83bc63060e97a7107e59734def0",
  "2026-10-17T08:00:00.000Z",
  "2026-10-18T00:00:00.000Z",
]);
const pointsValid = (
  answer,
) => `json_type(${answer},'$.grade.keyPoints')='array'
  AND json_array_length(${answer},'$.grade.keyPoints') BETWEEN 1 AND 3
  AND NOT EXISTS(SELECT 1 FROM json_each(${answer},'$.grade.keyPoints') p
    WHERE p.type!='text' OR length(trim(p.value)) NOT BETWEEN 1 AND 300)`;
const jobEnum = (
  alias,
) => `COALESCE((SELECT CASE WHEN json_extract(payload,'$.job.state') IN
  ('queued','running','validated','complete','failed','unknown','cancelled')
  THEN json_extract(payload,'$.job.state') ELSE 'none' END FROM ${alias}),'none')`;
const executionEnums = {
  executionState: [
    "state",
    [
      "claimed",
      "reserved",
      "dispatch_intent",
      "captured",
      "complete",
      "not_sent",
      "unknown",
    ],
  ],
  executionFailurePhase: [
    "failurePhase",
    [
      "send_authorization",
      "identity_revalidation",
      "image_policy",
      "transport",
      "response_read",
      "response_validation",
      "capture_persist",
      "ledger_finish",
      "receipt_identity",
    ],
  ],
  executionOutcome: [
    "result.outcome",
    ["succeeded", "invalid_response", "failed", "timeout"],
  ],
  executionCode: [
    "result.code",
    [
      "AUTH_REQUIRED",
      "FORBIDDEN",
      "NOT_FOUND",
      "INVALID_INPUT",
      "REVISION_CONFLICT",
      "IDEMPOTENCY_CONFLICT",
      "UPLOAD_REQUIRED",
      "UNSAFE_OUTPUT",
      "MODEL_DISABLED",
      "RECLAIMED",
      "UNAVAILABLE",
    ],
  ],
  executionBilling: ["result.billing", ["reported", "unknown", "not_sent"]],
};
const executionEnumSql = Object.entries(executionEnums)
  .map(
    ([alias, [field, values]]) =>
      `COALESCE((SELECT CASE WHEN json_extract(payload,'$.${field}') IS NULL THEN 'none'
    WHEN json_extract(payload,'$.${field}') IN (${values.map((v) => `'${v}'`).join(",")})
    THEN json_extract(payload,'$.${field}') ELSE 'unrecognized' END FROM executions),'none') ${alias}`,
  )
  .join(",\n  ");
export const acceptanceSql = `WITH boundary AS (SELECT ? username,? source_hash,? since,? until),
owners AS (SELECT id FROM auth_users u,boundary b WHERE u.username=b.username),
versions AS (SELECT DISTINCT v.version_id,r.owner_id FROM material_versions v
  JOIN material_upload_receipts r ON r.version_id=v.version_id JOIN owners u ON u.id=r.owner_id
  JOIN boundary b ON v.server_hash=b.source_hash
  WHERE r.committed_at IS NOT NULL AND r.revoked_at IS NULL),
matched AS (SELECT s.* FROM private_learning_sessions s JOIN versions v
  ON s.owner_id=v.owner_id AND json_extract(s.payload,'$.source.selection.materialVersionId')=v.version_id
  JOIN boundary b ON s.created_at>=b.since AND s.created_at<b.until),
mastery_matches AS (SELECT * FROM matched WHERE COALESCE(json_extract(payload,'$.mode'),'mastery')='mastery'),
drill_matches AS (SELECT * FROM matched WHERE json_extract(payload,'$.mode')='drill'),
gate AS (SELECT 1 ok WHERE (SELECT COUNT(*) FROM owners)=1 AND (SELECT COUNT(*) FROM versions)=1
  AND (SELECT COUNT(*) FROM mastery_matches)=1 AND (SELECT COUNT(*) FROM drill_matches) BETWEEN 0 AND 1
  AND (SELECT COUNT(*) FROM matched)=1+(SELECT COUNT(*) FROM drill_matches)),
mastery AS (SELECT s.* FROM mastery_matches s,gate),
drill AS (SELECT s.* FROM drill_matches s,gate WHERE
  json_extract(s.payload,'$.guided.basis.sessionId')=(SELECT session_id FROM mastery)
  AND json_extract(s.payload,'$.guided.basis.answerId')=(SELECT json_extract(payload,'$.answers[0].answerId') FROM mastery)),
sessions AS (SELECT * FROM mastery UNION ALL SELECT * FROM drill),
original_answers AS (SELECT a.value payload FROM mastery s,json_each(s.payload,'$.answers') a),
corrective_answers AS (SELECT a.key answer_index,a.value payload FROM drill s,json_each(s.payload,'$.answers') a),
operations AS (SELECT o.* FROM private_learning_operations o JOIN sessions s
  ON o.owner_id=s.owner_id AND o.session_id=s.session_id),
original_evidence AS (SELECT o.* FROM operations o JOIN mastery s ON s.session_id=o.session_id
  WHERE o.route='grade.complete'),
drill_evidence AS (SELECT o.* FROM operations o JOIN drill s ON s.session_id=o.session_id
  WHERE o.route='grade.complete'),
mastery_evidence AS (SELECT e.value payload FROM original_evidence o,json_each(o.evidence,'$.mastery') e),
current_mastery AS (SELECT m.* FROM private_learning_mastery m JOIN mastery s
  ON m.owner_id=s.owner_id AND m.session_id=s.session_id),
calls AS (SELECT c.* FROM private_learning_model_calls c JOIN sessions s
  ON c.owner_id=s.owner_id AND c.session_id=s.session_id),
usage AS (SELECT a.* FROM ai_daily_usage a JOIN sessions s ON a.principal_key='native:'||s.owner_id
  AND (a.attempt_id=json_extract(s.payload,'$.job.attemptId')
    OR EXISTS(SELECT 1 FROM calls c WHERE c.session_id=s.session_id AND c.attempt_id=a.attempt_id))),
executions AS (SELECT e.payload,s.payload session_payload,s.updated_at session_updated_at
  FROM workbench_snapshot e JOIN mastery s
    ON e.id='stage2-budget:execution.'||s.owner_id||'.'||json_extract(s.payload,'$.job.operationId')
  WHERE json_valid(e.payload)),
amounts AS (SELECT day,purpose,state,reserved_cost_micros,charged_cost_micros,
  CASE WHEN state IN ('reserved','sent','unknown') THEN reserved_cost_micros
    WHEN state='settled' THEN charged_cost_micros ELSE 0 END committed FROM ai_daily_usage)
SELECT
  (SELECT COUNT(*) FROM owners) ownerCount,(SELECT COUNT(*) FROM versions) sourceCount,
  (SELECT COUNT(*) FROM mastery_matches) masterySessionCount,
  (SELECT COUNT(*) FROM drill_matches) drillSessionCount,
  (SELECT COUNT(*) FROM matched) totalSessionCount,
  (SELECT COUNT(*) FROM drill) drillBasisMatchCount,
  ${jobEnum("mastery")} masteryJobState,${jobEnum("drill")} drillJobState,
  COALESCE((SELECT CASE WHEN json_extract(payload,'$.job.delivery') IN ('not_sent','possibly_sent','returned')
    THEN json_extract(payload,'$.job.delivery') ELSE 'none' END FROM mastery),'none') masteryJobDelivery,
  COALESCE((SELECT CASE WHEN json_extract(payload,'$.guided.state') IN ('answering','needs_correction','passed')
    THEN json_extract(payload,'$.guided.state') ELSE 'none' END FROM drill),'none') guidedState,
  (SELECT COUNT(*) FROM original_answers) originalAnswerCount,
  (SELECT COUNT(*) FROM original_answers WHERE json_extract(payload,'$.grade.verdict')='incorrect') originalIncorrectCount,
  (SELECT COUNT(*) FROM corrective_answers) correctiveAnswerCount,
  (SELECT COUNT(*) FROM corrective_answers WHERE answer_index=0 AND json_extract(payload,'$.text')='不会'
    AND json_extract(payload,'$.grade.verdict')='incorrect' AND ${pointsValid("payload")}) wontKnowGradedWithPointsCount,
  (SELECT COUNT(*) FROM corrective_answers WHERE answer_index=1 AND json_extract(payload,'$.grade.verdict')='correct'
    AND ${pointsValid("payload")}) correctSupplementWithPointsCount,
  COALESCE((SELECT json_array_length(payload,'$.grade.keyPoints') FROM corrective_answers WHERE answer_index=0),0) wontKnowPointCount,
  COALESCE((SELECT json_array_length(payload,'$.grade.keyPoints') FROM corrective_answers WHERE answer_index=1),0) passedPointCount,
  (SELECT COUNT(*) FROM operations) operationAuditCount,
  (SELECT COUNT(*) FROM original_evidence) originalGradeAuditCount,
  (SELECT COUNT(*) FROM drill_evidence) correctiveGradeAuditCount,
  (SELECT COUNT(*) FROM original_evidence e WHERE json_array_length(e.evidence,'$.session.answers')=1
    AND json_extract(e.evidence,'$.session.answers[0]')=(SELECT payload FROM original_answers)) originalAuditRetainedCount,
  (SELECT COUNT(*) FROM drill_evidence e WHERE json_extract(e.evidence,'$.session.guided.state')='needs_correction'
    AND json_array_length(e.evidence,'$.session.answers')=1
    AND json_extract(e.evidence,'$.session.answers[0]')=(SELECT payload FROM corrective_answers WHERE answer_index=0)) needsCorrectionAuditCount,
  (SELECT COUNT(*) FROM drill_evidence e WHERE json_extract(e.evidence,'$.session.guided.state')='passed'
    AND json_array_length(e.evidence,'$.session.answers')=2
    AND json_extract(e.evidence,'$.session.answers[0]')=(SELECT payload FROM corrective_answers WHERE answer_index=0)
    AND json_extract(e.evidence,'$.session.answers[1]')=(SELECT payload FROM corrective_answers WHERE answer_index=1)) passedAuditRetainedCount,
  (SELECT COUNT(*) FROM mastery_evidence) originalMasteryEvidenceCount,
  (SELECT COUNT(*) FROM current_mastery) currentMasteryCount,
  (SELECT COUNT(*) FROM current_mastery m JOIN mastery_evidence e ON m.payload=e.payload
    WHERE json_extract(m.payload,'$.mastery')='未掌握' AND json_extract(m.payload,'$.streak')=0) unchangedOriginalMasteryCount,
  (SELECT COALESCE(SUM(json_array_length(evidence,'$.mastery')),0) FROM drill_evidence) masteryWritesInDrillAuditCount,
  (SELECT COUNT(*) FROM calls) modelCallCount,
  (SELECT COUNT(*) FROM calls WHERE state='complete' AND json_extract(payload,'$.result.outcome')='succeeded') succeededCallCount,
  (SELECT COUNT(*) FROM calls WHERE state='pending') pendingCallCount,
  (SELECT COUNT(*) FROM calls WHERE state='unknown') unknownCallCount,
  (SELECT COUNT(*) FROM calls WHERE json_extract(payload,'$.result.billing')='not_sent') notSentCallCount,
  (SELECT COUNT(*) FROM calls WHERE json_extract(payload,'$.result.billing')='unknown') unknownBillingCallCount,
  (SELECT COUNT(*) FROM calls WHERE json_extract(payload,'$.result.outcome')='timeout') timeoutCallCount,
  (SELECT COUNT(*) FROM calls WHERE json_extract(payload,'$.result.outcome')='failed') transportFailedCallCount,
  (SELECT COUNT(*) FROM calls WHERE json_extract(payload,'$.result.outcome')='invalid_response') invalidResponseCallCount,
  (SELECT COUNT(*) FROM calls WHERE json_extract(payload,'$.result.outcome') IN ('failed','timeout','invalid_response')) failedCallCount,
  (SELECT CASE WHEN COUNT(*)>0 AND COUNT(CASE WHEN json_type(payload,'$.result.durationMs')='integer'
    AND json_extract(payload,'$.result.durationMs')>=0 THEN 1 END)=COUNT(*)
    THEN SUM(json_extract(payload,'$.result.durationMs')) ELSE NULL END FROM calls) modelDurationMsTotal,
  (SELECT COUNT(*) FROM calls WHERE json_extract(payload,'$.start.resource.kind')='learning_session'
    AND json_extract(payload,'$.start.resource.id')=session_id AND json_extract(payload,'$.start.ownerId')=owner_id
    AND json_extract(payload,'$.start.attemptId')=attempt_id) callIdentityMatchCount,
  (SELECT COUNT(*) FROM executions) executionRecordCount,
  (SELECT COUNT(*) FROM executions WHERE json_extract(payload,'$.attemptId')=json_extract(session_payload,'$.job.attemptId')
    AND json_extract(payload,'$.start.attemptId')=json_extract(session_payload,'$.job.attemptId')
    AND json_extract(payload,'$.start.operationId')=json_extract(session_payload,'$.job.operationId')
    AND json_extract(payload,'$.start.resource.id')=json_extract(session_payload,'$.sessionId')
    AND json_extract(payload,'$.start.ownerId')=json_extract(session_payload,'$.ownerId')) executionIdentityMatchCount,
  ${executionEnumSql},
  (SELECT COUNT(*) FROM executions WHERE json_type(payload,'$.start')='object') executionStartPresentCount,
  (SELECT COUNT(*) FROM executions WHERE json_type(payload,'$.result')='object') executionResultPresentCount,
  (SELECT COUNT(*) FROM executions WHERE json_type(payload,'$.receipt')='object') executionReceiptPresentCount,
  (SELECT COUNT(*) FROM executions WHERE json_type(payload,'$.receipt.capture')='object') executionCapturePresentCount,
  (SELECT COUNT(*) FROM executions WHERE json_type(payload,'$.result.usage')='object') executionUsagePresentCount,
  (SELECT COUNT(*) FROM executions WHERE json_type(payload,'$.result.providerRequestId')='text'
    AND length(json_extract(payload,'$.result.providerRequestId'))>0) executionProviderRequestIdPresentCount,
  (SELECT CASE WHEN json_type(payload,'$.result.providerHttpStatus')='integer'
    AND json_extract(payload,'$.result.providerHttpStatus') BETWEEN 100 AND 599
    THEN json_extract(payload,'$.result.providerHttpStatus') ELSE NULL END FROM executions) executionProviderHttpStatus,
  (SELECT CASE WHEN json_type(payload,'$.result.durationMs')='integer' AND json_extract(payload,'$.result.durationMs')>=0
    THEN json_extract(payload,'$.result.durationMs') ELSE NULL END FROM executions) executionDurationMs,
  (SELECT CAST(ROUND((julianday(json_extract(payload,'$.result.finishedAt'))-
    julianday(json_extract(payload,'$.start.startedAt')))*86400000) AS INTEGER) FROM executions) executionFinishAfterStartMs,
  (SELECT CAST(ROUND((julianday(json_extract(e.payload,'$.start.startedAt'))-
    julianday(a.reserved_at))*86400000) AS INTEGER) FROM executions e JOIN usage a
    ON a.attempt_id=json_extract(e.payload,'$.attemptId')) executionStartAfterReserveMs,
  (SELECT CAST(ROUND((julianday(session_updated_at)-julianday(json_extract(payload,'$.result.finishedAt')))*86400000) AS INTEGER)
    FROM executions) sessionUpdatedAfterExecutionMs,
  (SELECT COUNT(*) FROM usage) usageRecordCount,
  (SELECT COUNT(*) FROM usage WHERE purpose='practice') practiceUsageCount,
  (SELECT COUNT(*) FROM usage WHERE sent_at IS NOT NULL) sentUsageCount,
  (SELECT COUNT(*) FROM usage WHERE state='not_sent') notSentUsageCount,
  (SELECT COUNT(*) FROM usage WHERE state='prepared') preparedUsageCount,
  (SELECT COUNT(*) FROM usage WHERE state='reserved') reservedUsageCount,
  (SELECT COUNT(*) FROM usage WHERE state='sent') sentStateUsageCount,
  (SELECT COUNT(*) FROM usage WHERE state='settled') settledUsageCount,
  (SELECT COUNT(*) FROM usage WHERE state='unknown') unknownUsageCount,
  (SELECT COUNT(*) FROM usage WHERE state IN ('reserved','sent')) heldUsageCount,
  (SELECT COALESCE(SUM(reserved_cost_micros),0) FROM usage) totalReservedMicros,
  (SELECT COALESCE(MAX(reserved_cost_micros),0) FROM usage) maximumReservedMicros,
  (SELECT CASE WHEN COUNT(*)>0 AND COUNT(CASE WHEN state='settled' AND charged_cost_micros IS NOT NULL THEN 1 END)=COUNT(*)
    THEN SUM(charged_cost_micros) ELSE NULL END FROM usage) settledCostMicros,
  (SELECT COUNT(*) FROM usage WHERE day!='2026-10-17' OR reserved_cost_micros>1000000
    OR reserved_cost_micros<0 OR (state='settled' AND (charged_cost_micros IS NULL
      OR charged_cost_micros<0 OR charged_cost_micros>reserved_cost_micros))) invalidAcceptanceBudgetCount,
  (SELECT COALESCE(SUM(committed),0) FROM amounts WHERE day='2026-10-17') dailyCommittedMicros,
  (SELECT COALESCE(SUM(committed),0) FROM amounts WHERE substr(day,1,7)='2026-10') monthlyCommittedMicros,
  (SELECT COALESCE(SUM(committed),0) FROM amounts WHERE day='2026-10-17' AND purpose='practice') dailyPracticeCommittedMicros,
  CASE WHEN date('now','+8 hours')='2026-10-17' THEN 1 ELSE 0 END clockDayMatches`;
const countKeys = [
  "ownerCount",
  "sourceCount",
  "masterySessionCount",
  "drillSessionCount",
  "totalSessionCount",
  "drillBasisMatchCount",
  "originalAnswerCount",
  "originalIncorrectCount",
  "correctiveAnswerCount",
  "wontKnowGradedWithPointsCount",
  "correctSupplementWithPointsCount",
  "wontKnowPointCount",
  "passedPointCount",
  "operationAuditCount",
  "originalGradeAuditCount",
  "correctiveGradeAuditCount",
  "originalAuditRetainedCount",
  "needsCorrectionAuditCount",
  "passedAuditRetainedCount",
  "originalMasteryEvidenceCount",
  "currentMasteryCount",
  "unchangedOriginalMasteryCount",
  "masteryWritesInDrillAuditCount",
  "modelCallCount",
  "succeededCallCount",
  "pendingCallCount",
  "unknownCallCount",
  "notSentCallCount",
  "unknownBillingCallCount",
  "timeoutCallCount",
  "transportFailedCallCount",
  "invalidResponseCallCount",
  "failedCallCount",
  "callIdentityMatchCount",
  "executionRecordCount",
  "executionIdentityMatchCount",
  "executionStartPresentCount",
  "executionResultPresentCount",
  "executionReceiptPresentCount",
  "executionCapturePresentCount",
  "executionUsagePresentCount",
  "executionProviderRequestIdPresentCount",
  "usageRecordCount",
  "practiceUsageCount",
  "sentUsageCount",
  "notSentUsageCount",
  "preparedUsageCount",
  "reservedUsageCount",
  "sentStateUsageCount",
  "settledUsageCount",
  "unknownUsageCount",
  "heldUsageCount",
  "totalReservedMicros",
  "maximumReservedMicros",
  "invalidAcceptanceBudgetCount",
  "dailyCommittedMicros",
  "monthlyCommittedMicros",
  "dailyPracticeCommittedMicros",
];
const jobs = [
  "queued",
  "running",
  "validated",
  "complete",
  "failed",
  "unknown",
  "cancelled",
  "none",
];
const spec = Object.fromEntries(
  countKeys.map((key) => [key, (v) => Number.isSafeInteger(v) && v >= 0]),
);
spec.modelDurationMsTotal = spec.settledCostMicros = (v) =>
  v === null || (Number.isSafeInteger(v) && v >= 0);
spec.executionDurationMs = spec.modelDurationMsTotal;
for (const key of [
  "executionFinishAfterStartMs",
  "executionStartAfterReserveMs",
  "sessionUpdatedAfterExecutionMs",
])
  spec[key] = (v) =>
    v === null || (Number.isSafeInteger(v) && Math.abs(v) <= 86400000);
spec.executionProviderHttpStatus = (v) =>
  v === null || (Number.isInteger(v) && v >= 100 && v <= 599);
for (const [key, [, values]] of Object.entries(executionEnums))
  spec[key] = (v) => [...values, "none", "unrecognized"].includes(v);
spec.clockDayMatches = (v) => v === 0 || v === 1;
spec.masteryJobState = spec.drillJobState = (v) => jobs.includes(v);
spec.masteryJobDelivery = (v) =>
  ["not_sent", "possibly_sent", "returned", "none"].includes(v);
spec.guidedState = (v) =>
  ["answering", "needs_correction", "passed", "none"].includes(v);
class SafeFailure extends Error {}
const stop = (code) => {
  throw new SafeFailure(code);
};
export async function guidedAcceptance(env, fetchImpl) {
  const report = {
    scope: "fixed-guided-acceptance-20261017",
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
      env.DIAGNOSTIC_MODE !== "guided-acceptance" ||
      !env.RUNNER_TEMP ||
      !env.CLOUDFLARE_API_TOKEN
    )
      stop("RUNNER_SCOPE_REQUIRED");
    let response;
    report.queryCount = 1;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(30000),
        headers: {
          Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ sql: acceptanceSql, params: fixedParams }),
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
      Object.keys(row).length !== Object.keys(spec).length ||
      !Object.entries(spec).every(
        ([k, check]) => Object.hasOwn(row, k) && check(row[k]),
      )
    )
      stop("STRUCTURE_INVALID");
    report.readOnly = { rowsWritten: 0, changedDb: false };
    const scopeKeys = [
      "ownerCount",
      "sourceCount",
      "masterySessionCount",
      "drillSessionCount",
      "totalSessionCount",
    ];
    const scopeCounts = Object.fromEntries(scopeKeys.map((k) => [k, row[k]]));
    if (
      row.ownerCount !== 1 ||
      row.sourceCount !== 1 ||
      row.masterySessionCount !== 1 ||
      row.drillSessionCount > 1 ||
      row.totalSessionCount !== 1 + row.drillSessionCount
    ) {
      Object.assign(report, {
        status: "success",
        code: "TARGET_NOT_UNIQUE_DETAILS_SKIPPED",
        scopeCounts,
        allPredicatesPass: false,
      });
    } else {
      const totals = Object.fromEntries(
        Object.keys(spec).map((k) => [k, row[k]]),
      );
      const checks = {
        sourceAndBasisExact: row.drillBasisMatchCount === 1,
        originalWrongAuditRetained:
          row.originalAnswerCount === 1 &&
          row.originalIncorrectCount === 1 &&
          row.originalGradeAuditCount === 1 &&
          row.originalAuditRetainedCount === 1,
        wontKnowPointsAndCorrectionRetained:
          row.correctiveAnswerCount === 2 &&
          row.wontKnowGradedWithPointsCount === 1 &&
          row.correctSupplementWithPointsCount === 1 &&
          row.correctiveGradeAuditCount === 2 &&
          row.needsCorrectionAuditCount === 1 &&
          row.passedAuditRetainedCount === 1 &&
          row.guidedState === "passed",
        originalMasteryUnchanged:
          row.originalMasteryEvidenceCount === 1 &&
          row.currentMasteryCount === 1 &&
          row.unchangedOriginalMasteryCount === 1 &&
          row.masteryWritesInDrillAuditCount === 0,
        exactlyThreeSuccessfulCalls:
          row.modelCallCount === 3 &&
          row.succeededCallCount === 3 &&
          row.callIdentityMatchCount === 3 &&
          row.pendingCallCount === 0 &&
          row.unknownCallCount === 0 &&
          row.failedCallCount === 0 &&
          row.modelDurationMsTotal !== null,
        reservationsAndSettlementBounded:
          row.usageRecordCount === 3 &&
          row.practiceUsageCount === 3 &&
          row.sentUsageCount === 3 &&
          row.settledUsageCount === 3 &&
          row.unknownUsageCount === 0 &&
          row.heldUsageCount === 0 &&
          row.totalReservedMicros <= 3000000 &&
          row.maximumReservedMicros <= 1000000 &&
          row.settledCostMicros !== null &&
          row.settledCostMicros <= 3000000 &&
          row.invalidAcceptanceBudgetCount === 0,
        platformLimitsPreserved:
          row.clockDayMatches === 1 &&
          row.dailyCommittedMicros <= 10000000 &&
          row.monthlyCommittedMicros <= 100000000 &&
          row.dailyPracticeCommittedMicros <= 7000000,
        allJobsComplete:
          row.masteryJobState === "complete" &&
          row.drillJobState === "complete",
      };
      Object.assign(report, {
        status: "success",
        code: "FIXED_GUIDED_ACCEPTANCE_READ",
        totals,
        checks,
        allPredicatesPass: Object.values(checks).every(Boolean),
        semantics: {
          microsPerCny: 1000000,
          sentAtIsLocalMarkerNotProviderReceipt: true,
          executionPhaseDescribesLocalStageNotRefundAuthority: true,
          executionDurationIncludesPreTransportLedgerChecks: true,
          readSuccessDoesNotMeanAcceptancePassed: true,
          unknownCostIsNotZero: true,
          masteryComparedWithImmutableOriginalGrade: true,
          frontendSourceReviewStillRequired: true,
        },
      });
    }
  } catch (error) {
    report.code = error instanceof SafeFailure ? error.message : "UNAVAILABLE";
  }
  return report;
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const report = await guidedAcceptance(process.env, globalThis.fetch);
  if (report.status !== "success") process.exitCode = 1;
  try {
    const output = JSON.stringify(report, null, 2) + "\n";
    if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_TEMP) {
      const file = path.join(
        process.env.RUNNER_TEMP,
        "guided-acceptance-20261017",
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
