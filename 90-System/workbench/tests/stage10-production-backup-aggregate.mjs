// Frozen legacy SQL, local SQLite/R2 and an ephemeral key only. This test native
// fence is a controlled fixture, not an installed distributed production lock.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";
import { personalReleaseFixture } from "./fixtures/personal-release.mjs";
import { reviewedMigrationSteps } from "../scripts/production-migration-ledger.mjs";
import { sqliteD1 } from "./stage2-intake-storage-helper.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage10-aggregate-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: [
      'export * from "./cloud/production-backup-aggregate.ts";',
      'export * from "./cloud/production-backup.ts";',
      'export * from "./cloud/production-backup-adapters.ts";',
      'export * from "./cloud/production-authority.ts";',
      'export * from "./cloud/production-admission.ts";',
      'export * from "./cloud/access/release-maintenance.ts";',
      'export * from "./cloud/release/personal-release-verification.ts";',
    ].join("\n"),
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "aggregate.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "aggregate.mjs"))),
  canonical = api.productionBackupCanonicalJson,
  bytes = (v) => new TextEncoder().encode(canonical(v)),
  hash = (v) => createHash("sha256").update(v).digest("hex"),
  clone = (v) => structuredClone(v),
  sourceRevision = "c".repeat(40);
const reject = (p, code) => assert.rejects(p, (e) => e.code === code);
const dbLimits = {
  maxTables: 32,
  maxRows: 1000,
  maxSchemaEntries: 64,
  maxDatabaseBytes: 1024 * 1024,
  pageRows: 10,
};
const jobsLimits = {
  maxRows: 1000,
  maxJobs: 100,
  maxBytes: 1024 * 1024,
  pageRows: 10,
};
const r2Limits = {
  maxObjects: 100,
  maxObjectBytes: 4096,
  maxTotalBytes: 16384,
  maxPages: 100,
  pageSize: 10,
};
const privateMetadata = {
  httpMetadata: {
    cacheControl: "private, no-store",
    contentType: "application/octet-stream",
  },
  customMetadata: { fixture: "synthetic-only" },
};
function d1(sql) {
  const base = sqliteD1(sql),
    wrap = (s) => ({
      ...s,
      bind: (...v) => wrap(s.bind(...v)),
      async first(column) {
        const row = await s.first();
        return row && column ? row[column] : row;
      },
    });
  return { ...base, prepare: (query) => wrap(base.prepare(query)) };
}
async function fixture(t, { profile = "legacy-0005-6264621" } = {}) {
  const sourceSql = new DatabaseSync(":memory:"),
    targetSql = new DatabaseSync(":memory:"),
    control = new DatabaseSync(":memory:");
  for (const sql of [sourceSql, targetSql, control]) t.after(() => sql.close());
  sourceSql.exec("PRAGMA foreign_keys=ON");
  targetSql.exec("PRAGMA foreign_keys=ON");
  for (const file of [
    "schema.sql",
    ...[
      "0001-task-sync-and-practice-archives",
      "0002-isolated-account-preview",
      "0003-owner-task-content",
      "0004-student-email",
      "0005-password-reset",
    ].map((v) => `migrations/${v}.sql`),
  ])
    sourceSql.exec(fs.readFileSync(path.join(app, "cloud", file), "utf8"));
  if (profile === "daily-0012-v1")
    for (const step of reviewedMigrationSteps())
      for (const d of step.definitions) sourceSql.exec(d.sql);
  const id = crypto.randomUUID(),
    content = new TextEncoder().encode("SYNTHETIC_PRIVATE_ASSET_净副本"),
    assetKey = `__private/files/${hash(content)}.pdf`;
  sourceSql
    .prepare("INSERT INTO workbench_snapshot VALUES('personal',?)")
    .run(canonical({ fileAssets: { synthetic: { url: `/${assetKey}` } } }));
  const sourceDb = d1(sourceSql),
    targetDb = d1(targetSql);
  let outbound = 0;
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: {
      SOURCE: `stage10-source-${id}`,
      TARGET: `stage10-target-${id}`,
    },
    r2Persist: false,
    outboundService() {
      outbound++;
      throw Error("External calls forbidden");
    },
  });
  t.after(() => mf.dispose());
  t.after(() => assert.equal(outbound, 0));
  const sourceBucket = await mf.getR2Bucket("SOURCE"),
    targetBucket = await mf.getR2Bucket("TARGET");
  await sourceBucket.put(
    "original/synthetic-unreferenced",
    new Uint8Array([0, 255, 3]),
    privateMetadata,
  );
  await sourceBucket.put(
    "clean/synthetic-unreferenced",
    new Uint8Array([8, 9]),
    privateMetadata,
  );
  const epoch = {
    state: "closed",
    revision: crypto.randomUUID(),
    manifestHash: hash(bytes("synthetic manifest")),
    deploymentRevision: "synthetic-production-v1",
  };
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const cryptoPort = api.createWebCryptoBackupSealer({
    key,
    limits: {
      maxPlaintextBytes: 1024 * 1024,
      maxCiphertextBytes: 2 * 1024 * 1024,
      maxAadBytes: 65536,
    },
  });
  const storage = (bucket, side, prefix) =>
    api.createR2BackupStoragePort({
      bucket,
      resourceId: `r2:${side}:${id}`,
      prefix,
      scope: "prefix",
      evidenceRef: `synthetic:${side}:${prefix}`,
      limits: r2Limits,
    });
  const repository = (prefix) =>
    api.createR2ProtectedArtifactRepository({
      bucket: sourceBucket,
      resourceId: `r2:source:${id}`,
      prefix,
      evidenceRef: `synthetic:${prefix}`,
      limits: {
        maxArtifactBytes: 2 * 1024 * 1024,
        maxPlaintextBytes: 1024 * 1024,
      },
    });
  control.exec(
    "CREATE TABLE records(tenant TEXT NOT NULL,key TEXT NOT NULL,value BLOB NOT NULL,PRIMARY KEY(tenant,key))",
  );
  const identity = (prefix) => ({
    resourceId: `control:${id}`,
    handle: control,
    namespace: { prefix, evidenceRef: `synthetic:${prefix}` },
  });
  const counts = {
    writes: 0,
    seals: 0,
    scopes: [],
    afterAggregateCas: null,
    loseAggregateAck: false,
    failCompleteBeforeCommit: false,
  };
  const read = (tenant, k) => {
    const row = control
      .prepare("SELECT value FROM records WHERE tenant=? AND key=?")
      .get(tenant, k);
    return row ? Uint8Array.from(row.value) : null;
  };
  const put = (tenant, k, value) =>
    control
      .prepare("INSERT OR REPLACE INTO records VALUES(?,?,?)")
      .run(tenant, k, value);
  const store = (prefix) => ({
    identity: identity(prefix),
    async read(k) {
      return read(prefix, k);
    },
    async compareAndSwap(k, previous, next) {
      const current = read(prefix, k);
      if ((current ? hash(current) : null) !== previous) return "conflict";
      const complete =
        JSON.parse(new TextDecoder().decode(next)).format ===
        "unnc-production-backup-aggregate-v1";
      if (
        prefix === "aggregate/" &&
        complete &&
        counts.failCompleteBeforeCommit
      )
        throw Error("Synthetic interruption before complete CAS");
      put(prefix, k, next);
      counts.writes++;
      if (prefix === "aggregate/" && complete) {
        counts.afterAggregateCas?.();
        if (counts.loseAggregateAck)
          throw Error("Synthetic lost CAS acknowledgment");
      }
      return "applied";
    },
  });
  const journal = store("journal/");
  journal.readArtifactOwner = (ref) =>
    Promise.resolve(read("journal/owner/", ref));
  journal.compareAndSwapArtifactOwner = async (ref, previous, next) => {
    const current = read("journal/owner/", ref);
    if ((current ? hash(current) : null) !== previous) return "conflict";
    put("journal/owner/", ref, next);
    counts.writes++;
    return "applied";
  };
  const consistency = {
    identity: identity("fence/"),
    async withExclusiveScope(scope, scopeHash, callback) {
      counts.scopes.push(clone(scope));
      const state = {
        format: "unnc-native-assets-write-fence-v1",
        scopeHash,
        operationId: scope.operationId,
        leaseId: crypto.randomUUID(),
        state: "held",
        sequence: 0,
        storeResourceId: consistency.identity.resourceId,
        sourceAnchor: {
          kind: "immutable-deployment",
          revision: "synthetic-assets-v1",
          evidenceRef: "synthetic:immutable-assets",
        },
      };
      put("fence/", "held", bytes(state));
      const evidence = () => {
        const raw = read("fence/", "held");
        return { recordBytes: raw, sha256: hash(raw) };
      };
      return callback({
        readEvidence: async () => evidence(),
        async mutate(input, mutation) {
          const beforeSequence = state.sequence;
          let value,
            lost = false;
          try {
            value = await mutation();
          } catch (e) {
            if (e.message !== "Synthetic lost CAS acknowledgment") throw e;
            lost = true;
          }
          state.sequence++;
          put("fence/", "held", bytes(state));
          const receipt = {
            scopeHash,
            operationId: scope.operationId,
            leaseId: state.leaseId,
            ...clone(input),
            outcome: value === "conflict" ? "conflict" : "applied",
            beforeSequence,
            afterSequence: state.sequence,
            recordSha256: evidence().sha256,
          };
          put("fence/receipts/", input.writeId, bytes(receipt));
          if (lost) throw Error("Synthetic transport lost after native commit");
          return { value, receipt };
        },
        async readMutation(input) {
          const raw = read("fence/receipts/", input.writeId);
          return raw ? JSON.parse(new TextDecoder().decode(raw)) : null;
        },
      });
    },
  };
  const sourceAssets = new Map([[assetKey, content]]),
    sourceIdentity = {
      resourceId: `assets:source:${id}`,
      handle: sourceAssets,
      namespace: {
        prefix: "__private/",
        evidenceRef: "synthetic:asset-source",
      },
    };
  const assetSource = {
    identity: sourceIdentity,
    version: async () => "synthetic-assets-v1",
    list: async () =>
      [...sourceAssets].map(([key, v]) => ({
        key,
        bytes: v.byteLength,
        sha256: hash(v),
      })),
    read: async (k) =>
      sourceAssets.has(k) ? Uint8Array.from(sourceAssets.get(k)) : null,
  };
  const targetAssetsStorage = storage(targetBucket, "target", "assets/");
  const targetAssets = {
    reader: {
      identity: targetAssetsStorage.identity,
      version: async () => "synthetic-restore-v1",
      list: async () =>
        (await targetAssetsStorage.list()).map(({ key, bytes, sha256 }) => ({
          key,
          bytes,
          sha256,
        })),
      read: targetAssetsStorage.read,
    },
    async putIfAbsent(k, v, gate) {
      await gate.run(async () => {
        if (await targetBucket.get(k))
          throw Error("Synthetic conditional conflict");
        await targetBucket.put(k, v, privateMetadata);
        counts.writes++;
      });
    },
  };
  const trackedCrypto = {
    ...cryptoPort,
    async seal(...args) {
      counts.seals++;
      return cryptoPort.seal(...args);
    },
  };
  const options = {
    source: {
      database: {
        db: sourceDb,
        resourceId: `d1:source:${id}`,
        limits:
          profile === "daily-0012-v1"
            ? { ...dbLimits, maxTables: 128, maxSchemaEntries: 256 }
            : dbLimits,
      },
      originals: storage(sourceBucket, "source", "original/"),
      clean: storage(sourceBucket, "source", "clean/"),
      jobsLimits,
    },
    target: {
      database: {
        db: targetDb,
        resourceId: `d1:target:${id}`,
        limits:
          profile === "daily-0012-v1"
            ? { ...dbLimits, maxTables: 128, maxSchemaEntries: 256 }
            : dbLimits,
      },
      originals: storage(targetBucket, "target", "original/"),
      clean: storage(targetBucket, "target", "clean/"),
      jobsLimits,
    },
    artifact: {
      ref: "main-backups/fixed.backup",
      repository: repository("main-backups/"),
      crypto: trackedCrypto,
    },
    projection: {
      schemaProfile: profile,
      limits: {
        maxRows: 1000,
        maxBytes: 1024 * 1024,
        maxJobs: 100,
        maxNodes: 10000,
        maxAssetEntries: 100,
      },
    },
    assets: {
      source: assetSource,
      sourceVersion: "synthetic-assets-v1",
      target: targetAssets,
      targetVersion: "synthetic-restore-v1",
      repository: repository("asset-backups/"),
      crypto: trackedCrypto,
      epoch: async () => clone(epoch),
      artifactRef: "asset-backups/fixed.backup",
      persistence: journal,
      consistency,
      limits: {
        maxObjects: 100,
        maxObjectBytes: 4096,
        maxTotalBytes: 16384,
        maxPlaintextBytes: 1024 * 1024,
        maxArtifactBytes: 2 * 1024 * 1024,
        maxJournalBytes: 65536,
      },
    },
    persistence: store("aggregate/"),
    maxRecordBytes: 65536,
  };
  return {
    options,
    sourceSql,
    targetSql,
    sourceBucket,
    targetBucket,
    sourceAssets,
    epoch,
    counts,
    control,
    content,
    assetKey,
    read,
    put,
    input: { sourceRevision, operationId: crypto.randomUUID() },
  };
}

