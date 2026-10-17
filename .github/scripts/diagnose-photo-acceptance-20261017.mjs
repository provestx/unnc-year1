// Fixed runner-only budget/sample SELECTs; never retries AI or writes D1.
import fs from "node:fs";
import path from "node:path";
const REF = "refs/heads/codex/diagnose-intake-quota-20261017";
const ENDPOINT =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query";
const mode = process.env.DIAGNOSTIC_MODE;
// Only these fresh, non-personal JPEG fixtures may opt into queue acceptance.
// Hashes constrain the SELECT; neither hashes nor uploaded text leave it.
const queueSamples = Object.freeze({
  "queue-off": {
    sha256: "e19c025429d8047f90b848071194fadc152b4d47abbb37fa20a3700a5f55c10a",
    generateExercises: false,
  },
  "queue-on": {
    sha256: "4da6a7b9b63bc39bfa889d0d92c9f63403a3d83bc63060e97a7107e59734def0",
    generateExercises: true,
  },
});
const report = {
  scope: "fixed-photo-budget-or-acceptance-20261017",
  status: "failed",
  code: "DIAGNOSTIC_UNAVAILABLE",
  queryCount: 0,
  httpStatus: null,
};
class SafeFailure extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const codes = new Set([
  "RUNNER_SCOPE_REQUIRED",
  "INPUT_INVALID",
  "D1_REQUEST_UNAVAILABLE",
  "D1_HTTP_ERROR",
  "D1_RESPONSE_INVALID",
  "D1_QUERY_REJECTED",
  "D1_READ_ONLY_UNCONFIRMED",
  "STRUCTURE_INVALID",
]);
const integer = (v) => Number.isSafeInteger(v) && v >= 0;
const nullableInteger = (v) => v === null || integer(v);
const bit = (v) => v === 0 || v === 1;
const enumeration = (values) => (v) =>
  [...values, "none", "unrecognized"].includes(v);
