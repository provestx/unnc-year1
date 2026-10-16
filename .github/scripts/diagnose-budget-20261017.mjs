// Runner-only, fixed-scope SELECT. Never execute this script on a workstation.
import fs from 'node:fs';
import path from 'node:path';

const DAY = '2026-10-17';
const MONTH = '2026-10';
const REF = 'refs/heads/codex/diagnose-budget-20261017';
const NEXT_UPLOAD_MICROS = 1_000_000;
const ENDPOINT = 'https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query';
const report = {
  scope: 'fixed-budget-20261017', day: DAY, month: MONTH,
  status: 'failed', code: 'DIAGNOSTIC_UNAVAILABLE', queryCount: 0,
  httpStatus: null, reservationPerformed: false,
};
class SafeFailure extends Error {
  constructor(code) { super(code); this.code = code; }
}
const safeCodes = new Set([
  'RUNNER_SCOPE_REQUIRED', 'FIXED_DAY_EXPIRED', 'D1_REQUEST_UNAVAILABLE',
  'D1_HTTP_ERROR', 'D1_RESPONSE_INVALID', 'D1_QUERY_REJECTED',
  'D1_READ_ONLY_UNCONFIRMED', 'AGGREGATE_SHAPE_INVALID',
]);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const exactKeys = (value, keys) => value && typeof value === 'object'
  && !Array.isArray(value) && Object.keys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));

