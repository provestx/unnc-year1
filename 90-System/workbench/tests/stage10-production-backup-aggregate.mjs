import { createTestSchema } from "./fixtures/test-schema.mjs";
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
import { sqliteD1 } from "./stage2-intake-storage-helper.mjs";
import { principal } from "./stage2-intake-storage-helper.mjs";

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
      'export * from "./cloud/intake/large-upload-storage.ts";',
      'export * from "./cloud/intake/large-upload-state.ts";',
      'export * from "./cloud/intake/large-upload-repository.ts";',
      'export * from "./cloud/intake/large-upload-service.ts";',
      'export * from "./cloud/intake/large-upload-mirror-recovery.ts";',
      'export {requestHash} from "./lib/intake/primitives.ts";',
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
  sourceSql.exec(
    createTestSchema({
      profile: profile === "daily-0012-v1" ? "before-0013" : "before-0006",
    }).sql,
  );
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

for (const pendingPresent of [false, true])
  test(`aggregate restores a pending OCR intent when the screenshot is ${pendingPresent ? "present" : "absent"}`, async (t) => {
    const f = await fixture(t, { profile: "daily-0012-v1" });
    f.sourceSql.exec(
      fs.readFileSync(
        path.join(
          app,
          "cloud/migrations/stage3-drafts/0023-archived-ocr-revisions.sql",
        ),
        "utf8",
      ),
    );
    const owner = crypto.randomUUID(),
      course = crypto.randomUUID(),
      material = crypto.randomUUID(),
      version = crypto.randomUUID(),
      intake = crypto.randomUUID(),
      original = crypto.randomUUID(),
      receipt = crypto.randomUUID(),
      revision = crypto.randomUUID(),
      operation = crypto.randomUUID(),
      rowRevision = crypto.randomUUID();
    const originalBytes = new Uint8Array([11, 22, 33]),
      originalHash = hash(originalBytes),
      imageHash = hash(new Uint8Array([44, 55]));
    const originalKey = `original/${owner}/${original}`,
      imageKey = `visual/${owner}/ocr/${revision}/1-${imageHash}`,
      stamp = "2026-10-13T12:00:00.000Z",
      retention = "2026-10-20T12:00:00.000Z";
    f.sourceSql
      .prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,'SYNTHETIC','user',1,NULL)",
      )
      .run(owner, "fixture_ocr");
    f.sourceSql.prepare("INSERT INTO course_catalog VALUES(?,?)").run(
      course,
      canonical({
        courseId: course,
        academicYear: "2026-2027",
        term: "semester_1",
        name: "Synthetic",
        code: "SYN",
        aliases: [],
      }),
    );
    const v = {
      materialId: material,
      materialVersionId: version,
      courseId: course,
      serverSha256: originalHash,
      canonicalSha256: null,
      byteLength: originalBytes.length,
      mediaType: "application/pdf",
      sourceUnit: "page",
      pageCount: 1,
      revision: "synthetic-v1",
    };
    const manifest = {
      materialVersionId: version,
      revision: v.revision,
      sanitizerVersion: "synthetic-v1",
      state: "pending",
      pages: [
        { page: 1, state: "pending", cleanRef: null, reason: "synthetic only" },
      ],
    };
    f.sourceSql
      .prepare("INSERT INTO material_versions VALUES(?,?,?,?,?,?)")
      .run(
        version,
        material,
        course,
        originalHash,
        v.revision,
        canonical({ version: v, manifest }),
      );
    const originalRef = {
      originalId: original,
      ownerId: owner,
      serverSha256: originalHash,
      privateStorageKey: originalKey,
    };
    f.sourceSql.prepare("INSERT INTO material_originals VALUES(?,?,?,?,?)").run(
      original,
      owner,
      intake,
      "synthetic-original-v1",
      canonical({
        original: originalRef,
        intakeId: intake,
        revision: "synthetic-original-v1",
      }),
    );
    const receiptValue = {
      receiptId: receipt,
      intakeId: intake,
      accountId: owner,
      serverSha256: originalHash,
      byteLength: originalBytes.length,
      originalId: original,
      verifiedAt: stamp,
      materialVersionId: version,
      committedAt: stamp,
      revokedAt: null,
    };
    f.sourceSql
      .prepare("INSERT INTO material_upload_receipts VALUES(?,?,?,?,?,?,?,?)")
      .run(
        receipt,
        owner,
        intake,
        original,
        version,
        stamp,
        null,
        canonical(receiptValue),
      );
    const statusReceipt = { ...receiptValue };
    delete statusReceipt.revokedAt;
    const pages = [{ page: 1, unit: "page", text: "" }],
      status = {
        contractVersion: "unnc-stage2-v1",
        intakeId: intake,
        revision: "synthetic-intake-v1",
        state: "committed",
        attempt: 0,
        receipt: statusReceipt,
        draft: null,
        failure: null,
        retentionUntil: retention,
        document: {
          mediaType: "application/pdf",
          sourceUnit: "page",
          unitCount: 1,
        },
      };
    f.sourceSql
      .prepare("INSERT INTO material_intakes VALUES(?,?,?,?,?,?,?,NULL)")
      .run(
        intake,
        owner,
        "committed",
        status.revision,
        0,
        retention,
        canonical({
          ownerId: owner,
          original: originalRef,
          byteLength: originalBytes.length,
          pages,
          status,
        }),
      );
    const sourceHash = hash(bytes(pages)),
      value = {
        revisionId: revision,
        ownerId: owner,
        versionId: version,
        receiptId: receipt,
        intakeId: intake,
        originalId: original,
        originalSha256: originalHash,
        originalByteLength: originalBytes.length,
        pageCount: 1,
        operationId: operation,
        grantRevision: "g:ungranted.o:-",
        sourceHash,
        rowRevision,
        state: "preparing",
        createdAt: stamp,
        workDeadline: null,
        checkpoint: null,
      };
    f.sourceSql
      .prepare(
        "INSERT INTO material_ocr_revisions VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        revision,
        owner,
        version,
        receipt,
        intake,
        original,
        originalHash,
        operation,
        sourceHash,
        "preparing",
        rowRevision,
        canonical(value),
      );
    f.sourceSql
      .prepare("INSERT INTO material_ocr_artifacts VALUES(?,?,?,?,?,?,?,?,?)")
      .run(
        revision,
        owner,
        1,
        imageHash,
        2,
        "image/png",
        imageKey,
        "pending",
        stamp,
      );
    const mf = new Miniflare({
      modules: true,
      compatibilityDate: "2026-05-15",
      script: "export default {fetch(){return new Response('synthetic')}}",
      r2Buckets: ["OCR_SOURCE", "OCR_TARGET"],
      outboundService: () => {
        throw Error("network disabled");
      },
    });
    t.after(() => mf.dispose());
    const source = await mf.getR2Bucket("OCR_SOURCE"),
      target = await mf.getR2Bucket("OCR_TARGET");
    await source.put(originalKey, originalBytes, privateMetadata);
    if (pendingPresent)
      await source.put(imageKey, new Uint8Array([44, 55]), privateMetadata);
    const limits = { ...r2Limits },
      makePort = (bucket, resourceId) =>
        api.createR2BackupStoragePort({
          bucket,
          resourceId,
          scope: "bucket",
          prefix: "",
          evidenceRef: "synthetic:complete-bucket",
          limits,
        });
    f.options.source.originals = makePort(source, "r2:ocr:source");
    f.options.target.originals = makePort(target, "r2:ocr:target");
    f.options.projection.archivedOcr = true;
    const aggregate = api.createProductionBackupAggregate(f.options),
      proof = await aggregate.captureAndRestore(f.input),
      summary = api.productionBackupAggregateProofSummary(proof);
    assert.equal(summary.application.archivedOcr, true);
    assert.equal(summary.core.jobCount, 2);
    const restored = JSON.parse(
      f.targetSql
        .prepare(
          "SELECT payload FROM material_ocr_revisions WHERE revision_id=?",
        )
        .get(revision).payload,
    );
    assert.equal(restored.operationId, operation);
    assert.equal(restored.state, "preparing");
    assert.equal(
      f.targetSql
        .prepare("SELECT state FROM material_ocr_artifacts WHERE revision_id=?")
        .get(revision).state,
      "pending",
    );
    const restoredImage = await target.get(imageKey);
    if (pendingPresent)
      assert.deepEqual(
        new Uint8Array(await restoredImage.arrayBuffer()),
        new Uint8Array([44, 55]),
      );
    else assert.equal(restoredImage, null);
    assert.deepEqual(
      new Uint8Array(await (await target.get(originalKey)).arrayBuffer()),
      originalBytes,
    );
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

