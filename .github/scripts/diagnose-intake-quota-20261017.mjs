// Fixed runner-only SELECT after one rejected upload. No retry or mutation.
import fs from 'node:fs';
import path from 'node:path';

const REF = 'refs/heads/codex/diagnose-intake-quota-20261017';
const UTC_DAY = '2026-10-16';
const SINCE = '2026-10-16T19:08:20.000Z';
const SAMPLE_BYTES = 22_643;
const ENDPOINT = 'https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query';
const report = {
  scope: 'fixed-owner-intake-quota-20261017', utcDay: UTC_DAY, since: SINCE,
  status: 'failed', code: 'DIAGNOSTIC_UNAVAILABLE', queryCount: 0,
  httpStatus: null, mutationPerformed: false, modelCalled: false,
};
class SafeFailure extends Error {
  constructor(code) { super(code); this.code = code; }
}
const codes = new Set(['RUNNER_SCOPE_REQUIRED','FIXED_DAY_EXPIRED','D1_REQUEST_UNAVAILABLE',
  'D1_HTTP_ERROR','D1_RESPONSE_INVALID','D1_QUERY_REJECTED','D1_READ_ONLY_UNCONFIRMED',
  'AGGREGATE_SHAPE_INVALID','ACCOUNT_NOT_UNIQUE']);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const exactKeys = (value, keys) => value && typeof value === 'object'
  && !Array.isArray(value) && Object.keys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));
const states = new Set(['staged','validating','parsing','awaiting_confirmation','committed',
  'failed','cancelled','reclaim_pending','reclaimed','unrecognized']);
const modelStates = new Set(['none','queued','running','complete','failed','unknown','cancelled','unrecognized']);
const usageStates = new Set(['prepared','reserved','sent','settled','unknown','not_sent','imported','unrecognized']);
const deadlines = new Set(['none','invalid','expired','unexpired']);