// No identifier, account, hash, body, key, binding or full JSON is projected.
// The singleton legacy pool is used only for structural/migration checks and
// fixed-period aggregates. Its amounts are not added to ai_daily_usage.
const sql = `WITH
pool AS (
  SELECT CASE WHEN json_valid(payload) THEN payload ELSE '{}' END AS payload
  FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'
), pool_items AS (
  SELECT CASE WHEN j.type='object' THEN j.value ELSE '{}' END AS item,
    CASE WHEN j.type='object' THEN 1 ELSE 0 END AS object_valid
  FROM pool p, json_each(
    CASE WHEN json_type(p.payload,'$.reservations')='array'
      THEN json_extract(p.payload,'$.reservations') ELSE '[]' END
  ) j
), legacy AS (
  SELECT
    json_extract(item,'$.attemptId') AS attempt_id,
    date(COALESCE(json_extract(item,'$.dispatchedAt'),json_extract(item,'$.reservedAt')),'+8 hours') AS day,
    CASE WHEN json_extract(item,'$.resource.kind')='learning_session' THEN 'practice'
      WHEN json_type(item,'$.intakeId')='text' AND json_type(item,'$.resource') IS NULL THEN 'upload'
      ELSE 'unrecognized' END AS purpose,
    CASE WHEN json_extract(item,'$.state') IN ('reserved','unknown','consumed','not_sent')
      THEN json_extract(item,'$.state') ELSE 'unrecognized' END AS state,
    json_extract(item,'$.reservedCostMicros') AS reserved,
    json_extract(item,'$.chargedCostMicros') AS charged,
    CASE WHEN object_valid=1 AND json_type(item,'$.attemptId')='text'
      AND length(json_extract(item,'$.attemptId'))=36
      AND json_extract(item,'$.attemptId') NOT GLOB '*[^a-fA-F0-9-]*'
      AND json_type(item,'$.reservedCostMicros')='integer'
      AND json_extract(item,'$.reservedCostMicros') BETWEEN 1 AND 100000000
      AND (json_type(item,'$.chargedCostMicros') IS NULL
        OR (json_type(item,'$.chargedCostMicros')='integer'
          AND json_extract(item,'$.chargedCostMicros') BETWEEN 0 AND json_extract(item,'$.reservedCostMicros')))
      AND julianday(json_extract(item,'$.reservedAt')) IS NOT NULL
      AND (json_type(item,'$.dispatchedAt') IN ('null') OR json_type(item,'$.dispatchedAt') IS NULL
        OR julianday(json_extract(item,'$.dispatchedAt'))>=julianday(json_extract(item,'$.reservedAt')))
      AND ((json_extract(item,'$.state')='reserved'
        AND json_type(item,'$.settledAt')='null' AND json_type(item,'$.resultHash')='null')
        OR (json_extract(item,'$.state') IN ('unknown','consumed','not_sent')
          AND julianday(json_extract(item,'$.settledAt'))>=MAX(julianday(json_extract(item,'$.reservedAt')),
            COALESCE(julianday(json_extract(item,'$.dispatchedAt')),julianday(json_extract(item,'$.reservedAt'))))
          AND json_type(item,'$.resultHash')='text' AND length(json_extract(item,'$.resultHash'))=64
          AND json_extract(item,'$.resultHash') NOT GLOB '*[^a-f0-9]*'))
      AND (json_extract(item,'$.state')<>'not_sent' OR json_type(item,'$.dispatchedAt')='null')
      AND (json_type(item,'$.chargedCostMicros') IS NULL
        OR json_extract(item,'$.state')='consumed'
        OR (json_extract(item,'$.state')='not_sent' AND json_extract(item,'$.chargedCostMicros')=0))
      THEN 1 ELSE 0 END AS fields_valid
  FROM pool_items
), usage_scoped AS (
  SELECT 'day' AS period,purpose,state,reserved_cost_micros AS reserved,charged_cost_micros AS charged
  FROM ai_daily_usage WHERE day='2026-10-17'
  UNION ALL
  SELECT 'month',purpose,state,reserved_cost_micros,charged_cost_micros
  FROM ai_daily_usage WHERE substr(day,1,7)='2026-10'
), legacy_scoped AS (
  SELECT 'day' AS period,purpose,state,reserved,charged FROM legacy WHERE day='2026-10-17'
  UNION ALL
  SELECT 'month',purpose,state,reserved,charged FROM legacy WHERE substr(day,1,7)='2026-10'
), buckets AS (
  SELECT 'dailyUsage' AS layer,period,
    CASE WHEN purpose IN ('practice','upload') THEN purpose ELSE 'unrecognized' END AS purpose,
    CASE WHEN state IN ('prepared','reserved','sent','settled','unknown','not_sent','imported')
      THEN state ELSE 'unrecognized' END AS state,
    COUNT(*) AS count,
    SUM(CASE WHEN state IN ('reserved','sent','unknown') THEN reserved ELSE 0 END) AS heldMicros,
    SUM(CASE WHEN state='settled' THEN charged ELSE 0 END) AS spentMicros
  FROM usage_scoped GROUP BY period,3,4
  UNION ALL
  SELECT 'legacyPool',period,purpose,state,COUNT(*),
    SUM(CASE WHEN state IN ('reserved','unknown') THEN reserved ELSE 0 END),
    SUM(CASE WHEN state='consumed' THEN COALESCE(charged,reserved) ELSE 0 END)
  FROM legacy_scoped GROUP BY period,purpose,state
)
SELECT
  (SELECT COUNT(*) FROM ai_daily_usage WHERE attempt_id='__legacy_budget_import__' AND state='imported') AS importMarkerCount,
  (SELECT COUNT(*) FROM pool) AS poolCount,
  (SELECT COUNT(*) FROM pool WHERE json_extract(payload,'$.schemaVersion')='platform-ai-budget-v2'
    AND json_type(payload,'$.revision')='integer' AND json_extract(payload,'$.revision')>=0
    AND json_type(payload,'$.policyHash')='text' AND length(json_extract(payload,'$.policyHash'))=64
    AND json_extract(payload,'$.policyHash') NOT GLOB '*[^a-f0-9]*'
    AND json_type(payload,'$.reservations')='array' AND json_array_length(payload,'$.reservations')<=1000) AS validPoolCount,
  (SELECT COUNT(*) FROM legacy WHERE fields_valid<>1 OR day IS NULL OR purpose='unrecognized' OR state='unrecognized') AS invalidPoolItemCount,
  (SELECT COUNT(*) FROM (SELECT attempt_id FROM legacy GROUP BY attempt_id HAVING COUNT(*)>1)) AS duplicatePoolAttemptCount,
  (SELECT COUNT(*) FROM legacy l LEFT JOIN ai_daily_usage a ON a.attempt_id=l.attempt_id
    WHERE substr(l.day,1,7)='2026-10' AND a.attempt_id IS NULL) AS scopedPoolMissingUsageCount,
  (SELECT COUNT(*) FROM legacy l JOIN ai_daily_usage a ON a.attempt_id=l.attempt_id
    WHERE substr(l.day,1,7)='2026-10' AND a.reserved_cost_micros<>l.reserved) AS scopedPoolReserveMismatchCount,
  (SELECT COUNT(*) FROM legacy l JOIN ai_daily_usage a ON a.attempt_id=l.attempt_id
    WHERE substr(l.day,1,7)='2026-10' AND (a.day<>l.day OR a.purpose<>l.purpose
      OR a.state IN ('prepared','imported'))) AS scopedPoolAccountingMismatchCount,
  (SELECT COUNT(*) FROM usage_scoped WHERE purpose NOT IN ('practice','upload')
    OR state NOT IN ('prepared','reserved','sent','settled','unknown','not_sent','imported')
    OR typeof(reserved)<>'integer' OR reserved<0
    OR (state='settled' AND (typeof(charged)<>'integer' OR charged<0 OR charged>reserved))) AS invalidUsageScopedCount,
  COALESCE((SELECT json_group_array(json_object('layer',layer,'period',period,'purpose',purpose,
    'state',state,'count',count,'heldMicros',heldMicros,'spentMicros',spentMicros)) FROM buckets),'[]') AS buckets`;

