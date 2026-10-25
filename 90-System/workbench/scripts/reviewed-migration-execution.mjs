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
export async function loadReviewedMigrationExecution({
  configPath,
  review,
  production = false,
  execute = promisify(execFile),
  now = Date.now,
  preparePersonalProtection,
  migrationRequest,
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
        'export * from "./cloud/production-authority.ts";export * from "./cloud/production-admission.ts";export {bindProductionReleaseMaintenance,createProductionPersonalMigrationPort} from "./cloud/access/release-maintenance.ts";export {createProductionReviewReaders} from "./cloud/production-bootstrap.ts";export {productionResourceIds} from "./cloud/production-resource-bindings.ts";export {createPersonalReleaseVerification} from "./cloud/release/personal-release-verification.ts";export * from "./cloud/production-backup-aggregate.ts";',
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
    (!anchor.firstInstall &&
      anchor.schemaVersion !== "unnc-reviewed-personal-migration-v1")
  )
    closed();
  if (
    anchor.schemaVersion === "unnc-reviewed-personal-migration-v1" &&
    typeof migrationRequest !== "function"
  )
    closed();
  const db = await createReviewedMigrationDatabase({
    target,
    production,
    request:
      migrationRequest ??
      createWranglerMigrationRequest({ target, production, execute }),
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
  if (anchor.schemaVersion === "unnc-reviewed-personal-migration-v1") {
    // Explicit trusted composition only. A review JSON/env flag cannot supply
    // an opaque proof, authority verifier or the artifact key.
    if (typeof preparePersonalProtection !== "function" || anchor.firstInstall)
      closed();
    api.bindProductionReleaseMaintenance(db, authority);
    const admissionState = await api.verifyReviewedProductionAdmissionState(
      db,
      authority,
      readers.admission,
    );
    const verification = await preparePersonalProtection({
      api,
      database: db,
      authority,
      admissionState,
      anchor: structuredClone(anchor),
    });
    const read = async () => {
      const row = await db
        .prepare("SELECT * FROM release_maintenance WHERE singleton=1")
        .first();
      if (!row || row.receipt_state !== "confirmed") closed();
      return {
        state: row.state,
        revision: row.revision,
        manifestHash: row.manifest_hash,
        deploymentRevision: row.deployment_revision,
        resourceId: selected.resourceId,
      };
    };
    const closedFence = {
      database: db,
      read,
      check(epoch) {
        if (migrationDigest(epoch) !== migrationDigest(anchor.closedEpoch))
          closed();
        return {
          sql: "SELECT EXISTS(SELECT 1 FROM release_maintenance WHERE singleton=1 AND state='closed' AND revision=? AND manifest_hash=? AND deployment_revision=? AND receipt_state='confirmed')",
          bindings: [
            epoch.revision,
            epoch.manifestHash,
            epoch.deploymentRevision,
          ],
        };
      },
    };
    const held = await db
      .prepare(
        "SELECT owner,expires_at FROM study_writer_lease WHERE id='study'",
      )
      .first();
    if (
      !held ||
      held.owner !== anchor.lease?.owner ||
      held.expires_at !== anchor.lease.expiresAt ||
      (production && process.env.UNNC_LEASE_OWNER !== held.owner)
    )
      closed();
    const migrationPort = api.createProductionPersonalMigrationPort({
      database: db,
      authority,
      admissionState,
      approvalRoot,
      approvalId: review.approvalId,
      now,
    });
    const ports = {
      kind: "personal-materials-rebuild-v1",
      migrationPort,
      target,
      db,
      ...review,
      resourceId: selected.resourceId,
      assemblyApprovalId: anchor.assemblyApprovalId,
      approvalRoot,
      closedFence,
      lease: anchor.lease,
      verification,
      now,
    };
    // Grant only the fixed reviewed runner. Do not hand an operator the raw
    // closed-state batch primitive, DB, root or mutable preparation ports.
    return prepareReviewedPersonalMigrationExecution(ports);
  }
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
    const leaseOwner = reviewedMigrationLeaseOwner(review.sourceRevision);
    if (process.env.UNNC_LEASE_OWNER !== leaseOwner) closed();
    // Inspection must succeed before the publish hook can renew a lease row.
    await createReviewedMigrationRunner(ports).inspect();
    const initialization = await readers.admission.read(
      anchor.firstInstall.approvalId,
    );
    const expectedCheck = reviewedMigrationLeaseCheck(review.sourceRevision);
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
    const assembly = api.productionAssemblyReview(authority, db);
    const readBindingDelta = async () => {
      api.productionAssemblyReview(authority, db);
      const currentAssembly = await readers.assembly.read(assembly.approvalId);
      const record = await readers.bindingDelta(
        assembly.evidence.sourceValidation,
      );
      const finalAssembly = await readers.assembly.read(assembly.approvalId);
      if (
        migrationDigest(currentAssembly) !== migrationDigest(assembly) ||
        migrationDigest(finalAssembly) !== migrationDigest(assembly) ||
        record?.binding.approvalId !== assembly.approvalId ||
        record.binding.sourceRevision !== review.sourceRevision ||
        record.binding.manifestHash !== assembly.manifestHash ||
        record.evidence?.method !== "verified"
      )
        closed();
      api.productionAssemblyReview(authority, db);
      const delta = record.evidence.resourceBindingDelta;
      if (delta === undefined) return undefined;
      if (
        !delta ||
        Object.keys(delta).sort().join(",") !== "approvals,proposal" ||
        Object.keys(delta.approvals ?? {})
          .sort()
          .join(",") !== "applied,candidate" ||
        delta.proposal?.sourceCommit !== review.sourceRevision
      )
        closed();
      return structuredClone(delta);
    };
    const bindingDelta = await readBindingDelta();
    ports.bindingDeltaProposal = structuredClone(bindingDelta?.proposal);
    ports.bindingDeltaRoot = Object.freeze({
      async read(input, options = {}) {
        const scope = structuredClone(input),
          signal = options.signal;
        if (
          !bindingDelta ||
          !scope ||
          Object.keys(scope).sort().join(",") !==
            "accountId,action,baselineSha256,phase,proposalSha256,sourceCommit,workerName" ||
          !["candidate", "applied"].includes(scope.phase) ||
          (signal !== undefined &&
            (!(signal instanceof AbortSignal) || signal.aborted))
        )
          closed();
        const current = await readBindingDelta();
        const action = current?.approvals[scope.phase];
        if (
          action?.schemaVersion !==
            "unnc-reviewed-resource-binding-action-v1" ||
          Object.keys(scope).some((key) => action[key] !== scope[key]) ||
          signal?.aborted
        )
          closed();
        return structuredClone(action);
      },
    });
    Object.freeze(ports);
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

// Successor operator composition is explicitly injected. It neither discovers
// production resources nor initializes maintenance, renews leases or opens writes.
export async function prepareReviewedPersonalMigrationExecution(ports) {
  const { createReviewedPersonalMigrationRunner } =
    await import("./personal-migration-ledger.mjs");
  const runner = createReviewedPersonalMigrationRunner(ports);
  await runner.inspect();
  return Object.freeze({ inspect: runner.inspect, apply: runner.apply });
}
