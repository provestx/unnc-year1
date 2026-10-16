// Temporary production observation: GET metadata and fixed read-only SELECTs.
// No export, backup, AI request, lease acquisition, auth mutation or DDL.
const root =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50";
const worker = "/workers/scripts/unncstudy-workbench";
const database = "/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6";
const token = process.env.CLOUDFLARE_API_TOKEN;
const shape = (value, depth = 0) => {
  if (value === null) return "null";
  if (Array.isArray(value))
    return {
      count: value.length,
      item: value.length ? shape(value[0], depth + 1) : null,
    };
  if (typeof value !== "object" || depth > 4) return typeof value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, shape(item, depth + 1)]),
  );
};
const print = (label, value) =>
  console.log(JSON.stringify({ label, ...value }));
async function api(path, label, sql) {
  if (!token) throw Error("CLOUDFLARE_API_TOKEN unavailable");
  // Cloudflare transports SELECT through POST /query; every SQL string is fixed below.
  if (
    sql &&
    (!/^SELECT\b/i.test(sql) ||
      /;|\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|REPLACE|CREATE|ATTACH|PRAGMA)\b/i.test(
        sql,
      ))
  )
    throw Error("Read-only SQL required");
  const response = await fetch(root + path, {
    method: sql ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    ...(sql ? { body: JSON.stringify({ sql, params: [] }) } : {}),
  });
  const body = await response.json().catch(() => null);
  print(label, {
    status: response.status,
    success: body?.success,
    errors: body?.errors?.map((e) => e.code),
    shape: shape(body),
  });
  if (!response.ok || body?.success !== true) {
    process.exitCode = 1;
    return null;
  }
  return body.result;
}
const queries = {
  table_structure:
    "SELECT name,sql FROM sqlite_master WHERE type IN ('table','trigger') AND (name IN ('auth_users','platform_owner','platform_legacy_owner','account_legacy_owner_map','account_lifecycle','account_grant_state','account_capability_grants','auth_password_reset_tokens','workbench_snapshot','task_sync_state','ai_daily_usage','study_writer_lease','d1_migrations','workbench_migration_journal','course_catalog','material_versions','material_initial_questions','material_question_proofs') OR tbl_name='platform_owner') ORDER BY name",
  owner_counts:
    "SELECT (SELECT COUNT(*) FROM auth_users WHERE username='provest' COLLATE NOCASE AND role='user') native_provest,(SELECT COUNT(*) FROM platform_owner) native_owners,(SELECT COUNT(*) FROM platform_legacy_owner) legacy_owners,(SELECT COUNT(*) FROM account_legacy_owner_map) legacy_maps,(SELECT COUNT(*) FROM platform_owner p JOIN auth_users u ON p.user_id=u.id WHERE u.username='provest' COLLATE NOCASE) matching_owner,(SELECT COUNT(*) FROM account_lifecycle l JOIN auth_users u ON u.id=l.user_id WHERE u.username='provest' COLLATE NOCASE AND l.state!='active') inactive_target",
  maintenance_counts:
    "SELECT (SELECT COUNT(*) FROM task_sync_state WHERE id='site:maintenance') site_setting_rows,(SELECT COUNT(*) FROM study_writer_lease) lease_rows",
  migration_count:
    "SELECT COUNT(*) migration_table_count FROM sqlite_master WHERE type='table' AND name='d1_migrations'",
  migration_journal_count:
    "SELECT COUNT(*) migration_rows FROM workbench_migration_journal",
  material_counts:
    "SELECT (SELECT COUNT(*) FROM course_catalog) courses,(SELECT COUNT(*) FROM material_versions) versions,(SELECT COUNT(*) FROM material_initial_questions) initial_sets,(SELECT COUNT(*) FROM material_question_proofs WHERE state='verified') verified_question_proofs,(SELECT COUNT(*) FROM material_upload_receipts WHERE committed_at IS NOT NULL AND revoked_at IS NULL) committed_receipts",
  material_structure:
    "SELECT json_type(payload,'$.cleanManifest') clean_manifest_type,json_type(payload,'$.version') version_type,COUNT(*) rows FROM material_versions GROUP BY 1,2",
  initial_states:
    "SELECT json_extract(payload,'$.status') status,COUNT(*) rows FROM material_initial_questions GROUP BY 1",
  budget_structure:
    "SELECT CASE WHEN json_valid(payload) THEN json_type(payload,'$.schemaVersion') ELSE 'invalid' END schema_type,CASE WHEN json_valid(payload) THEN json_type(payload,'$.policyHash') ELSE 'invalid' END policy_hash_type,CASE WHEN json_valid(payload) THEN json_type(payload,'$.reservations') ELSE 'invalid' END reservations_type,COUNT(*) rows FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget' GROUP BY 1,2,3",
  budget_states:
    "SELECT json_extract(r.value,'$.state') state,COUNT(*) rows FROM workbench_snapshot s,json_each(s.payload,'$.reservations') r WHERE s.id='stage2-budget:platform-ai-budget' AND json_valid(s.payload) GROUP BY 1",
  usage_counts:
    "SELECT state,purpose,COUNT(*) rows,SUM(CASE WHEN budget_binding IS NULL THEN 1 ELSE 0 END) unbound,SUM(CASE WHEN reserved_at IS NULL THEN 1 ELSE 0 END) no_reserved_at FROM ai_daily_usage GROUP BY state,purpose",
  usage_marker:
    "SELECT COUNT(*) marker_count FROM ai_daily_usage WHERE attempt_id='__legacy_budget_import__'",
  usage_binding_structure:
    "SELECT json_type(budget_binding,'$.request') request_type,json_type(budget_binding,'$.policyHash') policy_hash_type,COUNT(*) rows FROM ai_daily_usage WHERE budget_binding IS NOT NULL AND json_valid(budget_binding) GROUP BY 1,2",
  private_asset_counts:
    "SELECT json_type(payload,'$.fileAssets') file_assets_type,json_type(payload,'$.previewAssets') preview_assets_type,(SELECT COUNT(*) FROM json_each(payload,'$.fileAssets')) file_count,(SELECT COUNT(*) FROM json_each(payload,'$.previewAssets')) preview_count FROM workbench_snapshot WHERE id='personal'",
};
try {
  const deployments = await api(worker + "/deployments", "deployments");
  const active = deployments?.deployments?.[0]?.versions;
  print("deployment_status", {
    count: active?.length ?? 0,
    percentages: active?.map((v) => v.percentage),
  });
  for (const version of active ?? []) {
    if (!/^[a-f0-9-]{36}$/.test(version.version_id)) continue;
    const details = await api(
      worker + "/versions/" + version.version_id,
      "active_version",
    );
    print("binding_structure", {
      bindings: details?.resources?.bindings?.map((b) => ({
        name: b.name,
        type: b.type,
        keys: Object.keys(b).sort(),
      })),
      assets: shape(details?.resources?.script_runtime?.assets),
    });
  }
  await api(worker + "/settings", "settings");
  await api(database + "/time_travel/bookmark", "time_travel_bookmark");
  for (const [label, sql] of Object.entries(queries)) {
    const result = await api(database + "/query", label, sql);
    print(label + "_rows", {
      results: result?.map((item) => ({
        success: item.success,
        results: item.results,
      })),
    });
  }
} catch {
  // Fetch/parse errors may contain request details; never print the original error.
  print("diagnostic_stopped", { status: "transport_or_configuration_error" });
  process.exitCode = 1;
}
