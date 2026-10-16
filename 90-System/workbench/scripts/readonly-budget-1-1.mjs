// Temporary production observation. Never import a runtime, boot a ledger,
// acquire a lease, authenticate a user, reserve funds, export data or call AI.
import { pathToFileURL } from "node:url";
import { chinaDate } from "../lib/beijing-time.mjs";

const root =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50";
const worker = "/workers/scripts/unncstudy-workbench";
const databaseId = "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6";
const queryPath = `/d1/database/${databaseId}/query`;
const held =
  "CASE WHEN state IN ('reserved','sent','unknown') THEN reserved_cost_micros ELSE 0 END";
const spent = "CASE WHEN state='settled' THEN charged_cost_micros ELSE 0 END";
const activeQuestions =
  "CASE WHEN state IN ('reserved','sent','unknown','settled') THEN questions ELSE 0 END";

// Closed query inventory: only aggregate/schema data leaves D1. No original
// payload, principal, attempt, UUID, hash, source body or credential is selected.
export const fixedSelects = Object.freeze({
  tables:
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('workbench_snapshot','ai_daily_usage') ORDER BY name",
  columns:
    "SELECT name,type FROM pragma_table_info('ai_daily_usage') ORDER BY cid",
  snapshot: `WITH raw AS (
    SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'
  ), safe AS (SELECT json_valid(payload) valid,CASE WHEN json_valid(payload) THEN payload ELSE '{}' END p FROM raw)
  SELECT COUNT(*) rows,COALESCE(SUM(valid),0) valid_json,
    COALESCE(SUM(json_type(p,'$.schemaVersion')='text'),0) schema_text,
    COALESCE(SUM(json_extract(p,'$.schemaVersion')='platform-ai-budget-v2'),0) schema_v2,
    COALESCE(SUM(json_type(p,'$.policyHash')='text' AND length(json_extract(p,'$.policyHash'))=64 AND json_extract(p,'$.policyHash') NOT GLOB '*[^a-f0-9]*'),0) hash_shape,
    COALESCE(SUM(json_type(p,'$.revision')='integer' AND json_extract(p,'$.revision')>=0),0) revision_shape,
    COALESCE(SUM(json_type(p,'$.reservations')='array'),0) reservations_array,
    COALESCE(SUM(CASE WHEN json_type(p,'$.reservations')='array' THEN json_array_length(p,'$.reservations') ELSE 0 END),0) reservations
  FROM safe`,
  legacy: `WITH raw AS (
    SELECT CASE WHEN json_valid(payload) THEN payload ELSE '{}' END p FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'
  ), items AS (
    SELECT CASE WHEN e.type='object' THEN e.value ELSE '{}' END r,e.type FROM raw,json_each(CASE WHEN json_type(p,'$.reservations')='array' THEN json_extract(p,'$.reservations') ELSE '[]' END) e
  ) SELECT COUNT(*) reservations,
    COALESCE(SUM(type='object'),0) objects,
    COALESCE(SUM(json_extract(r,'$.state')='reserved'),0) reserved,
    COALESCE(SUM(json_extract(r,'$.state')='unknown'),0) unknown,
    COALESCE(SUM(json_extract(r,'$.state')='consumed'),0) consumed,
    COALESCE(SUM(json_extract(r,'$.state')='not_sent'),0) not_sent,
    COALESCE(SUM(json_type(r,'$.reservedCostMicros')='integer' AND json_extract(r,'$.reservedCostMicros')>0),0) positive_costs,
    COALESCE(SUM(json_type(r,'$.resource')='object'),0) resource_scoped,
    COALESCE(SUM(json_type(r,'$.ownerId')='text'),0) owner_scoped
  FROM items`,
  states: `SELECT CASE WHEN state IN ('prepared','reserved','sent','settled','unknown','not_sent','imported') THEN state ELSE 'unexpected' END state,
    CASE WHEN purpose IN ('practice','upload') THEN purpose ELSE 'unexpected' END purpose,COUNT(*) rows
    FROM ai_daily_usage GROUP BY 1,2 ORDER BY 1,2`,
  health: `SELECT COUNT(*) rows,
    COALESCE(SUM(attempt_id='__legacy_budget_import__' AND state='imported'),0) import_markers,
    COALESCE(SUM(budget_binding IS NOT NULL),0) bound_rows,
    COALESCE(SUM(state NOT IN ('prepared','imported') AND budget_binding IS NOT NULL),0) counted_bound_calls,
    COALESCE(SUM(typeof(questions)<>'integer' OR questions<0 OR questions>1000 OR typeof(reserved_cost_micros)<>'integer' OR reserved_cost_micros<0 OR (state='settled' AND (typeof(charged_cost_micros)<>'integer' OR charged_cost_micros<0 OR charged_cost_micros>reserved_cost_micros)) OR purpose NOT IN ('practice','upload') OR state NOT IN ('prepared','reserved','sent','settled','unknown','not_sent','imported') OR (purpose='upload' AND questions<>0)),0) invalid_rows
    FROM ai_daily_usage`,
  totals: `SELECT
    COALESCE(SUM(CASE WHEN day=? THEN ${held} ELSE 0 END),0) daily_held,
    COALESCE(SUM(CASE WHEN day=? THEN ${spent} ELSE 0 END),0) daily_spent,
    COALESCE(SUM(CASE WHEN day=? AND purpose='practice' THEN ${held}+${spent} ELSE 0 END),0) daily_practice,
    COALESCE(SUM(CASE WHEN substr(day,1,7)=? THEN ${held} ELSE 0 END),0) monthly_held,
    COALESCE(SUM(CASE WHEN substr(day,1,7)=? THEN ${spent} ELSE 0 END),0) monthly_spent,
    COALESCE(SUM(CASE WHEN day=? THEN ${activeQuestions} ELSE 0 END),0) daily_questions,
    COALESCE(SUM(CASE WHEN substr(day,1,7)=? THEN ${activeQuestions} ELSE 0 END),0) monthly_questions
    FROM ai_daily_usage`,
  subjects: `SELECT COUNT(*) subjects,COALESCE(MAX(q),0) max_questions,
    COALESCE(SUM(q>=100),0) at_or_over_limit,COALESCE(SUM(q>100),0) over_limit,
    COALESCE(SUM(q+1<=100),0) can_add_one,COALESCE(SUM(q+100<=100),0) can_add_hundred
    FROM (SELECT SUM(${activeQuestions}) q FROM ai_daily_usage WHERE day=? GROUP BY principal_key)`,
});

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const fail = () => {
  throw new Error("Read-only diagnostic unavailable");
};
function counts(row, keys) {
  if (!isRecord(row)) fail();
  return Object.fromEntries(
    keys.map((key) => {
      const value = row[key];
      if (!Number.isSafeInteger(value) || value < 0) fail();
      return [key, value];
    }),
  );
}

