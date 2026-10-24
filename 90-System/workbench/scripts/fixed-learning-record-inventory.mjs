// Manual aggregate inspection only. No caller-supplied SQL, accounts or database.
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query";
export const plannedAccounts = Object.freeze({
  provest: "1d85b241-3c48-4282-88e8-83e24fa950e0",
  provestx: "8be53927-8069-4a84-ab8d-ff74a26a420c",
});
export const originalSnapshot = "2026-10-24T07:32:34.753Z";
export const categories = Object.freeze([
  "raw_mastery",
  "recall_with_mastery_evidence",
  "recall_without_mastery_evidence",
  "missing_mode_with_mastery_evidence",
  "missing_mode_without_mastery_evidence",
  "drill",
  "understanding",
  "unrecognized_mode",
]);
const metrics = Object.freeze([
  "sessions",
  "active",
  "archived",
  "otherState",
  "answers",
  "reports",
  "invalidAnswers",
  "operationSnapshots",
  "masteryProjections",
  "modelCalls",
  "pendingModelCalls",
  "unknownModelCalls",
  "answerIdKeyedTaskCandidates",
  "basisParentPresent",
  "basisParentMissing",
  "externalDrillReferences",
]);
// Raw JSON mode is deliberately inspected before the application's mastery →
// recall compatibility decoder. Historical proof is positive evidence only;
// absence of it never establishes that a recall was ordinary practice.
export const inventorySql = `WITH
 requested(username) AS (VALUES ('provest'),('provestx')),
 accounts AS (
   SELECT r.username,COUNT(a.id) AS matches,MIN(a.id) AS accountId
   FROM requested r LEFT JOIN auth_users a ON a.username=r.username COLLATE NOCASE
   GROUP BY r.username
 ),
 sessions AS (
   SELECT a.username,s.*,
     json_type(s.payload,'$.mode') AS modeType,
     json_extract(s.payload,'$.mode') AS rawMode,
     EXISTS(SELECT 1 FROM private_learning_operations o
       WHERE o.owner_id=s.owner_id AND o.session_id=s.session_id
       AND json_extract(o.evidence,'$.session.mode')='mastery') AS historicalMastery
   FROM accounts a JOIN private_learning_sessions s ON s.owner_id=a.accountId
   WHERE a.matches=1 AND json_extract(s.payload,'$.erased') IS NOT 1
 ),
 classified AS (
   SELECT *,CASE
     WHEN modeType='text' AND rawMode='mastery' THEN 'raw_mastery'
     WHEN modeType='text' AND rawMode='recall' AND historicalMastery=1 THEN 'recall_with_mastery_evidence'
     WHEN modeType='text' AND rawMode='recall' THEN 'recall_without_mastery_evidence'
     WHEN modeType IS NULL AND historicalMastery=1 THEN 'missing_mode_with_mastery_evidence'
     WHEN modeType IS NULL THEN 'missing_mode_without_mastery_evidence'
     WHEN modeType='text' AND rawMode='drill' THEN 'drill'
     WHEN modeType='text' AND rawMode='understanding' THEN 'understanding'
     ELSE 'unrecognized_mode' END AS category
   FROM sessions
 ),
 session_counts AS (
   SELECT username,owner_id,session_id,revision,created_at,category,
     CASE WHEN json_extract(payload,'$.job.state') IN ('queued','running','validated','complete','failed','unknown','cancelled')
       THEN json_extract(payload,'$.job.state')
       WHEN json_type(payload,'$.job') IS NULL OR json_type(payload,'$.job')='null' THEN 'none'
       ELSE 'unrecognized' END AS jobState,COUNT(*) AS sessions,
     SUM(state='active') AS active,SUM(state='archived') AS archived,
     SUM(state NOT IN ('active','archived')) AS otherState,
     SUM(CASE WHEN json_type(payload,'$.answers')='array' THEN json_array_length(payload,'$.answers') ELSE 0 END) AS answers,
     SUM((SELECT COUNT(*) FROM json_each(c.payload,'$.answers') answer
       WHERE answer.type='object' AND json_type(answer.value,'$.grade.report')='object')) AS reports,
     SUM(json_type(payload,'$.answers') IS NOT 'array') AS invalidAnswers,
     SUM((SELECT COUNT(*) FROM private_learning_operations o WHERE o.owner_id=c.owner_id AND o.session_id=c.session_id)) AS operationSnapshots,
     SUM((SELECT COUNT(*) FROM private_learning_mastery p WHERE p.owner_id=c.owner_id AND p.session_id=c.session_id)) AS masteryProjections,
     SUM((SELECT COUNT(*) FROM private_learning_model_calls m WHERE m.owner_id=c.owner_id AND m.session_id=c.session_id)) AS modelCalls,
     SUM((SELECT COUNT(*) FROM private_learning_model_calls m WHERE m.owner_id=c.owner_id AND m.session_id=c.session_id AND m.state='pending')) AS pendingModelCalls,
     SUM((SELECT COUNT(*) FROM private_learning_model_calls m WHERE m.owner_id=c.owner_id AND m.session_id=c.session_id AND m.state='unknown')) AS unknownModelCalls,
     SUM((SELECT COUNT(*) FROM workbench_snapshot w,json_each(w.payload,'$.tasks') task
       WHERE w.id='site-tasks:'||c.owner_id AND task.type='object'
       AND EXISTS(SELECT 1 FROM json_each(c.payload,'$.answers') answer
         WHERE answer.type='object' AND json_extract(task.value,'$.id')='site_'||json_extract(answer.value,'$.answerId')))) AS answerIdKeyedTaskCandidates,
     SUM(category='drill' AND EXISTS(SELECT 1 FROM private_learning_sessions p
       WHERE p.owner_id=c.owner_id AND p.session_id=json_extract(c.payload,'$.guided.basis.sessionId'))) AS basisParentPresent,
     SUM(category='drill' AND NOT EXISTS(SELECT 1 FROM private_learning_sessions p
       WHERE p.owner_id=c.owner_id AND p.session_id=json_extract(c.payload,'$.guided.basis.sessionId'))) AS basisParentMissing,
     SUM((SELECT COUNT(*) FROM classified d WHERE d.owner_id=c.owner_id AND d.category='drill'
       AND json_extract(d.payload,'$.guided.basis.sessionId')=c.session_id
       AND NOT (d.owner_id='${plannedAccounts.provestx}' AND julianday(d.created_at)<=julianday('${originalSnapshot}')))) AS externalDrillReferences
   FROM classified c GROUP BY username,category,session_id
 ),
 counts AS (
   SELECT username,category,${metrics.map((key) => `SUM(${key}) AS ${key}`).join(",")}
   FROM session_counts GROUP BY username,category
 )
 SELECT a.username,a.matches,
   CASE WHEN a.matches=1 THEN a.accountId ELSE NULL END AS accountId,
   strftime('%Y-%m-%dT%H:%M:%fZ','now') AS snapshotAt,
   (SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
     'private_learning_operations_immutable_replace',
     'private_learning_operations_immutable_update',
     'private_learning_operations_immutable_delete')) AS namedImmutableTriggers,
   CASE WHEN a.matches=1 THEN (SELECT json_group_array(json_object(
     'category',category,'sessions',sessions,'active',active,'archived',archived,
     'otherState',otherState,'answers',answers,'reports',reports,'invalidAnswers',invalidAnswers,
     'operationSnapshots',operationSnapshots,'masteryProjections',masteryProjections,
     'modelCalls',modelCalls,'pendingModelCalls',pendingModelCalls,'unknownModelCalls',unknownModelCalls,
     'answerIdKeyedTaskCandidates',answerIdKeyedTaskCandidates,
     'basisParentPresent',basisParentPresent,'basisParentMissing',basisParentMissing,
     'externalDrillReferences',externalDrillReferences
   )) FROM counts WHERE username=a.username) ELSE NULL END AS categories,
   CASE WHEN a.matches=1 THEN (SELECT json_object(
     'sessions',COUNT(*),
     'reports',(SELECT COUNT(*) FROM cloud_reviews r JOIN cloud_sessions s ON s.id=r.session_id WHERE s.owner=a.accountId AND r.result IS NOT NULL),
     'archived',(SELECT COUNT(*) FROM practice_archives p JOIN cloud_sessions s ON s.id=p.session_id WHERE s.owner=a.accountId AND p.restored_at IS NULL)
   ) FROM cloud_sessions s WHERE s.owner=a.accountId) ELSE NULL END AS legacy,
   CASE WHEN a.matches=1 THEN (SELECT json_group_array(json_object(
     'sessionId',session_id,'revision',revision,'category',category,'jobState',jobState,
     ${metrics.map((key) => `'${key}',${key}`).join(",")}
   )) FROM (SELECT * FROM session_counts c WHERE c.username=a.username
     AND ((c.username='provest' AND c.owner_id='${plannedAccounts.provest}')
       OR (c.username='provestx' AND c.owner_id='${plannedAccounts.provestx}'))
     AND julianday(c.created_at)<=julianday('${originalSnapshot}')
     AND category IN ('missing_mode_without_mastery_evidence','drill')
     ORDER BY session_id LIMIT 18)) ELSE NULL END AS manifest
 FROM accounts a ORDER BY a.username`;