const exact = (value, spec) => {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== Object.keys(spec).length ||
    !Object.entries(spec).every(
      ([k, check]) => Object.hasOwn(value, k) && check(value[k]),
    )
  )
    throw new SafeFailure("STRUCTURE_INVALID");
  return Object.fromEntries(Object.keys(spec).map((k) => [k, value[k]]));
};
const budgetSql =
  "WITH boundary AS (\n  SELECT ? AS day, ? AS month, ? AS next_reserve\n), amounts AS (\n  SELECT day,purpose,state,reserved_cost_micros,charged_cost_micros,\n    CASE WHEN state IN ('reserved','sent','unknown') THEN reserved_cost_micros ELSE 0 END AS held,\n    CASE WHEN state='settled' THEN charged_cost_micros ELSE 0 END AS spent\n  FROM ai_daily_usage\n), totals AS (\n  SELECT\n    (SELECT COUNT(*) FROM ai_daily_usage WHERE attempt_id='__legacy_budget_import__' AND state='imported') AS importMarkerCount,\n    COALESCE(SUM(CASE WHEN a.day=b.day THEN 1 ELSE 0 END),0) AS currentDayRows,\n    COALESCE(SUM(CASE WHEN substr(a.day,1,7)=b.month THEN 1 ELSE 0 END),0) AS currentMonthRows,\n    COALESCE(SUM(CASE WHEN a.day=b.day THEN a.held ELSE 0 END),0) AS currentDayHeldMicros,\n    COALESCE(SUM(CASE WHEN substr(a.day,1,7)=b.month THEN a.held ELSE 0 END),0) AS currentMonthHeldMicros,\n    COALESCE(SUM(CASE WHEN a.day=b.day THEN a.spent ELSE 0 END),0) AS currentDaySettledMicros,\n    COALESCE(SUM(CASE WHEN substr(a.day,1,7)=b.month THEN a.spent ELSE 0 END),0) AS currentMonthSettledMicros,\n    COALESCE(SUM(CASE WHEN a.day=b.day AND a.state='unknown' THEN 1 ELSE 0 END),0) AS currentDayUnknownRows,\n    COALESCE(SUM(CASE WHEN a.day=b.day AND a.state='unknown' THEN a.reserved_cost_micros ELSE 0 END),0) AS currentDayUnknownReservedMicros,\n    COALESCE(SUM(CASE WHEN substr(a.day,1,7)=b.month AND a.state='unknown' THEN 1 ELSE 0 END),0) AS currentMonthUnknownRows,\n    COALESCE(SUM(CASE WHEN substr(a.day,1,7)=b.month AND a.state='unknown' THEN a.reserved_cost_micros ELSE 0 END),0) AS currentMonthUnknownReservedMicros,\n    COALESCE(SUM(CASE WHEN substr(a.day,1,7)=b.month AND a.day<b.day AND a.state='unknown' THEN 1 ELSE 0 END),0) AS earlierMonthUnknownRows,\n    COALESCE(SUM(CASE WHEN substr(a.day,1,7)=b.month AND a.day<b.day AND a.state='unknown' THEN a.reserved_cost_micros ELSE 0 END),0) AS earlierMonthUnknownReservedMicros,\n    COALESCE(SUM(CASE WHEN a.day=b.day AND a.purpose='practice' THEN a.held+a.spent ELSE 0 END),0) AS currentDayPracticeCommittedMicros,\n    COALESCE(SUM(CASE WHEN a.day=b.day AND a.purpose='upload' THEN a.held+a.spent ELSE 0 END),0) AS currentDayUploadCommittedMicros,\n    COALESCE(SUM(CASE WHEN a.day=b.day THEN a.held+a.spent ELSE 0 END),0) AS currentDayCommittedMicros,\n    COALESCE(SUM(CASE WHEN substr(a.day,1,7)=b.month THEN a.held+a.spent ELSE 0 END),0) AS currentMonthCommittedMicros,\n    COALESCE(SUM(CASE WHEN a.state IS NOT NULL AND (a.reserved_cost_micros IS NULL OR a.reserved_cost_micros<0\n      OR (a.state='settled' AND (a.charged_cost_micros IS NULL OR a.charged_cost_micros<0 OR a.charged_cost_micros>a.reserved_cost_micros)))\n      THEN 1 ELSE 0 END),0) AS invalidMoneyRows\n  FROM boundary b LEFT JOIN amounts a ON 1=1\n)\nSELECT\n  CASE WHEN date('now','+8 hours')=b.day THEN 1 ELSE 0 END AS clockDayMatches,\n  CASE WHEN strftime('%Y-%m','now','+8 hours')=b.month THEN 1 ELSE 0 END AS clockMonthMatches,\n  t.*,\n  max(0,10000000-t.currentDayCommittedMicros) AS dailyRemainingMicros,\n  max(0,100000000-t.currentMonthCommittedMicros) AS monthlyRemainingMicros,\n  b.next_reserve AS nextUploadReserveMicros,\n  CASE WHEN t.currentDayCommittedMicros+b.next_reserve<=10000000 THEN 1 ELSE 0 END AS nextUploadFitsDaily,\n  CASE WHEN t.currentMonthCommittedMicros+b.next_reserve<=100000000 THEN 1 ELSE 0 END AS nextUploadFitsMonth,\n  CASE WHEN t.currentDayCommittedMicros+b.next_reserve<=10000000 AND t.currentMonthCommittedMicros+b.next_reserve<=100000000 THEN 1 ELSE 0 END AS nextUploadFitsBoth\nFROM totals t CROSS JOIN boundary b";
const budgetKeys = [
  "clockDayMatches",
  "clockMonthMatches",
  "importMarkerCount",
  "currentDayRows",
  "currentMonthRows",
  "currentDayHeldMicros",
  "currentMonthHeldMicros",
  "currentDaySettledMicros",
  "currentMonthSettledMicros",
  "currentDayUnknownRows",
  "currentDayUnknownReservedMicros",
  "currentMonthUnknownRows",
  "currentMonthUnknownReservedMicros",
  "earlierMonthUnknownRows",
  "earlierMonthUnknownReservedMicros",
  "currentDayPracticeCommittedMicros",
  "currentDayUploadCommittedMicros",
  "currentDayCommittedMicros",
  "currentMonthCommittedMicros",
  "invalidMoneyRows",
  "dailyRemainingMicros",
  "monthlyRemainingMicros",
  "nextUploadReserveMicros",
  "nextUploadFitsDaily",
  "nextUploadFitsMonth",
  "nextUploadFitsBoth",
];
const budgetBits = new Set([
  "clockDayMatches",
  "clockMonthMatches",
  "nextUploadFitsDaily",
  "nextUploadFitsMonth",
  "nextUploadFitsBoth",
]);
const intakeStates = [
  "staged",
  "validating",
  "parsing",
  "awaiting_confirmation",
  "committed",
  "failed",
  "cancelled",
  "reclaim_pending",
  "reclaimed",
];
const jobStates = [
  "queued",
  "running",
  "complete",
  "failed",
  "unknown",
  "cancelled",
];
const failures = [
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
];
const executionStates = [
  "claimed",
  "reserved",
  "dispatch_intent",
  "captured",
  "complete",
  "not_sent",
  "unknown",
];
const outcomes = ["succeeded", "invalid_response", "failed", "timeout"];
const failurePhases = [
  "send_authorization",
  "identity_revalidation",
  "image_policy",
  "transport",
  "response_read",
  "response_validation",
  "capture_persist",
  "ledger_finish",
  "receipt_identity",
];
const enumSql = (expression, values) =>
  `CASE WHEN ${expression} IS NULL THEN 'none' WHEN ${expression} IN (${values.map((v) => `'${v}'`).join(",")}) THEN ${expression} ELSE 'unrecognized' END`;
