// Shared operator composition; importing installs no executor or approval.
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lease } from "../../cloud-backup/lease.mjs";
import { reviewedGitBlob } from "./reviewed-release-file-ports.mjs";
import {
  createReviewedMigrationRunner,
  migrationDataSnapshot,
  assertMigrationDataPreserved,
  migrationDigest,
} from "./production-migration-ledger.mjs";
import {
  reviewedMigrationLeaseOwner,
  reviewedMigrationLeaseCheck,
} from "./reviewed-migration-lease.mjs";
import {
  createRestoreGitApprovalRoot,
  createWranglerMigrationRequest,
  createReviewedMigrationDatabase,
  migrateRestoredStage2Schema,
  validateMigrationTarget,
  migrationWranglerPath,
} from "./migrate-cloud.mjs";
const closed = () => {
  throw new Error("Reviewed migration execution unavailable; migration closed");
};
const productionExecutions = new WeakMap();
export async function assertReviewedProductionMigrationExecution(
  ports,
  { sourceCommit } = {},
) {
  const approved = productionExecutions.get(ports);
  if (!approved || sourceCommit !== approved.sourceRevision) closed();
  await approved.inspect();
  return true;
}
export async function loadReviewedMigrationExecution({
  configPath,
  review,
  production = false,
  execute = promisify(execFile),
  now = Date.now,
} = {}) {
  if (
    !/^[a-f0-9]{40}$/.test(review?.sourceRevision ?? "") ||
    (!production &&
      (!/^[A-Za-z0-9:._-]{1,200}$/.test(review?.approvalId ?? "") ||
        !review.gitReview)) ||
    typeof now !== "function" ||
    !Number.isSafeInteger(now())
  )
    closed();
  review = structuredClone(review);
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
  const selected = validateMigrationTarget(target, production);
  const restoreRoot = production
    ? null
    : createRestoreGitApprovalRoot({ target, ...review, now });
  if (restoreRoot) await restoreRoot.read(review.approvalId);
  const { build } = createRequire(
    createRequire(import.meta.url).resolve("wrangler/package.json"),
  )("esbuild");
  const { outputFiles } = await build({
    stdin: {
      contents:
        'export * from "./cloud/production-authority.ts";export * from "./cloud/production-admission.ts";export {createProductionReviewReaders} from "./cloud/production-bootstrap.ts";export {productionResourceIds} from "./cloud/production-resource-bindings.ts";',
      resolveDir: fileURLToPath(new URL("..", import.meta.url)),
      loader: "ts",
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const api = await import(
    "data:text/javascript;base64," +
      Buffer.from(outputFiles[0].contents).toString("base64")
  );
  const readers = api.createProductionReviewReaders({
    get: async (key) => {
      let bytes;
      if (production) {
        const result = await execute(
          process.execPath,
          [
            migrationWranglerPath,
            "r2",
            "object",
            "get",
            "unncstudy-private-originals/" + key,
            "--remote",
            "--pipe",
            "--config",
            configPath,
            "--env-file",
            "/dev/null",
          ],
          { encoding: "buffer", maxBuffer: 256000, timeout: 30000 },
        ).catch(closed);
        bytes = Buffer.from(result.stdout);
      } else {
        const record =
          Object.hasOwn(review.records ?? {}, key) && review.records[key];
        if (!record) closed();
        bytes = await reviewedGitBlob(
          review.gitReview.root,
          record.revision,
          record.path,
          record.sha256,
        );
      }
      return {
        size: bytes.length,
        arrayBuffer: async () => Uint8Array.from(bytes).buffer,
      };
    },
  });
  let deployment;
  if (production) {
    deployment = await readers.deployment(review.sourceRevision);
    if (
      deployment?.schemaVersion !== "unnc-production-bootstrap-v1" ||
      deployment.sourceRevision !== review.sourceRevision ||
      typeof deployment.migrationApprovalId !== "string" ||
      (review.approvalId !== undefined &&
        review.approvalId !== deployment.migrationApprovalId)
    )
      closed();
    // The same independent R2 root supplies both this locator and its record.
    // migration.read below applies the deployment schema's exact locator rule.
    review.approvalId = deployment.migrationApprovalId;
  }
  const approvalRoot = production ? readers.migration : restoreRoot;
  const anchor = await approvalRoot.read(review.approvalId);
  if (
    anchor?.approvalId !== review.approvalId ||
    anchor.sourceRevision !== review.sourceRevision ||
    anchor.resourceId !== selected.resourceId ||
    (production &&
      anchor.assemblyApprovalId !== deployment.assemblyApprovalId) ||
    !anchor.firstInstall
  )
    closed();
  const db = await createReviewedMigrationDatabase({
    target,
    production,
    request: createWranglerMigrationRequest({ target, production, execute }),
  });
  const authority = await api.loadProductionAssemblyAuthority({
    database: db,
    approvalId: anchor.assemblyApprovalId,
    sourceRevision: review.sourceRevision,
    resourceIds: {
      ...api.productionResourceIds,
      database: selected.resourceId,
      background: selected.resourceId,
    },
    root: readers.assembly,
    now,
  });
  const admission = api.createReviewedProductionAdmissionController({
    database: db,
    authority,
    root: readers.admission,
    now,
  });
  const prepare = (init) =>
    admission.prepareInitialize(init.approvalId, init.input);
  const plan = await prepare(anchor.firstInstall);
  const query = (sql, params = []) =>
    db
      .prepare(sql)
      .bind(...params)
      .all();
  const ports = {
    target,
    db,
    ...review,
    query,
    now,
    resourceId: selected.resourceId,
    approvalRoot,
    firstInstall: { database: db, prepare },
    closedFence: {
      database: db,
      read: async () => ({
        ...(await plan.read()),
        resourceId: selected.resourceId,
      }),
      check: (epoch) => {
        if (
          epoch.resourceId !== selected.resourceId ||
          epoch.revision !== plan.snapshot.revision ||
          epoch.manifestHash !== plan.snapshot.manifestHash ||
          epoch.deploymentRevision !== plan.snapshot.deploymentRevision ||
          epoch.state !== "closed"
        )
          closed();
        return plan.check;
      },
    },
  };
  if (production) {
    // Inspection must succeed before the publish hook can write a lease row.
    await createReviewedMigrationRunner(ports).inspect();
    const leaseOwner = reviewedMigrationLeaseOwner(anchor.approvalId);
    const initialization = await readers.admission.read(
      anchor.firstInstall.approvalId,
    );
    const expectedCheck = reviewedMigrationLeaseCheck(anchor.approvalId);
    if (
      !initialization?.checks?.some(
        (check) => migrationDigest(check) === migrationDigest(expectedCheck),
      ) ||
      anchor.initialDataSnapshot?.tables?.find(
        (table) => table.name === "study_writer_lease",
      )?.rowCount !== 0
    )
      closed();
    const preservationSnapshot = () =>
      migrationDataSnapshot(db, { runningStudyLeaseOwner: leaseOwner });
    assertMigrationDataPreserved(
      anchor.initialDataSnapshot,
      await preservationSnapshot(),
    );
    ports.leaseOwner = leaseOwner;
    ports.lease = (action, owner = leaseOwner) => {
      if (owner !== leaseOwner) closed();
      return lease(action, owner, { query, now: now() });
    };
    ports.assertLease = async () => {
      const held = await ports.lease("assert", leaseOwner);
      if (
        held.held !== true ||
        !Number.isSafeInteger(held.expiresAt) ||
        held.expiresAt > now() + 45 * 60 * 1000 + 1000
      )
        closed();
      return held;
    };
    ports.verifyPreservation = async () => {
      await ports.assertLease();
      assertMigrationDataPreserved(
        anchor.initialDataSnapshot,
        await preservationSnapshot(),
      );
    };
    Object.freeze(ports);
    productionExecutions.set(ports, {
      sourceRevision: review.sourceRevision,
      inspect: () => createReviewedMigrationRunner(ports).inspect(),
    });
  }
  return ports;
}

export async function runReviewedMigrationExecution(args, options = {}) {
  if (args.length !== 3 || args[0] !== "restore-stage2") closed();
  const review = JSON.parse(fs.readFileSync(args[2], "utf8"));
  const ports = await loadReviewedMigrationExecution({
    ...options,
    configPath: args[1],
    review,
    production: false,
  });
  return migrateRestoredStage2Schema(ports);
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(
      JSON.stringify(
        await runReviewedMigrationExecution(process.argv.slice(2)),
      ),
    );
  } catch {
    console.error("Reviewed migration execution unavailable; migration closed");
    process.exitCode = 1;
  }
}