test("actual D1/R2/ASSETS aggregate persists one record and cold-start recovers without resealing or target writes", async (t) => {
  const f = await fixture(t),
    aggregate = api.createProductionBackupAggregate(f.options);
  const proof = await aggregate.captureAndRestore(f.input),
    summary = api.productionBackupAggregateProofSummary(proof);
  assert.equal(summary.core.tableCount, 22);
  assert.equal(summary.core.rowCount, 1);
  assert.equal(summary.core.objectCount, 2);
  assert.equal(summary.application.legacyAssets.entries, 1);
  assert.equal(summary.grantsProductionAdmission, false);
  assert.equal(f.counts.seals, 2);
  assert.deepEqual(
    new Uint8Array(
      await (await f.targetBucket.get(`assets/${f.assetKey}`)).arrayBuffer(),
    ),
    f.content,
  );
  assert.deepEqual(
    JSON.parse(
      new TextDecoder().decode(f.read("aggregate/", f.input.operationId)),
    ),
    summary,
  );
  const roles = f.counts.scopes[0].resources.map((r) => r.role);
  for (const role of [
    "source-database",
    "target-database",
    "source-originals",
    "source-clean",
    "target-originals",
    "target-clean",
    "target-assets",
    "main-protected-repository",
    "aggregate-store",
    "operation-store",
    "native-fence",
  ])
    assert.ok(roles.includes(role));
  const writes = f.counts.writes,
    cold = api.createProductionBackupAggregate(f.options);
  await reject(cold.verify(proof), "INVALID_PROOF");
  const recovered = await cold.recover(f.input);
  assert.deepEqual(await cold.verify(recovered), summary);
  assert.equal(f.counts.writes, writes);
  assert.equal(f.counts.seals, 2);
  // The original 0005 artifact remains immutable. Only its independent restored
  // target advances through 0006–0012 and then the successor transform.
  const restored = await personalReleaseFixture(t, {
    database: f.options.target.database.db,
  });
  await restored.runner().apply();
  assert.equal((await restored.runner().inspect()).complete, true);
  assert.equal(
    (
      await restored.db
        .prepare(
          "SELECT count(*) n FROM material_personal_schema WHERE version=1",
        )
        .first()
    ).n,
    1,
  );
  for (const name of [
    "workbench_snapshot",
    "cloud_sessions",
    "task_cache",
    "task_operations",
    "private_learning_sessions",
  ]) {
    if (name === "private_learning_sessions") continue; // New empty native table.
    assert.deepEqual(
      f.targetSql.prepare('SELECT * FROM "' + name + '"').all(),
      f.sourceSql.prepare('SELECT * FROM "' + name + '"').all(),
    );
  }
});

