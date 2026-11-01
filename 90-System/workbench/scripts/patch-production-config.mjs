// Production configuration only; importing this module never reads study files or initializes local state.
import fs from "node:fs";
import {
  materialR2Additions,
  stage2VariableAdditions,
} from "./reviewed-resource-binding-delta.mjs";
// Points the built wrangler.json at the personal Worker, D1 and domain.
export function patchConfig({
  approve1_0Bindings = false,
  approveEmailBinding = false,
} = {}) {
  if (
    typeof approve1_0Bindings !== "boolean" ||
    typeof approveEmailBinding !== "boolean"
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
  if (approveEmailBinding) {
    const binding = {
      name: "EMAIL",
      allowed_sender_addresses: ["noreply@unncstudy.online"],
    };
    const existing = config.send_email ?? [];
    if (
      !Array.isArray(existing) ||
      existing.some(
        (item) =>
          item.name === "EMAIL" &&
          JSON.stringify(item) !== JSON.stringify(binding),
      )
    )
      throw new Error("Email binding conflicts with existing configuration");
    if (!existing.some((item) => item.name === "EMAIL")) existing.push(binding);
    config.send_email = existing;
    if (
      config.vars.EMAIL_FROM &&
      config.vars.EMAIL_FROM !== "noreply@unncstudy.online"
    )
      throw new Error("Email sender conflicts with existing configuration");
    config.vars.EMAIL_FROM = "noreply@unncstudy.online";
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