const safeInteger = (v) => Number.isSafeInteger(v) && v >= 0;
const exact = (v, keys) =>
  v &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.keys(v).length === keys.length &&
  keys.every((k) => Object.hasOwn(v, k));
class InventoryError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const stop = (code = "INVALID_AGGREGATE") => {
  throw new InventoryError(code);
};

export function validateInventoryRows(rows) {
  if (!Array.isArray(rows) || rows.length !== 2) stop();
  const found = new Set();
  return rows.map((row) => {
    if (
      !exact(row, [
        "username",
        "matches",
        "accountId",
        "snapshotAt",
        "namedImmutableTriggers",
        "categories",
        "legacy",
        "manifest",
      ]) ||
      !["provest", "provestx"].includes(row.username) ||
      found.has(row.username) ||
      !safeInteger(row.matches) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(row.snapshotAt) ||
      !safeInteger(row.namedImmutableTriggers) ||
      row.namedImmutableTriggers > 3
    )
      stop();
    found.add(row.username);
    const base = {
      username: row.username,
      matches: row.matches,
      snapshotAt: row.snapshotAt,
      namedImmutableTriggers: row.namedImmutableTriggers,
    };
    if (row.matches !== 1) {
      if (
        row.accountId !== null ||
        row.categories !== null ||
        row.legacy !== null ||
        row.manifest !== null
      )
        stop();
      return {
        ...base,
        status: row.matches === 0 ? "not_found" : "ambiguous",
        accountId: null,
        categories: null,
        legacy: null,
        manifest: null,
      };
    }
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(row.accountId))
      stop();
    let groups, legacy, manifest;
    try {
      groups = JSON.parse(row.categories);
      legacy = JSON.parse(row.legacy);
      manifest = JSON.parse(row.manifest);
    } catch {
      stop();
    }
    if (
      !Array.isArray(groups) ||
      groups.length > categories.length ||
      !Array.isArray(manifest) ||
      manifest.length > 17 ||
      !exact(legacy, ["sessions", "reports", "archived"]) ||
      !Object.values(legacy).every(safeInteger) ||
      legacy.reports > legacy.sessions ||
      legacy.archived > legacy.sessions
    )
      stop();
    const ids = new Set();
    for (const item of manifest) {
      if (
        !exact(item, [
          "sessionId",
          "revision",
          "category",
          "jobState",
          ...metrics,
        ]) ||
        ![
          "none",
          "queued",
          "running",
          "validated",
          "complete",
          "failed",
          "unknown",
          "cancelled",
          "unrecognized",
        ].includes(item.jobState) ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(
          item.sessionId,
        ) ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(item.revision) ||
        ids.has(item.sessionId) ||
        !["drill", "missing_mode_without_mastery_evidence"].includes(
          item.category,
        ) ||
        !metrics.every((key) => safeInteger(item[key])) ||
        item.sessions !== 1 ||
        item.active + item.archived + item.otherState !== 1 ||
        item.reports > item.answers ||
        item.pendingModelCalls + item.unknownModelCalls > item.modelCalls ||
        item.basisParentPresent + item.basisParentMissing !==
          (item.category === "drill" ? 1 : 0)
      )
        stop();
      ids.add(item.sessionId);
    }
    const byCategory = new Map();
    for (const group of groups) {
      if (
        !exact(group, ["category", ...metrics]) ||
        !categories.includes(group.category) ||
        byCategory.has(group.category) ||
        !metrics.every((key) => safeInteger(group[key])) ||
        group.sessions < 1 ||
        group.active + group.archived + group.otherState !== group.sessions ||
        group.reports > group.answers ||
        group.invalidAnswers > group.sessions ||
        group.pendingModelCalls + group.unknownModelCalls > group.modelCalls ||
        group.basisParentPresent + group.basisParentMissing !==
          (group.category === "drill" ? group.sessions : 0)
      )
        stop();
      byCategory.set(group.category, group);
    }
    return {
      ...base,
      status: "matched",
      accountId: row.accountId,
      categories: categories.map(
        (category) =>
          byCategory.get(category) ?? {
            category,
            ...Object.fromEntries(metrics.map((key) => [key, 0])),
          },
      ),
      legacy,
      manifest,
    };
  });
}

