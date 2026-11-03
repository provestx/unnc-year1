// Production configuration only; importing this module never reads study files or initializes local state.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  materialR2Additions,
  stage2VariableAdditions,
} from "./reviewed-resource-binding-delta.mjs";
// Points the built wrangler.json at the personal Worker, D1 and domain.
export function patchConfig({
  approve1_0Bindings = false,
  prepareLargePdfContainer = false,
  largeOfficeContext = null,
} = {}) {
  if (
    typeof approve1_0Bindings !== "boolean" ||
    typeof prepareLargePdfContainer !== "boolean"
  )
    throw new Error("Explicit 1.0 binding opt-in required");
  const config = JSON.parse(
    fs.readFileSync("dist/server/wrangler.json", "utf8"),
  );
  config.account_id = "b47e61f0f5f8d4c78c85f941a07ffa50";
  config.name = "unncstudy-workbench";
  config.assets = {
    ...config.assets,
    binding: "ASSETS",
    run_worker_first: true,
  };
  config.workers_dev = false;
  config.preview_urls = false;
  config.keep_vars = true;
  config.vars = { ...config.vars, ACCOUNTS_ENABLED: "true" };
  if (approve1_0Bindings) {
    const buckets = config.r2_buckets ?? [];
    if (
      !Array.isArray(buckets) ||
      new Set(buckets.map((row) => row.binding)).size !== buckets.length
    )
      throw new Error("Ambiguous existing R2 configuration");
    for (const row of materialR2Additions) {
      const expected = { binding: row.name, bucket_name: row.bucket_name };
      const existing = buckets.find((item) => item.binding === row.name);
      if (
        existing &&
        (Object.keys(existing).sort().join(",") !== "binding,bucket_name" ||
          existing.bucket_name !== expected.bucket_name)
      )
        throw new Error("1.0 R2 binding conflicts with existing configuration");
      if (!existing) buckets.push(expected);
    }
    config.r2_buckets = buckets;
    for (const row of stage2VariableAdditions) {
      if (
        Object.hasOwn(config.vars, row.name) &&
        config.vars[row.name] !== row.text
      )
        throw new Error("1.0 variable conflicts with existing configuration");
      config.vars[row.name] = row.text;
    }
  }
  if (prepareLargePdfContainer) {
    const bindings = config.durable_objects?.bindings;
    const migrations = config.migrations;
    const containers = config.containers ?? [];
    if (
      !Array.isArray(bindings) ||
      !Array.isArray(migrations) ||
      !Array.isArray(containers)
    )
      throw new Error("Large PDF container baseline unavailable");
    const expectedBinding = {
      name: "LARGE_PDF_CONTAINER",
      class_name: "LargePdfContainer",
    };
    const expectedMigration = {
      tag: "v2-large-pdf",
      new_sqlite_classes: ["LargePdfContainer"],
    };
    const expectedContainer = {
      class_name: "LargePdfContainer",
      image: "../../services/large-pdf/Dockerfile",
      image_build_context: "../../services/large-pdf",
      instance_type: "basic",
      max_instances: 1,
    };
    const canonical = (value) =>
      Array.isArray(value)
        ? value.map(canonical)
        : value && typeof value === "object"
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((key) => [key, canonical(value[key])]),
            )
          : value;
    const addExact = (list, expected, conflicts) => {
      const existing = list.filter(conflicts);
      if (
        existing.length > 1 ||
        (existing.length &&
          JSON.stringify(canonical(existing[0])) !==
            JSON.stringify(canonical(expected)))
      )
        throw new Error("Large PDF container configuration conflicts");
      if (!existing.length) list.push(expected);
    };
    addExact(
      bindings,
      expectedBinding,
      (row) =>
        row.name === expectedBinding.name ||
        row.class_name === expectedBinding.class_name,
    );
    addExact(
      migrations,
      expectedMigration,
      (row) =>
        row.tag === expectedMigration.tag ||
        row.new_sqlite_classes?.includes(expectedBinding.class_name),
    );
    addExact(
      containers,
      expectedContainer,
      (row) => row.class_name === expectedBinding.class_name,
    );
    config.containers = containers;
    // Do not enable uploads: schema, recovery, cost and deployment are separate.
  }
  if (largeOfficeContext !== null) {
    if (!prepareLargePdfContainer || !largeOfficeContext || typeof largeOfficeContext !== "object" ||
        typeof largeOfficeContext.directory !== "string" || !/^[a-f0-9]{64}$/.test(largeOfficeContext.parserSha256))
      throw new Error("Explicit prepared Office context and PDF opt-in required");
    const directory = path.resolve(largeOfficeContext.directory);
    if (path.dirname(directory) !== os.tmpdir() || !path.basename(directory).startsWith("unnc-office-image-") || fs.realpathSync(directory) !== directory ||
        fs.readdirSync(directory).sort().join(",") !== "Dockerfile,office-parser.mjs,runner.mjs,server.mjs")
      throw new Error("Invalid Office build context");
    for (const name of ["Dockerfile", "office-parser.mjs", "runner.mjs", "server.mjs"])
      if (!fs.lstatSync(path.join(directory, name)).isFile()) throw new Error("Invalid Office build context");
    const digest = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    if (digest(path.join(directory, "office-parser.mjs")) !== largeOfficeContext.parserSha256 ||
        ["Dockerfile", "runner.mjs", "server.mjs"].some((name) => digest(path.join(directory, name)) !== digest(path.join(import.meta.dirname, "../services/large-office", name))))
      throw new Error("Office build context differs from reviewed sources");
    const bindings = config.durable_objects.bindings, migrations = config.migrations, containers = config.containers;
    const canonical = (value) => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object"
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
    const addExact = (list, expected, conflicts) => {
      const existing = list.filter(conflicts);
      if (existing.length > 1 || (existing.length && JSON.stringify(canonical(existing[0])) !== JSON.stringify(canonical(expected))))
        throw new Error("Large Office container configuration conflicts");
      if (!existing.length) list.push(expected);
    };
    addExact(bindings, { name: "LARGE_OFFICE_CONTAINER", class_name: "LargeOfficeContainer" },
      (row) => row.name === "LARGE_OFFICE_CONTAINER" || row.class_name === "LargeOfficeContainer");
    addExact(migrations, { tag: "v3-large-office", new_sqlite_classes: ["LargeOfficeContainer"] },
      (row) => row.tag === "v3-large-office" || row.new_sqlite_classes?.includes("LargeOfficeContainer"));
    addExact(containers, { class_name: "LargeOfficeContainer", image: path.join(directory, "Dockerfile"), image_build_context: directory, instance_type: "basic", max_instances: 1 },
      (row) => row.class_name === "LargeOfficeContainer");
    // This prepares configuration only: no feature variable or deployment.
  }
  delete config.vars.ACCOUNT_PREVIEW;
  delete config.vars.ACCOUNT_PREVIEW_HTTP_ORIGIN;
  const settings = fs.existsSync("data/cloud-settings.json")
    ? JSON.parse(fs.readFileSync("data/cloud-settings.json", "utf8"))
    : {};
  if (!settings.domain || !settings.database_id)
    throw new Error(
      "缺少 data/cloud-settings.json 中的 domain 或 database_id，已停止，避免发布后丢失自定义域名或数据库绑定。",
    );
  config.routes = [{ pattern: settings.domain, custom_domain: true }];
  // Existing schedules also drive current upload/background processing. Preserve
  // them here; Notion task reconciliation has been retired.
  config.triggers = {
    ...config.triggers,
    crons: [
      ...new Set([
        ...(config.triggers?.crons || []),
        "30,50 14 * * *",
        "10 15 * * *",
      ]),
    ],
  };
  fs.writeFileSync(
    "dist/server/wrangler.json",
    JSON.stringify(config, null, 2),
  );
}
