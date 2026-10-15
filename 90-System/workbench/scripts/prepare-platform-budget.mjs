// Local preparation only: no executor, credentials, database reads or approval.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { migrationCommand } from "./migrate-cloud.mjs";
import {
  loadProductionPreparationApi,
  assertProductionPreparationCandidate,
  assertPreparationOutputParent,
} from "./prepare-production-reviews.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const commit = z.string().regex(/^[a-f0-9]{40}$/);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const preparations = new WeakSet();
const repository = fileURLToPath(new URL("../../..", import.meta.url));
const preparationSchema = z
  .object({
    schemaVersion: z.literal("unnc-platform-budget-preparation-v1"),
    sourceRevision: commit,
    deploymentSha256: sha,
    target: z
      .object({
        accountId: z.string().regex(/^[a-f0-9]{32}$/),
        databaseId: z.string().uuid(),
      })
      .strict(),
    action: z.literal("initialize-if-missing"),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();
const closed = () => {
  throw new Error("Platform budget preparation unavailable; no SQL prepared");
};

export async function preparePlatformBudgetSql({
  deploymentBytes,
  preparation,
  now = Date.now,
} = {}) {
  // Snapshot caller-owned inputs before any asynchronous loader/hash work.
  if (
    !(deploymentBytes instanceof Uint8Array) ||
    deploymentBytes.byteLength < 1 ||
    deploymentBytes.byteLength > 256_000 ||
    typeof now !== "function"
  )
    closed();
  const bytes = Buffer.from(deploymentBytes);
  const parsed = preparationSchema.safeParse(preparation);
  const time = now();
  if (
    !parsed.success ||
    !Number.isSafeInteger(time) ||
    time < 0 ||
    Date.parse(parsed.data.expiresAt) <= time ||
    digest(bytes) !== parsed.data.deploymentSha256
  )
    closed();
  const metadata = parsed.data;
  try {
    assertProductionPreparationCandidate(metadata.sourceRevision);
  } catch {
    closed();
  }
  const api = await loadProductionPreparationApi();
  let deployment, policy;
  try {
    deployment = api.deploymentSchema.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    );
    policy = api.policySchema.parse(deployment.model?.policy);
  } catch {
    closed();
  }
  const limits = api.APPROVED_PLATFORM_AI_LIMITS;
  if (
    metadata.target.accountId !== api.productionResourceNames.account ||
    metadata.target.databaseId !== api.productionResourceIds.database ||
    deployment.sourceRevision !== metadata.sourceRevision ||
    policy.approvalId !== limits.approvalId ||
    policy.currency !== "CNY" ||
    policy.maxDailyCostMicros !== limits.maxDailyCostMicros ||
    policy.maxTotalCostMicros !== limits.maxTotalCostMicros ||
    policy.maxAcceptanceCostMicros !== limits.maxAcceptanceCostMicros ||
    policy.perCallCostMicros > policy.maxTotalCostMicros ||
    Date.parse(policy.expiresAt) < Date.parse(metadata.expiresAt) ||
    (!policy.intakeIds.length && !policy.resourceScopes?.length) ||
    new Set(policy.intakeIds).size !== policy.intakeIds.length ||
    (policy.resourceScopes &&
      new Set(policy.resourceScopes.map((row) => row.kind + ":" + row.id))
        .size !== policy.resourceScopes.length)
  )
    closed();
  const monetaryPolicy = { ...policy };
  delete monetaryPolicy.intakeIds;
  delete monetaryPolicy.resourceScopes;
  const policyHash = await api.requestHash(monetaryPolicy);
  const state = await api.parsePlatformBudgetState(
    JSON.stringify({
      schemaVersion: "platform-ai-budget-v2",
      policyHash,
      revision: 0,
      reservations: [],
    }),
  );
  const payload = JSON.stringify(state);
  const poolKey = "stage2-budget:" + policy.approvalId;
  let statement;
  // This adapter captures the existing CAS statement. It has no read/run port.
  const database = {
    prepare(sql) {
      return {
        bind(...params) {
          if (statement) closed();
          statement = { sql, params };
          return statement;
        },
      };
    },
  };
  new api.D1BudgetStateStore(database).prepareCompareAndSwap(
    policy.approvalId,
    null,
    payload,
  );
  if (
    statement?.sql !==
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING" ||
    statement.params.length !== 2 ||
    statement.params[0] !== poolKey ||
    statement.params[1] !== payload
  )
    closed();
  const sql = migrationCommand([statement]);
  const completedAt = now();
  if (
    !Number.isSafeInteger(completedAt) ||
    completedAt < time ||
    Date.parse(metadata.expiresAt) <= completedAt
  )
    closed();
  const result = Object.freeze({
    sql,
    state: Object.freeze({ ...state, reservations: Object.freeze([]) }),
    poolKey,
    policyHash,
    summary: Object.freeze({
      ...metadata,
      target: Object.freeze({ ...metadata.target }),
      poolKey,
      policyHash,
      sqlSha256: digest(sql),
      executionPerformed: false,
      existingConsumption: "unknown",
      userApprovalGranted: false,
      platformAuditVerified: false,
    }),
  });
  preparations.add(result);
  return result;
}

export async function writePlatformBudget(
  result,
  outputDirectory,
  { now = Date.now } = {},
) {
  if (
    !preparations.has(result) ||
    typeof outputDirectory !== "string" ||
    !path.isAbsolute(outputDirectory) ||
    typeof now !== "function"
  )
    closed();
  const time = now();
  if (
    !Number.isSafeInteger(time) ||
    time < 0 ||
    Date.parse(result.summary.expiresAt) <= time
  )
    closed();
  const parent = await fs.realpath(path.dirname(outputDirectory));
  const directory = path.join(parent, path.basename(outputDirectory));
  const repo = await fs.realpath(repository);
  if (
    directory !== path.resolve(outputDirectory) ||
    directory === repo ||
    directory.startsWith(repo + path.sep)
  )
    closed();
  await assertPreparationOutputParent(parent).catch(closed);
  // mkdir without recursive atomically refuses every existing file/directory/link.
  await fs.mkdir(directory, { mode: 0o700 });
  const stat = await fs.lstat(directory);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (stat.mode & 0o077) !== 0 ||
    stat.uid !== process.getuid()
  )
    closed();
  const files = {
    "platform-budget-state.json": JSON.stringify(result.state) + "\n",
    "platform-budget.sql": result.sql,
    "platform-budget-summary.json": JSON.stringify(result.summary) + "\n",
  };
  for (const [name, bytes] of Object.entries(files))
    await fs.writeFile(path.join(directory, name), bytes, {
      flag: "wx",
      mode: 0o600,
    });
  const completedAt = now();
  if (
    !Number.isSafeInteger(completedAt) ||
    completedAt < time ||
    Date.parse(result.summary.expiresAt) <= completedAt
  )
    closed();
  return { outputDirectory: directory, files: Object.keys(files) };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 3) closed();
    const result = await preparePlatformBudgetSql({
      deploymentBytes: await fs.readFile(args[0]),
      preparation: JSON.parse(await fs.readFile(args[1], "utf8")),
    });
    console.log(JSON.stringify(await writePlatformBudget(result, args[2])));
  } catch {
    console.error(
      "Platform budget preparation unavailable; no SQL executed or approval granted",
    );
    process.exitCode = 1;
  }
}
