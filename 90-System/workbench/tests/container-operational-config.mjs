import test from "node:test";
import assert from "node:assert/strict";
import { assertContainerOperationalConfig } from "../scripts/container-operational-config.mjs";

function fixture() {
  return {
    config: { workers_dev: false, preview_urls: false, keep_vars: true,
      unsafe: { metadata: { keep_assets: true, assets: { config: { run_worker_first: true } } } },
      observability: { enabled: true }, tags: ["synthetic"] },
    observation: { subdomain: { enabled: false, previews_enabled: false },
      settings: { bindings: [], observability: { enabled: true }, tags: ["synthetic"] } },
  };
}
test("container full deployment requires matching known settings and no route or cron updates", () => {
  const f = fixture(); assert.equal(assertContainerOperationalConfig(f.config, f.observation), true);
  for (const change of [
    (x) => { x.config.routes = []; }, (x) => { x.config.triggers = { crons: [] }; },
    (x) => { x.config.unsafe.metadata.keep_assets = false; },
    (x) => { x.config.observability.enabled = false; },
    (x) => { x.observation.subdomain.enabled = true; },
    (x) => { x.observation.settings.unknown_new_setting = true; },
  ]) {
    const candidate = fixture(); change(candidate);
    assert.throws(() => assertContainerOperationalConfig(candidate.config, candidate.observation), /unconfirmed/);
  }
});
