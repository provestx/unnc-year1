// Two fixed runner-only GETs. No configuration, binding, data, or AI writes.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REF = "refs/heads/codex/diagnose-intake-quota-20261017";
const ROOT =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/workers/scripts/unncstudy-workbench";
const DB = "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6";
const bindingTypes = [
  "d1",
  "r2_bucket",
  "durable_object_namespace",
  "queue",
  "service",
  "plain_text",
  "secret_text",
  "assets",
  "kv_namespace",
];
const codes = new Set([
  "RUNNER_SCOPE_REQUIRED",
  "REQUEST_UNAVAILABLE",
  "PERMISSION_DENIED",
  "HTTP_ERROR",
  "RESPONSE_INVALID",
  "API_RESPONSE_REJECTED",
  "STRUCTURE_INVALID",
]);
class SafeFailure extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const failStructure = () => {
  throw new SafeFailure("STRUCTURE_INVALID");
};

export function projectSchedules(result) {
  if (
    !record(result) ||
    !Array.isArray(result.schedules) ||
    !result.schedules.every(
      (item) => record(item) && typeof item.cron === "string",
    )
  )
    failStructure();
  const has = (cron) => result.schedules.some((item) => item.cron === cron);
  return {
    cronCount: result.schedules.length,
    matchesEveryMinute: has("* * * * *"),
    old1430Present: has("30 14 * * *"),
    old1450Present: has("50 14 * * *"),
    old1510Present: has("10 15 * * *"),
    oldCombined1430And1450Present: has("30,50 14 * * *"),
  };
}

export function projectSettings(result) {
  if (
    !record(result) ||
    !Array.isArray(result.bindings) ||
    !result.bindings.every(
      (binding) => record(binding) && typeof binding.type === "string",
    )
  )
    failStructure();
  const counts = Object.fromEntries(
    [...bindingTypes, "other"].map((type) => [type, 0]),
  );
  for (const binding of result.bindings)
    counts[bindingTypes.includes(binding.type) ? binding.type : "other"]++;
  // Only fixed D1/R2 descriptors are inspected. Variable and secret values,
  // arbitrary binding names, metadata, and all other fields remain unread.
  const named = (type, name) =>
    result.bindings.filter(
      (binding) => binding.type === type && binding.name === name,
    );
  const db = named("d1", "DB");
  const originals = named("r2_bucket", "MATERIAL_ORIGINALS");
  const clean = named("r2_bucket", "MATERIAL_CLEAN");
  const usageModel = result.usage_model;
  let cpuMs = null;
  if (result.limits !== undefined && result.limits !== null) {
    if (!record(result.limits)) failStructure();
    const value = result.limits.cpu_ms;
    if (value !== undefined && value !== null) {
      if (!Number.isSafeInteger(value) || value < 0) failStructure();
      cpuMs = value;
    }
  }
  return {
    bindingCount: result.bindings.length,
    bindingTypeCounts: counts,
    expectedDbBindingPresent:
      db.length === 1 &&
      (db[0].database_id ?? db[0].id) === DB &&
      (!db[0].database_id || !db[0].id || db[0].database_id === db[0].id),
    expectedOriginalsBindingPresent:
      originals.length === 1 &&
      originals[0].bucket_name === "unncstudy-private-originals",
    expectedCleanBindingPresent:
      clean.length === 1 && clean[0].bucket_name === "unncstudy-private-clean",
    usageModel:
      usageModel === undefined || usageModel === null
        ? "none"
        : ["bundled", "unbound", "standard"].includes(usageModel)
          ? usageModel
          : "unrecognized",
    limitsCpuMs: cpuMs,
  };
}

export async function schedulerPreflight(env, fetchImpl) {
  const report = {
    scope: "fixed-worker-scheduler-preflight-20261017",
    status: "failed",
    code: "DIAGNOSTIC_UNAVAILABLE",
    requestCount: 0,
    schedulesHttpStatus: null,
    settingsHttpStatus: null,
    schedules: null,
    settings: null,
    readOnly: { method: "GET", mutationRequests: 0 },
  };
  try {
    if (
      env.GITHUB_ACTIONS !== "true" ||
      env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      env.GITHUB_REF !== REF ||
      !env.RUNNER_TEMP ||
      !env.CLOUDFLARE_API_TOKEN
    )
      throw new SafeFailure("RUNNER_SCOPE_REQUIRED");
    const get = async (suffix, statusKey) => {
      let response;
      report.requestCount++;
      try {
        response = await fetchImpl(ROOT + suffix, {
          method: "GET",
          redirect: "error",
          signal: AbortSignal.timeout(30000),
          headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
        });
      } catch {
        throw new SafeFailure("REQUEST_UNAVAILABLE");
      }
      if (
        !Number.isInteger(response.status) ||
        response.status < 100 ||
        response.status > 599
      )
        throw new SafeFailure("RESPONSE_INVALID");
      report[statusKey] = response.status;
      if (response.status === 401 || response.status === 403)
        throw new SafeFailure("PERMISSION_DENIED");
      if (!response.ok) throw new SafeFailure("HTTP_ERROR");
      let body;
      try {
        body = await response.json();
      } catch {
        throw new SafeFailure("RESPONSE_INVALID");
      }
      if (!record(body) || body.success !== true)
        throw new SafeFailure("API_RESPONSE_REJECTED");
      return body.result;
    };
    report.schedules = projectSchedules(
      await get("/schedules", "schedulesHttpStatus"),
    );
    report.settings = projectSettings(
      await get("/settings", "settingsHttpStatus"),
    );
    report.status = "success";
    report.code = "FIXED_WORKER_SCHEDULER_READ";
  } catch (error) {
    report.code =
      error instanceof SafeFailure && codes.has(error.code)
        ? error.code
        : "DIAGNOSTIC_UNAVAILABLE";
  }
  return report;
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const report = await schedulerPreflight(process.env, globalThis.fetch);
  if (report.status !== "success") process.exitCode = 1;
  try {
    const output = JSON.stringify(report, null, 2) + "\n";
    if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_TEMP) {
      const file = path.join(
        process.env.RUNNER_TEMP,
        "scheduler-preflight-20261017",
        "structure.json",
      );
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, output);
    }
    console.log(output);
  } catch {
    console.log('{"status":"failed","code":"OUTPUT_UNAVAILABLE"}');
    process.exitCode = 1;
  }
}