export async function runReadOnlyBudgetDiagnostics({
  env = process.env,
  fetchImpl = globalThis.fetch,
  log = (value) => console.log(JSON.stringify(value)),
  now = new Date(),
} = {}) {
  const token = env.CLOUDFLARE_API_TOKEN;
  if (typeof token !== "string" || !token.trim()) fail();
  const day = chinaDate(now),
    month = day.slice(0, 7);
  log({
    label: "scope",
    readOnly: true,
    day,
    month,
    timeZone: "Asia/Shanghai",
  });
  async function request(label, path, sql, params = []) {
    const response = await fetchImpl(root + path, {
      method: sql ? "POST" : "GET",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + token,
        ...(sql ? { "Content-Type": "application/json" } : {}),
      },
      ...(sql ? { body: JSON.stringify({ sql, params }) } : {}),
      signal: AbortSignal.timeout(30000),
    });
    const body = await response.json().catch(() => null);
    log({ label, status: response.status, success: body?.success === true });
    if (!response.ok || body?.success !== true) fail();
    return body.result;
  }
  async function select(name, params = []) {
    if (!Object.hasOwn(fixedSelects, name)) fail();
    const result = await request(name, queryPath, fixedSelects[name], params);
    if (
      !Array.isArray(result) ||
      result.length !== 1 ||
      result[0]?.success !== true ||
      !Array.isArray(result[0].results)
    )
      fail();
    const meta = result[0].meta;
    const rowsWritten = Number.isSafeInteger(meta?.rows_written)
      ? meta.rows_written
      : null;
    const changedDb =
      typeof meta?.changed_db === "boolean" ? meta.changed_db : null;
    log({ label: "select_metadata", query: name, rowsWritten, changedDb });
    if ((rowsWritten !== null && rowsWritten !== 0) || changedDb === true)
      fail();
    return result[0].results;
  }
  const deployments = await request("deployments", worker + "/deployments");
  const versions = deployments?.deployments?.[0]?.versions;
  const single100 = versions?.length === 1 && versions[0].percentage === 100;
  log({
    label: "active_version_shape",
    count: versions?.length ?? 0,
    single100,
  });
  if (!single100 || typeof versions[0].version_id !== "string") fail();
  const version = await request(
    "active-version",
    worker + "/versions/" + encodeURIComponent(versions[0].version_id),
  );
  const bindings = version?.resources?.bindings;
  if (!Array.isArray(bindings)) fail();
  log({
    label: "binding_structure",
    count: bindings.length,
    flags: [
      "ACCOUNTS_ENABLED",
      "STAGE2_ACCESS_ENABLED",
      "STAGE2_MAINTENANCE_ENABLED",
    ].map((name) => {
      const matches = bindings.filter((binding) => binding.name === name);
      const binding = matches[0],
        value = binding?.text ?? binding?.value;
      return {
        name,
        count: matches.length,
        plainText: binding?.type === "plain_text",
        textField: typeof binding?.text === "string",
        valueField: typeof binding?.value === "string",
        isTrue: value === "true",
        isFalse: value === "false",
      };
    }),
    resources: ["ASSETS", "DB", "MATERIAL_ORIGINALS", "MATERIAL_CLEAN"].map(
      (name) => ({
        name,
        count: bindings.filter((b) => b.name === name).length,
      }),
    ),
    expectedDatabase:
      bindings.filter(
        (b) =>
          b.name === "DB" &&
          b.type === "d1" &&
          (b.database_id ?? b.id) === databaseId &&
          (!b.database_id || !b.id || b.database_id === b.id),
      ).length === 1,
  });
  const tables = await select("tables");
  const present = ["workbench_snapshot", "ai_daily_usage"].map((name) => ({
    name,
    present: tables.some((table) => table.name === name),
  }));
  log({ label: "table_structure", tables: present });
  if (present.some((table) => !table.present)) fail();
  const columns = await select("columns");
  const required = [
    "attempt_id",
    "day",
    "principal_key",
    "purpose",
    "request_hash",
    "questions",
    "reserved_cost_micros",
    "charged_cost_micros",
    "state",
    "budget_binding",
    "reserved_at",
    "sent_at",
    "settled_at",
    "result_hash",
  ];
  const schemaMatches =
    columns.length === required.length &&
    required.every(
      (name) => columns.filter((c) => c.name === name).length === 1,
    );
  log({ label: "usage_columns", count: columns.length, schemaMatches });
  if (!schemaMatches) fail();
  const snapshot = counts((await select("snapshot"))[0], [
    "rows",
    "valid_json",
    "schema_text",
    "schema_v2",
    "hash_shape",
    "revision_shape",
    "reservations_array",
    "reservations",
  ]);
  log({ label: "historical_snapshot_structure", ...snapshot });
  const legacy = counts((await select("legacy"))[0], [
    "reservations",
    "objects",
    "reserved",
    "unknown",
    "consumed",
    "not_sent",
    "positive_costs",
    "resource_scoped",
    "owner_scoped",
  ]);
  log({ label: "historical_reservation_counts", ...legacy });
  const states = await select("states");
  log({
    label: "usage_state_counts",
    groups: states.map((row) => {
      if (
        ![
          "prepared",
          "reserved",
          "sent",
          "settled",
          "unknown",
          "not_sent",
          "imported",
          "unexpected",
        ].includes(row.state) ||
        !["practice", "upload", "unexpected"].includes(row.purpose)
      )
        fail();
      return {
        state: row.state,
        purpose: row.purpose,
        ...counts(row, ["rows"]),
      };
    }),
  });
  const health = counts((await select("health"))[0], [
    "rows",
    "import_markers",
    "bound_rows",
    "counted_bound_calls",
    "invalid_rows",
  ]);
  log({ label: "usage_health", ...health });
  const totals = counts(
    (await select("totals", [day, day, day, month, month, day, month]))[0],
    [
      "daily_held",
      "daily_spent",
      "daily_practice",
      "monthly_held",
      "monthly_spent",
      "daily_questions",
      "monthly_questions",
    ],
  );
  const subjects = counts((await select("subjects", [day]))[0], [
    "subjects",
    "max_questions",
    "at_or_over_limit",
    "over_limit",
    "can_add_one",
    "can_add_hundred",
  ]);
  log({ label: "usage_totals_micros", ...totals });
  log({ label: "anonymous_subject_question_counts", ...subjects });
  const d = totals.daily_held + totals.daily_spent,
    m = totals.monthly_held + totals.monthly_spent;
  if (![d, m].every(Number.isSafeInteger)) fail();
  const ledgerArithmeticAvailable =
    health.import_markers === 1 && health.invalid_rows === 0;
  log({
    label: "dry_run_limits",
    questionsPerSubjectDay: 100,
    dailyCostMicros: 10000000,
    monthlyCostMicros: 100000000,
    dailyPracticeCostMicros: 7000000,
    monthlyUploadReserveMicros: 3000000,
    legacyImportRecorded: health.import_markers === 1,
    ledgerArithmeticAvailable,
    legacyValidation:
      "structure_only_not_full_schema_or_request_hash_validation",
    writes: false,
    runtimeAdmissionChecked: false,
  });
  log({
    label: "ledger_only_remaining_dry_run",
    dailyCostMicros: Math.max(0, 10000000 - d),
    monthlyCostMicros: Math.max(0, 100000000 - m),
    practiceCostMicros: Math.max(
      0,
      Math.min(
        7000000 - totals.daily_practice,
        10000000 - d,
        100000000 - m - 3000000,
      ),
    ),
    worstObservedSubjectQuestions: Math.max(0, 100 - subjects.max_questions),
    ready: ledgerArithmeticAvailable,
    atomicSnapshot: false,
  });
  for (const [purpose, questions, cost] of [
    ["upload", 0, 1],
    ["upload", 0, 3000000],
    ["practice", 1, 1],
    ["practice", 100, 1000000],
    ["practice", 1, 7000000],
  ]) {
    const money = m + cost <= 100000000 && d + cost <= 10000000;
    const reserve =
      purpose === "upload" ||
      (totals.daily_practice + cost <= 7000000 &&
        100000000 - m >= 3000000 + cost);
    const existing =
      questions === 0 || subjects.max_questions + questions <= 100;
    log({
      label: "ledger_only_admission_dry_run",
      purpose,
      questions,
      hypotheticalQuoteMicros: cost,
      moneyAllowed: money,
      uploadReserveAllowed: reserve,
      worstExistingSubjectQuestionAllowed: existing,
      newSubjectAllowed: ledgerArithmeticAvailable ? money && reserve : null,
      allObservedSubjectsAllowed: ledgerArithmeticAvailable
        ? money && reserve && existing
        : null,
      status: ledgerArithmeticAvailable
        ? "ledger_only_no_model_or_identity_check"
        : "pending_legacy_import_or_invalid_rows",
    });
  }
  log({
    label: "complete",
    readOnly: true,
    legacyImportInvoked: false,
    modelCalls: 0,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  runReadOnlyBudgetDiagnostics().catch(() => {
    console.error("Read-only diagnostics failed; no response body was printed");
    process.exitCode = 1;
  });