export function fixedPlan(accounts) {
  const owner = accounts.find((a) => a.username === "provestx"),
    other = accounts.find((a) => a.username === "provest");
  if (
    !owner ||
    !other ||
    owner.status !== "matched" ||
    other.status !== "matched" ||
    owner.accountId !== plannedAccounts.provestx ||
    other.accountId !== plannedAccounts.provest ||
    other.manifest.length !== 0 ||
    owner.manifest.length !== 17 ||
    owner.manifest.filter((s) => s.category === "drill").length !== 3 ||
    owner.manifest.filter(
      (s) => s.category === "missing_mode_without_mastery_evidence",
    ).length !== 14
  )
    stop("PLAN_SCOPE_CHANGED");
  const sessions = [...owner.manifest].sort((a, b) =>
    a.sessionId.localeCompare(b.sessionId),
  );
  return {
    status: "read-only-plan",
    originalSnapshot,
    ownerId: owner.accountId,
    sessionCount: 17,
    manifestSha256: createHash("sha256")
      .update(JSON.stringify(sessions))
      .digest("hex"),
    sessions,
    totals: Object.fromEntries(
      metrics.map((key) => [key, sessions.reduce((n, s) => n + s[key], 0)]),
    ),
    jobStates: Object.fromEntries(
      [...new Set(sessions.map((s) => s.jobState))]
        .sort()
        .map((state) => [
          state,
          sessions.filter((s) => s.jobState === state).length,
        ]),
    ),
    mutationAuthorized: false,
  };
}

