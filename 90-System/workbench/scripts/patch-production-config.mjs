// Production configuration only; importing this module never reads study files or initializes local state.
import fs from "node:fs";
// Points the built wrangler.json at the personal Worker, D1 and domain.
export function patchConfig() {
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
  // Deterministic 22:30 Beijing reconciliation, with 22:50/23:10 lease-contention retries; returns without API calls until the approved Notion connection is enabled.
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
