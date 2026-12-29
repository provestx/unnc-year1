import { versionEndpoint } from "../lib/study-sites.mjs";
// Explicit post-publish operator command. Importing performs no remote action.
// Wrangler owns authentication; this code never opens credential/session files.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { lease } from "../../cloud-backup/lease.mjs";
import { loadProductionPreparationApi } from "./prepare-production-reviews.mjs";
import {
  createReviewedMigrationDatabase,
  createWranglerMigrationRequest,
  migrationWranglerPath,
  validateMigrationTarget,
} from "./migrate-cloud.mjs";
import { projectProductionBindingDescriptors } from "./production-release-state.mjs";
import {
  materialR2Additions,
  stage2VariableAdditions,
} from "./reviewed-resource-binding-delta.mjs";
import { validReleaseVersion } from "./release-version.mjs";

const account = "b47e61f0f5f8d4c78c85f941a07ffa50";
const worker = "unncstudy-workbench";
const originals = "unncstudy-private-originals";
const commit = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const closed = () => {
  throw new Error(
    "Reviewed production open unavailable; admission remains closed",
  );
};
const executeDefault = promisify(execFile);

function commandEnvironment(r2 = false) {
  const env = { ...process.env };
  // A user may supply a short-lived R2 token to this operator process. Only
  // its R2 child receives that environment; Worker and D1 keep Wrangler OAuth.
  for (const key of [
    "CF_API_TOKEN",
    "CLOUDFLARE_API_KEY",
    "CF_API_KEY",
    "CLOUDFLARE_EMAIL",
    "CF_EMAIL",
  ])
    delete env[key];
  if (!r2) delete env.CLOUDFLARE_API_TOKEN;
  Object.assign(env, {
    CLOUDFLARE_ACCOUNT_ID: account,
    WRANGLER_WRITE_LOGS: "false",
    WRANGLER_LOG_SANITIZE: "true",
    WRANGLER_SEND_METRICS: "false",
    CI: "true",
    NO_COLOR: "1",
  });
  return env;
}