for (const prefix of ["original/", "upload-staging/"])
  test(`aggregate fences protected chunked ${prefix} restoration`, async (t) => {
    const f = await fixture(t);
    const key =
      prefix === "original/"
        ? `original/${crypto.randomUUID()}/${crypto.randomUUID()}`
        : `upload-staging/${crypto.randomUUID()}/${crypto.randomUUID()}/${crypto.randomUUID()}`;
    const content = new Uint8Array(512).fill(43);
    await f.sourceBucket.put(key, content, privateMetadata);
    const target = {
      list: f.targetBucket.list.bind(f.targetBucket),
      get: f.targetBucket.get.bind(f.targetBucket),
      head: f.targetBucket.head.bind(f.targetBucket),
      delete: f.targetBucket.delete.bind(f.targetBucket),
      async put(name, data, options) {
        return f.targetBucket.put(
          name,
          data instanceof ReadableStream
            ? await new Response(data).arrayBuffer()
            : data,
          options,
        );
      },
    };
    f.options.source.originals = api.createR2BackupStoragePort({
      bucket: f.sourceBucket,
      resourceId: f.options.source.originals.identity.resourceId,
      prefix,
      scope: "prefix",
      evidenceRef: `synthetic:source:${prefix}`,
      limits: r2Limits,
    });
    f.options.target.originals = api.createR2BackupStoragePort({
      bucket: target,
      resourceId: f.options.target.originals.identity.resourceId,
      prefix,
      scope: "prefix",
      evidenceRef: `synthetic:target:${prefix}`,
      limits: r2Limits,
    });
    f.options.artifact.limits = { maxObjectBytes: 128 };
    f.options.artifact.largeOriginals = {
      source: f.sourceBucket,
      target,
      maxTotalBytes: 1024,
    };
    const old = globalThis.FixedLengthStream;
    globalThis.FixedLengthStream = class extends TransformStream {
      constructor() {
        super();
      }
    };
    try {
      const aggregate = api.createProductionBackupAggregate(f.options);
      const proof = await aggregate.captureAndRestore(f.input);
      assert.equal(
        api.productionBackupAggregateProofSummary(proof).core.objectCount,
        prefix === "original/" ? 3 : 2,
      );
      assert.deepEqual(
        new Uint8Array(await (await f.targetBucket.get(key)).arrayBuffer()),
        content,
      );
      const receipts = f.control
        .prepare("SELECT key FROM records WHERE tenant='fence/receipts/'")
        .all()
        .map((row) => row.key);
      assert.ok(
        receipts.some((id) => id.startsWith("restore-large-original:")),
      );
    } finally {
      globalThis.FixedLengthStream = old;
    }
  });