// Identifiers and payloads exist only inside CTEs. Only aggregates and closed
// enums reach the response; no username, ID, hash, body or credential is output.
const sql = `WITH target AS (
  SELECT id FROM auth_users WHERE username='provest'
), compared AS (
  SELECT u.id,CASE WHEN EXISTS(SELECT 1 FROM platform_owner p WHERE p.user_id=u.id)
    THEN 'platform_owner' ELSE 'account_user' END AS role
  FROM auth_users u WHERE u.username IN ('provest','provestx')
), owned AS (
  SELECT m.state,
    CASE WHEN json_valid(m.payload) THEN m.payload ELSE '{}' END AS payload,
    CASE WHEN json_valid(m.payload) THEN 0 ELSE 1 END AS invalid_payload
  FROM material_intakes m JOIN target t ON m.owner_id=t.id
), grouped AS (
  SELECT CASE WHEN state IN ('staged','validating','parsing','awaiting_confirmation','committed',
    'failed','cancelled','reclaim_pending','reclaimed') THEN state ELSE 'unrecognized' END AS state,
    CASE WHEN json_extract(payload,'$.status.modelJob.state') IS NULL THEN 'none'
      WHEN json_extract(payload,'$.status.modelJob.state') IN ('queued','running','complete','failed','unknown','cancelled')
        THEN json_extract(payload,'$.status.modelJob.state') ELSE 'unrecognized' END AS modelState,
    CASE WHEN json_extract(payload,'$.workDeadline') IS NULL THEN 'none'
      WHEN julianday(json_extract(payload,'$.workDeadline')) IS NULL THEN 'invalid'
      WHEN julianday(json_extract(payload,'$.workDeadline'))<=julianday('now') THEN 'expired'
      ELSE 'unexpired' END AS deadlineState, COUNT(*) AS count
  FROM owned GROUP BY 1,2,3
), recent_usage AS (
  SELECT a.purpose,a.state,a.reserved_cost_micros,a.charged_cost_micros
  FROM ai_daily_usage a JOIN target t ON a.principal_key='native:'||t.id
  WHERE a.reserved_at>='2026-10-16T19:08:20.000Z'
), usage_grouped AS (
  SELECT CASE WHEN purpose IN ('practice','upload') THEN purpose ELSE 'unrecognized' END AS purpose,
    CASE WHEN state IN ('prepared','reserved','sent','settled','unknown','not_sent','imported') THEN state ELSE 'unrecognized' END AS state,
    COUNT(*) AS count,SUM(reserved_cost_micros) AS originalReservedMicros,
    SUM(CASE WHEN state IN ('reserved','sent','unknown') THEN reserved_cost_micros ELSE 0 END) AS heldMicros,
    SUM(CASE WHEN state='settled' THEN charged_cost_micros ELSE 0 END) AS spentMicros
  FROM recent_usage GROUP BY 1,2
)
SELECT
  (SELECT COUNT(*) FROM target) AS accountMatchedCount,
  (SELECT COUNT(DISTINCT id) FROM compared) AS comparedDistinctAccountCount,
  (SELECT COUNT(*) FROM target t JOIN platform_owner p ON p.user_id=t.id) AS targetOwnerBindingCount,
  (SELECT json_group_array(json_object('role',role,'count',count))
    FROM (SELECT role,COUNT(*) AS count FROM compared GROUP BY role)) AS roleBuckets,
  (SELECT COUNT(*) FROM owned) AS ownedIntakeCount,
  (SELECT COALESCE(SUM(invalid_payload),0) FROM owned) AS invalidPayloadCount,
  (SELECT COUNT(*) FROM owned WHERE state IN ('staged','validating','parsing','awaiting_confirmation')) AS activeCount,
  (SELECT COALESCE(SUM(COALESCE(json_extract(payload,'$.uploadByteLength'),json_extract(payload,'$.byteLength'))),0)
    FROM owned WHERE json_extract(payload,'$.uploadedAt')>='2026-10-16T00:00:00.000Z') AS exactQuotaBytesSinceUtcDayStart,
  (SELECT COALESCE(SUM(COALESCE(json_extract(payload,'$.uploadByteLength'),json_extract(payload,'$.byteLength'))),0)
    FROM owned WHERE json_extract(payload,'$.uploadedAt')>='2026-10-16T00:00:00.000Z'
      AND json_extract(payload,'$.uploadedAt')<'2026-10-17T00:00:00.000Z') AS bytesWithinUtcOct16,
  (SELECT COUNT(*) FROM owned WHERE json_extract(payload,'$.filename')='unnc-ai-foreground-sample.png'
    AND json_extract(payload,'$.uploadedAt')>='2026-10-16T19:08:20.000Z') AS matchingSampleCount,
  (SELECT COUNT(*) FROM owned WHERE json_extract(payload,'$.uploadedAt')>='2026-10-16T19:08:20.000Z') AS allRecentIntakeCount,
  (SELECT json_group_array(json_object('state',state,'modelState',modelState,'deadlineState',deadlineState,'count',count)) FROM grouped) AS intakeBuckets,
  (SELECT COUNT(*) FROM recent_usage) AS recentUsageCount,
  (SELECT COUNT(*) FROM recent_usage WHERE purpose='upload') AS recentUploadUsageCount,
  (SELECT COALESCE(SUM(reserved_cost_micros),0) FROM recent_usage) AS recentOriginalReservedMicros,
  (SELECT COALESCE(SUM(CASE WHEN state IN ('reserved','sent','unknown') THEN reserved_cost_micros ELSE 0 END),0) FROM recent_usage) AS recentHeldMicros,
  (SELECT COALESCE(SUM(CASE WHEN state='settled' THEN charged_cost_micros ELSE 0 END),0) FROM recent_usage) AS recentSpentMicros,
  (SELECT json_group_array(json_object('purpose',purpose,'state',state,'count',count,
    'originalReservedMicros',originalReservedMicros,'heldMicros',heldMicros,'spentMicros',spentMicros)) FROM usage_grouped) AS usageBuckets`;