test("daily protected opaque proof binds the successor verifier; JSON and wrong scopes cannot substitute", async (t) => {
  const f = await fixture(t, { profile: "daily-0012-v1" }),
    aggregate = api.createProductionBackupAggregate(f.options);

  // Bind the real opaque aggregate proof and real assembly brand. Summaries
  // alone or a cloned proof cannot authorize a personal-schema transform.
  const names = [
    "schema",
    "nativeIdentity",
    "privateResources",
    "backgroundRecovery",
    "completeBackupRestore",
    "permissionAudit",
    "sourceValidation",
  ];
  const review = {
    schemaVersion: "unnc-production-assembly-approval-v1",
    approvalId: "synthetic:personal-assembly",
    sourceRevision,
    deploymentRevision: f.epoch.deploymentRevision,
    resourceIds: {
      database: f.options.source.database.resourceId,
      originals: f.options.source.originals.identity.resourceId,
      clean: f.options.source.clean.identity.resourceId,
      background: f.options.source.database.resourceId,
    },
    backgroundKind: "durable_outbox",
    initialClosedRevision: f.epoch.revision,
    manifestHash: f.epoch.manifestHash,
    schemaHash: "9".repeat(64),
    modelDispatch: "disabled",
    evidence: Object.fromEntries(names.map((n) => [n, "8".repeat(64)])),
    expiresAt: Date.now() + 600000,
  };
  const authority = await api.loadProductionAssemblyAuthority({
    database: f.options.source.database.db,
    approvalId: review.approvalId,
    sourceRevision,
    resourceIds: review.resourceIds,
    root: {
      read: async () => review,
      readEvidence: async (kind, digest) => ({
        kind,
        digest,
        approvalId: review.approvalId,
        sourceRevision,
        manifestHash: review.manifestHash,
        method:
          kind === "permissionAudit"
            ? "review"
            : kind === "completeBackupRestore"
              ? "d1-export-restore"
              : "verified",
        summary: "local synthetic evidence only",
      }),
    },
  });
  const operationId = crypto.randomUUID(),
    expectedRevision = crypto.randomUUID();
  const input = {
    operationId,
    expectedRevision,
    revision: f.epoch.revision,
    manifestHash: f.epoch.manifestHash,
  };
  const action = {
    schemaVersion: "unnc-production-admission-action-v1",
    approvalId: "synthetic:close",
    resourceId: review.resourceIds.database,
    sourceRevision,
    assemblyDigest: api.productionAssemblyDigest(
      authority,
      f.options.source.database.db,
    ),
    action: "close",
    inputDigest: await api.releaseDigest(canonical({ action: "close", input })),
    expiresAt: Date.now() + 600000,
    checks: [{ sql: "SELECT 1", bindings: [] }],
  };
  const requestHash = await api.releaseDigest(
    canonical({
      action: "close",
      input,
      deploymentRevision: review.deploymentRevision,
      accountIds: [],
      productionApproval: await api.releaseDigest(canonical(action)),
    }),
  );
  const receipt = {
    version: 1,
    operationId,
    action: "close",
    expectedRevision,
    newRevision: f.epoch.revision,
    state: "closed",
    manifestHash: f.epoch.manifestHash,
    deploymentRevision: review.deploymentRevision,
    requestHash,
  };
  f.sourceSql
    .prepare(
      "INSERT INTO release_maintenance VALUES(1,'closed',?,?,?,'confirmed',?,?,?)",
    )
    .run(
      f.epoch.revision,
      f.epoch.manifestHash,
      review.deploymentRevision,
      operationId,
      requestHash,
      JSON.stringify(receipt),
    );
  f.sourceSql
    .prepare(
      "INSERT INTO release_maintenance_operations VALUES(?,'close',?,?,?,?,?,?,?)",
    )
    .run(
      operationId,
      requestHash,
      expectedRevision,
      f.epoch.revision,
      f.epoch.manifestHash,
      review.deploymentRevision,
      JSON.stringify(receipt),
      new Date().toISOString(),
    );
  const admissionRoot = {
    read: async () => action,
    readOperation: async () => action,
  };
  api.bindProductionReleaseMaintenance(f.options.source.database.db, authority);
  const admissionState = await api.verifyReviewedProductionAdmissionState(
    f.options.source.database.db,
    authority,
    admissionRoot,
  );
  const proof = await aggregate.captureAndRestore(f.input),
    summary = api.productionBackupAggregateProofSummary(proof);
  const scope = {
    sourceRevision,
    resourceId: review.resourceIds.database,
    assemblyApprovalId: review.approvalId,
    closeOperationId: operationId,
    closedEpoch: {
      resourceId: review.resourceIds.database,
      revision: summary.core.closedRevision,
      manifestHash: summary.core.manifestHash,
      deploymentRevision: summary.core.deploymentRevision,
    },
    protection: {
      artifactRef: summary.core.protectedArtifact.ref,
      artifactSha256: summary.core.protectedArtifact.ciphertextSha256,
      restoreEvidenceSha256: summary.aggregateSha256,
      sourceResourceId: review.resourceIds.database,
      targetResourceId: f.options.target.database.resourceId,
      sourceSnapshotSha256: summary.snapshotSha256,
    },
  };
  const verification = api.createPersonalReleaseVerification({
    database: f.options.source.database.db,
    authority,
    admissionState,
    aggregate,
    proof,
  });
  assert.equal(await verification.assembly(scope), true);
  assert.equal(await verification.protection(scope), true);
  assert.equal(
    await verification.protection({
      ...scope,
      protection: { ...scope.protection, artifactSha256: "0".repeat(64) },
    }),
    false,
  );
  assert.equal(
    await verification.assembly({ ...scope, sourceRevision: "d".repeat(40) }),
    false,
  );
  assert.throws(() =>
    api.createPersonalReleaseVerification({
      database: f.options.source.database.db,
      authority: {},
      admissionState,
      aggregate,
      proof,
    }),
  );
  assert.throws(() =>
    api.createPersonalReleaseVerification({
      database: f.options.source.database.db,
      authority,
      admissionState,
      aggregate,
      proof: clone(proof),
    }),
  );
  const unbound = api.createPersonalReleaseVerification({
    database: f.options.source.database.db,
    authority,
    admissionState: {},
    aggregate,
    proof,
  });
  await assert.rejects(unbound.assembly(scope));
  assert.equal(summary.core.tableCount, 58);
});

