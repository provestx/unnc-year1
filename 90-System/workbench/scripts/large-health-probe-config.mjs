import path from "node:path";
import { accountId, workerName } from "./release-backup.mjs";

// This is a local development config, not a deployable production Worker.
// The runner must bind Wrangler dev explicitly to 127.0.0.1 and must not
// expose its port. The remote service binding targets the active Worker.
export function largeHealthProbeConfig() {
  return {
    account_id: accountId,
    name: "unnc-large-health-local",
    main: path.resolve(
      import.meta.dirname,
      "../cloud/large-health-local-proxy.mjs",
    ),
    compatibility_date: "2026-05-15",
    workers_dev: false,
    preview_urls: false,
    services: [
      {
        binding: "LARGE_HEALTH",
        service: workerName,
        entrypoint: "LargeParserHealth",
        remote: true,
      },
    ],
  };
}