for (const present of [true, false])
  test(`aggregate ${present ? "restores" : "rejects missing"} completed large staging with its durable operation`, async (t) => {
    const f = await fixture(t, { profile: "daily-0012-v1" });
    for (const name of [
      "0013-personal-materials.sql",
      "0014-review-preferences.sql",
      "0015-task-manual-material.sql",
      "0016-email-verification.sql",
      "0017-invitation-verification.sql",
      "0018-tutorial-completion.sql",
      "0019-registration-email-verification.sql",
      "0020-scoped-shared-email.sql",
      "stage3-drafts/private-course-preferences.sql",
      "stage3-drafts/0021-learning-operation-and-lifecycle-indexes.sql",
      "stage3-drafts/0022-private-course-and-manual-unlinks.sql",
      "stage3-drafts/0023-archived-ocr-revisions.sql",
      "stage2-drafts/0024-large-upload.sql",
    ])
      f.sourceSql.exec(
        fs.readFileSync(path.join(app, "cloud/migrations", name), "utf8"),
      );
    const owner = crypto.randomUUID(),
      operation = crypto.randomUUID(),
      attempt = crypto.randomUUID(),
      revision = crypto.randomUUID(),
      course = crypto.randomUUID();
    f.sourceSql
      .prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,'SYNTHETIC','user',1,NULL)",
      )
      .run(owner, "large_backup_fixture");
    const requestedBytes =
      present && process.env.LARGE_AGGREGATE_TEST_BYTES
        ? Number(process.env.LARGE_AGGREGATE_TEST_BYTES)
        : 512;
    assert.ok(
      Number.isSafeInteger(requestedBytes) &&
        requestedBytes > 0 &&
        requestedBytes <= 100_000_000,
    );
    const content = new Uint8Array(requestedBytes).fill(72),
      originalSha256 = hash(content),
      requestHash = "a".repeat(64),
      key = `upload-staging/${owner}/${operation}/${attempt}`;
    const kind = process.env.LARGE_AGGREGATE_TEST_KIND ?? "pdf";
    assert.ok(["pdf", "docx", "pptx", "png", "jpeg"].includes(kind));
    const partBytes = 5 * 1024 * 1024;
    const parts = Array.from(
      { length: Math.ceil(content.length / partBytes) },
      (_, index) => {
        const bytes = content.subarray(
          index * partBytes,
          Math.min(content.length, (index + 1) * partBytes),
        );
        return {
          partNumber: index + 1,
          etag: `synthetic-${index + 1}`,
          sha256: hash(bytes),
          byteLength: bytes.length,
        };
      },
    );
    const state = {
      ownerId: owner,
      operationId: operation,
      requestHash,
      revision,
      originalSha256,
      filename: `synthetic.${kind}`,
      courseId: course,
      generateExercises: false,
      reviewBeforeArchive: true,
      createdAt: "2026-10-13T12:00:00.000Z",
      byteLength: content.length,
      attemptId: attempt,
      uploadId: "synthetic-upload",
      state: "complete",
      publishedIntakeId: null,
      parts,
      pending: null,
    };
    f.sourceSql
      .prepare(
        "INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)",
      )
      .run(
        owner,
        operation,
        requestHash,
        revision,
        "complete",
        canonical(state),
      );
    const unfinishedBytes = Uint8Array.of(1, 2, 3),
      unfinishedInput = {
        operationId: crypto.randomUUID(),
        filename: "unfinished.pdf",
        byteLength: 3,
        originalSha256: hash(unfinishedBytes),
        courseId: course,
        generateExercises: false,
        reviewBeforeArchive: true,
      };
    const unfinishedHash = await api.requestHash({
      domain: "large-intake-upload-v1",
      ownerId: owner,
      ...unfinishedInput,
    });
    const unfinished = {
      ...unfinishedInput,
      ownerId: owner,
      requestHash: unfinishedHash,
      revision: crypto.randomUUID(),
      createdAt: "2026-10-13T12:00:00.000Z",
      attemptId: crypto.randomUUID(),
      uploadId: "old-upload",
      state: "uploading",
      publishedIntakeId: null,
      parts: [],
      pending: null,
    };
    f.sourceSql
      .prepare(
        "INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)",
      )
      .run(
        owner,
        unfinished.operationId,
        unfinishedHash,
        unfinished.revision,
        unfinished.state,
        canonical(unfinished),
      );
    if (present) await f.sourceBucket.put(key, content, privateMetadata);
    const target = {
      list: f.targetBucket.list.bind(f.targetBucket),
      get: f.targetBucket.get.bind(f.targetBucket),
      head: f.targetBucket.head.bind(f.targetBucket),
      delete: f.targetBucket.delete.bind(f.targetBucket),
      createMultipartUpload: f.targetBucket.createMultipartUpload.bind(
        f.targetBucket,
      ),
      resumeMultipartUpload: f.targetBucket.resumeMultipartUpload.bind(
        f.targetBucket,
      ),
      async put(name, data, options) {
        return f.targetBucket.put(
          name,
          data instanceof ReadableStream
            ? await new Response(data).arrayBuffer()
            : data,
          options,
        );
      },
    };
    const port = (bucket, resourceId, side) =>
      api.createR2BackupStoragePort({
        bucket,
        resourceId,
        prefix: "upload-staging/",
        scope: "prefix",
        evidenceRef: `synthetic:${side}:staging`,
        limits: {
          ...r2Limits,
          maxObjectBytes: Math.max(r2Limits.maxObjectBytes, content.length),
          maxTotalBytes: Math.max(r2Limits.maxTotalBytes, content.length),
        },
      });
    f.options.source.originals = port(
      f.sourceBucket,
      f.options.source.originals.identity.resourceId,
      "source",
    );
    f.options.target.originals = port(
      target,
      f.options.target.originals.identity.resourceId,
      "target",
    );
    f.options.projection = {
      ...f.options.projection,
      schemaProfile: "course-preferences-v1",
      archivedOcr: true,
      largeUploads: true,
      restartIncompleteUploads: true,
    };
    f.options.artifact.limits = { maxObjectBytes: 128 };
    f.options.artifact.largeOriginals = {
      source: f.sourceBucket,
      target,
      maxTotalBytes: Math.max(1024, content.length),
    };
    const old = globalThis.FixedLengthStream;
    globalThis.FixedLengthStream = class extends TransformStream {
      constructor() {
        super();
      }
    };
    try {
      const aggregate = api.createProductionBackupAggregate(f.options);
      if (!present) {
        await assert.rejects(aggregate.captureAndRestore(f.input));
        assert.equal(
          f.targetSql
            .prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE type='table'")
            .get().n,
          0,
        );
      } else {
        const proof = await aggregate.captureAndRestore(f.input);
        assert.equal(
          api.productionBackupAggregateProofSummary(proof).application
            .largeUploads,
          true,
        );
        assert.deepEqual(
          new Uint8Array(await (await f.targetBucket.get(key)).arrayBuffer()),
          content,
        );
        const restored = f.targetSql
          .prepare(
            "SELECT state,payload FROM material_large_upload_operations WHERE operation_id=?",
          )
          .get(operation);
        assert.equal(restored.state, "complete");
        assert.deepEqual(JSON.parse(restored.payload), state);
        assert.equal(
          api.productionBackupAggregateProofSummary(proof).application
            .restartIncompleteUploads,
          true,
        );
        assert.equal(
          (await f.targetBucket.list({ prefix: "upload-parts/" })).objects
            .length,
          0,
        );
        // Synthetic repository transition only: the real closed D1 restore
        // fence is independently covered by large-upload-restore-fence.mjs.
        const repository = new api.D1LargeUploadRepository(
          f.options.target.database.db,
          async () => [{ sql: "SELECT 1", bindings: [] }],
        );
        const saved = await repository.read(owner, unfinished.operationId);
        const marked = await repository.requireRestoredRestart(saved);
        assert.equal(marked.restartRequired, true);
        const service = new api.LargeUploadService(
          repository,
          new api.R2LargeUploadStorage(target),
        );
        const resumed = await service.restart(
          principal(owner),
          unfinishedInput,
        );
        assert.notEqual(resumed.attemptId, unfinished.attemptId);
        assert.notEqual(resumed.uploadId, unfinished.uploadId);
        await service.part(
          principal(owner),
          unfinishedInput,
          1,
          unfinishedInput.originalSha256,
          unfinishedBytes,
        );
        assert.equal(
          (await service.finish(principal(owner), unfinishedInput)).state,
          "complete",
        );
      }
    } finally {
      globalThis.FixedLengthStream = old;
    }
  });