// The active version is independently fetched from Cloudflare, not accepted
// from a caller's success flag. Exact version ID, source annotation, published
// public metadata and the existing binding descriptor guard must all agree.
export async function verifyDeployedProductionForOpen({
  configPath,
  sourceRevision,
  expectedVersion,
  expectedWorkerVersionId,
  execute = executeDefault,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (
    !commit.test(sourceRevision ?? "") ||
    !validReleaseVersion(expectedVersion) ||
    !uuid.test(expectedWorkerVersionId ?? "")
  )
    closed();
  const command = async (args) => {
    const { stdout } = await execute(
      process.execPath,
      [
        migrationWranglerPath,
        ...args,
        "--name",
        worker,
        "--config",
        configPath,
        "--json",
        "--env-file",
        "/dev/null",
      ],
      {
        encoding: "buffer",
        maxBuffer: 2 * 1024 * 1024,
        timeout: 30000,
        env: commandEnvironment(),
      },
    );
    return JSON.parse(Buffer.from(stdout).toString("utf8"));
  };
  const deployments = await command(["deployments", "list"]);
  if (
    !Array.isArray(deployments) ||
    !deployments.length ||
    deployments.some((row) => !Number.isFinite(Date.parse(row.created_on)))
  )
    closed();
  const latest = [...deployments].sort(
    (a, b) => Date.parse(b.created_on) - Date.parse(a.created_on),
  )[0];
  if (
    latest.versions?.length !== 1 ||
    latest.versions[0].percentage !== 100 ||
    latest.versions[0].version_id !== expectedWorkerVersionId
  )
    closed();
  const version = await command(["versions", "view", expectedWorkerVersionId]);
  if (
    version.id !== expectedWorkerVersionId ||
    version.annotations?.["workers/tag"] !== expectedVersion ||
    version.annotations?.["workers/message"] !==
      `Approved code-only ${expectedVersion} ${sourceRevision}`
  )
    closed();
  const bindings = projectProductionBindingDescriptors(
    version.resources?.bindings,
  );
  for (const expected of [...materialR2Additions, ...stage2VariableAdditions]) {
    const actual = bindings.find((row) => row.name === expected.name);
    if (
      !actual ||
      Object.entries(expected).some(([key, value]) => actual[key] !== value)
    )
      closed();
  }
  for (const name of [
    "REGISTRATION_PASSWORD_HASH",
    "LOGIN_PASSWORD_HASH",
    "SESSION_SECRET",
    "PREVIEW_PASSWORD_HASH",
    "GRADER_API_KEY",
  ])
    if (
      !bindings.some((row) => row.name === name && row.type === "secret_text")
    )
      closed();
  // Public app-version is the existing read-only build endpoint. Opening does
  // not revisit registration/reset forms or create authentication form tokens.
  const response = await fetchImpl(
    versionEndpoint,
    {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    },
  );
  if (
    response?.status !== 200 ||
    response.headers.get("X-Workbench-Version") !== expectedVersion ||
    response.headers.get("X-Workbench-Commit") !== sourceRevision
  )
    closed();
  const published = await response.json();
  if (
    published?.version !== expectedVersion ||
    published.commit !== sourceRevision
  )
    closed();
  return { versionId: expectedWorkerVersionId, sourceRevision };
}

export async function runReviewedProductionOpen(
  configPath,
  request,
  {
    execute = executeDefault,
    fetchImpl = globalThis.fetch,
    now = Date.now,
  } = {},
) {
  request = structuredClone(request);
  if (
    Object.keys(request ?? {})
      .sort()
      .join(",") !==
      "expectedVersion,expectedWorkerVersionId,leaseOwner,schemaVersion,sourceRevision" ||
    request.schemaVersion !== "unnc-reviewed-production-open-v1" ||
    !commit.test(request.sourceRevision ?? "") ||
    !/^[A-Za-z0-9_:.-]{1,120}$/.test(request.leaseOwner ?? "")
  )
    closed();
  configPath = path.resolve(configPath);
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const target = {
    resourceId: config.d1_databases?.[0]?.database_id,
    configuration: {
      account_id: config.account_id,
      d1_databases: config.d1_databases?.map(
        ({ binding, database_name, database_id }) => ({
          binding,
          database_name,
          database_id,
        }),
      ),
    },
  };
  validateMigrationTarget(target, true);
  if (config.name !== worker) closed();
  const api = await loadProductionPreparationApi();
  const roots = api.createProductionReviewReaders({
    async get(key) {
      if (
        !/^release-reviews\/(?:deployments|assembly|admission|admission-operations|evidence\/[a-z_]+)\/[a-z0-9_.:-]+\.json$/i.test(
          key,
        )
      )
        closed();
      const { stdout } = await execute(
        process.execPath,
        [
          migrationWranglerPath,
          "r2",
          "object",
          "get",
          originals + "/" + key,
          "--remote",
          "--pipe",
          "--config",
          configPath,
          "--env-file",
          "/dev/null",
        ],
        {
          encoding: "buffer",
          maxBuffer: 256000,
          timeout: 30000,
          env: commandEnvironment(true),
        },
      );
      const bytes = Buffer.from(stdout);
      return {
        size: bytes.length,
        arrayBuffer: async () => Uint8Array.from(bytes).buffer,
      };
    },
  });
  const oauthExecute = (file, args, options) =>
    execute(file, args, { ...options, env: commandEnvironment() });
  const raw = await createReviewedMigrationDatabase({
    target,
    production: true,
    request: createWranglerMigrationRequest({
      target,
      production: true,
      execute: oauthExecute,
    }),
  });
  // Existing remote adapter is immutable; the maintenance fence owns this one
  // private mutable facade and cannot leak the underlying raw handle.
  const database = { prepare: raw.prepare, batch: raw.batch };
  const query = (sql, params = []) =>
    raw
      .prepare(sql)
      .bind(...params)
      .all();
  const verifyDeployment = () =>
    verifyDeployedProductionForOpen({
      configPath,
      ...request,
      execute,
      fetchImpl,
    });
  await verifyDeployment();
  const owner = request.leaseOwner;
  let acquired = false;
  // No production-write retry or automatic cleanup after a failed action. The
  // lease expires naturally if a write fails or its outcome is unknown.
  const receipt = await api.executeReviewedProductionOpen({
    database,
    roots,
    sourceRevision: request.sourceRevision,
    resourceIds: api.productionResourceIds,
    verifyDeployment,
    assertLease: async () => {
      if (!acquired) {
        const result = await lease("acquire", owner, { query, now: now() });
        if (!result.held) closed();
        acquired = true;
      }
      await lease("assert", owner, { query, now: now() });
    },
    now,
  });
  await lease("release", owner, { query, now: now() });
  return receipt;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    if (process.argv.length !== 4) closed();
    console.log(
      JSON.stringify(
        await runReviewedProductionOpen(
          process.argv[2],
          JSON.parse(fs.readFileSync(process.argv[3], "utf8")),
        ),
      ),
    );
  } catch {
    console.error(
      "Reviewed production open unavailable; admission remains closed",
    );
    process.exitCode = 1;
  }
}