test("CAS lost acknowledgment uses durable native receipt and exact readback without a second CAS", async (t) => {
  const f = await fixture(t);
  f.counts.loseAggregateAck = true;
  const a = api.createProductionBackupAggregate(f.options),
    proof = await a.captureAndRestore(f.input);
  assert.equal(
    api.productionBackupAggregateProofSummary(proof).operationId,
    f.input.operationId,
  );
  const before = f.counts.writes;
  assert.deepEqual(
    await a.verify(proof),
    api.productionBackupAggregateProofSummary(proof),
  );
  assert.equal(f.counts.writes, before);
});

test("prepared journal resumes a fully restored target after interruption before final aggregate CAS", async (t) => {
  const f = await fixture(t);
  f.counts.failCompleteBeforeCommit = true;
  await reject(
    api.createProductionBackupAggregate(f.options).captureAndRestore(f.input),
    "PORT_FAILURE",
  );
  const record = JSON.parse(
    new TextDecoder().decode(f.read("aggregate/", f.input.operationId)),
  );
  assert.equal(record.phase, "core-prepared");
  assert.equal(record.grantsProductionAdmission, false);
  assert.equal(
    f.targetSql.prepare("SELECT COUNT(*) AS n FROM workbench_snapshot").get().n,
    1,
  );
  const seals = f.counts.seals;
  f.counts.failCompleteBeforeCommit = false;
  const cold = api.createProductionBackupAggregate(f.options),
    proof = await cold.recover(f.input);
  assert.equal(
    api.productionBackupAggregateProofSummary(proof).core.rowCount,
    1,
  );
  assert.equal(f.counts.seals, seals);
  assert.equal(
    JSON.parse(
      new TextDecoder().decode(f.read("aggregate/", f.input.operationId)),
    ).format,
    "unnc-production-backup-aggregate-v1",
  );
});