try {
  if (process.env.GITHUB_ACTIONS !== 'true'
      || process.env.GITHUB_REPOSITORY !== 'provestx/unnc-year1'
      || process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch'
      || process.env.GITHUB_REF !== REF || !process.env.RUNNER_TEMP
      || !process.env.CLOUDFLARE_API_TOKEN) throw new SafeFailure('RUNNER_SCOPE_REQUIRED');
  const currentDay = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  if (currentDay !== DAY) throw new SafeFailure('FIXED_DAY_EXPIRED');
  let response;
  report.queryCount = 1;
  try {
    // D1's API uses POST for SQL; the only SQL is the fixed SELECT above.
    // No invocation-log endpoint, application endpoint, R2 or AI is accessed.
    response = await fetch(ENDPOINT, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql }),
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
  const flags = ['importMarkerCount','poolCount','validPoolCount','invalidPoolItemCount',
    'duplicatePoolAttemptCount','scopedPoolMissingUsageCount','scopedPoolReserveMismatchCount',
    'scopedPoolAccountingMismatchCount','invalidUsageScopedCount'];
  if (!exactKeys(raw, [...flags,'buckets']) || !flags.every(key => integer(raw[key])))
    throw new SafeFailure('AGGREGATE_SHAPE_INVALID');
  let buckets;
  try { buckets = JSON.parse(raw.buckets); } catch { throw new SafeFailure('AGGREGATE_SHAPE_INVALID'); }
  const states = new Set(['prepared','reserved','sent','settled','unknown','not_sent','imported','consumed','unrecognized']);
  if (!Array.isArray(buckets) || buckets.length > 100 || !buckets.every(row =>
    exactKeys(row, ['layer','period','purpose','state','count','heldMicros','spentMicros'])
    && ['dailyUsage','legacyPool'].includes(row.layer) && ['day','month'].includes(row.period)
    && ['practice','upload','unrecognized'].includes(row.purpose) && states.has(row.state)
    && integer(row.count) && row.count > 0 && integer(row.heldMicros) && integer(row.spentMicros)))
    throw new SafeFailure('AGGREGATE_SHAPE_INVALID');
  // Rebuild every public object from allowlisted aggregate fields.
  const safeBuckets = buckets.map(row => ({
    layer: row.layer, period: row.period, purpose: row.purpose, state: row.state,
    count: row.count, heldMicros: row.heldMicros, spentMicros: row.spentMicros,
  }));
  const total = (period, purpose) => safeBuckets.filter(row => row.layer === 'dailyUsage'
    && row.period === period && (!purpose || row.purpose === purpose))
    .reduce((sum,row) => sum + row.heldMicros + row.spentMicros, 0);
  const dailyUsedMicros = total('day');
  const monthlyUsedMicros = total('month');
  const uploadDailyUsedMicros = total('day','upload');
  const practiceDailyUsedMicros = total('day','practice');
  if (![dailyUsedMicros,monthlyUsedMicros,uploadDailyUsedMicros,practiceDailyUsedMicros].every(integer))
    throw new SafeFailure('AGGREGATE_SHAPE_INVALID');
  const legacyPoolPresent = raw.poolCount > 0;
  const legacyPoolFinancialChecksConsistent = raw.poolCount === 0 || (raw.poolCount === 1
    && raw.validPoolCount === 1 && raw.invalidPoolItemCount === 0 && raw.duplicatePoolAttemptCount === 0
    && raw.scopedPoolMissingUsageCount === 0 && raw.scopedPoolReserveMismatchCount === 0
    && raw.scopedPoolAccountingMismatchCount === 0);
  // Runtime boot returns immediately once the import marker exists. Absence of
  // the old singleton alone cannot invalidate an initialized current ledger.
  const ledgerReady = raw.importMarkerCount === 1 && raw.invalidUsageScopedCount === 0
    && legacyPoolFinancialChecksConsistent;
  const withinDaily10 = dailyUsedMicros + NEXT_UPLOAD_MICROS <= 10_000_000;
  const withinMonthly100 = monthlyUsedMicros + NEXT_UPLOAD_MICROS <= 100_000_000;
  const withinStrictUploadDaily3 = uploadDailyUsedMicros + NEXT_UPLOAD_MICROS <= 3_000_000;
  Object.assign(report, {
    status: 'success', code: 'BUDGET_AGGREGATES_READ',
    readOnly: { rowsWritten: 0, changedDb: false, rowsRead: integer(result.meta.rows_read) ? result.meta.rows_read : null },
    structure: Object.fromEntries(flags.map(key => [key,raw[key]])), buckets: safeBuckets,
    money: { currency: 'CNY', unitsPerYuan: 1_000_000, nextUploadReserveMicros: NEXT_UPLOAD_MICROS,
      dailyUsedMicros, monthlyUsedMicros, uploadDailyUsedMicros, practiceDailyUsedMicros },
    nextUploadSnapshot: { ledgerReady, legacyPoolPresent, legacyPoolFinancialChecksConsistent,
      withinDaily10, withinMonthly100, withinStrictUploadDaily3,
      withinExistingStrictBudget: ledgerReady && withinDaily10 && withinMonthly100 && withinStrictUploadDaily3,
      runtimeDailyLedgerAmountChecksOnly: withinDaily10 && withinMonthly100 },
    semantics: {
      authoritativeLayer: 'dailyUsage', legacyPoolAddedToUsage: false,
      legacyPoolChecksAreFinancialStructureOnly: true,
      legacyPoolPeriodBasis: 'Beijing-date-of-dispatchedAt-or-reservedAt-same-as-one-time-import',
      unknownAndSentKeepFullReservation: true, settledUsesKnownCharge: true,
      upload3IsStrictRequestedBoundary: true, actualRuntimeHasSeparateUpload3Check: false,
      snapshotIsNotReservationOrPermission: true,
    },
  });
} catch (error) {
  report.code = error instanceof SafeFailure && safeCodes.has(error.code)
    ? error.code : 'DIAGNOSTIC_UNAVAILABLE';
  process.exitCode = 1;
} finally {
  // Never print error messages, stacks, request SQL, raw responses or env.
  const safeOutput = JSON.stringify(report, null, 2) + '\n';
  try {
    if (process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_TEMP) {
      const output = path.join(process.env.RUNNER_TEMP, 'budget-20261017', 'aggregate.json');
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.writeFileSync(output, safeOutput);
    }
    console.log(safeOutput);
  } catch {
    console.log('{"status":"failed","code":"DIAGNOSTIC_OUTPUT_UNAVAILABLE"}');
    process.exitCode = 1;
  }
}
