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
export { primaryOrigin as productionOrigin } from "../lib/study-sites.mjs";
export class ReleaseOperationError extends Error {}
// Provider messages may contain arbitrary account information or credentials.
// Return only fixed, non-identifying terms, never a message substring or value.
export const containerDiagnosticTerms = Object.freeze([
  "account",
  "authentication",
  "authorization",
  "billing",
  "capacity",
  "configuration",
  "container",
  "digest",
  "disabled",
  "duplicate",
  "image",
  "instance",
  "invalid",
  "limit",
  "maximum",
  "minimum",
  "missing",
  "name",
  "namespace",
  "permission",
  "policy",
  "quota",
  "registry",
  "subscription",
  "unsupported",
  "validation",
  "version",
  "forbidden",
  "unauthorized",
]);
export function containerErrorTerms(errors) {
  if (!Array.isArray(errors)) return [];
  const messages = errors
    .slice(0, 5)
    .map((item) =>
      typeof item?.message === "string"
        ? item.message.slice(0, 2000).toLowerCase()
        : "",
    )
    .join(" ");
  const words = new Set(messages.match(/[a-z]+/g) ?? []);
  return containerDiagnosticTerms.filter(
    (term) => words.has(term) || words.has(`${term}s`),
  );
}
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
    const serviceCodes = (body.errors ?? []).map(
      (error) => Number(error.code) || "unknown",
    );
    throw Object.assign(
      new ReleaseOperationError(
        `Cloudflare ${init.method ?? "GET"} failed: HTTP ${response.status}; codes ${serviceCodes.join(",")}`,
      ),
      {
        httpStatus: response.status,
        serviceCodes,
        ...(route === "/containers/applications" && init.method === "POST"
          ? { serviceMessageTerms: containerErrorTerms(body.errors) }
          : {}),
      },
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
export function releaseConfig(directory, { migrationsDir } = {}) {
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
          ...(migrationsDir ? { migrations_dir: migrationsDir } : {}),
        },
      ],
    }),
  );
  return file;
}
// Output can contain SQL, account information or secrets. Expose only fixed
// diagnostic categories and fixed HTTP status labels; never raw command text.
export function classifyExportFailure(error) {
  const captured = [error?.stderr, error?.stdout, error?.message]
    .filter((part) => typeof part === "string")
    .map((part) => part.slice(0, 100_000))
    .join(" ")
    .toLowerCase();
  const categories = [];
  for (const [label, pattern] of [
    [
      "authentication",
      /\b(authentication|unauthenticated|unauthorized|invalid token)\b/,
    ],
    ["permission", /\b(permission|forbidden|access denied|not authorized)\b/],
    ["timeout", /\b(timeout|timed out|etimedout|deadline)\b/],
    [
      "network",
      /\b(network|connection|fetch failed|econnreset|econnrefused|enotfound)\b/,
    ],
    ["rate-limit", /\b(rate.limit|too many requests|throttl\w*)\b/],
    [
      "configuration",
      /\b(configuration|missing binding|database not found|invalid database)\b/,
    ],
    ["storage", /\b(disk full|enospc|no space left)\b/],
  ])
    if (pattern.test(captured)) categories.push(label);
  for (const code of [401, 403, 404, 408, 429, 500, 502, 503, 504])
    if (
      new RegExp(`\\b(?:http|status(?: code)?)\\s*[:=]?\\s*${code}\\b`).test(
        captured,
      )
    )
      categories.push(`http-${code}`);
  return categories.length ? categories.join(",") : "unclassified";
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
    const detail =
      args[0] === "d1" && args[1] === "export"
        ? `; diagnostic categories: ${classifyExportFailure(error)}`
        : "";
    throw new ReleaseOperationError(
      `Wrangler ${args.slice(0, 3).join(" ")} failed (${typeof error.code === "number" ? `exit ${error.code}` : "command error"}); private command output suppressed${detail}`,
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
