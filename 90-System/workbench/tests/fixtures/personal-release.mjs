// Disposable local migration provenance; no credential/remote defaults.
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteDriver } from "./stage2-runtime-fixture.mjs";
import {
  createReviewedMigrationRunner,
  migrationCatalog,
  migrationSchemaHash,
  migrationDigest,
  migrationDataSnapshot,
  reviewedMigrationSteps,
} from "../../scripts/production-migration-ledger.mjs";
import { createReviewedPersonalMigrationRunner } from "../../scripts/personal-migration-ledger.mjs";
import {
  personalSchemaProfiles,
  reviewedPersonalTransform,
} from "../../scripts/personal-materials-transform.mjs";
export async function personalReleaseFixture(
  t,
  {
    runtime = "SQLite",
    database,
    resourceId = "synthetic:personal-release",
    databaseWrapper,
  } = {},
) {
  const stamp = Date.now(),
    sourceRevision = "b".repeat(40),
    assemblyApprovalId = "synthetic:assembly";
  let sql, base, mf;
  if (database) {
    base = database.db ? sqliteDriver(database.db) : database;
  } else if (runtime === "SQLite") {
    sql = new DatabaseSync(":memory:");
    sql.exec("PRAGMA foreign_keys=ON");
    t.after(() => sql.close());
    base = sqliteDriver(sql);
  } else {
    mf = new Miniflare({
      modules: true,
      script: 'export default{fetch(){return new Response("local only")}}',
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      d1Databases: { DB: crypto.randomUUID() },
      d1Persist: false,
      outboundService() {
        throw Error("External IO forbidden");
      },
    });
    t.after(() => mf.dispose());
    base = await mf.getD1Database("DB");
  }
  const hooks = { batch: null };
  const wrap = (native, query, params = []) => ({
    query,
    params,
    _native: native,
    bind(...values) {
      return wrap(native.bind(...values), query, values);
    },
    all: () => native.all(),
    first: (...args) => native.first(...args),
    run: () => native.run(),
    raw: (...args) => native.raw(...args),
  });
  const original = base;
  base = {
    prepare: (query) => wrap(original.prepare(query), query),
    batch: (stmts) => original.batch(stmts.map((s) => s._native ?? s)),
  };
  const localDb = {
    prepare: base.prepare,
    async batch(stmts) {
      return hooks.batch ? hooks.batch(stmts, base) : base.batch(stmts);
    },
  };
  const db = databaseWrapper ? await databaseWrapper(localDb) : localDb;
  if (!database)
    for (const name of [
      "schema.sql",
      ...[
        "0001-task-sync-and-practice-archives",
        "0002-isolated-account-preview",
        "0003-owner-task-content",
        "0004-student-email",
        "0005-password-reset",
      ].map((n) => "migrations/" + n + ".sql"),
    ]) {
      const content = fs.readFileSync(
        new URL("../../cloud/" + name, import.meta.url),
        "utf8",
      );
      for (const statement of content
        .replace(/--[^\n]*/g, "")
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean))
        await db.prepare(statement).run();
    }
  let oldEpoch = {
    state: "closed",
    revision: crypto.randomUUID(),
    manifestHash: "a".repeat(64),
    deploymentRevision: "synthetic_old",
    resourceId,
  };
  const checkFor = (e) => ({
    sql: "SELECT EXISTS(SELECT 1 FROM release_maintenance WHERE singleton=1 AND state='closed' AND revision=? AND manifest_hash=? AND deployment_revision=? AND receipt_state='confirmed')",
    bindings: [e.revision, e.manifestHash, e.deploymentRevision],
  });
  const readEpoch = async () => {
    const r = await db
      .prepare("SELECT * FROM release_maintenance WHERE singleton=1")
      .first();
    return r
      ? {
          state: r.state,
          revision: r.revision,
          manifestHash: r.manifest_hash,
          deploymentRevision: r.deployment_revision,
          resourceId,
        }
      : null;
  };
  const installed = (await migrationCatalog(db)).some(
    (r) => r.name === "release_maintenance",
  );
  if (installed) {
    const current = await readEpoch();
    if (!current || current.state !== "closed")
      throw Error("Restored fixture must be closed");
    oldEpoch = current;
  }
  const oldRoot = {
    schemaVersion: "unnc-reviewed-migrations-v1",
    approvalId: "synthetic:old",
    resourceId,
    sourceRevision: "a".repeat(40),
    baselineMigration: "0005",
    initialCatalog: await migrationCatalog(db),
    initialSchemaHash: migrationSchemaHash(await migrationCatalog(db)),
    expiresAt: stamp - 1,
    migrations: reviewedMigrationSteps().map(({ id, sha256 }) => ({
      id,
      sha256,
    })),
    closedEpoch: oldEpoch,
    firstInstall: {
      approvalId: "synthetic:init",
      deploymentRevision: oldEpoch.deploymentRevision,
      input: {
        state: "closed",
        revision: oldEpoch.revision,
        manifestHash: oldEpoch.manifestHash,
      },
    },
  };
  if (installed) delete oldRoot.firstInstall;
  const roots = new Map([[oldRoot.approvalId, oldRoot]]);
  const approvalRoot = {
    read: async (id) => structuredClone(roots.get(id) ?? null),
  };
  const closedFence = { database: db, read: readEpoch, check: checkFor };
  const snapshot = { ...oldEpoch };
  delete snapshot.resourceId;
  const firstInstall = {
    database: db,
    prepare: async (init) => ({
      database: db,
      input: init.input,
      snapshot,
      statements: [
        db
          .prepare(
            "INSERT INTO release_maintenance VALUES(1,'closed',?,?,?,'confirmed',?,?,?)",
          )
          .bind(
            oldEpoch.revision,
            oldEpoch.manifestHash,
            oldEpoch.deploymentRevision,
            crypto.randomUUID(),
            "e".repeat(64),
            "{}",
          ),
      ],
      check: checkFor(oldEpoch),
      read: async () => {
        const e = await readEpoch();
        if (!e) return null;
        const s = { ...e };
        delete s.resourceId;
        return s;
      },
      revalidate: async () => {},
    }),
  };
  const old = createReviewedMigrationRunner({
    db,
    resourceId,
    sourceRevision: oldRoot.sourceRevision,
    approvalId: oldRoot.approvalId,
    approvalRoot,
    closedFence,
    firstInstall,
    now: () => stamp - 10000,
  });
  for (const step of reviewedMigrationSteps()) await old.applyNext(step.id);
  const oldJournal = (
    await db
      .prepare(
        "SELECT * FROM workbench_migration_journal ORDER BY migration_id",
      )
      .all()
  ).results;
  const lease = {
    owner: "publish-123456-1",
    runId: "123456-1",
    expiresAt: stamp + 44 * 60 * 1000,
  };
  await db
    .prepare(
      "INSERT INTO study_writer_lease(id,owner,expires_at) VALUES('study',?,?)",
    )
    .bind(lease.owner, lease.expiresAt)
    .run();
  const epoch = {
    ...oldEpoch,
    revision: crypto.randomUUID(),
    deploymentRevision: "synthetic_new",
  };
  await db
    .prepare(
      "UPDATE release_maintenance SET revision=?,deployment_revision=? WHERE singleton=1",
    )
    .bind(epoch.revision, epoch.deploymentRevision)
    .run();
  async function approve() {
    const profiles = personalSchemaProfiles(),
      step = reviewedPersonalTransform();
    const anchor = {
      schemaVersion: "unnc-reviewed-personal-migration-v1",
      approvalId: "synthetic:personal",
      resourceId,
      sourceRevision,
      assemblyApprovalId,
      approvedAt: stamp,
      expiresAt: Date.now() + 600000,
      closeOperationId: (
        await db
          .prepare(
            "SELECT operation_id FROM release_maintenance WHERE singleton=1",
          )
          .first()
      ).operation_id,
      protection: {
        artifactRef: "synthetic/protected",
        artifactSha256: "d".repeat(64),
        restoreEvidenceSha256: "e".repeat(64),
        sourceResourceId: resourceId,
        targetResourceId: "synthetic:restore-independent",
        sourceSnapshotSha256: "f".repeat(64),
      },
      migration: {
        id: step.id,
        sha256: step.sha256,
        statementHashes: step.statementHashes,
      },
      beforeCatalogHash: profiles.beforeCatalogHash,
      afterCatalogHash: profiles.afterCatalogHash,
      beforeDataHash: migrationDigest(await migrationDataSnapshot(db)),
      predecessor: {
        approvalId: oldRoot.approvalId,
        approvalHash: migrationDigest(oldRoot),
        terminalDigest: migrationDigest(oldJournal),
      },
      closedEpoch: epoch,
      lease,
    };
    roots.set(anchor.approvalId, anchor);
    return anchor;
  }
  await approve();
  const options = {
    db,
    resourceId,
    sourceRevision,
    assemblyApprovalId,
    approvalId: "synthetic:personal",
    approvalRoot,
    closedFence,
    lease,
    verification: {
      database: db,
      assembly: async () => true,
      protection: async () => true,
    },
  };
  return {
    db,
    base,
    sql,
    roots,
    oldRoot,
    oldJournal,
    epoch,
    lease,
    hooks,
    approve,
    options,
    runner: () => createReviewedPersonalMigrationRunner(options),
  };
}
