import { versionEndpoint } from "../lib/study-sites.mjs";
// Fixed post-publication runner action; importing this file performs no IO.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/workers/scripts/unncstudy-workbench/schedules";
const publicVersion = versionEndpoint;
const minute = "* * * * *";
class SafeFailure extends Error {}
const stop = (code) => {
  throw new SafeFailure(code);
};
function schedules(body) {
  const rows = body?.result?.schedules;
  if (
    body?.success !== true ||
    !Array.isArray(rows) ||
    !rows.every(
      ({ cron } = {}) =>
        typeof cron === "string" &&
        cron.length <= 120 &&
        cron.trim() === cron &&
        /^[0-9A-Za-z*?,/# -]+$/.test(cron) &&
        cron.split(/ +/).length === 5,
    )
  )
    stop("SCHEDULE_STRUCTURE_INVALID");
  return new Set(rows.map(({ cron }) => cron));
}
export async function uploadProcessingSchedule({
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  const report = {
    scope: "fixed-upload-processing-schedule",
    status: "failed",
    code: "UNAVAILABLE",
    requestCount: 0,
    publicHttpStatus: null,
    initialHttpStatus: null,
    putHttpStatus: null,
    readbackHttpStatus: null,
    versionMatches: false,
    putOutcome: "not_attempted",
    initialCronCount: null,
    desiredCronCount: null,
    readbackCronCount: null,
    alreadyPresent: false,
    oldCronsPreserved: false,
    exactDesiredSet: false,
    confirmed: false,
  };
  try {
    if (
      env.GITHUB_ACTIONS !== "true" ||
      env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
      env.GITHUB_REF !== "refs/heads/main" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      !env.RUNNER_TEMP ||
      !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? "") ||
      !env.CLOUDFLARE_API_TOKEN
    )
      stop("RUNNER_SCOPE_REQUIRED");
    const request = async (method, url, statusKey, body) => {
      report.requestCount++;
      let response;
      try {
        response = await fetchImpl(url, {
          method,
          redirect: "error",
          credentials: "omit",
          cache: "no-store",
          signal: AbortSignal.timeout(30000),
          headers:
            url === endpoint
              ? {
                  Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
                  ...(body === undefined
                    ? {}
                    : { "Content-Type": "application/json" }),
                }
              : undefined,
          body,
        });
      } catch {
        if (method === "PUT") return null;
        stop("REQUEST_UNAVAILABLE");
      }
      if (
        !Number.isInteger(response.status) ||
        response.status < 100 ||
        response.status > 599
      )
        stop("HTTP_STATUS_INVALID");
      report[statusKey] = response.status;
      if ([401, 403].includes(response.status)) stop("PERMISSION_DENIED");
      if (method === "PUT") {
        if (response.ok) report.putOutcome = "accepted";
        return response;
      }
      if (!response.ok) stop("HTTP_ERROR");
      return response;
    };
    const get = async (url, key) =>
      (await request("GET", url, key)).json().catch(() => stop("JSON_INVALID"));
    const version = await get(publicVersion, "publicHttpStatus");
    if (version?.commit !== env.GITHUB_SHA) stop("VERSION_MISMATCH");
    report.versionMatches = true;
    const old = schedules(await get(endpoint, "initialHttpStatus"));
    const desired = new Set([...old, minute]);
    report.initialCronCount = old.size;
    report.desiredCronCount = desired.size;
    report.alreadyPresent = old.has(minute);
    if (!report.alreadyPresent) {
      // A lost/error reply may still have applied. Only readback follows; no retry.
      report.putOutcome = "uncertain";
      await request(
        "PUT",
        endpoint,
        "putHttpStatus",
        JSON.stringify([...desired].map((cron) => ({ cron }))),
      );
    }
    const readback = schedules(await get(endpoint, "readbackHttpStatus"));
    report.readbackCronCount = readback.size;
    report.oldCronsPreserved = [...old].every((cron) => readback.has(cron));
    report.exactDesiredSet =
      readback.size === desired.size &&
      [...desired].every((cron) => readback.has(cron));
    if (!report.oldCronsPreserved || !report.exactDesiredSet)
      stop("READBACK_MISMATCH");
    report.confirmed = true;
    report.status = "success";
    report.code = "SCHEDULE_CONFIRMED";
  } catch (error) {
    report.code = error instanceof SafeFailure ? error.message : "UNAVAILABLE";
  }
  return report;
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const report = await uploadProcessingSchedule();
  if (!report.confirmed) process.exitCode = 1;
  try {
    const file = path.join(
      process.env.RUNNER_TEMP || "/tmp",
      "upload-processing-schedule",
      "structure.json",
    );
    if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_TEMP) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
    }
    console.log(JSON.stringify(report, null, 2));
  } catch {
    console.log('{"status":"failed","code":"OUTPUT_UNAVAILABLE"}');
    process.exitCode = 1;
  }
}
