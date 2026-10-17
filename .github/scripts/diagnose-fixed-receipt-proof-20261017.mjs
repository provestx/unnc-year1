// One exact-session/attempt SELECT. No AI, writes, retries or general targets.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query";
export const receiptTargetBinding = Object.freeze({
  sessionId: "7ad4be6b-74bd-4d32-9527-a7e87c6e1283",
  attemptId: "3811410d-ae3e-431e-85aa-7d1a5ef68006",
  operationId: "5af7f130-67ae-455b-b3c6-9cf5304f5ec4",
  username: "provestx",
  versionId: "f6038179-5cec-4837-838f-7de83f891f53",
  sourceHash:
    "4da6a7b9b63bc39bfa889d0d92c9f63403a3d83bc63060e97a7107e59734def0",
  createdAt: "2026-10-17T16:55:32.132Z",
  fingerprint:
    "1402c217b560df651a556e42ac2cc1e0fa35758e95a9b5c841eadbdd09c1005e",
  questionId: "PRIVATE-aedcf7eb0b302556-2",
  requestHash:
    "d5d194918cfd6d0ee2ad6651a9678680122005e450c19d960a07895c792da50b",
});
const t = receiptTargetBinding;
export const fixedReceiptParams = Object.freeze([
  t.sessionId,
  t.username,
  t.versionId,
  t.sourceHash,
  t.createdAt,
  t.fingerprint,
  t.questionId,
  t.attemptId,
  t.operationId,
  "2026-10-17T08:00:00.000Z",
  "2026-10-17T13:10:00.000Z",
  "2681bf10-43ad-4e69-86ef-25c8183de307",
  "d3a1d691-7f7a-4fd3-b316-e294b8d00bee",
  // Old UNKNOWN samples retain their own source version across new acceptance.
  "f6038179-5cec-4837-838f-7de83f891f53",
  t.requestHash,
]);
const enums = {
  // Static vocabulary copied from the published PR112 diagnostic contract.
  failureDiagnosticStage: [
    "outer_json",
    "usage",
    "settlement",
    "envelope",
    "inner_json",
    "business",
    "output_bound",
  ],
  failureDiagnosticReason: [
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
    "grade_count",
    "grade_guided_context",
    "grade_answer_binding",
    "grade_question_binding",
    "grade_answer_question",
    "grade_duplicate_answer",
    "grade_source_binding",
    "grade_guided_keypoints",
    "grade_verdict_relation",
  ],
  failureDiagnosticSchemaPath: [
    "root",
    "schemaVersion",
    "classification",
    "classification.courseId",
    "classification.courseSuggestion",
    "classification.courseSuggestion.name",
    "classification.courseSuggestion.code",
    "classification.academicYear",
    "classification.term",
    "classification.officialWeek",
    "classification.materialType",
    "classification.title",
    "classification.confidence",
    "classification.evidence",
    "classification.evidence.[]",
    "classification.evidence.[].page",
    "classification.evidence.[].excerpt",
    "classification.evidence.[].unit",
    "tasks",
    "tasks.[]",
    "tasks.[].draftTaskId",
    "tasks.[].title",
    "tasks.[].kind",
    "tasks.[].body",
    "tasks.[].deadline",
    "tasks.[].deadline.value",
    "tasks.[].deadline.basis",
    "tasks.[].evidence",
    "tasks.[].evidence.[]",
    "tasks.[].evidence.[].page",
    "tasks.[].evidence.[].excerpt",
    "tasks.[].evidence.[].unit",
    "warnings",
    "warnings.[]",
    "recallQuestions",
    "recallQuestions.[]",
    "recallQuestions.[].prompt",
    "recallQuestions.[].sources",
    "recallQuestions.[].sources.[]",
    "recallQuestions.[].sources.[].page",
    "recallQuestions.[].sources.[].excerpt",
    "recallQuestions.[].sources.[].unit",
    "visualPages",
    "visualPages.[]",
    "visualPages.[].page",
    "visualPages.[].unit",
    "visualPages.[].text",
    "draft",
    "items",
    "items.[]",
    "items.[].answerId",
    "items.[].questionId",
    "items.[].verdict",
    "items.[].errorKind",
    "items.[].feedback",
    "items.[].nextPrompt",
    "items.[].keyPoints",
    "items.[].keyPoints.[]",
    "items.[].sources",
    "items.[].sources.[]",
    "items.[].sources.[].page",
    "items.[].sources.[].excerptHash",
    "items.[].sources.[].unit",
    "other",
  ],
  failureDiagnosticSchemaIssue: [
    "type",
    "enum",
    "format",
    "bounds",
    "extra_fields",
    "other",
  ],
  sessionJobState: [
    "queued",
    "running",
    "validated",
    "complete",
    "failed",
    "unknown",
    "cancelled",
  ],
  sessionJobDelivery: ["not_sent", "possibly_sent", "returned"],
  executionState: [
    "claimed",
    "reserved",
    "dispatch_intent",
    "captured",
    "complete",
    "not_sent",
    "unknown",
  ],
  executionFailurePhase: [
    "send_authorization",
    "identity_revalidation",
    "preflight_timeout",
    "permit_expiry",
    "image_policy",
    "transport",
    "response_read",
    "response_validation",
    "capture_persist",
    "ledger_finish",
    "receipt_identity",
  ],
  executionOutcome: ["succeeded", "invalid_response", "failed", "timeout"],
  executionBilling: ["reported", "unknown", "not_sent"],
  modelCallState: ["pending", "complete", "unknown"],
  modelCallBilling: ["reported", "unknown", "not_sent"],
  usageState: [
    "prepared",
    "reserved",
    "sent",
    "settled",
    "unknown",
    "not_sent",
    "imported",
  ],
};
const enumSql = (expression, key) =>
  `CASE WHEN ${expression} IS NULL THEN 'none' WHEN ${expression} IN (${enums[key].map((v) => `'${v}'`).join(",")}) THEN ${expression} ELSE 'unrecognized' END ${key}`;