const flag = (payload, key) =>
  `CASE WHEN json_type(${payload},'${key}')='object' THEN 1 ELSE 0 END`;
const capturedResponse =
  "json_extract(e.payload,'$.receipt.capture.rawResponse')";
const capturedReasoningPath = "$.choices[0].message.reasoning_content";
// Unknown token usage stays null, including when any matched call omits it.
const callTokenSum = (key) =>
  `(SELECT CASE WHEN COUNT(*)>0 AND COUNT(CASE WHEN json_type(payload,'$.usage.${key}')='integer' AND json_extract(payload,'$.usage.${key}')>=0 THEN 1 END)=COUNT(*) THEN SUM(json_extract(payload,'$.usage.${key}')) ELSE NULL END FROM calls)`;
// Username and retention are bound values. No raw identity, filename, source,
// provider output, hashes, receipts, or budget binding is projected.
const acceptanceSql = `WITH matched AS (
  SELECT i.* FROM material_intakes i JOIN auth_users u ON u.id=i.owner_id
  WHERE u.username=? AND json_extract(i.payload,'$.status.retentionUntil')=?
    AND json_extract(i.payload,'$.ownerId')=i.owner_id
    AND json_extract(i.payload,'$.status.intakeId')=i.intake_id
    AND (? IS NULL OR json_extract(i.payload,'$.original.serverSha256')=?)
  LIMIT 2
), sample AS (
  SELECT * FROM matched WHERE (SELECT COUNT(*) FROM matched)=1
), operations AS (
  SELECT o.* FROM material_intake_operations o JOIN sample s ON o.intake_id=s.intake_id AND o.actor_id=s.owner_id
), archive_operations AS (
  SELECT o.* FROM operations o JOIN sample s ON o.route='/intake/confirm' AND o.state='complete'
    AND o.operation_id=json_extract(s.payload,'$.autoProcess.archiveOperationId')
    AND json_extract(o.receipt,'$.intakeId')=s.intake_id
    AND json_extract(o.receipt,'$.materialVersionId')=json_extract(s.payload,'$.status.receipt.materialVersionId')
    AND json_extract(o.receipt,'$.uploadReceiptId')=json_extract(s.payload,'$.status.receipt.receiptId')
), calls AS (
  SELECT c.* FROM material_model_calls c JOIN sample s ON c.intake_id=s.intake_id
), executions AS (
  SELECT e.payload FROM workbench_snapshot e JOIN sample s
    ON e.id='stage2-budget:execution.'||s.owner_id||'.'||json_extract(s.payload,'$.status.modelJob.operationId')
), usage AS (
  SELECT a.*,CASE WHEN json_valid(a.budget_binding) THEN CASE
    WHEN json_type(a.budget_binding,'$.request.maxOutputTokens')='integer'
      AND json_extract(a.budget_binding,'$.request.maxOutputTokens') BETWEEN 1 AND 9007199254740991
    THEN json_extract(a.budget_binding,'$.request.maxOutputTokens') ELSE NULL END ELSE NULL END AS safe_max_output_tokens
  FROM ai_daily_usage a JOIN sample s ON a.principal_key='native:'||s.owner_id
  WHERE (CASE WHEN json_valid(a.budget_binding) THEN json_extract(a.budget_binding,'$.request.intakeId') ELSE NULL END)=s.intake_id
    OR EXISTS(SELECT 1 FROM calls c WHERE c.attempt_id=a.attempt_id)
    OR EXISTS(SELECT 1 FROM executions e WHERE json_extract(e.payload,'$.attemptId')=a.attempt_id)
)
SELECT (SELECT COUNT(*) FROM matched) AS matchedCount,
  (SELECT json_object(
    'state',${enumSql("s.state", intakeStates)},
    'mediaType',${enumSql("json_extract(s.payload,'$.status.document.mediaType')", ["image/png", "image/jpeg", "application/pdf", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"])},
    'sourceUnit',${enumSql("json_extract(s.payload,'$.status.document.sourceUnit')", ["image", "page", "slide", "document"])},
    'modelJobState',${enumSql("json_extract(s.payload,'$.status.modelJob.state')", jobStates)},
    'failureCode',${enumSql("json_extract(s.payload,'$.status.failure.code')", failures)},
    'attempt',s.attempt,'jobAttempt',json_extract(s.payload,'$.status.modelJob.attempt'),
    'parseAttempts',json_extract(s.payload,'$.parseAttempts'),
    'pageCount',CASE WHEN json_type(s.payload,'$.pages')='array' THEN json_array_length(s.payload,'$.pages') ELSE NULL END,
    'unitCount',json_extract(s.payload,'$.status.document.unitCount'),
    'recognizedCharacters',(SELECT COALESCE(SUM(length(json_extract(p.value,'$.text'))),0) FROM json_each(s.payload,'$.pages') p),
    'pagesTextPresent',CASE WHEN json_type(s.payload,'$.pages')='array' AND json_array_length(s.payload,'$.pages')=1 AND EXISTS(SELECT 1 FROM json_each(s.payload,'$.pages') p WHERE json_type(p.value,'$.text')='text' AND length(trim(json_extract(p.value,'$.text')))>0) THEN 1 ELSE 0 END,
    'parsedRevisionPresent',CASE WHEN json_type(s.payload,'$.parsedRevision')='text' THEN 1 ELSE 0 END,
    'draftPresent',${flag("s.payload", "$.draft")},'statusDraftPresent',${flag("s.payload", "$.status.draft")},
    'draftCompletionPresent',${flag("s.payload", "$.draftCompletion")},
    'draftRecallAbsent',CASE WHEN json_type(s.payload,'$.draft.value.recallQuestions') IS NULL THEN 1 ELSE 0 END,
    'draftRecallCount',CASE WHEN json_type(s.payload,'$.draft.value.recallQuestions')='array' THEN json_array_length(s.payload,'$.draft.value.recallQuestions') ELSE NULL END,
    'statusDraftRecallCount',CASE WHEN json_type(s.payload,'$.status.draft.value.recallQuestions')='array' THEN json_array_length(s.payload,'$.status.draft.value.recallQuestions') ELSE NULL END,
    'draftCompletionMatches',CASE WHEN json_extract(s.payload,'$.draftCompletion.operationId')=json_extract(s.payload,'$.status.modelJob.operationId')
      AND json_extract(s.payload,'$.draftCompletion.attempt')=json_extract(s.payload,'$.status.modelJob.attempt')
      AND json_extract(s.payload,'$.draftCompletion.draftRevision')=json_extract(s.payload,'$.draft.revision')
      AND json_extract(s.payload,'$.draft.revision')=json_extract(s.payload,'$.status.draft.revision')
      AND json_extract(s.payload,'$.draft.value')=json_extract(s.payload,'$.status.draft.value')
      AND EXISTS(SELECT 1 FROM operations o WHERE o.route='/intake/draft' AND o.state='complete'
        AND o.operation_id=json_extract(s.payload,'$.draftCompletion.operationId')
        AND json_extract(o.receipt,'$.modelJob.operationId')=o.operation_id
        AND json_extract(o.receipt,'$.modelJob.state')='complete'
        AND json_extract(o.receipt,'$.modelJob.attempt')=json_extract(s.payload,'$.draftCompletion.attempt')
        AND json_extract(o.receipt,'$.draft.revision')=json_extract(s.payload,'$.draft.revision')
        AND json_extract(o.receipt,'$.draft.value')=json_extract(s.payload,'$.draft.value')) THEN 1 ELSE 0 END
  ) FROM sample s) AS sample,
  (SELECT json_object(
    'automaticIntentPresent',${flag("s.payload", "$.autoProcess")},
    'automaticState',${enumSql("json_extract(s.payload,'$.autoProcess.state')", ["queued", "processing", "archived", "deleted", "cancelled", "needs_review", "failed", "unknown", "paused"])},
    'automaticStage',${enumSql("json_extract(s.payload,'$.autoProcess.stage')", ["parse", "recognize", "archive"])},
    'automaticGenerateExercises',CASE WHEN json_type(s.payload,'$.autoProcess.generateExercises') IS NULL THEN 'none' WHEN json_type(s.payload,'$.autoProcess.generateExercises')='true' THEN 'enabled' WHEN json_type(s.payload,'$.autoProcess.generateExercises')='false' THEN 'disabled' ELSE 'unrecognized' END,
    'automaticReviewRequired',CASE WHEN json_type(s.payload,'$.autoProcess.reviewRequired') IN ('true','false') THEN json_extract(s.payload,'$.autoProcess.reviewRequired') ELSE NULL END,
    'automaticSourceMatches',CASE WHEN json_extract(s.payload,'$.autoProcess.sourceSha256')=json_extract(s.payload,'$.original.serverSha256') THEN 1 ELSE 0 END,
    'committedReceiptCount',(SELECT COUNT(*) FROM material_upload_receipts r WHERE r.intake_id=s.intake_id AND r.owner_id=s.owner_id AND r.receipt_id=json_extract(s.payload,'$.status.receipt.receiptId') AND r.version_id=json_extract(s.payload,'$.status.receipt.materialVersionId') AND r.committed_at IS NOT NULL AND r.revoked_at IS NULL),
    'chosenCourseMatchesVersion',CASE WHEN EXISTS(SELECT 1 FROM material_versions v WHERE v.version_id=json_extract(s.payload,'$.status.receipt.materialVersionId') AND v.course_id=json_extract(s.payload,'$.autoProcess.courseId') AND v.server_hash=json_extract(s.payload,'$.original.serverSha256')) THEN 1 ELSE 0 END,
    'archiveOperationCount',(SELECT COUNT(*) FROM archive_operations),
    'archiveTaskCount',(SELECT CASE WHEN json_type(o.receipt,'$.taskIds')='array' THEN json_array_length(o.receipt,'$.taskIds') ELSE NULL END FROM archive_operations o),
    'modelCallCount',(SELECT COUNT(*) FROM calls),
    'succeededCallCount',(SELECT COUNT(*) FROM calls WHERE state='complete' AND json_extract(payload,'$.outcome')='succeeded'),
    'pendingCallCount',(SELECT COUNT(*) FROM calls WHERE state='pending'),
    'unknownCallCount',(SELECT COUNT(*) FROM calls WHERE state='unknown'),
    'failedCallCount',(SELECT COUNT(*) FROM calls WHERE json_extract(payload,'$.outcome') IN ('failed','timeout','invalid_response')),
    'usagePresentCallCount',(SELECT COUNT(*) FROM calls WHERE json_type(payload,'$.usage')='object'),
    'executionCount',(SELECT COUNT(*) FROM executions),
    'executionState',(SELECT ${enumSql("json_extract(e.payload,'$.state')", executionStates)} FROM executions e),
    'executionOutcome',(SELECT ${enumSql("json_extract(e.payload,'$.result.outcome')", outcomes)} FROM executions e),
    'executionFailureCode',(SELECT ${enumSql("json_extract(e.payload,'$.result.code')", failures)} FROM executions e),
    'executionFailurePhase',(SELECT ${enumSql("json_extract(e.payload,'$.failurePhase')", failurePhases)} FROM executions e),
    'executionReceiptPresent',COALESCE((SELECT ${flag("e.payload", "$.receipt")} FROM executions e),0),
    'executionCapturePresent',COALESCE((SELECT ${flag("e.payload", "$.receipt.capture")} FROM executions e),0),
    'captureKnownChargeMicros',(SELECT json_extract(e.payload,'$.receipt.capture.chargedCostMicros') FROM executions e),
    'captureRequestModel',COALESCE((SELECT ${enumSql("json_extract(e.payload,'$.receipt.capture.requestParameters.model')", ["deepseek-flash"])} FROM executions e),'none'),
    'captureThinkingType',COALESCE((SELECT ${enumSql("json_extract(e.payload,'$.receipt.capture.requestParameters.thinkingType')", ["enabled", "disabled"])} FROM executions e),'none'),
    'captureReasoningEffort',COALESCE((SELECT ${enumSql("json_extract(e.payload,'$.receipt.capture.requestParameters.reasoningEffort')", ["low", "high", "max"])} FROM executions e),'none'),
    'captureReasoningContentPresent',COALESCE((SELECT CASE WHEN json_valid(${capturedResponse}) THEN CASE WHEN json_type(${capturedResponse},'${capturedReasoningPath}') IS NOT NULL THEN 1 ELSE 0 END ELSE 0 END FROM executions e),0),
    'captureReasoningContentChars',COALESCE((SELECT CASE WHEN json_valid(${capturedResponse}) THEN CASE WHEN json_type(${capturedResponse},'${capturedReasoningPath}')='text' THEN length(json_extract(${capturedResponse},'${capturedReasoningPath}')) ELSE 0 END ELSE 0 END FROM executions e),0),
    'callReasoningTokens',${callTokenSum("reasoningTokens")},
    'callCompletionTokens',${callTokenSum("completionTokens")},
    'modelDurationMsTotal',(SELECT CASE WHEN COUNT(*)>0 AND COUNT(CASE WHEN json_type(payload,'$.durationMs')='integer' AND json_extract(payload,'$.durationMs')>=0 THEN 1 END)=COUNT(*) THEN SUM(json_extract(payload,'$.durationMs')) ELSE NULL END FROM calls),
    'usageRecordCount',(SELECT COUNT(*) FROM usage),
    'usageMaxOutputTokensCount',(SELECT COUNT(safe_max_output_tokens) FROM usage),
    'usageMaxOutputTokensMin',(SELECT CASE WHEN COUNT(*)>0 AND COUNT(safe_max_output_tokens)=COUNT(*) THEN MIN(safe_max_output_tokens) ELSE NULL END FROM usage),
    'usageMaxOutputTokensMax',(SELECT CASE WHEN COUNT(*)>0 AND COUNT(safe_max_output_tokens)=COUNT(*) THEN MAX(safe_max_output_tokens) ELSE NULL END FROM usage),
    'sentUsageCount',(SELECT COUNT(*) FROM usage WHERE sent_at IS NOT NULL),
    'settledUsageCount',(SELECT COUNT(*) FROM usage WHERE state='settled' AND charged_cost_micros IS NOT NULL),
    'unknownUsageCount',(SELECT COUNT(*) FROM usage WHERE state='unknown'),
    'reservedOrSentUsageCount',(SELECT COUNT(*) FROM usage WHERE state IN ('reserved','sent')),
    'notSentUsageCount',(SELECT COUNT(*) FROM usage WHERE state='not_sent'),
    'heldMicros',(SELECT COALESCE(SUM(CASE WHEN state IN ('reserved','sent','unknown') THEN reserved_cost_micros ELSE 0 END),0) FROM usage),
    'settledChargeMicros',(SELECT COALESCE(SUM(CASE WHEN state='settled' THEN charged_cost_micros ELSE 0 END),0) FROM usage),
    'allUsageChargesKnown',CASE WHEN (SELECT COUNT(*) FROM usage)>0 AND NOT EXISTS(SELECT 1 FROM usage WHERE state<>'settled' OR charged_cost_micros IS NULL) THEN 1 ELSE 0 END
  ) FROM sample s) AS sampleDetails`;
