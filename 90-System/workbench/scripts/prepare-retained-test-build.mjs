// Exercise the retained frontend wrapper against disposable local ASSETS/D1.
// No remote resources or credentials are used; production builds start fresh.
import fs from "node:fs";
import { prepareRetainedAssets } from "./retain-production-assets.mjs";
const file = "dist/server/wrangler.json";
const config = JSON.parse(fs.readFileSync(file, "utf8"));
config.assets = { ...config.assets, binding: "ASSETS", run_worker_first: true };
fs.writeFileSync(file, JSON.stringify(config));
const summary = prepareRetainedAssets(file);
// Fixtures supply their own isolated assets directory and binding.
const prepared = JSON.parse(fs.readFileSync(file, "utf8"));
delete prepared.unsafe;
prepared.assets = config.assets;
fs.writeFileSync(file, JSON.stringify(prepared));
console.log(
  "Isolated browser suites use the retained frontend wrapper: " +
    summary.publicAssetCount +
    " public modules",
);
