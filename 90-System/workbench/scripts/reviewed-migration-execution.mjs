// Shared operator composition; importing installs no executor or approval.
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lease } from "../../cloud-backup/lease.mjs";
import { reviewedGitBlob } from "./reviewed-release-file-ports.mjs";
import {
  createWranglerMigrationRequest,
  createReviewedMigrationDatabase,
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
} = {}) {
  if (
    !/^[a-f0-9]{40}$/.test(review?.sourceRevision ?? "") ||
    !/^[A-Za-z0-9:._-]{1,200}$/.test(review?.approvalId ?? "") ||
    (!production && !review.gitReview)
  )
    closed();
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
  const approvalRoot = production
    ? readers.migration
    : {
        read: async (id) => {
          if (id !== review.approvalId) closed();
          const { root, revision, path, sha256 } = review.gitReview;
          return JSON.parse(
            (await reviewedGitBlob(root, revision, path, sha256)).toString(
              "utf8",
            ),
          );
        },
      };
  const anchor = await approvalRoot.read(review.approvalId);
  if (
    anchor?.sourceRevision !== review.sourceRevision ||
    anchor.resourceId !== selected.resourceId ||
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
  });
  const admission = api.createReviewedProductionAdmissionController({
    database: db,
    authority,
    root: readers.admission,
  });
  const prepare = (init) =>
    admission.prepareInitialize(init.approvalId, init.input);
  const plan = await prepare(anchor.firstInstall);
  const query = (sql, params = []) =>
    db
      .prepare(sql)
      .bind(...params)
      .all();
  return {
    target,
    db,
    ...review,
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
    assertLease: () => lease("assert", process.env.UNNC_LEASE_OWNER, { query }),
    lease: (action, owner) => lease(action, owner, { query }),
  };
}
