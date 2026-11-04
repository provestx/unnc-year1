import { createTestSchema } from "./fixtures/test-schema.mjs";
// Disposable physical R2, SQLite guards/CAS/receipts and an ephemeral nonextractable key.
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
import { sqliteD1 } from "./stage2-intake-storage-helper.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage10-assets-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: [
      'export * from "./cloud/production-backup.ts";',
      'export * from "./cloud/production-backup-adapters.ts";',
      'export * from "./cloud/production-backup-projection.ts";',
      'export * from "./cloud/production-legacy-assets-producer.ts";',
      'export * from "./cloud/access/release-maintenance.ts";',
      'export * from "./cloud/intake/large-upload-state.ts";',
      'export * from "./cloud/intake/large-upload-storage.ts";',
      'export * from "./cloud/intake/large-upload-restore-fence.ts";',
    ].join("\n"),
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "producer.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "producer.mjs")));
const canonical = api.productionBackupCanonicalJson;
const encode = (v) => new TextEncoder().encode(canonical(v));
const decode = (v) => JSON.parse(new TextDecoder().decode(v));
const hash = (v) => createHash("sha256").update(v).digest("hex");
const clone = (v) => structuredClone(v);
const id = () => crypto.randomUUID();
const reject = (promise, expected) =>
  assert.rejects(promise, (error) => {
    assert.equal(error.code, expected);
    return true;
  });
const invalid = (fn, expected = "INVALID_PORT") =>
  assert.throws(fn, (error) => {
    assert.equal(error.code, expected);
    return true;
  });
const limits = {
  maxObjects: 10,
  maxObjectBytes: 4096,
  maxTotalBytes: 8192,
  maxPlaintextBytes: 65536,
  maxArtifactBytes: 66560,
  maxJournalBytes: 8192,
};
const syntheticObjects = [
  ["original/synthetic/a.bin", new Uint8Array([0, 255, 128, 17, 42])],
  [
    "original/synthetic/b.bin",
    new TextEncoder().encode("SYNTHETIC_私有原件_😀"),
  ],
];
const key = await crypto.subtle.generateKey(
  { name: "AES-GCM", length: 256 },
  false,
  ["encrypt", "decrypt"],
);
assert.equal(key.extractable, false);
const encryption = api.createWebCryptoBackupSealer({
  key,
  limits: {
    maxPlaintextBytes: limits.maxPlaintextBytes,
    maxCiphertextBytes: limits.maxArtifactBytes,
    maxAadBytes: 16384,
  },
});

// Read the real frozen schema without inserting any account or learning rows.
// This is a new producer integration case, not execution of the Stage9 suite.
function applicationSnapshot(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(createTestSchema({ profile: "before-0012" }).sql);
  const quote = (v) => '"' + v.replaceAll('"', '""') + '"';
  const schema = sql
    .prepare(
      "SELECT type,name,tbl_name AS tableName,sql FROM sqlite_schema WHERE lower(name) NOT GLOB 'sqlite_*' AND name NOT IN ('_cf_METADATA','_cf_KV') AND sql IS NOT NULL ORDER BY type,name",
    )
    .all()
    .map((row) => ({ ...row }));
  return {
    schema,
    tables: schema
      .filter((entry) => entry.type === "table")
      .map((entry) => ({
        name: entry.name,
        columns: sql
          .prepare(`PRAGMA table_xinfo(${quote(entry.name)})`)
          .all()
          .map((row) => row.name),
        rows: sql
          .prepare(`SELECT * FROM ${quote(entry.name)}`)
          .all()
          .map((row) => ({ ...row })),
      })),
    foreignKeyViolations: sql.prepare("PRAGMA foreign_key_check").all().length,
  };
}