test("constructor binds physical resources and IO functions before mutable caller options are replaced", async (t) => {
  const f = await fixture(t),
    a = api.createProductionBackupAggregate(f.options);
  f.options.source.database.db.prepare = () => {
    throw Error("Replaced method must not be called");
  };
  f.options.source.database.db = f.options.target.database.db;
  f.options.source.database.resourceId = "d1:caller-replaced";
  f.options.source.originals = {
    ...f.options.source.originals,
    read: async () => {
      throw Error("Replaced storage function");
    },
  };
  f.options.assets.epoch = async () => {
    throw Error("Replaced epoch function");
  };
  f.options.persistence.read = async () => {
    throw Error("Replaced record reader");
  };
  const proof = await a.captureAndRestore(f.input),
    summary = api.productionBackupAggregateProofSummary(proof);
  assert.equal(summary.core.rowCount, 1);
  assert.equal(
    summary.core.sourceResourceIds.includes("d1:caller-replaced"),
    false,
  );
});

test("partial target restore retains preparation claim and recovery refuses destructive replay", async (t) => {
  const f = await fixture(t),
    prepare = f.options.target.database.db.prepare;
  let creates = 0;
  f.options.target.database.db.prepare = (query) => {
    if (/^CREATE TABLE/i.test(query.trim()) && ++creates === 3)
      throw Error("Synthetic target interruption");
    return prepare(query);
  };
  await reject(
    api.createProductionBackupAggregate(f.options).captureAndRestore(f.input),
    "PORT_FAILURE",
  );
  assert.equal(
    JSON.parse(
      new TextDecoder().decode(f.read("aggregate/", f.input.operationId)),
    ).phase,
    "core-prepared",
  );
  const schema = f.targetSql
    .prepare("SELECT name,sql FROM sqlite_schema ORDER BY name")
    .all();
  await reject(
    api.createProductionBackupAggregate(f.options).recover(f.input),
    "RESTORE_MISMATCH",
  );
  assert.deepEqual(
    f.targetSql
      .prepare("SELECT name,sql FROM sqlite_schema ORDER BY name")
      .all(),
    schema,
  );
});

