// Run only inside a user-dispatched production workflow. Export contents stay
// in a private seven-day Actions artifact, never in logs or the repository.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";

export const accountId = "b47e61f0f5f8d4c78c85f941a07ffa50";
export const workerName = "unncstudy-workbench";
export const databaseId = "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6";
export const productionOrigin = "https://unncstudy.online";
export class ReleaseOperationError extends Error {}
export async function cloudflare(route, init = {}, request = fetch) {
  const response = await request(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}${route}`,
    {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        ...init.headers,
        Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,
      },
    },
  );
  const body = await response.json();
  if (!response.ok || body.success !== true) {
    // A transport failure is never evidence that a rollback probe ran. Project
    // only this fixed restore-target runtime error, never provider messages.
    let expectedAtomicTail = false;
    try {
      const probe = JSON.parse(init.body);
      expectedAtomicTail =
        route === "/d1/database/c8f74c6b-2225-4904-bb61-95cefe8f5e21/query" &&
        probe.batch?.length === 2 &&
        probe.batch[1].sql ===
          "SELECT json('personal-release-atomic-probe-reject')" &&
        body.errors?.some((error) => /malformed JSON/i.test(error.message)) ===
          true;
    } catch {
      /* Ordinary provider failures retain their existing safe projection. */
    }
    const serviceCodes = (body.errors ?? []).map(
      (error) => Number(error.code) || "unknown",
    );
    throw Object.assign(
      new ReleaseOperationError(
        `Cloudflare ${init.method ?? "GET"} failed: HTTP ${response.status}; codes ${serviceCodes.join(",")}`,
      ),
      { httpStatus: response.status, serviceCodes, expectedAtomicTail },
    );
  }
  return body.result;
}
export function requireDispatch(env = process.env) {
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    env.GITHUB_REF !== "refs/heads/main"
  )
    throw new Error(
      "Production operations require a user-dispatched workflow on main",
    );
}
export function releaseConfig(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, "wrangler.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      name: workerName,
      account_id: accountId,
      compatibility_date: "2026-05-15",
      workers_dev: false,
      preview_urls: false,
      d1_databases: [
        {
          binding: "DB",
          database_name: "unncstudy-personal",
          database_id: databaseId,
        },
      ],
    }),
  );
  return file;
}
export async function wrangler(
  args,
  execute = promisify(execFile),
  environment = process.env,
) {
  try {
    return await execute(
      process.execPath,
      ["node_modules/wrangler/bin/wrangler.js", ...args],
      {
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        timeout: 300000,
        env: {
          ...environment,
          WRANGLER_SEND_METRICS: "false",
          WRANGLER_WRITE_LOGS: "false",
          WRANGLER_SEND_ERROR_REPORTS: "false",
        },
      },
    );
  } catch (error) {
    // Wrangler errors can contain request bodies; never print captured output.
    throw new ReleaseOperationError(
      `Wrangler ${args.slice(0, 3).join(" ")} failed (${typeof error.code === "number" ? `exit ${error.code}` : "command error"}); private command output suppressed`,
    );
  }
}
export async function backupDatabase({ directory, execute } = {}) {
  requireDispatch();
  const config = releaseConfig(directory);
  // GET shape verified in real read-only diagnostic run 38894367042.
  const recovery = await cloudflare(
    `/d1/database/${databaseId}/time_travel/bookmark`,
  );
  if (typeof recovery.bookmark !== "string" || !recovery.bookmark)
    throw new Error("Time Travel recovery bookmark unavailable");
  fs.writeFileSync(
    path.join(directory, "recovery.json"),
    JSON.stringify({
      capturedAt: new Date().toISOString(),
      databaseId,
      recovery,
      sha: process.env.GITHUB_SHA,
    }),
  );
  const output = path.join(directory, "database.sql");
  await wrangler(
    ["d1", "export", "DB", "--remote", "--config", config, "--output", output],
    execute,
  );
  if (!fs.statSync(output).size) throw new Error("Database export is empty");
  console.log(
    "Time Travel bookmark and complete D1 export saved for the private backup artifact",
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await backupDatabase({ directory: process.env.RELEASE_BACKUP_DIR });
  } catch (error) {
    console.error(
      error instanceof ReleaseOperationError
        ? error.message
        : "Database backup failed; no release mutation is allowed",
    );
    process.exitCode = 1;
  }
}