export async function inventory({
  env = process.env,
  request = fetch,
  requirePlan = false,
} = {}) {
  const failed = (code) => ({ status: "failed", code });
  try {
    if (
      env.GITHUB_ACTIONS !== "true" ||
      env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      env.GITHUB_REF !== "refs/heads/main" ||
      !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? "") ||
      env.EXPECTED_SHA !== env.GITHUB_SHA ||
      !env.CLOUDFLARE_API_TOKEN
    )
      stop("RUNNER_CONTEXT_REQUIRED");
    let response;
    try {
      response = await request(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(30000),
        headers: {
          Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ sql: inventorySql, params: [] }),
      });
    } catch {
      stop("D1_REQUEST_UNAVAILABLE");
    }
    if (
      !(response instanceof Response) ||
      response.status !== 200 ||
      response.redirected ||
      !/^application\/json(?:\s*;|$)/i.test(
        response.headers.get("content-type") ?? "",
      )
    )
      stop("D1_HTTP_ERROR");
    const reader = response.body?.getReader();
    if (!reader) stop("D1_RESPONSE_INVALID");
    let bytes = 0,
      body;
    const chunks = [];
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 131072) stop("D1_RESPONSE_TOO_LARGE");
        chunks.push(part.value);
      }
      body = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          Buffer.concat(chunks, bytes),
        ),
      );
    } catch (error) {
      if (error instanceof InventoryError) throw error;
      stop("D1_RESPONSE_INVALID");
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (
      body?.success !== true ||
      !Array.isArray(body.result) ||
      body.result.length !== 1 ||
      body.result[0]?.success !== true
    )
      stop("D1_QUERY_REJECTED");
    const result = body.result[0];
    if (result.meta?.rows_written !== 0 || result.meta?.changed_db !== false)
      stop("READ_ONLY_UNCONFIRMED");
    const accounts = validateInventoryRows(result.results);
    if (
      accounts[0].snapshotAt !== accounts[1].snapshotAt ||
      accounts[0].namedImmutableTriggers !==
        accounts[1].namedImmutableTriggers ||
      (accounts.every((a) => a.status === "matched") &&
        accounts[0].accountId === accounts[1].accountId)
    )
      stop();
    const plan = requirePlan ? fixedPlan(accounts) : null;
    return {
      status: accounts.every((a) => a.status === "matched")
        ? "success"
        : "incomplete",
      scope: "fixed-provest-provestx-learning-plan-v2",
      sourceSha: env.GITHUB_SHA,
      querySha256: createHash("sha256").update(inventorySql).digest("hex"),
      readOnly: { rowsWritten: 0, changedDb: false },
      accounts,
      plan,
      interpretation: {
        recallWithoutEvidence:
          "unresolved; absence of historical mastery is not proof of ordinary recall",
        missingMode:
          "unresolved raw missing mode; kept separate from explicit recall",
        reports:
          "current answer grade.report objects; historical copies counted as operationSnapshots",
        tasks:
          "answer-ID-keyed candidates only; preserve tasks pending scope confirmation",
        legacy:
          "UUID-owned cloud_sessions only; modes unclassified; global admin/personal/followups not attributed",
        recovery:
          "normal private-session archive supports restoration within 30 days; permanent erasure is not provided",
      },
    };
  } catch (error) {
    return failed(
      error instanceof InventoryError ? error.code : "INVENTORY_UNAVAILABLE",
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const report = await inventory({ requirePlan: true });
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== "success") process.exitCode = 1;
}
