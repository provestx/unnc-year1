import {
  primaryDomain,
  legacyDomain,
  legacyPortalOrigin,
} from "../lib/study-sites.mjs";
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
  largeImageContext = null,
  configPath = "dist/server/wrangler.json",
  settingsPath = "data/cloud-settings.json",
} = {}) {
  if (
    typeof approve1_0Bindings !== "boolean" ||
    typeof prepareLargePdfContainer !== "boolean" ||
    typeof configPath !== "string" ||
    !configPath ||
    typeof settingsPath !== "string" ||
    !settingsPath
  )
    throw new Error("Explicit 1.0 binding opt-in required");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  // Never carry stale producers or consumers into a generated configuration.
  // Reject the input without rewriting it, even with the legacy R2 opt-in.
  for (const section of [config, ...Object.values(config.env ?? {})]) {
    const { queues } = section;
    if (
      (queues !== undefined &&
        (!queues ||
          typeof queues !== "object" ||
          Array.isArray(queues) ||
          Object.entries(queues).some(
            ([key, value]) =>
              !["producers", "consumers"].includes(key) ||
              !Array.isArray(value) ||
              value.length !== 0,
          ))) ||
      section.unsafe?.bindings?.some((binding) => binding.type === "queue")
    )
      throw new Error("Cloudflare Queues must remain empty");
  }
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
    if (
      !prepareLargePdfContainer ||
      !largeOfficeContext ||
      typeof largeOfficeContext !== "object" ||
      typeof largeOfficeContext.directory !== "string" ||
      !/^[a-f0-9]{64}$/.test(largeOfficeContext.parserSha256)
    )
      throw new Error(
        "Explicit prepared Office context and PDF opt-in required",
      );
    const directory = path.resolve(largeOfficeContext.directory);
    if (
      path.dirname(directory) !== os.tmpdir() ||
      !path.basename(directory).startsWith("unnc-office-image-") ||
      fs.realpathSync(directory) !== directory ||
      fs.readdirSync(directory).sort().join(",") !==
        "Dockerfile,office-parser.mjs,runner.mjs,server.mjs"
    )
      throw new Error("Invalid Office build context");
    for (const name of [
      "Dockerfile",
      "office-parser.mjs",
      "runner.mjs",
      "server.mjs",
    ])
      if (!fs.lstatSync(path.join(directory, name)).isFile())
        throw new Error("Invalid Office build context");
    const digest = (file) =>
      createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    if (
      digest(path.join(directory, "office-parser.mjs")) !==
        largeOfficeContext.parserSha256 ||
      ["Dockerfile", "runner.mjs", "server.mjs"].some(
        (name) =>
          digest(path.join(directory, name)) !==
          digest(
            path.join(import.meta.dirname, "../services/large-office", name),
          ),
      )
    )
      throw new Error("Office build context differs from reviewed sources");
    const bindings = config.durable_objects.bindings,
      migrations = config.migrations,
      containers = config.containers;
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
        throw new Error("Large Office container configuration conflicts");
      if (!existing.length) list.push(expected);
    };
    addExact(
      bindings,
      { name: "LARGE_OFFICE_CONTAINER", class_name: "LargeOfficeContainer" },
      (row) =>
        row.name === "LARGE_OFFICE_CONTAINER" ||
        row.class_name === "LargeOfficeContainer",
    );
    addExact(
      migrations,
      { tag: "v3-large-office", new_sqlite_classes: ["LargeOfficeContainer"] },
      (row) =>
        row.tag === "v3-large-office" ||
        row.new_sqlite_classes?.includes("LargeOfficeContainer"),
    );
    if (
      migrations.findIndex((row) => row.tag === "v2-large-pdf") >=
      migrations.findIndex((row) => row.tag === "v3-large-office")
    )
      throw new Error("Large container migration ordering conflicts");
    addExact(
      containers,
      {
        class_name: "LargeOfficeContainer",
        image: path.join(directory, "Dockerfile"),
        image_build_context: directory,
        instance_type: "basic",
        max_instances: 1,
      },
      (row) => row.class_name === "LargeOfficeContainer",
    );
    // This prepares configuration only: no feature variable or deployment.
  }
  if (largeImageContext !== null) {
    if (
      !prepareLargePdfContainer ||
      largeOfficeContext === null ||
      !largeImageContext ||
      typeof largeImageContext !== "object" ||
      typeof largeImageContext.directory !== "string" ||
      !/^[a-f0-9]{64}$/.test(largeImageContext.treeSha256)
    )
      throw new Error("Explicit prepared image and Office contexts required");
    const directory = path.resolve(largeImageContext.directory);
    if (
      path.dirname(directory) !== os.tmpdir() ||
      !path.basename(directory).startsWith("unnc-image-build-") ||
      fs.realpathSync(directory) !== directory ||
      fs.readdirSync(directory).sort().join(",") !==
        "Dockerfile,node_modules,preview.mjs,runner.mjs,server.mjs"
    )
      throw new Error("Invalid image build context");
    const files = [];
    const walk = (dir, relative = "") => {
      for (const name of fs.readdirSync(dir).sort()) {
        const item = path.join(dir, name),
          key = relative ? `${relative}/${name}` : name,
          info = fs.lstatSync(item);
        if (info.isDirectory()) walk(item, key);
        else if (info.isFile())
          files.push({
            path: key,
            sha256: createHash("sha256")
              .update(fs.readFileSync(item))
              .digest("hex"),
          });
        else throw new Error("Invalid image build context");
      }
    };
    walk(directory);
    if (
      createHash("sha256").update(JSON.stringify(files)).digest("hex") !==
        largeImageContext.treeSha256 ||
      ["Dockerfile", "runner.mjs", "server.mjs"].some(
        (name) =>
          createHash("sha256")
            .update(fs.readFileSync(path.join(directory, name)))
            .digest("hex") !==
          createHash("sha256")
            .update(
              fs.readFileSync(
                path.join(import.meta.dirname, "../services/large-image", name),
              ),
            )
            .digest("hex"),
      )
    )
      throw new Error("Image build context differs from prepared sources");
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
        throw new Error("Large image container configuration conflicts");
      if (!existing.length) list.push(expected);
    };
    addExact(
      config.durable_objects.bindings,
      { name: "LARGE_IMAGE_CONTAINER", class_name: "LargeImageContainer" },
      (row) =>
        row.name === "LARGE_IMAGE_CONTAINER" ||
        row.class_name === "LargeImageContainer",
    );
    addExact(
      config.migrations,
      { tag: "v4-large-image", new_sqlite_classes: ["LargeImageContainer"] },
      (row) =>
        row.tag === "v4-large-image" ||
        row.new_sqlite_classes?.includes("LargeImageContainer"),
    );
    if (
      config.migrations.findIndex((row) => row.tag === "v3-large-office") >=
      config.migrations.findIndex((row) => row.tag === "v4-large-image")
    )
      throw new Error("Large container migration ordering conflicts");
    addExact(
      config.containers,
      {
        class_name: "LargeImageContainer",
        image: path.join(directory, "Dockerfile"),
        image_build_context: directory,
        instance_type: "basic",
        max_instances: 1,
      },
      (row) => row.class_name === "LargeImageContainer",
    );
  }
  delete config.vars.ACCOUNT_PREVIEW;
  delete config.vars.ACCOUNT_PREVIEW_HTTP_ORIGIN;
  const settings = fs.existsSync(settingsPath)
    ? JSON.parse(fs.readFileSync(settingsPath, "utf8"))
    : {};
  if (!settings.domain || !settings.database_id)
    throw new Error(
      "缺少 data/cloud-settings.json 中的 domain 或 database_id，已停止，避免发布后丢失自定义域名或数据库绑定。",
    );
  // A full Wrangler deploy replaces the Worker's route list. The two
  // custom domains and the existing zone route have different semantics.
  const current =
    settings.domain === primaryDomain &&
    settings.legacy_domain === legacyDomain;
  const legacy =
    settings.domain === legacyDomain && settings.legacy_domain === undefined;
  if (current || legacy) {
    config.routes = [
      { pattern: primaryDomain, custom_domain: true },
      { pattern: legacyDomain, custom_domain: true },
      {
        pattern: `${new URL(legacyPortalOrigin).hostname}/*`,
        zone_name: legacyDomain,
      },
    ];
  } else if (
    typeof settings.domain === "string" &&
    /^[a-z0-9-]+\.invalid$/.test(settings.domain) &&
    settings.legacy_domain === undefined
  ) {
    // Isolated, non-routable container proposals must not gain live routes.
    config.routes = [{ pattern: settings.domain, custom_domain: true }];
  } else {
    throw new Error("Unexpected production domain pair");
  }
  delete config.route;
  // RoutineFire wakes on demand. Never carry retired schedules forward
  // from an earlier generated file, including the old minute poller.
  config.triggers = { crons: [] };
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
}