test("late source changes during aggregate CAS leave only an invalid claim and produce no proof", async (t) => {
  const f = await fixture(t);
  f.counts.afterAggregateCas = () =>
    f.sourceSql.prepare("UPDATE workbench_snapshot SET payload='{}'").run();
  await reject(
    api.createProductionBackupAggregate(f.options).captureAndRestore(f.input),
    "RESTORE_MISMATCH",
  );
  assert.ok(f.read("aggregate/", f.input.operationId));
  await assert.rejects(
    api.createProductionBackupAggregate(f.options).recover(f.input),
  );
});

test("cold recovery rejects edited persistent summaries and current target corruption", async (t) => {
  const f = await fixture(t),
    a = api.createProductionBackupAggregate(f.options);
  await a.captureAndRestore(f.input);
  const saved = f.read("aggregate/", f.input.operationId),
    record = JSON.parse(new TextDecoder().decode(saved));
  record.core.rowCount++;
  const body = { ...record };
  delete body.aggregateSha256;
  record.aggregateSha256 = hash(bytes(body));
  f.put("aggregate/", f.input.operationId, bytes(record));
  await reject(
    api.createProductionBackupAggregate(f.options).recover(f.input),
    "INVALID_PROOF",
  );
  f.put("aggregate/", f.input.operationId, saved);
  await f.targetBucket.put(
    `assets/${f.assetKey}`,
    new Uint8Array([9]),
    privateMetadata,
  );
  await reject(
    api.createProductionBackupAggregate(f.options).recover(f.input),
    "TARGET_NOT_EMPTY",
  );
  assert.deepEqual(
    new Uint8Array(
      await (await f.targetBucket.get(`assets/${f.assetKey}`)).arrayBuffer(),
    ),
    new Uint8Array([9]),
  );
  assert.deepEqual(f.read("aggregate/", f.input.operationId), saved);
});

test("aliased aggregate control or overlapping target namespaces and missing native provider fail closed", async (t) => {
  const f = await fixture(t);
  assert.throws(
    () =>
      api.createProductionBackupAggregate({
        ...f.options,
        persistence: {
          ...f.options.persistence,
          identity: {
            resourceId: f.options.source.database.resourceId,
            handle: f.options.source.database.db,
          },
        },
      }),
    (e) => e.code === "RESOURCE_ALIAS",
  );
  assert.throws(
    () =>
      api.createProductionBackupAggregate({
        ...f.options,
        target: {
          ...f.options.target,
          clean: {
            ...f.options.target.clean,
            identity: f.options.assets.target.reader.identity,
          },
        },
      }),
    (e) => e.code === "RESOURCE_ALIAS",
  );
  assert.throws(
    () =>
      api.createProductionBackupAggregate({
        ...f.options,
        assets: {
          ...f.options.assets,
          consistency: { identity: f.options.assets.consistency.identity },
        },
      }),
    (e) => e.code === "INVALID_PORT",
  );
  assert.equal(
    f.targetSql
      .prepare(
        "SELECT COUNT(*) AS n FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'",
      )
      .get().n,
    0,
  );
});
