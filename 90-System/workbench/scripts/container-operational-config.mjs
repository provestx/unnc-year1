// Compare only observed non-secret production metadata. Wrangler 4.92 is
// pinned in prepare-container-release; absent routes/schedules are left alone.
import { isDeepStrictEqual } from "node:util";
const closed = () => { throw Error("Container deployment operational configuration is unconfirmed"); };
const fields = ["observability", "limits", "logpush", "placement", "tail_consumers", "streaming_tail_consumers"];
const informational = new Set(["bindings", "assets", "compatibility_date", "compatibility_flags", "usage_model", "migration_tag", "tags", ...fields]);
export function assertContainerOperationalConfig(config, observation) {
  if (!config || typeof config !== "object" || !observation || typeof observation !== "object" ||
      !observation.settings || typeof observation.settings !== "object" || !observation.subdomain ||
      observation.subdomain.enabled !== false || observation.subdomain.previews_enabled !== false ||
      config.workers_dev !== false || config.preview_urls !== false || config.keep_vars !== true ||
      Object.hasOwn(config, "route") || Object.hasOwn(config, "routes") || Object.hasOwn(config, "triggers") ||
      config.unsafe?.metadata?.keep_assets !== true || config.unsafe?.metadata?.assets?.config?.run_worker_first !== true ||
      Object.keys(observation.settings).some((key) => !informational.has(key))) closed();
  for (const key of fields) {
    const deployed = observation.settings[key] ?? null;
    const proposed = config[key] ?? null;
    if (!isDeepStrictEqual(deployed, proposed)) closed();
  }
  // `tags` are also applied by full deploy; reject a non-empty difference.
  if (!isDeepStrictEqual(observation.settings.tags ?? [], config.tags ?? [])) closed();
  return true;
}