async function fixture(t, overrides = {}) {
  const serial = id();
  const counts = {
    outbound: 0,
    seal: 0,
    artifactWrites: 0,
    targetWrites: 0,
    sourceReads: 0,
    targetReads: 0,
    sourceLists: 0,
    targetLists: 0,
    receiptReads: 0,
  };
  const flags = {};
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic only')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: {
      SOURCE: `stage10-assets-private-${serial}`,
      TARGET: `stage10-assets-target-${serial}`,
    },
    r2Persist: false,
    outboundService() {
      counts.outbound++;
      throw Error("External producer calls forbidden");
    },
  });
  t.after(() => mf.dispose());
  t.after(() => assert.equal(counts.outbound, 0));
  const sourceBucket = await mf.getR2Bucket("SOURCE");
  const targetBucket = await mf.getR2Bucket("TARGET");
  assert.notEqual(sourceBucket, targetBucket);
  const databasePath = path.join(temp, `${serial}.sqlite`);
  const sql = new DatabaseSync(databasePath);
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE control(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE lease(singleton INTEGER PRIMARY KEY CHECK(singleton=1),owner TEXT NOT NULL,record BLOB NOT NULL,sha256 TEXT NOT NULL);
    CREATE TABLE receipts(lease_id TEXT NOT NULL,write_id TEXT NOT NULL,input_hash TEXT NOT NULL,record BLOB NOT NULL,PRIMARY KEY(lease_id,write_id));
    CREATE TABLE outcomes(lease_id TEXT NOT NULL,write_id TEXT NOT NULL,input_hash TEXT NOT NULL,outcome TEXT NOT NULL,PRIMARY KEY(lease_id,write_id));
    CREATE TABLE operations(key TEXT PRIMARY KEY,record BLOB NOT NULL,sha256 TEXT NOT NULL);
    CREATE TABLE owners(key TEXT PRIMARY KEY,record BLOB NOT NULL,sha256 TEXT NOT NULL);
    CREATE TABLE aggregates(key TEXT PRIMARY KEY,record BLOB NOT NULL,sha256 TEXT NOT NULL);
  `);
  const setControl = (name, value) =>
    sql
      .prepare("INSERT OR REPLACE INTO control VALUES(?,?)")
      .run(name, canonical(value));
  const readControl = (name) =>
    JSON.parse(
      sql.prepare("SELECT value FROM control WHERE key=?").get(name).value,
    );
  const epoch = {
    state: "closed",
    revision: id(),
    manifestHash: hash(encode([serial, "synthetic closed manifest"])),
    deploymentRevision: "stage10_synthetic_assets",
  };
  setControl("epoch", epoch);
  setControl("anchor", {
    kind: "native-inventory-generation",
    revision: "synthetic-inventory-generation:1",
    evidenceRef: "synthetic:SQLite-exclusive-assets-generation",
  });
  for (const [name, content] of syntheticObjects)
    await sourceBucket.put(name, content, {
      httpMetadata: { cacheControl: "private, no-store" },
    });
  const sourceIdentity = {
    resourceId: `r2:synthetic:source:${serial}`,
    handle: sourceBucket,
    namespace: {
      prefix: "original/",
      evidenceRef: "synthetic:source-full-inventory",
    },
  };
  const targetIdentity = {
    resourceId: `r2:synthetic:target:${serial}`,
    handle: targetBucket,
    namespace: {
      prefix: "assets/",
      evidenceRef: "synthetic:target-full-inventory",
    },
  };
  const controlIdentity = {
    resourceId: `sqlite:synthetic:native-guard:${serial}`,
    handle: sql,
  };
  const sourceVersion = "synthetic-assets-source-label-v1";
  const targetVersion = "synthetic-assets-target-label-v1";
  const request = {
    operationId: id(),
    snapshotSha256: hash(encode([serial, "synthetic application snapshot"])),
  };
  const artifactRef = `backups/${serial}.protected`;
  let currentWrite = null;
  const held = (owner) => {
    const row = sql.prepare("SELECT * FROM lease WHERE singleton=1").get();
    if (!row || (owner && row.owner !== owner))
      throw new api.ProductionBackupError("GATE_REVOKED");
    assert.equal(hash(row.record), row.sha256);
    return { row, state: decode(row.record) };
  };
  const recordOutcome = (outcome) => {
    assert.ok(
      currentWrite,
      "resource mutation must be dispatched under native guard",
    );
    const { state } = held(currentWrite.leaseId);
    assert.equal(state.leaseId, currentWrite.leaseId);
    sql
      .prepare("INSERT INTO outcomes VALUES(?,?,?,?)")
      .run(
        state.leaseId,
        currentWrite.input.writeId,
        hash(encode(currentWrite.input)),
        outcome,
      );
  };
  const checkWriteTuple = (identity, condition) => {
    held(currentWrite?.leaseId);
    assert.ok(currentWrite);
    assert.equal(currentWrite.input.resourceId, identity.resourceId);
    assert.deepEqual(currentWrite.input.namespace, identity.namespace ?? null);
    assert.equal(currentWrite.input.condition, condition);
  };
  const cas = (tableName, name, previousSha256, next) => {
    checkWriteTuple(controlIdentity, "cas");
    assert.equal(
      typeof previousSha256 === "string" || previousSha256 === null,
      true,
    );
    const existing = sql
      .prepare(`SELECT * FROM ${tableName} WHERE key=?`)
      .get(name);
    let outcome = "conflict";
    if (!flags.casConflict && (existing?.sha256 ?? null) === previousSha256) {
      if (existing)
        assert.equal(
          sql
            .prepare(
              `UPDATE ${tableName} SET record=?,sha256=? WHERE key=? AND sha256=?`,
            )
            .run(next, hash(next), name, previousSha256).changes,
          1,
        );
      else
        assert.equal(
          sql
            .prepare(`INSERT INTO ${tableName} VALUES(?,?,?)`)
            .run(name, next, hash(next)).changes,
          1,
        );
      const actual = sql
        .prepare(`SELECT record,sha256 FROM ${tableName} WHERE key=?`)
        .get(name);
      assert.equal(actual.sha256, hash(next));
      assert.deepEqual(Uint8Array.from(actual.record), next);
      outcome = "applied";
    }
    recordOutcome(outcome);
    if (flags.lostAck === tableName) {
      flags.lostAck = null;
      throw Error(
        `Synthetic ${tableName} response lost after persisted CAS/readback`,
      );
    }
    return outcome;
  };
  const readCas = (tableName, name) => {
    const row = sql
      .prepare(`SELECT record,sha256 FROM ${tableName} WHERE key=?`)
      .get(name);
    if (!row) return null;
    assert.equal(row.sha256, hash(row.record));
    return Uint8Array.from(row.record);
  };
  const persistence = {
    identity: controlIdentity,
    async read(name) {
      return readCas("operations", name);
    },
    async compareAndSwap(name, previousSha256, next) {
      return cas("operations", name, previousSha256, next);
    },
    async readArtifactOwner(ref) {
      return readCas("owners", ref);
    },
    async compareAndSwapArtifactOwner(ref, previousSha256, next) {
      return cas("owners", ref, previousSha256, next);
    },
  };
  const consistency = {
    identity: controlIdentity,
    async withExclusiveScope(scope, scopeHash, work) {
      assert.equal(scopeHash, hash(encode(scope)));
      const leaseId = id();
      const state = {
        format: "unnc-native-assets-write-fence-v1",
        scopeHash,
        operationId: scope.operationId,
        leaseId,
        state: "held",
        sequence: 0,
        storeResourceId: controlIdentity.resourceId,
        sourceAnchor: readControl("anchor"),
      };
      const initialBytes = flags.nonCanonicalFence
        ? new TextEncoder().encode(JSON.stringify(state, null, 2))
        : encode(state);
      try {
        sql
          .prepare("INSERT INTO lease VALUES(1,?,?,?)")
          .run(leaseId, initialBytes, hash(initialBytes));
      } catch (error) {
        if (sql.prepare("SELECT 1 FROM lease WHERE singleton=1").get())
          throw new api.ProductionBackupError("GATE_REVOKED");
        throw error;
      }
      flags.receivedScope = clone(scope);
      const native = {
        async readEvidence() {
          const { row } = held(leaseId);
          const recordBytes = Uint8Array.from(row.record);
          return { recordBytes, sha256: row.sha256 };
        },
        async mutate(input, mutation) {
          const before = held(leaseId);
          assert.ok(
            scope.resources.some(
              (resource) =>
                resource.resourceId === input.resourceId &&
                canonical(resource.namespace) === canonical(input.namespace),
            ),
          );
          assert.equal(
            currentWrite,
            null,
            "native mutation dispatch is serial",
          );
          currentWrite = { leaseId, input: clone(input) };
          let value, lostResponse;
          try {
            value = await mutation();
          } catch (error) {
            lostResponse = error;
          } finally {
            currentWrite = null;
          }
          if (lostResponse instanceof api.ProductionBackupError)
            throw lostResponse;
          // The resource fixture records this only after actual physical IO
          // and readback. A missing outcome cannot turn an IO error into success.
          const outcome = sql
            .prepare("SELECT * FROM outcomes WHERE lease_id=? AND write_id=?")
            .get(leaseId, input.writeId);
          if (!outcome)
            throw (
              lostResponse ??
              Error("Synthetic native write has no durable outcome")
            );
          assert.equal(outcome.input_hash, hash(encode(input)));
          const actual = held(leaseId);
          assert.equal(actual.row.sha256, before.row.sha256);
          const nextState = {
            ...actual.state,
            sequence: actual.state.sequence + 1,
          };
          const nextBytes = encode(nextState),
            nextHash = hash(nextBytes);
          const receipt = {
            scopeHash,
            operationId: scope.operationId,
            leaseId,
            ...clone(input),
            outcome: outcome.outcome,
            beforeSequence: before.state.sequence,
            afterSequence: nextState.sequence,
            recordSha256: nextHash,
          };
          sql.exec("BEGIN IMMEDIATE");
          try {
            assert.equal(
              sql
                .prepare(
                  "UPDATE lease SET record=?,sha256=? WHERE singleton=1 AND owner=? AND sha256=?",
                )
                .run(nextBytes, nextHash, leaseId, before.row.sha256).changes,
              1,
            );
            if (!flags.omitReceipt)
              sql
                .prepare("INSERT INTO receipts VALUES(?,?,?,?)")
                .run(
                  leaseId,
                  input.writeId,
                  hash(encode(input)),
                  encode(receipt),
                );
            sql.exec("COMMIT");
          } catch (error) {
            sql.exec("ROLLBACK");
            throw error;
          }
          if (flags.afterNativeWrite) await flags.afterNativeWrite(input);
          if (flags.invalidReceipt)
            return {
              value,
              receipt: { ...receipt, requestHash: "f".repeat(64) },
            };
          if (lostResponse || flags.omitReceipt)
            throw (
              lostResponse ?? Error("Synthetic receipt acknowledgment lost")
            );
          return { value, receipt };
        },
        async readMutation(input) {
          counts.receiptReads++;
          held(leaseId);
          const row = sql
            .prepare("SELECT * FROM receipts WHERE lease_id=? AND write_id=?")
            .get(leaseId, input.writeId);
          if (!row) return null;
          assert.equal(row.input_hash, hash(encode(input)));
          const receipt = decode(row.record);
          return flags.invalidRecoveredReceipt
            ? {
                ...receipt,
                namespace: {
                  prefix: "foreign/",
                  evidenceRef: "synthetic:foreign",
                },
              }
            : receipt;
        },
      };
      try {
        return await work(native);
      } finally {
        sql
          .prepare("DELETE FROM lease WHERE singleton=1 AND owner=?")
          .run(leaseId);
      }
    },
  };
  function reader(bucket, identity, side, version) {
    return {
      identity,
      async version() {
        return flags[`${side}Version`] ?? version;
      },
      async list() {
        counts[`${side}Lists`]++;
        if (flags[`${side}ListHook`]) await flags[`${side}ListHook`]();
        let cursor;
        const result = [];
        do {
          const page = await bucket.list({
            prefix: identity.namespace.prefix,
            limit: 1,
            cursor,
          });
          for (const object of page.objects) {
            const actual = await bucket.get(object.key);
            assert.ok(actual);
            const content = new Uint8Array(await actual.arrayBuffer());
            result.push({
              key: object.key,
              sha256: hash(content),
              bytes: content.byteLength,
            });
          }
          cursor = page.truncated ? page.cursor : undefined;
        } while (cursor);
        return result;
      },
      async read(name) {
        counts[`${side}Reads`]++;
        if (flags[`${side}ReadHook`]) await flags[`${side}ReadHook`](name);
        assert.ok(name.startsWith(identity.namespace.prefix));
        const object = await bucket.get(name);
        if (!object) return null;
        const content = new Uint8Array(await object.arrayBuffer());
        return flags[`${side}BadBytes`] ? new Uint8Array([99]) : content;
      },
    };
  }
  const source = reader(sourceBucket, sourceIdentity, "source", sourceVersion);
  const targetReader = reader(
    targetBucket,
    targetIdentity,
    "target",
    targetVersion,
  );
  const target = {
    reader: targetReader,
    async putIfAbsent(name, content, gate) {
      checkWriteTuple(targetIdentity, "create-only");
      assert.equal(
        currentWrite.input.requestHash,
        hash(
          encode({
            key: name,
            bytes: content.byteLength,
            sha256: hash(content),
          }),
        ),
      );
      if (flags.failTargetKey === name)
        throw Error("Synthetic target unavailable before any write");
      const stored = await gate.run(() =>
        targetBucket.put(name, content, {
          onlyIf: { etagDoesNotMatch: "*" },
          httpMetadata: { cacheControl: "private, no-store" },
        }),
      );
      assert.ok(stored, "target put must be conditional absent");
      counts.targetWrites++;
      const actual = await targetBucket.get(name);
      assert.deepEqual(new Uint8Array(await actual.arrayBuffer()), content);
      recordOutcome("applied");
      if (flags.lostAck === "target") {
        flags.lostAck = null;
        throw Error(
          "Synthetic target response lost after physical write/readback",
        );
      }
    },
  };
  const repositoryBase = api.createR2ProtectedArtifactRepository({
    bucket: sourceBucket,
    resourceId: sourceIdentity.resourceId,
    prefix: "backups/",
    evidenceRef: "synthetic:private-fixed-sidecar",
    limits: {
      maxArtifactBytes: limits.maxArtifactBytes,
      maxPlaintextBytes: limits.maxPlaintextBytes,
    },
  });
  const repository = {
    ...repositoryBase,
    async put(ref, record, gate) {
      checkWriteTuple(repositoryBase.identity, "create-only");
      assert.equal(
        currentWrite.input.requestHash,
        hash(encode({ artifactRef: ref, metadata: record.metadata })),
      );
      await repositoryBase.put(ref, record, gate);
      counts.artifactWrites++;
      const actual = await repositoryBase.read(ref, gate);
      assert.deepEqual(actual, record);
      recordOutcome("applied");
      if (flags.lostAck === "artifact") {
        flags.lostAck = null;
        throw Error(
          "Synthetic artifact response lost after physical write/readback",
        );
      }
    },
  };
  const options = {
    source,
    sourceVersion,
    target,
    targetVersion,
    repository,
    crypto: {
      ...encryption,
      async seal(plain, aad) {
        counts.seal++;
        return encryption.seal(plain, aad);
      },
    },
    async epoch() {
      return readControl("epoch");
    },
    artifactRef,
    persistence,
    consistency,
    limits,
    additionalResources: [],
    ...overrides,
  };
  const producer = (changes = {}) =>
    api.createProductionLegacyAssetsProducer({ ...options, ...changes });
  const capture = (changes = {}, req = request) =>
    producer(changes).withSession(req, (port) =>
      port.capture(req.snapshotSha256),
    );
  const changeLease = (mutate) => {
    const { row, state } = held();
    const next = mutate(state) ?? state;
    sql
      .prepare(
        "UPDATE lease SET record=?,sha256=? WHERE singleton=1 AND sha256=?",
      )
      .run(encode(next), hash(encode(next)), row.sha256);
  };
  return {
    sql,
    databasePath,
    flags,
    counts,
    sourceBucket,
    targetBucket,
    sourceIdentity,
    targetIdentity,
    controlIdentity,
    request,
    artifactRef,
    options,
    persistence,
    consistency,
    producer,
    capture,
    setControl,
    readControl,
    changeLease,
    phase: () => {
      const raw = readCas("operations", request.operationId);
      return raw ? decode(raw).phase : null;
    },
    async aggregateCAS(name, previousSha256, next) {
      return cas("aggregates", name, previousSha256, next);
    },
  };
}

test("real R2 producer stays fenced through Stage9 owned coverage and aggregate CAS/readback", async (t) => {
  const snapshot = applicationSnapshot(t);
  assert.ok(snapshot.tables.length > 50);
  assert.equal(snapshot.foreignKeyViolations, 0);
  const f = await fixture(t),
    request = { ...f.request, snapshotSha256: hash(encode(snapshot)) };
  const additionalResources = [
    {
      role: "source-d1",
      identity: {
        resourceId: "sqlite:synthetic:application-source",
        handle: {},
      },
    },
    {
      role: "target-d1",
      identity: {
        resourceId: "sqlite:synthetic:application-target",
        handle: {},
      },
    },
    { role: "source-originals", identity: f.sourceIdentity },
    {
      role: "target-originals",
      identity: {
        ...f.targetIdentity,
        namespace: {
          prefix: "original/",
          evidenceRef: "synthetic:target-originals",
        },
      },
    },
    {
      role: "source-clean",
      identity: {
        ...f.sourceIdentity,
        namespace: { prefix: "clean/", evidenceRef: "synthetic:source-clean" },
      },
    },
    {
      role: "target-clean",
      identity: {
        ...f.targetIdentity,
        namespace: { prefix: "clean/", evidenceRef: "synthetic:target-clean" },
      },
    },
    { role: "aggregate-store", identity: f.controlIdentity },
  ];
  let retained;
  const coverage = await f
    .producer({ additionalResources })
    .withSession(request, async (port, session) => {
      retained = session;
      const p = api.createApplicationBackupProjection({
        schemaProfile: "stage8-6264621",
        limits: {
          maxRows: 1000,
          maxBytes: 1024 * 1024,
          maxJobs: 100,
          maxNodes: 10000,
          maxAssetEntries: 100,
        },
        legacyAssets: port,
      });
      const proof = await p.captureCoverageProof(snapshot);
      const summary = await p.verifyCoverageProof(proof, snapshot);
      assert.equal(summary.complete, true);
      assert.equal(summary.grantsProductionAdmission, false);
      assert.equal(summary.legacyAssets.entries, syntheticObjects.length);
      assert.equal(
        summary.legacyAssets.evidence.snapshotSha256,
        request.snapshotSha256,
      );
      await reject(
        p.verifyCoverageProof(clone(proof), snapshot),
        "INVALID_PROOF",
      );
      const record = encode({
        scopeHash: session.scopeHash,
        coverage: summary,
      });
      await session.mutate(
        {
          writeId: "aggregate:create",
          resourceId: f.controlIdentity.resourceId,
          namespace: null,
          requestHash: hash(record),
          condition: "cas",
        },
        () => f.aggregateCAS("synthetic-root-aggregate", null, record),
      );
      const observer = new DatabaseSync(f.databasePath);
      try {
        const actual = observer
          .prepare("SELECT record,sha256 FROM aggregates WHERE key=?")
          .get("synthetic-root-aggregate");
        assert.equal(actual.sha256, hash(record));
        assert.deepEqual(Uint8Array.from(actual.record), record);
      } finally {
        observer.close();
      }
      await session.check();
      return summary;
    });
  assert.equal(coverage.complete, true);
  assert.deepEqual(
    f.flags.receivedScope.resources
      .filter((r) => r.role === "source-clean")
      .map((r) => r.namespace.prefix),
    ["clean/"],
  );
  assert.equal(f.phase(), "complete");
  assert.equal(f.counts.seal, 1);
  assert.equal(f.counts.artifactWrites, 1);
  assert.equal(f.counts.targetWrites, syntheticObjects.length);
  assert.ok(f.counts.sourceLists >= 4 && f.counts.targetLists >= 4);
  assert.ok(f.counts.sourceReads >= 2 * syntheticObjects.length);
  assert.ok(f.counts.targetReads >= 2 * syntheticObjects.length);
  await reject(retained.check(), "GATE_REVOKED");
});

test("same operation reuses fixed owner/ciphertext and performs no repeat writes or seal", async (t) => {
  const f = await fixture(t);
  const first = await f.capture();
  const record = await f.options.repository.read(f.artifactRef);
  const counts = { ...f.counts };
  assert.deepEqual(await f.capture(), first);
  assert.deepEqual(await f.options.repository.read(f.artifactRef), record);
  assert.equal(f.counts.seal, counts.seal);
  assert.equal(f.counts.artifactWrites, counts.artifactWrites);
  assert.equal(f.counts.targetWrites, counts.targetWrites);
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM owners").get().n, 1);
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) AS n FROM operations").get().n,
    1,
  );
});

test("lost artifact, target, operation and owner acknowledgments require durable native receipts", async (t) => {
  for (const resource of ["artifact", "target", "operations", "owners"])
    await t.test(resource, async (t) => {
      const f = await fixture(t);
      f.flags.lostAck = resource;
      await f.capture();
      assert.equal(f.phase(), "complete");
      assert.equal(f.counts.receiptReads, 1);
      assert.equal(f.counts.seal, 1);
      assert.equal(f.counts.artifactWrites, 1);
      assert.equal(f.counts.targetWrites, syntheticObjects.length);
      assert.equal(
        f.sql.prepare("SELECT COUNT(*) AS n FROM receipts").get().n > 0,
        true,
      );
    });
});

test("missing or forged native receipt cannot be rescued by matching persisted bytes", async (t) => {
  for (const [flag, expected] of [
    ["omitReceipt", "PORT_FAILURE"],
    ["invalidReceipt", "CAPTURE_INCOMPLETE"],
    ["invalidRecoveredReceipt", "CAPTURE_INCOMPLETE"],
  ])
    await t.test(flag, async (t) => {
      const f = await fixture(t);
      f.flags[flag] = true;
      if (flag === "invalidRecoveredReceipt") f.flags.lostAck = "owners";
      await reject(f.capture(), expected);
      assert.notEqual(f.phase(), "complete");
      assert.equal(f.counts.targetWrites, 0);
      assert.equal(f.counts.receiptReads, flag === "invalidReceipt" ? 0 : 1);
    });
});

test("actual SQLite CAS conflict does not forge progress or dispatch object copies", async (t) => {
  const f = await fixture(t);
  f.flags.casConflict = true;
  await reject(f.capture(), "PORT_FAILURE");
  assert.equal(f.phase(), null);
  assert.equal(f.counts.artifactWrites, 0);
  assert.equal(f.counts.targetWrites, 0);
  const receipt = decode(
    f.sql.prepare("SELECT record FROM receipts").get().record,
  );
  assert.equal(receipt.outcome, "conflict");
});

test("partial copy resumes same operation from opened fixed artifact without replacing prior target", async (t) => {
  const f = await fixture(t);
  f.flags.failTargetKey = "assets/" + syntheticObjects[1][0];
  await reject(f.capture(), "PORT_FAILURE");
  assert.equal(f.phase(), "artifact_persisted");
  assert.equal(f.counts.targetWrites, 1);
  const persisted = await f.options.repository.read(f.artifactRef);
  f.flags.failTargetKey = null;
  await f.capture();
  assert.equal(f.phase(), "complete");
  assert.equal(f.counts.targetWrites, syntheticObjects.length);
  assert.equal(f.counts.seal, 1);
  assert.equal(f.counts.artifactWrites, 1);
  assert.deepEqual(await f.options.repository.read(f.artifactRef), persisted);
});

test("complete target loss or corruption fails without repair, including a changed operation ID", async (t) => {
  for (const mutation of ["missing", "wrong-bytes"])
    await t.test(mutation, async (t) => {
      const f = await fixture(t);
      await f.capture();
      const name = "assets/" + syntheticObjects[0][0];
      if (mutation === "missing") await f.targetBucket.delete(name);
      else await f.targetBucket.put(name, new Uint8Array([77]));
      const writes = f.counts.targetWrites;
      await reject(
        f.capture(),
        mutation === "missing" ? "RESTORE_MISMATCH" : "TARGET_NOT_EMPTY",
      );
      assert.equal(f.counts.targetWrites, writes);
      await reject(
        f.capture({}, { ...f.request, operationId: id() }),
        "ARTIFACT_MISMATCH",
      );
      assert.equal(f.counts.targetWrites, writes);
      assert.equal(f.counts.seal, 1);
    });
});

test("fixed ref ownership rejects foreign operation, changed scope and orphan ciphertext", async (t) => {
  const f = await fixture(t);
  await f.capture();
  await reject(
    f.capture({}, { ...f.request, operationId: id() }),
    "ARTIFACT_MISMATCH",
  );
  await reject(
    f.capture({}, { ...f.request, snapshotSha256: "d".repeat(64) }),
    "ARTIFACT_MISMATCH",
  );
  // Deliberate privileged tamper of the synthetic control store: a private
  // ciphertext with no corresponding unique owner must never be adopted.
  f.sql.prepare("DELETE FROM owners WHERE key=?").run(f.artifactRef);
  f.sql
    .prepare("DELETE FROM operations WHERE key=?")
    .run(f.request.operationId);
  await reject(f.capture(), "ARTIFACT_MISMATCH");
  assert.equal(f.counts.seal, 1);
  assert.equal(f.counts.targetWrites, syntheticObjects.length);
});

test("complete artifact owner prevents reconstruction when the operation journal disappears", async (t) => {
  for (const removeCiphertext of [false, true])
    await t.test(
      removeCiphertext
        ? "journal, target and ciphertext missing"
        : "journal and target missing",
      async (t) => {
        const f = await fixture(t);
        await f.capture();
        const owner = decode(
          await f.persistence.readArtifactOwner(f.artifactRef),
        );
        assert.equal(owner.phase, "complete");
        f.sql
          .prepare("DELETE FROM operations WHERE key=?")
          .run(f.request.operationId);
        await f.targetBucket.delete("assets/" + syntheticObjects[0][0]);
        if (removeCiphertext) await f.sourceBucket.delete(f.artifactRef);
        const writes = f.counts.targetWrites;
        await reject(f.capture(), "ARTIFACT_MISMATCH");
        assert.equal(f.phase(), null);
        assert.equal(f.counts.targetWrites, writes);
        assert.equal(f.counts.artifactWrites, 1);
        assert.equal(f.counts.seal, 1);
        assert.equal(
          await f.targetBucket.get("assets/" + syntheticObjects[0][0]),
          null,
        );
      },
    );
});

test("open epoch, changed epoch, lost lease and changed native source anchor deny completion", async (t) => {
  for (const mutation of ["open", "epoch", "lease", "anchor"])
    await t.test(mutation, async (t) => {
      const f = await fixture(t);
      if (mutation === "open")
        f.setControl("epoch", { ...f.readControl("epoch"), state: "open" });
      else
        f.flags.sourceReadHook = async () => {
          f.flags.sourceReadHook = null;
          if (mutation === "epoch")
            f.setControl("epoch", {
              ...f.readControl("epoch"),
              revision: id(),
            });
          if (mutation === "lease")
            f.sql.prepare("DELETE FROM lease WHERE singleton=1").run();
          if (mutation === "anchor")
            f.changeLease((state) => ({
              ...state,
              sourceAnchor: {
                ...state.sourceAnchor,
                revision: "synthetic-inventory-generation:2",
              },
            }));
        };
      await reject(
        f.capture(),
        mutation === "lease"
          ? "GATE_REVOKED"
          : mutation === "anchor"
            ? "ARTIFACT_MISMATCH"
            : "OPEN_OR_CHANGED_EPOCH",
      );
      assert.notEqual(f.phase(), "complete");
      assert.equal(f.counts.targetWrites, 0);
    });
});

test("resumed operation rejects changed native generation independently of unchanged version labels", async (t) => {
  const f = await fixture(t);
  f.flags.failTargetKey = "assets/" + syntheticObjects[1][0];
  await reject(f.capture(), "PORT_FAILURE");
  f.flags.failTargetKey = null;
  f.setControl("anchor", {
    ...f.readControl("anchor"),
    revision: "synthetic-inventory-generation:2",
  });
  await reject(f.capture(), "ARTIFACT_MISMATCH");
  assert.equal(f.counts.targetWrites, 1);
  assert.equal(f.counts.seal, 1);
});

test("full inventories and actual bytes reject source drift, late objects and version drift", async (t) => {
  for (const mutation of [
    "source-bytes",
    "late-source",
    "late-target",
    "source-version",
    "target-version",
  ])
    await t.test(mutation, async (t) => {
      const f = await fixture(t);
      if (mutation === "source-bytes") f.flags.sourceBadBytes = true;
      if (mutation === "source-version")
        f.flags.sourceVersion = "changed-source-label";
      if (mutation === "target-version")
        f.flags.targetVersion = "changed-target-label";
      if (mutation === "late-source")
        f.flags.sourceListHook = async () => {
          if (f.counts.sourceLists === 3)
            await f.sourceBucket.put(
              "original/late-unrelated",
              new Uint8Array([8]),
            );
        };
      if (mutation === "late-target")
        f.flags.targetListHook = async () => {
          if (f.counts.targetLists === 2)
            await f.targetBucket.put(
              "assets/late-unrelated",
              new Uint8Array([8]),
            );
        };
      await reject(
        f.capture(),
        mutation === "source-bytes"
          ? "RESTORE_MISMATCH"
          : mutation.startsWith("late-")
            ? "ARTIFACT_MISMATCH"
            : "OPEN_OR_CHANGED_EPOCH",
      );
      assert.notEqual(f.phase(), "complete");
    });
});

test("persisted ciphertext corruption and wrong AAD are rejected before any repair or reseal", async (t) => {
  for (const mutation of ["ciphertext", "aad"])
    await t.test(mutation, async (t) => {
      const f = await fixture(t);
      await f.capture();
      const object = await f.sourceBucket.get(f.artifactRef);
      const content = new Uint8Array(await object.arrayBuffer());
      const customMetadata = { ...object.customMetadata };
      if (mutation === "ciphertext") content[content.length - 1] ^= 1;
      else customMetadata.aadSha256 = "e".repeat(64);
      await f.sourceBucket.put(f.artifactRef, content, {
        httpMetadata: object.httpMetadata,
        customMetadata,
      });
      await reject(
        f.capture(),
        mutation === "ciphertext" ? "CAPTURE_INCOMPLETE" : "ARTIFACT_MISMATCH",
      );
      assert.equal(f.counts.seal, 1);
      assert.equal(f.counts.targetWrites, syntheticObjects.length);
    });
});

test("explicit native authority, independent physical scopes and bounded capture are required", async (t) => {
  const f = await fixture(t);
  invalid(() => f.producer({ consistency: undefined }));
  invalid(() => f.producer({ additionalResources: undefined }));
  invalid(() =>
    f.producer({
      persistence: { ...f.options.persistence, readArtifactOwner: undefined },
    }),
  );
  invalid(
    () =>
      f.producer({ target: { ...f.options.target, reader: f.options.source } }),
    "RESOURCE_ALIAS",
  );
  invalid(
    () =>
      f.producer({
        repository: {
          ...f.options.repository,
          identity: {
            ...f.targetIdentity,
            namespace: f.options.repository.identity.namespace,
          },
        },
      }),
    "RESOURCE_ALIAS",
  );
  invalid(
    () =>
      f.producer({
        additionalResources: [
          { role: "target-originals", identity: f.sourceIdentity },
        ],
      }),
    "RESOURCE_ALIAS",
  );
  invalid(() => f.producer({ artifactRef: "outside/fixed.protected" }));
  await reject(
    f.capture({
      consistency: {
        identity: f.controlIdentity,
        async withExclusiveScope(scope, scopeHash, work) {
          return work({ verify: true });
        },
      },
    }),
    "INVALID_PORT",
  );
  for (const name of [
    "maxObjects",
    "maxObjectBytes",
    "maxTotalBytes",
    "maxPlaintextBytes",
    "maxArtifactBytes",
    "maxJournalBytes",
  ])
    await reject(
      f.capture({ limits: { ...limits, [name]: 1 } }),
      "CAPTURE_LIMIT",
    );
  assert.equal(f.counts.targetWrites, 0);
});

test("unrelated existing target keys are never overwritten or silently omitted", async (t) => {
  const f = await fixture(t);
  const name = "assets/unrelated-private-existing";
  const original = new Uint8Array([4, 7, 9]);
  await f.targetBucket.put(name, original);
  await reject(f.capture(), "TARGET_NOT_EMPTY");
  assert.deepEqual(
    new Uint8Array(await (await f.targetBucket.get(name)).arrayBuffer()),
    original,
  );
  assert.equal(f.counts.targetWrites, 0);
  assert.equal(f.phase(), "artifact_persisted");
});

test("native SQLite owner excludes a second holder across the whole root callback", async (t) => {
  const f = await fixture(t);
  await f.producer().withSession(f.request, async (port, session) => {
    await port.capture(f.request.snapshotSha256);
    await reject(
      f
        .producer()
        .withSession(f.request, async () =>
          assert.fail("second owner dispatched"),
        ),
      "GATE_REVOKED",
    );
    await session.check();
    const observer = new DatabaseSync(f.databasePath);
    try {
      assert.equal(
        observer.prepare("SELECT COUNT(*) AS n FROM lease").get().n,
        1,
      );
    } finally {
      observer.close();
    }
  });
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM lease").get().n, 0);
});

test("exclusive producer session cannot be forged or used after scope release", async (t) => {
  const f = await fixture(t);
  let captured;
  await reject(
    api.assertActiveLegacyAssetsProducerSession({ async check() {} }),
    "GATE_REVOKED",
  );
  await f.producer().withSession(f.request, async (_port, session) => {
    captured = session;
    await api.assertActiveLegacyAssetsProducerSession(session);
    await reject(
      api.assertActiveLegacyAssetsProducerSession({ ...session }),
      "GATE_REVOKED",
    );
  });
  await reject(
    api.assertActiveLegacyAssetsProducerSession(captured),
    "GATE_REVOKED",
  );
});

test("restore quarantine runs only inside the matching live exclusive session", async (t) => {
  const f = await fixture(t),
    db = sqliteD1(),
    owner = id();
  t.after(() => db.db.close());
  db.db.exec(
    "CREATE TABLE auth_users(id TEXT PRIMARY KEY); CREATE TABLE material_intakes(intake_id TEXT PRIMARY KEY,owner_id TEXT,payload TEXT); CREATE TABLE material_ocr_artifacts(owner_id TEXT,byte_length INTEGER,created_at TEXT); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER)",
  );
  db.db.exec(
    fs
      .readFileSync(
        path.join(app, "cloud/migrations/0011-release-maintenance.sql"),
        "utf8",
      )
      .split("CREATE UNIQUE INDEX owner_rollback_revoke_once")[0],
  );
  db.db.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/stage2-drafts/0024-large-upload.sql"),
      "utf8",
    ),
  );
  db.db.prepare("INSERT INTO auth_users VALUES(?)").run(owner);
  db.db
    .prepare("INSERT INTO study_writer_lease VALUES('study',?,?)")
    .run("synthetic-restore", Date.now() + 600000);
  const epoch = f.readControl("epoch");
  api.bindReleaseMaintenance(db, {
    mode: "isolated-development",
    syntheticAccountIds: [owner],
    deploymentRevision: epoch.deploymentRevision,
  });
  const controller = api.createReleaseMaintenanceController(db),
    authority = controller.authorize();
  await controller.initialize(authority, {
    operationId: id(),
    revision: epoch.revision,
    state: "closed",
    manifestHash: epoch.manifestHash,
  });
  const state = api.recordMultipartStarted(
    api.createLargeUploadState({
      ownerId: owner,
      operationId: id(),
      requestHash: "a".repeat(64),
      originalSha256: "b".repeat(64),
      filename: "synthetic.pdf",
      courseId: id(),
      generateExercises: false,
      reviewBeforeArchive: true,
      createdAt: new Date().toISOString(),
      byteLength: 3,
    }),
    "old-upload",
  );
  db.db
    .prepare("INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)")
    .run(
      owner,
      state.operationId,
      state.requestHash,
      state.revision,
      state.state,
      JSON.stringify(state),
    );
  const completedBytes = Uint8Array.of(1, 2, 3),
    completedSha = hash(completedBytes);
  const completed = api.validateLargeUploadState({
    ...state,
    operationId: id(),
    revision: id(),
    attemptId: id(),
    originalSha256: completedSha,
    state: "complete",
    parts: [
      { partNumber: 1, byteLength: 3, sha256: completedSha, etag: "synthetic" },
    ],
  });
  db.db
    .prepare("INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)")
    .run(
      owner,
      completed.operationId,
      completed.requestHash,
      completed.revision,
      completed.state,
      JSON.stringify(completed),
    );
  const published = api.validateLargeUploadState({
    ...completed,
    operationId: id(),
    revision: id(),
    attemptId: id(),
    state: "published",
    publishedIntakeId: id(),
  });
  db.db
    .prepare("INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)")
    .run(
      owner,
      published.operationId,
      published.requestHash,
      published.revision,
      published.state,
      JSON.stringify(published),
    );
  const publishedId = await api.largeUploadOriginalId({
    ownerId: owner,
    operationId: published.operationId,
    attemptId: published.attemptId,
    uploadId: published.uploadId,
    byteLength: published.byteLength,
    originalSha256: published.originalSha256,
  });
  db.db.prepare("INSERT INTO material_intakes VALUES(?,?,?)").run(
    published.publishedIntakeId,
    owner,
    JSON.stringify({
      original: {
        ownerId: owner,
        originalId: publishedId,
        serverSha256: completedSha,
        privateStorageKey: `original/large/${owner}/${publishedId}`,
      },
    }),
  );
  const fence = await api.createLargeUploadRestoreDbFence({
    db,
    authority,
    epoch,
    leaseOwner: "synthetic-restore",
    async authorizationChecks() {
      return [{ sql: "SELECT 1", bindings: [] }];
    },
  });
  const isolated = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: { ORIGINALS: `isolated-originals-${id()}` },
    r2Persist: false,
  });
  t.after(() => isolated.dispose());
  const originalsBucket = await isolated.getR2Bucket("ORIGINALS");
  const originalIdentity = {
    resourceId: `r2:synthetic:complete-target:${id()}`,
    handle: originalsBucket,
  };
  const databaseIdentity = {
    resourceId: "sqlite:synthetic:restore-target",
    handle: db,
  };
  const target = {
    databaseResourceId: databaseIdentity.resourceId,
    originals: {
      resourceId: originalIdentity.resourceId,
      namespace: null,
      bucket: originalsBucket,
    },
  };
  let retained;
  await f
    .producer({
      additionalResources: [
        { role: "target-database", identity: databaseIdentity },
        { role: "target-originals", identity: originalIdentity },
      ],
    })
    .withSession(f.request, async (_port, session) => {
      retained = session;
      await assert.rejects(
        fence.verifyOriginalsInExclusiveScope(session, {
          ...target,
          databaseResourceId: "wrong-target",
        }),
      );
      await assert.rejects(
        fence.verifyOriginalsInExclusiveScope(session, {
          ...target,
          originals: {
            ...target.originals,
            namespace: { prefix: "original/", evidenceRef: "partial" },
          },
        }),
      );
      await assert.rejects(
        fence.verifyOriginalsInExclusiveScope(session, {
          ...target,
          originals: { ...target.originals, bucket: f.targetBucket },
        }),
      );
      assert.equal(
        (await fence.repository.read(owner, state.operationId)).revision,
        state.revision,
      );
      await assert.rejects(
        fence.verifyOriginalsInExclusiveScope(session, target),
      );
      const key = `upload-staging/${owner}/${completed.operationId}/${completed.attemptId}`;
      await originalsBucket.put(key, Uint8Array.of(9, 9, 9));
      await assert.rejects(
        fence.verifyOriginalsInExclusiveScope(session, target),
      );
      assert.equal(
        (await fence.repository.read(owner, state.operationId)).revision,
        state.revision,
      );
      await originalsBucket.put(key, completedBytes);
      await assert.rejects(
        fence.verifyOriginalsInExclusiveScope(session, target),
      );
      await originalsBucket.put(
        `original/large/${owner}/${publishedId}`,
        completedBytes,
      );
      const correct = db.db
        .prepare("SELECT payload FROM material_intakes WHERE intake_id=?")
        .get(published.publishedIntakeId).payload;
      const forged = JSON.parse(correct);
      forged.original.privateStorageKey = `original/large/${id()}/${publishedId}`;
      db.db
        .prepare("UPDATE material_intakes SET payload=? WHERE intake_id=?")
        .run(JSON.stringify(forged), published.publishedIntakeId);
      await assert.rejects(
        fence.verifyOriginalsInExclusiveScope(session, target),
      );
      assert.equal(
        (await fence.repository.read(owner, state.operationId)).revision,
        state.revision,
      );
      db.db
        .prepare("UPDATE material_intakes SET payload=? WHERE intake_id=?")
        .run(correct, published.publishedIntakeId);
      assert.deepEqual(
        await fence.verifyOriginalsInExclusiveScope(session, target),
        {
          restartRequired: 1,
          verifiedOriginals: 2,
          grantsProductionAdmission: false,
        },
      );
    });
  await assert.rejects(
    fence.verifyOriginalsInExclusiveScope(retained, target),
    { code: "GATE_REVOKED" },
  );
});

test("session check returns the exact durable native witness bytes and their original hash", async (t) => {
  const f = await fixture(t);
  f.flags.nonCanonicalFence = true;
  await f.producer().withSession(f.request, async (port, session) => {
    const witness = await session.check();
    const actual = f.sql
      .prepare("SELECT record,sha256 FROM lease WHERE singleton=1")
      .get();
    assert.deepEqual(witness.recordBytes, Uint8Array.from(actual.record));
    assert.equal(witness.sha256, actual.sha256);
    assert.equal(hash(witness.recordBytes), witness.sha256);
    assert.notEqual(hash(encode(decode(witness.recordBytes))), witness.sha256);
    await port.capture(f.request.snapshotSha256);
  });
  assert.equal(f.phase(), "complete");
});

test("parallel root session mutations are serialized with contiguous native receipt sequences", async (t) => {
  const f = await fixture(t);
  await f.producer().withSession(f.request, async (port, session) => {
    const records = [
      encode({ fixture: "first root record" }),
      encode({ fixture: "second root record" }),
    ];
    await Promise.all(
      records.map((record, index) =>
        session.mutate(
          {
            writeId: `aggregate:parallel-${index}`,
            resourceId: f.controlIdentity.resourceId,
            namespace: null,
            requestHash: hash(record),
            condition: "cas",
          },
          async () => {
            // The native fixture asserts that dispatches never overlap while the
            // producer owns a single sequence and durable receipt chain.
            await Promise.resolve();
            return f.aggregateCAS(`parallel-${index}`, null, record);
          },
        ),
      ),
    );
    const receipts = f.sql
      .prepare("SELECT record FROM receipts ORDER BY write_id")
      .all()
      .map((row) => decode(row.record));
    assert.deepEqual(
      receipts.map((receipt) => [
        receipt.beforeSequence,
        receipt.afterSequence,
      ]),
      [
        [0, 1],
        [1, 2],
      ],
    );
    assert.equal(
      f.sql.prepare("SELECT COUNT(*) AS n FROM aggregates").get().n,
      2,
    );
    await port.capture(f.request.snapshotSha256);
  });
  assert.equal(f.phase(), "complete");
});

test("retained coverage ports and delayed guarded writes are revoked before native release", async (t) => {
  const f = await fixture(t);
  let retainedPort, retainedSession, resume;
  let entered;
  const enteredPromise = new Promise((resolve) => {
    entered = resolve;
  });
  const pause = new Promise((resolve) => {
    resume = resolve;
  });
  let lateDispatches = 0,
    delayed;
  await f.producer().withSession(f.request, async (port, session) => {
    retainedPort = port;
    retainedSession = session;
    delayed = session.run(async () => {
      entered();
      await pause;
      return session.run(async () => {
        lateDispatches++;
      });
    });
    await enteredPromise;
  });
  const counts = { ...f.counts };
  for (const promise of [
    retainedPort.source.list(),
    retainedPort.source.read(syntheticObjects[0][0]),
    retainedPort.target.list(),
    retainedPort.repository.read(f.artifactRef),
    retainedPort.epoch(),
    retainedPort.crypto.seal(new Uint8Array([1]), new Uint8Array()),
    retainedPort.capture(f.request.snapshotSha256),
    retainedSession.check(),
    retainedSession.mutate(
      {
        writeId: "late:create",
        resourceId: f.controlIdentity.resourceId,
        namespace: null,
        requestHash: "a".repeat(64),
        condition: "cas",
      },
      async () => {
        lateDispatches++;
      },
    ),
  ])
    await reject(promise, "GATE_REVOKED");
  resume();
  await reject(delayed, "GATE_REVOKED");
  assert.equal(lateDispatches, 0);
  assert.deepEqual(f.counts, counts);
});
