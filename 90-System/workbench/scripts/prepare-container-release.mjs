// Prepare a container-capable Wrangler configuration locally. This does not
// deploy, change a production binding, enable uploads or inspect credentials.
import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { patchConfig } from "./patch-production-config.mjs";
import { prepareLargeOfficeContext } from "./prepare-large-office-context.mjs";
import { prepareLargeImageContext } from "./prepare-large-image-context.mjs";
import { prepareRetainedAssets } from "./retain-production-assets.mjs";

const names = ["LARGE_PDF_CONTAINER", "LARGE_OFFICE_CONTAINER", "LARGE_IMAGE_CONTAINER"];
const classes = ["LargePdfContainer", "LargeOfficeContainer", "LargeImageContainer"];
const tags = ["v2-large-pdf", "v3-large-office", "v4-large-image"];
const stop = () => { throw Error("Container release preparation failed closed"); };
const parse = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

// The caller must obtain these metadata from the existing read-only release
// reader under the release lease and recheck immediately before deployment.
// Copy names only: secret and plaintext values are never copied or logged.
export function inheritActiveBindings(config, active, latestVersionId) {
  const rows = active?.version?.resources?.bindings;
  if (!/^[a-f0-9-]{36}$/.test(active?.id ?? "") || active.id !== latestVersionId ||
      !Array.isArray(rows) || !rows.length || !config ||
      (config.unsafe?.bindings?.length ?? 0) !== 0 ||
      ["send_email", "kv_namespaces", "services", "workflows", "vectorize", "analytics_engine_datasets"].some((key) => (config[key]?.length ?? 0) !== 0) ||
      (config.queues?.producers?.length ?? 0) !== 0 || (config.queues?.consumers?.length ?? 0) !== 0 ||
      config.ai || config.browser) stop();
  const seen = new Set();
  for (const row of rows) {
    if (typeof row?.name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(row.name) ||
        typeof row.type !== "string" || seen.has(row.name) || names.includes(row.name)) stop();
    seen.add(row.name);
  }
  const has = (name, type) => rows.some((r) => r.name === name && r.type === type);
  if (!has("ASSETS", "assets") || !has("DB", "d1") ||
      !has("MATERIAL_ORIGINALS", "r2_bucket") || !has("MATERIAL_CLEAN", "r2_bucket") ||
      !rows.some((r) => r.name === "ACCOUNTS_ENABLED" && r.type === "plain_text" && r.text === "true") ||
      config.vars?.ACCOUNTS_ENABLED !== "true" || config.keep_vars !== true ||
      ["LARGE_UPLOADS_ENABLED", "LARGE_OFFICE_UPLOADS_ENABLED", "LARGE_IMAGE_UPLOADS_ENABLED"].some((name) =>
        rows.some((r) => r.name === name && (r.type !== "plain_text" || r.text !== "false")))) stop();
  if (Object.keys(config.vars ?? {}).some((name) => name !== "ACCOUNTS_ENABLED")) stop();
  const declared = new Set(["ASSETS", "ACCOUNTS_ENABLED"]);
  const accept = (name, type, matches) => {
    const row = rows.find((r) => r.name === name);
    if (declared.has(name) || !row || row.type !== type || !matches(row)) stop();
    declared.add(name);
  };
  for (const entry of config.d1_databases ?? [])
    accept(entry.binding, "d1", (row) => typeof entry.database_id === "string" && entry.database_id === (row.database_id ?? row.id));
  for (const entry of config.r2_buckets ?? [])
    accept(entry.binding, "r2_bucket", (row) => typeof entry.bucket_name === "string" && entry.bucket_name === row.bucket_name && (entry.jurisdiction ?? null) === (row.jurisdiction ?? null));
  for (const entry of config.durable_objects?.bindings ?? [])
    accept(entry.name, "durable_object_namespace", (row) => typeof entry.class_name === "string" && entry.class_name === row.class_name && (entry.script_name ?? null) === (row.script_name ?? null));
  config.unsafe = { ...config.unsafe, bindings: rows.filter((r) => !declared.has(r.name)).map((r) => ({ name: r.name, type: "inherit" })) };
  return config;
}