export const receiptProofSql = `WITH bound AS (SELECT ? session_id,? username,? version_id,? source_hash,? created_at,? fingerprint,? question_id,? attempt_id,? operation_id,? old_since,? old_until,? old_first,? old_second,? old_version_id,? request_hash),
target AS (SELECT s.* FROM private_learning_sessions s JOIN auth_users u ON u.id=s.owner_id JOIN bound b
  WHERE s.session_id=b.session_id AND u.username=b.username AND s.created_at=b.created_at
  AND json_extract(s.payload,'$.source.selection.materialVersionId')=b.version_id
  AND json_extract(s.payload,'$.source.fingerprint')=b.fingerprint
  AND json_array_length(s.payload,'$.source.selection.questionIds')=1
  AND json_extract(s.payload,'$.source.selection.questionIds[0]')=b.question_id
  AND json_array_length(s.payload,'$.source.questions')=1
  AND json_extract(s.payload,'$.source.questions[0].questionId')=b.question_id
  AND json_extract(s.payload,'$.job.attemptId')=b.attempt_id
  AND json_extract(s.payload,'$.job.operationId')=b.operation_id
  AND json_extract(s.payload,'$.job.requestHash')=b.request_hash
  AND EXISTS(SELECT 1 FROM material_versions v JOIN material_upload_receipts r ON r.version_id=v.version_id
    WHERE v.version_id=b.version_id AND v.server_hash=b.source_hash AND r.owner_id=s.owner_id
    AND r.committed_at IS NOT NULL AND r.revoked_at IS NULL)),
old AS (SELECT
  COUNT(CASE WHEN json_extract(s.payload,'$.job.state')='unknown' AND json_extract(s.payload,'$.job.delivery')='possibly_sent' THEN 1 END) oldUnknownSessionCount,
  COUNT(CASE WHEN a.state='unknown' AND a.charged_cost_micros IS NULL AND a.reserved_cost_micros=1000000 THEN 1 END) oldUnknownUsageCount,
  COALESCE(SUM(CASE WHEN a.state='unknown' THEN a.reserved_cost_micros ELSE 0 END),0) oldUnknownReservedMicros
  FROM private_learning_sessions s JOIN target x ON x.owner_id=s.owner_id JOIN bound b
  LEFT JOIN ai_daily_usage a ON a.principal_key='native:'||s.owner_id AND a.attempt_id=json_extract(s.payload,'$.job.attemptId')
  WHERE s.session_id IN (b.old_first,b.old_second) AND s.created_at>=b.old_since AND s.created_at<b.old_until
  AND json_extract(s.payload,'$.source.selection.materialVersionId')=b.old_version_id)
SELECT CASE WHEN s.session_id IS NULL THEN 0 ELSE 1 END targetMatchCount,
  ${enumSql("json_extract(s.payload,'$.job.state')", "sessionJobState")},
  ${enumSql("json_extract(s.payload,'$.job.delivery')", "sessionJobDelivery")},
  CASE WHEN json_type(s.payload,'$.answers[0].grade')='object' THEN 1 ELSE 0 END sessionGradePresentCount,
  CASE WHEN e.id IS NULL THEN 0 ELSE 1 END executionRecordCount,
  CASE WHEN json_extract(e.payload,'$.attemptId')=b.attempt_id AND json_extract(e.payload,'$.start.attemptId')=b.attempt_id
    AND json_extract(e.payload,'$.start.operationId')=b.operation_id AND json_extract(e.payload,'$.start.ownerId')=s.owner_id
    AND json_extract(e.payload,'$.start.resource.id')=s.session_id THEN 1 ELSE 0 END executionIdentityMatchCount,
  CASE WHEN json_type(s.payload,'$.job.requestHash')='text'
    AND json_extract(e.payload,'$.start.payloadHash')=json_extract(s.payload,'$.job.requestHash')
    AND json_extract(c.payload,'$.start.payloadHash')=json_extract(s.payload,'$.job.requestHash') THEN 1 ELSE 0 END requestHashMatchCount,
  CASE WHEN json_type(e.payload,'$.failureDiagnostic')='object' THEN 1 ELSE 0 END failureDiagnosticPresentCount,
  ${enumSql("CASE WHEN json_extract(e.payload,'$.failurePhase')='response_validation' AND json_type(e.payload,'$.failureDiagnostic')='object' THEN json_extract(e.payload,'$.failureDiagnostic.validationStage') ELSE NULL END", "failureDiagnosticStage")},
  ${enumSql("CASE WHEN json_extract(e.payload,'$.failurePhase')='response_validation' AND json_type(e.payload,'$.failureDiagnostic')='object' THEN json_extract(e.payload,'$.failureDiagnostic.reason') ELSE NULL END", "failureDiagnosticReason")},
  ${enumSql("CASE WHEN json_extract(e.payload,'$.failurePhase')='response_validation' AND json_type(e.payload,'$.failureDiagnostic')='object' THEN json_extract(e.payload,'$.failureDiagnostic.schemaPath') ELSE NULL END", "failureDiagnosticSchemaPath")},
  ${enumSql("CASE WHEN json_extract(e.payload,'$.failurePhase')='response_validation' AND json_type(e.payload,'$.failureDiagnostic')='object' THEN json_extract(e.payload,'$.failureDiagnostic.schemaIssue') ELSE NULL END", "failureDiagnosticSchemaIssue")},
  ${enumSql("json_extract(e.payload,'$.state')", "executionState")},
  ${enumSql("json_extract(e.payload,'$.failurePhase')", "executionFailurePhase")},
  ${enumSql("json_extract(e.payload,'$.result.outcome')", "executionOutcome")},
  ${enumSql("json_extract(e.payload,'$.result.billing')", "executionBilling")},
  CASE WHEN json_type(e.payload,'$.result')='object' THEN 1 ELSE 0 END resultPresentCount,
  CASE WHEN json_type(e.payload,'$.receipt')='object' THEN 1 ELSE 0 END receiptPresentCount,
  CASE WHEN json_type(e.payload,'$.receipt.capture')='object' THEN 1 ELSE 0 END capturePresentCount,
  CASE WHEN json_type(e.payload,'$.result.usage')='object' THEN 1 ELSE 0 END resultUsagePresentCount,
  CASE WHEN c.attempt_id IS NULL THEN 0 ELSE 1 END modelCallCount,
  ${enumSql("c.state", "modelCallState")},
  ${enumSql("json_extract(c.payload,'$.result.billing')", "modelCallBilling")},
  CASE WHEN a.attempt_id IS NULL THEN 0 ELSE 1 END usageRecordCount,
  ${enumSql("a.state", "usageState")},a.questions usageQuestions,
  a.reserved_cost_micros reservedCostMicros,a.charged_cost_micros chargedCostMicros,
  CASE WHEN json_type(e.payload,'$.result.durationMs')='integer' AND json_extract(e.payload,'$.result.durationMs')>=0
    THEN json_extract(e.payload,'$.result.durationMs') ELSE NULL END executionDurationMs,
  CASE WHEN json_type(c.payload,'$.result.durationMs')='integer' AND json_extract(c.payload,'$.result.durationMs')>=0
    THEN json_extract(c.payload,'$.result.durationMs') ELSE NULL END modelCallDurationMs,
  CAST(ROUND((julianday(s.updated_at)-julianday(json_extract(e.payload,'$.result.finishedAt')))*86400000) AS INTEGER) sessionUpdatedAfterResultMs,
  old.oldUnknownSessionCount,old.oldUnknownUsageCount,old.oldUnknownReservedMicros
FROM bound b LEFT JOIN target s ON 1
LEFT JOIN workbench_snapshot e ON e.id='stage2-budget:execution.'||s.owner_id||'.'||json_extract(s.payload,'$.job.operationId') AND json_valid(e.payload)
LEFT JOIN private_learning_model_calls c ON c.owner_id=s.owner_id AND c.session_id=s.session_id AND c.attempt_id=b.attempt_id
LEFT JOIN ai_daily_usage a ON a.principal_key='native:'||s.owner_id AND a.attempt_id=b.attempt_id
JOIN old ON 1`;
const counts = [
  "targetMatchCount",
  "sessionGradePresentCount",
  "executionRecordCount",
  "executionIdentityMatchCount",
  "requestHashMatchCount",
  "failureDiagnosticPresentCount",
  "resultPresentCount",
  "receiptPresentCount",
  "capturePresentCount",
  "resultUsagePresentCount",
  "modelCallCount",
  "usageRecordCount",
  "oldUnknownSessionCount",
  "oldUnknownUsageCount",
  "oldUnknownReservedMicros",
];
const nullable = [
  "usageQuestions",
  "reservedCostMicros",
  "chargedCostMicros",
  "executionDurationMs",
  "modelCallDurationMs",
];
const safeCount = (v) => Number.isSafeInteger(v) && v >= 0;
const spec = Object.fromEntries([
  ...counts.map((k) => [k, safeCount]),
  ...nullable.map((k) => [k, (v) => v === null || safeCount(v)]),
  ...Object.entries(enums).map(([k, values]) => [
    k,
    (v) => [...values, "none", "unrecognized"].includes(v),
  ]),
  [
    "sessionUpdatedAfterResultMs",
    (v) => v === null || (Number.isSafeInteger(v) && Math.abs(v) <= 86400000),
  ],
]);
class SafeFailure extends Error {}
const stop = (code) => {
  throw new SafeFailure(code);
};
export async function fixedReceiptProof(env, fetchImpl) {
  const report = {
    scope: "fixed-receipt-proof-20261017",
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
      env.DIAGNOSTIC_MODE !== "fixed-receipt-proof" ||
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
        body: JSON.stringify({
          sql: receiptProofSql,
          params: fixedReceiptParams,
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
      Object.keys(row).length !== Object.keys(spec).length ||
      !Object.entries(spec).every(
        ([k, check]) => Object.hasOwn(row, k) && check(row[k]),
      )
    )
      stop("STRUCTURE_INVALID");
    report.readOnly = { rowsWritten: 0, changedDb: false };
    report.status = "success";
    if (row.targetMatchCount !== 1) {
      report.code = "TARGET_NOT_UNIQUE_DETAILS_SKIPPED";
      report.targetMatchCount = row.targetMatchCount;
      return report;
    }
    report.code = "FIXED_RECEIPT_PROOF_READ";
    report.totals = Object.fromEntries(
      Object.keys(spec).map((k) => [k, row[k]]),
    );
    report.semantics = {
      diagnosticReadNotBusinessAcceptance: true,
      storedSourceBindingNotNewObjectRead: true,
      executionFinishPrecedesReceiptIdentityCheck: true,
      absentFailurePhaseDoesNotProveNoLaterFailure: true,
      unknownReservationsAreNotZeroOrRefundAuthority: true,
      oldUnknownSeparateFromCurrentAttempt: true,
      microsPerCny: 1000000,
    };
  } catch (error) {
    report.code = error instanceof SafeFailure ? error.message : "UNAVAILABLE";
  }
  return report;
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const report = await fixedReceiptProof(process.env, globalThis.fetch);
  if (report.status !== "success") process.exitCode = 1;
  try {
    const output = JSON.stringify(report, null, 2) + "\n";
    if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_TEMP) {
      const file = path.join(
        process.env.RUNNER_TEMP,
        "fixed-receipt-proof-20261017",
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