try {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REPOSITORY !== 'provestx/unnc-year1'
    || process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || process.env.GITHUB_REF !== REF
    || !process.env.RUNNER_TEMP || !process.env.CLOUDFLARE_API_TOKEN)
    throw new SafeFailure('RUNNER_SCOPE_REQUIRED');
  if (new Date().toISOString().slice(0,10) !== UTC_DAY || Date.now() < Date.parse(SINCE))
    throw new SafeFailure('FIXED_DAY_EXPIRED');
  let response;
  report.queryCount = 1;
  try {
    // This POST is solely D1's fixed SELECT API, never invocation logs or AI.
    response = await fetch(ENDPOINT, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({sql}),
    });
  } catch { throw new SafeFailure('D1_REQUEST_UNAVAILABLE'); }
  report.httpStatus = response.status;
  if (!response.ok) throw new SafeFailure('D1_HTTP_ERROR');
  let body;
  try { body = await response.json(); } catch { throw new SafeFailure('D1_RESPONSE_INVALID'); }
  if (body?.success !== true || !Array.isArray(body.result) || body.result.length !== 1
    || body.result[0]?.success !== true) throw new SafeFailure('D1_QUERY_REJECTED');
  const result = body.result[0];
  if (result.meta?.rows_written !== 0 || result.meta?.changed_db !== false)
    throw new SafeFailure('D1_READ_ONLY_UNCONFIRMED');
  if (!Array.isArray(result.results) || result.results.length !== 1)
    throw new SafeFailure('AGGREGATE_SHAPE_INVALID');
  const raw = result.results[0];
  const counts = ['accountMatchedCount','comparedDistinctAccountCount','targetOwnerBindingCount',
    'ownedIntakeCount','invalidPayloadCount','activeCount',
    'exactQuotaBytesSinceUtcDayStart','bytesWithinUtcOct16','matchingSampleCount','allRecentIntakeCount',
    'recentUsageCount','recentUploadUsageCount','recentOriginalReservedMicros','recentHeldMicros','recentSpentMicros'];
  if (!exactKeys(raw,[...counts,'roleBuckets','intakeBuckets','usageBuckets']) || !counts.every(key => integer(raw[key])))
    throw new SafeFailure('AGGREGATE_SHAPE_INVALID');
  if (raw.accountMatchedCount !== 1) throw new SafeFailure('ACCOUNT_NOT_UNIQUE');
  let roleBuckets,intakeBuckets,usageBuckets;
  try { roleBuckets=JSON.parse(raw.roleBuckets); intakeBuckets = JSON.parse(raw.intakeBuckets); usageBuckets = JSON.parse(raw.usageBuckets); }
  catch { throw new SafeFailure('AGGREGATE_SHAPE_INVALID'); }
  if (!Array.isArray(roleBuckets) || roleBuckets.length > 2 || !roleBuckets.every(row =>
    exactKeys(row,['role','count']) && ['platform_owner','account_user'].includes(row.role)
    && integer(row.count) && row.count > 0)) throw new SafeFailure('AGGREGATE_SHAPE_INVALID');
  if (!Array.isArray(intakeBuckets) || intakeBuckets.length > 400 || !intakeBuckets.every(row =>
    exactKeys(row,['state','modelState','deadlineState','count']) && states.has(row.state)
    && modelStates.has(row.modelState) && deadlines.has(row.deadlineState) && integer(row.count) && row.count > 0))
    throw new SafeFailure('AGGREGATE_SHAPE_INVALID');
  if (!Array.isArray(usageBuckets) || usageBuckets.length > 30 || !usageBuckets.every(row =>
    exactKeys(row,['purpose','state','count','originalReservedMicros','heldMicros','spentMicros'])
    && ['practice','upload','unrecognized'].includes(row.purpose) && usageStates.has(row.state)
    && ['count','originalReservedMicros','heldMicros','spentMicros'].every(key => integer(row[key])) && row.count > 0))
    throw new SafeFailure('AGGREGATE_SHAPE_INVALID');
  const activeLimitReached = raw.activeCount >= 5;
  const byteLimitWouldBeExceeded = raw.exactQuotaBytesSinceUtcDayStart + SAMPLE_BYTES > 104_857_600;
  Object.assign(report, {
    status: 'success', code: 'FIXED_INTAKE_QUOTA_READ',
    readOnly: {rowsWritten: 0,changedDb: false,rowsRead: integer(result.meta.rows_read) ? result.meta.rows_read : null},
    counts: Object.fromEntries(counts.map(key => [key,raw[key]])),
    roleBuckets: roleBuckets.map(row => ({role:row.role,count:row.count})),
    intakeBuckets: intakeBuckets.map(row => ({state:row.state,modelState:row.modelState,deadlineState:row.deadlineState,count:row.count})),
    usageBuckets: usageBuckets.map(row => ({purpose:row.purpose,state:row.state,count:row.count,
      originalReservedMicros:row.originalReservedMicros,heldMicros:row.heldMicros,spentMicros:row.spentMicros})),
    quotaSnapshot: {comparisonSmallSampleBytes:SAMPLE_BYTES,activeLimit:5,dailyByteLimit:104_857_600,
      activeLimitReached,byteLimitWouldBeExceeded,
      quotaWouldReject: activeLimitReached || byteLimitWouldBeExceeded},
    semantics: {snapshotAfterRejectedUpload:true,activeIncludesAllDatesAndExpiredDeadlines:true,
      exactQuotaBytesHasNoDayEndOrStateFilter:true,moneyUnitsPerYuan:1_000_000,
      originalReservedIncludesReleasedAmounts:true,heldIsCurrentConservativeReservation:true},
  });
} catch (error) {
  report.code = error instanceof SafeFailure && codes.has(error.code) ? error.code : 'DIAGNOSTIC_UNAVAILABLE';
  process.exitCode = 1;
} finally {
  // No exception messages, stacks, raw response, SQL or environment values.
  const output = JSON.stringify(report,null,2) + '\n';
  try {
    if (process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_TEMP) {
      const file = path.join(process.env.RUNNER_TEMP,'owner-intake-quota-20261017','aggregate.json');
      fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.writeFileSync(file,output);
    }
    console.log(output);
  } catch { console.log('{"status":"failed","code":"OUTPUT_UNAVAILABLE"}'); process.exitCode = 1; }
}