// Compare the full normalized configuration, not just selected private fields.
// An independent production observation is still required before deployment.
export function verifyContainerPreparation(before, after) {
  if (!before || !after || !Array.isArray(before.durable_objects?.bindings) ||
      !Array.isArray(after.durable_objects?.bindings) || !Array.isArray(before.migrations) ||
      !Array.isArray(after.migrations) || !Array.isArray(after.containers) ||
      !(before.d1_databases?.some((b) => b.binding === "DB" && typeof b.database_id === "string" && b.database_id.length > 0) || before.unsafe?.bindings?.some((b) => b.name === "DB" && b.type === "inherit")) ||
      !["MATERIAL_ORIGINALS", "MATERIAL_CLEAN"].every((name) => before.r2_buckets?.some((b) => b.binding === name && typeof b.bucket_name === "string" && b.bucket_name.length > 0) || before.unsafe?.bindings?.some((b) => b.name === name && b.type === "inherit")) ||
      (before.containers?.length ?? 0) !== 0 ||
      before.durable_objects.bindings.some((b) => names.includes(b.name) || classes.includes(b.class_name)) ||
      before.migrations.some((m) => tags.includes(m.tag) || m.new_sqlite_classes?.some((c) => classes.includes(c))) ||
      ["LARGE_UPLOADS_ENABLED", "LARGE_OFFICE_UPLOADS_ENABLED", "LARGE_IMAGE_UPLOADS_ENABLED"].some((key) => before.vars?.[key] === "true" || after.vars?.[key] === "true")) stop();
  const stripped = structuredClone(after);
  const addedBindings = stripped.durable_objects.bindings.filter((b) => names.includes(b.name) || classes.includes(b.class_name));
  const addedMigrations = stripped.migrations.filter((m) => tags.includes(m.tag) || m.new_sqlite_classes?.some((c) => classes.includes(c)));
  if (addedBindings.length !== 3 || addedMigrations.length !== 3 || stripped.containers.length !== 3) stop();
  for (let i = 0; i < 3; i++) {
    if (!isDeepStrictEqual(addedBindings[i], { name: names[i], class_name: classes[i] }) ||
        !isDeepStrictEqual(addedMigrations[i], { tag: tags[i], new_sqlite_classes: [classes[i]] }) ||
        Object.keys(stripped.containers[i] ?? {}).sort().join(",") !== "class_name,image,image_build_context,instance_type,max_instances" ||
        stripped.containers[i]?.class_name !== classes[i] || stripped.containers[i]?.instance_type !== "basic" ||
        stripped.containers[i]?.max_instances !== 1 || typeof stripped.containers[i]?.image !== "string" ||
        typeof stripped.containers[i]?.image_build_context !== "string") stop();
  }
  stripped.durable_objects.bindings = stripped.durable_objects.bindings.filter((b) => !addedBindings.includes(b));
  stripped.migrations = stripped.migrations.filter((m) => !addedMigrations.includes(m));
  if (Object.hasOwn(before, "containers")) stripped.containers = [];
  else delete stripped.containers;
  if (!isDeepStrictEqual(stripped, before)) stop();
  return true;
}

export async function prepareContainerRelease({
  file = "dist/server/wrangler.json",
  patch = patchConfig,
  office = prepareLargeOfficeContext,
  image = prepareLargeImageContext,
  retain = prepareRetainedAssets,
  active,
  latestVersionId,
} = {}) {
  const wrangler = JSON.parse(fs.readFileSync(new URL("../node_modules/wrangler/package.json", import.meta.url), "utf8"));
  if (wrangler.version !== "4.92.0") stop();
  // The first patch is the existing release baseline; compare it separately to
  // observed production resources before considering any actual deployment.
  patch();
  const originalText = fs.readFileSync(file, "utf8");
  const baseline = JSON.parse(originalText);
  if (active) {
    inheritActiveBindings(baseline, active, latestVersionId);
    fs.writeFileSync(file, JSON.stringify(baseline, null, 2));
  }
  const baselineText = fs.readFileSync(file, "utf8");
  let officeContext, imageContext;
  try {
    officeContext = await office();
    imageContext = await image();
    patch({ prepareLargePdfContainer: true, largeOfficeContext: officeContext, largeImageContext: imageContext });
    const containerConfig = parse(file);
    verifyContainerPreparation(baseline, containerConfig);
    // Wrangler 4.92 only publishes custom domains/routes when supplied and
    // replaces the complete schedule list when `triggers.crons` is supplied.
    // Leave existing routing and cron schedules untouched in this code deploy.
    delete containerConfig.route;
    delete containerConfig.routes;
    delete containerConfig.triggers;
    // The retained-asset wrapper uses Wrangler's Data module rules. Match the
    // existing retained-version serializer so Wrangler does not rebundle it.
    containerConfig.no_bundle = true;
    containerConfig.find_additional_modules = true;
    fs.writeFileSync(file, JSON.stringify(containerConfig, null, 2));
    const retained = retain(file);
    const ready = parse(file);
    if (retained.keepAssets !== true || retained.assetsUpload !== false ||
        ready.unsafe?.metadata?.keep_assets !== true ||
        ready.unsafe?.metadata?.assets?.config?.run_worker_first !== true ||
        !isDeepStrictEqual(ready.unsafe?.bindings, [...(containerConfig.unsafe?.bindings ?? []), { name: "ASSETS", type: "assets" }]) ||
        !isDeepStrictEqual(ready.durable_objects, containerConfig.durable_objects) ||
        !isDeepStrictEqual(ready.migrations, containerConfig.migrations) ||
        !isDeepStrictEqual(ready.containers, containerConfig.containers) ||
        !isDeepStrictEqual(ready.d1_databases, containerConfig.d1_databases) ||
        !isDeepStrictEqual(ready.r2_buckets, containerConfig.r2_buckets) ||
        !isDeepStrictEqual(ready.vars, containerConfig.vars)) stop();
    return { officeContext, imageContext, retained, cleanup() { fs.rmSync(officeContext.directory, { recursive: true, force: true }); fs.rmSync(imageContext.directory, { recursive: true, force: true }); } };
  } catch (error) {
    fs.writeFileSync(file, baselineText);
    if (officeContext?.directory) fs.rmSync(officeContext.directory, { recursive: true, force: true });
    if (imageContext?.directory) fs.rmSync(imageContext.directory, { recursive: true, force: true });
    throw error;
  }
}