for (const present of [true, false])
  test(`aggregate ${present ? "captures and rebuilds" : "rejects missing"} a mirrored in-flight upload`, async (t) => {
    const f = await fixture(t, { profile: "daily-0012-v1" });
    for (const name of [
      "0013-personal-materials.sql",
      "0014-review-preferences.sql",
      "0015-task-manual-material.sql",
      "0016-email-verification.sql",
      "0017-invitation-verification.sql",
      "0018-tutorial-completion.sql",
      "0019-registration-email-verification.sql",
      "0020-scoped-shared-email.sql",
      "stage3-drafts/private-course-preferences.sql",
      "stage3-drafts/0021-learning-operation-and-lifecycle-indexes.sql",
      "stage3-drafts/0022-private-course-and-manual-unlinks.sql",
      "stage3-drafts/0023-archived-ocr-revisions.sql",
      "stage2-drafts/0024-large-upload.sql",
    ])
      f.sourceSql.exec(
        fs.readFileSync(path.join(app, "cloud/migrations", name), "utf8"),
      );
    const owner = crypto.randomUUID(),
      operationId = crypto.randomUUID(),
      attemptId = crypto.randomUUID(),
      revision = crypto.randomUUID(),
      courseId = crypto.randomUUID();
    f.sourceSql
      .prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,'SYNTHETIC','user',1,NULL)",
      )
      .run(owner, "mirror_backup_fixture");
    const full = process.env.LARGE_BACKUP_MIRROR_FULL === "1",
      count = full ? 19 : 1;
    const first = new Uint8Array(5 * 1024 * 1024).fill(72),
      last = full
        ? new Uint8Array(100_000_000 - first.length * count).fill(3)
        : Uint8Array.of(1, 2, 3);
    const whole = createHash("sha256");
    for (let i = 0; i < count; i++) whole.update(first);
    const originalSha256 = whole.update(last).digest("hex");
    const input = {
      operationId,
      filename: "synthetic.pdf",
      byteLength: first.length * count + last.length,
      originalSha256,
      courseId,
      generateExercises: false,
      reviewBeforeArchive: true,
    };
    const requestHash = await api.requestHash({
      domain: "large-intake-upload-v1",
      ownerId: owner,
      ...input,
    });
    const state = {
      ownerId: owner,
      ...input,
      requestHash,
      revision,
      createdAt: "2026-10-13T12:00:00.000Z",
      attemptId,
      uploadId: "synthetic-old-upload",
      state: present ? "uploading" : "writing",
      publishedIntakeId: null,
      parts: present
        ? Array.from({ length: count }, (_, index) => ({
            partNumber: index + 1,
            etag: `synthetic-${index + 1}`,
            sha256: hash(first),
            byteLength: first.length,
          }))
        : [],
      pending: present
        ? null
        : { partNumber: 1, sha256: hash(first), byteLength: first.length },
    };
    const key = `upload-parts/${owner}/${operationId}/${attemptId}/1`;
    f.sourceSql
      .prepare(
        "INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)",
      )
      .run(
        owner,
        operationId,
        requestHash,
        revision,
        state.state,
        JSON.stringify(api.validateLargeUploadState(state)),
      );
    if (present)
      for (let number = 1; number <= count; number++)
        await f.sourceBucket.put(
          `upload-parts/${owner}/${operationId}/${attemptId}/${number}`,
          first,
          privateMetadata,
        );
    const target = {
      list: f.targetBucket.list.bind(f.targetBucket),
      get: f.targetBucket.get.bind(f.targetBucket),
      head: f.targetBucket.head.bind(f.targetBucket),
      delete: f.targetBucket.delete.bind(f.targetBucket),
      createMultipartUpload: f.targetBucket.createMultipartUpload.bind(
        f.targetBucket,
      ),
      resumeMultipartUpload: f.targetBucket.resumeMultipartUpload.bind(
        f.targetBucket,
      ),
      async put(name, data, options) {
        return f.targetBucket.put(
          name,
          data instanceof ReadableStream
            ? await new Response(data).arrayBuffer()
            : data,
          options,
        );
      },
    };
    const port = (bucket, resourceId, side) =>
      api.createR2BackupStoragePort({
        bucket,
        resourceId,
        prefix: "upload-parts/",
        scope: "prefix",
        evidenceRef: `synthetic:${side}:mirrors`,
        limits: {
          ...r2Limits,
          maxObjectBytes: first.length,
          maxTotalBytes: first.length * count + 1024,
        },
      });
    f.options.source.originals = port(
      f.sourceBucket,
      f.options.source.originals.identity.resourceId,
      "source",
    );
    f.options.target.originals = port(
      target,
      f.options.target.originals.identity.resourceId,
      "target",
    );
    f.options.projection = {
      ...f.options.projection,
      schemaProfile: "course-preferences-v1",
      archivedOcr: true,
      largeUploads: true,
      mirroredUploads: true,
    };
    f.options.artifact.limits = { maxObjectBytes: 128 };
    f.options.artifact.largeOriginals = {
      source: f.sourceBucket,
      target,
      maxTotalBytes: first.length * count + 1024,
    };
    const old = globalThis.FixedLengthStream;
    globalThis.FixedLengthStream = class extends TransformStream {
      constructor() {
        super();
      }
    };
    try {
      const aggregate = api.createProductionBackupAggregate(f.options);
      if (!present) {
        await assert.rejects(aggregate.captureAndRestore(f.input));
        assert.equal(
          f.targetSql
            .prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE type='table'")
            .get().n,
          0,
        );
        return;
      }
      const proof = await aggregate.captureAndRestore(f.input),
        summary = api.productionBackupAggregateProofSummary(proof);
      assert.equal(summary.application.mirroredUploads, true);
      assert.equal(summary.grantsProductionAdmission, false);
      assert.deepEqual(
        new Uint8Array(await (await f.targetBucket.get(key)).arrayBuffer()),
        first,
      );
      const restoredRow = f.targetSql
        .prepare(
          "SELECT payload FROM material_large_upload_operations WHERE operation_id=?",
        )
        .get(operationId);
      assert.deepEqual(JSON.parse(restoredRow.payload), state);
      // The restored target is still closed. Explicit recovery creates a new
      // multipart upload and never uses the old ID from the backup.
      const actor = principal(owner),
        db = f.options.target.database.db,
        auth = async () => [{ sql: "SELECT 1", bindings: [] }];
      const repository = new api.D1LargeUploadRepository(db, auth),
        storage = new api.R2LargeUploadStorage(target),
        service = new api.LargeUploadService(
          repository,
          storage,
          undefined,
          false,
          false,
          true,
        );
      const recovered = await api.rebuildRestoredMirroredUpload({
        principal: actor,
        snapshot: state,
        repository,
        storage,
        service,
        async assertRestoreFence() {},
      });
      assert.equal(recovered.state, "uploading");
      assert.notEqual(recovered.attemptId, attemptId);
      assert.notEqual(recovered.uploadId, state.uploadId);
      assert.equal(recovered.parts.length, count);
      await service.part(actor, input, count + 1, hash(last), last);
      assert.equal((await service.finish(actor, input)).state, "complete");
      assert.ok(await f.targetBucket.get(key));
    } finally {
      globalThis.FixedLengthStream = old;
    }
  });