const acceptanceSpec = {
  state: enumeration(intakeStates),
  mediaType: enumeration([
    "image/png",
    "image/jpeg",
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ]),
  sourceUnit: enumeration(["image", "page", "slide", "document"]),
  modelJobState: enumeration(jobStates),
  failureCode: enumeration(failures),
  attempt: integer,
  jobAttempt: nullableInteger,
  parseAttempts: nullableInteger,
  pageCount: nullableInteger,
  unitCount: nullableInteger,
  recognizedCharacters: integer,
  pagesTextPresent: bit,
  parsedRevisionPresent: bit,
  draftPresent: bit,
  statusDraftPresent: bit,
  draftCompletionPresent: bit,
  draftRecallAbsent: bit,
  draftRecallCount: nullableInteger,
  statusDraftRecallCount: nullableInteger,
  automaticIntentPresent: bit,
  automaticState: enumeration([
    "queued",
    "processing",
    "archived",
    "deleted",
    "cancelled",
    "needs_review",
    "failed",
    "unknown",
    "paused",
  ]),
  automaticStage: enumeration(["parse", "recognize", "archive"]),
  automaticGenerateExercises: enumeration(["enabled", "disabled"]),
  automaticReviewRequired: (v) => v === null || bit(v),
  automaticSourceMatches: bit,
  committedReceiptCount: integer,
  chosenCourseMatchesVersion: bit,
  archiveOperationCount: integer,
  archiveTaskCount: nullableInteger,
  draftCompletionMatches: bit,
  modelCallCount: integer,
  succeededCallCount: integer,
  pendingCallCount: integer,
  unknownCallCount: integer,
  failedCallCount: integer,
  usagePresentCallCount: integer,
  executionCount: integer,
  executionState: (v) => v === null || enumeration(executionStates)(v),
  executionOutcome: (v) => v === null || enumeration(outcomes)(v),
  executionFailureCode: (v) => v === null || enumeration(failures)(v),
  executionFailurePhase: (v) => v === null || enumeration(failurePhases)(v),
  executionReceiptPresent: bit,
  executionCapturePresent: bit,
  captureKnownChargeMicros: nullableInteger,
  captureRequestModel: enumeration(["deepseek-flash"]),
  captureThinkingType: enumeration(["enabled", "disabled"]),
  captureReasoningEffort: enumeration(["low", "high", "max"]),
  captureReasoningContentPresent: bit,
  captureReasoningContentChars: integer,
  callReasoningTokens: nullableInteger,
  callCompletionTokens: nullableInteger,
  modelDurationMsTotal: nullableInteger,
  usageRecordCount: integer,
  usageMaxOutputTokensCount: integer,
  usageMaxOutputTokensMin: nullableInteger,
  usageMaxOutputTokensMax: nullableInteger,
  sentUsageCount: integer,
  settledUsageCount: integer,
  unknownUsageCount: integer,
  reservedOrSentUsageCount: integer,
  notSentUsageCount: integer,
  heldMicros: integer,
  settledChargeMicros: integer,
  allUsageChargesKnown: bit,
};
// This fixed query failed with one 128-argument json_object; the 40/88 split
// succeeded in D1 run 39010118105. This is not a general function-limit claim.
// Merge only the fixed objects, reject overlap/extra fields, then apply the allowlist.
const readAcceptanceSample = (raw) => {
  exact(raw, {
    matchedCount: (v) => integer(v) && v <= 2,
    sample: (v) => v === null || typeof v === "string",
    sampleDetails: (v) => v === null || typeof v === "string",
  });
  if (raw.matchedCount !== 1) {
    if (raw.sample !== null || raw.sampleDetails !== null)
      throw new SafeFailure("STRUCTURE_INVALID");
    return null;
  }
  let parts;
  try {
    parts = [JSON.parse(raw.sample), JSON.parse(raw.sampleDetails)];
  } catch {
    throw new SafeFailure("STRUCTURE_INVALID");
  }
  if (
    parts.some((v) => !v || typeof v !== "object" || Array.isArray(v)) ||
    Object.keys(parts[0]).some((key) => Object.hasOwn(parts[1], key))
  )
    throw new SafeFailure("STRUCTURE_INVALID");
  return exact({ ...parts[0], ...parts[1] }, acceptanceSpec);
};
const queueAcceptance = (sample, choice) => {
  const fixture = queueSamples[choice];
  if (!fixture) throw new SafeFailure("INPUT_INVALID");
  return {
    fixture: choice,
    sourceHashConstrained: true,
    exerciseChoiceMatches:
      sample.automaticGenerateExercises ===
      (fixture.generateExercises ? "enabled" : "disabled"),
    expectedQuestionsObserved:
      sample.draftPresent === 1 &&
      sample.statusDraftPresent === 1 &&
      sample.modelJobState === "complete" &&
      sample.draftCompletionMatches === 1 &&
      (fixture.generateExercises
        ? (sample.draftRecallCount ?? 0) > 0
        : sample.draftRecallCount === 0 || sample.draftRecallAbsent === 1),
    archivedToChosenCourse:
      sample.state === "committed" &&
      sample.automaticState === "archived" &&
      sample.automaticSourceMatches === 1 &&
      sample.committedReceiptCount === 1 &&
      sample.chosenCourseMatchesVersion === 1 &&
      sample.archiveOperationCount === 1 &&
      sample.archiveTaskCount === 0,
  };
};
try {
  if (
    process.env.GITHUB_ACTIONS !== "true" ||
    process.env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
    process.env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    process.env.GITHUB_REF !== REF ||
    !process.env.RUNNER_TEMP ||
    !process.env.CLOUDFLARE_API_TOKEN
  )
    throw new SafeFailure("RUNNER_SCOPE_REQUIRED");
  if (!["budget", "acceptance"].includes(mode))
    throw new SafeFailure("INPUT_INVALID");
  let sql,
    params,
    sampleChoice = "legacy";
  if (mode === "budget") {
    sql = budgetSql;
    params = ["2026-10-17", "2026-10", 1000000];
  } else {
    const username = process.env.DIAGNOSTIC_USERNAME,
      retention = process.env.DIAGNOSTIC_RETENTION;
    sampleChoice = process.env.DIAGNOSTIC_SAMPLE || "legacy";
    if (
      !["provest", "provestx"].includes(username) ||
      typeof retention !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(retention) ||
      !Number.isFinite(Date.parse(retention)) ||
      new Date(retention).toISOString() !== retention ||
      !["legacy", ...Object.keys(queueSamples)].includes(sampleChoice)
    )
      throw new SafeFailure("INPUT_INVALID");
    sql = acceptanceSql;
    const sampleHash = queueSamples[sampleChoice]?.sha256 ?? null;
    params = [username, retention, sampleHash, sampleHash];
  }
  let response;
  report.queryCount = 1;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sql, params }),
    });
  } catch {
    throw new SafeFailure("D1_REQUEST_UNAVAILABLE");
  }
  report.httpStatus = response.status;
  if (!response.ok) throw new SafeFailure("D1_HTTP_ERROR");
  let body;
  try {
    body = await response.json();
  } catch {
    throw new SafeFailure("D1_RESPONSE_INVALID");
  }
  if (
    body?.success !== true ||
    !Array.isArray(body.result) ||
    body.result.length !== 1 ||
    body.result[0]?.success !== true
  )
    throw new SafeFailure("D1_QUERY_REJECTED");
  const result = body.result[0];
  if (result.meta?.rows_written !== 0 || result.meta?.changed_db !== false)
    throw new SafeFailure("D1_READ_ONLY_UNCONFIRMED");
  if (!Array.isArray(result.results) || result.results.length !== 1)
    throw new SafeFailure("STRUCTURE_INVALID");
  const raw = result.results[0];
  if (mode === "budget") {
    const totals = exact(
      raw,
      Object.fromEntries(
        budgetKeys.map((key) => [key, budgetBits.has(key) ? bit : integer]),
      ),
    );
    Object.assign(report, {
      status: "success",
      code: "FIXED_CURRENT_BUDGET_READ",
      totals,
      budgetBoundaryValid:
        totals.clockDayMatches === 1 &&
        totals.clockMonthMatches === 1 &&
        totals.importMarkerCount === 1 &&
        totals.invalidMoneyRows === 0,
      semantics: {
        committedMeansHeldPlusSettled: true,
        oneYuanIsReservationNotActualCharge: true,
        earlierDayUnknownOnlyCountsItsRecordedMonth: true,
      },
    });
  } else {
    const sample = readAcceptanceSample(raw);
    if (raw.matchedCount !== 1) {
      Object.assign(report, {
        status: "success",
        code: "TARGET_NOT_UNIQUE_DETAILS_SKIPPED",
        matchedCount: raw.matchedCount,
      });
    } else {
      Object.assign(report, {
        status: "success",
        code: "FIXED_PHOTO_SAMPLE_READ",
        matchedCount: 1,
        sample,
        ...(sampleChoice !== "legacy"
          ? { queueAcceptance: queueAcceptance(sample, sampleChoice) }
          : {}),
        semantics: {
          microsPerCny: 1000000,
          sentAtIsLocalMarkerNotProviderReceipt: true,
          unknownChargeIsNotZero: true,
          frontendContentReviewStillRequired: true,
        },
      });
    }
  }
  report.readOnly = { rowsWritten: 0, changedDb: false };
} catch (error) {
  report.code =
    error instanceof SafeFailure && codes.has(error.code)
      ? error.code
      : "DIAGNOSTIC_UNAVAILABLE";
  process.exitCode = 1;
} finally {
  const output = JSON.stringify(report, null, 2) + "\n";
  try {
    if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_TEMP) {
      const file = path.join(
        process.env.RUNNER_TEMP,
        "photo-acceptance-20261017",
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
