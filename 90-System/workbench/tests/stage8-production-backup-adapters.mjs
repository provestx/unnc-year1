// Disposable independent local D1/R2 resources, synthetic data and an ephemeral key only.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage8-adapters-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [
    path.join(app, "cloud/production-backup.ts"),
    path.join(app, "cloud/production-backup-adapters.ts"),
    path.join(app, "cloud/production-backup-original-resolver.ts"),
  ],
  outdir: temp,
  bundle: true,
  splitting: true,
  platform: "node",
  format: "esm",
  outExtension: { ".js": ".mjs" },
});
const api = await import(
  pathToFileURL(path.join(temp, "production-backup.mjs"))
);
const adapters = await import(
  pathToFileURL(path.join(temp, "production-backup-adapters.mjs"))
);
const {
  createAuthenticatedOriginalResolver,
  createAuthenticatedOriginalVerifierFactory,
} = await import(
  pathToFileURL(path.join(temp, "production-backup-original-resolver.mjs"))
);
const sourceRevision = "ea4ecf991f31c244a8bb6353e3bb3d2e6b38df3a";
const canonical = api.productionBackupCanonicalJson;
const bytes = (value) => new TextEncoder().encode(canonical(value));
const hash = (value) => createHash("sha256").update(value).digest("hex");
const reject = (promise, code) =>
  assert.rejects(promise, (error) => error.code === code);
const invalid = (construct) =>
  assert.throws(construct, (error) => error.code === "INVALID_PORT");
const originalKey = "original/synthetic/source";
const unreferencedKey = "original/synthetic/unreferenced";
const cleanKey = "clean/synthetic/source";
const originalBytes = new Uint8Array([0, 255, 17, 128, 1, 2, 3]);
const cleanBytes = new TextEncoder().encode("SYNTHETIC_净副本_only");
const unreferencedBytes = new Uint8Array([8, 9]);
const privateHttp = {
  contentType: "application/octet-stream",
  contentLanguage: "en",
  contentDisposition: 'attachment; filename="synthetic.bin"',
  contentEncoding: "identity",
  cacheControl: "private, no-store",
  cacheExpiry: new Date("2030-01-01T00:00:00.000Z"),
};
const objectOptions = {
  httpMetadata: privateHttp,
  customMetadata: { audience: "private", fixture: "synthetic-only" },
};
const d1Limits = {
  maxTables: 32,
  maxRows: 100,
  maxSchemaEntries: 64,
  maxDatabaseBytes: 128 * 1024,
  pageRows: 1,
};
const storageLimits = {
  maxObjects: 16,
  maxObjectBytes: 4096,
  maxTotalBytes: 8192,
  maxPages: 16,
  pageSize: 1,
};
const repositoryLimits = {
  maxArtifactBytes: 256 * 1024,
  maxPlaintextBytes: 128 * 1024,
};

function bucketView(bucket, overrides = {}) {
  return {
    list: bucket.list.bind(bucket),
    get: bucket.get.bind(bucket),
    head: bucket.head.bind(bucket),
    put: bucket.put.bind(bucket),
    delete: bucket.delete.bind(bucket),
    ...overrides,
  };
}

function referenceProjector(snapshot) {
  const rows = (name) =>
    snapshot.tables.find((table) => table.name === name)?.rows ?? [];
  return {
    objectReferences: [
      ...rows("material_originals").map((row) => ({
        store: "originals",
        key: row.object_key,
        sha256: row.sha256,
      })),
      ...rows("material_clean").map((row) => ({
        store: "clean",
        key: row.object_key,
        sha256: row.sha256,
      })),
    ],
    jobReferences: rows("durable_outbox").map((row) => row.id),
  };
}

function jobProjector({ table, rows }) {
  return rows.map((row) => ({
    id: row.id,
    state: row.state,
    attempt: row.attempt,
    operationId: row.operation_id,
    requestHash: row.request_hash,
    payloadBytes: new TextEncoder().encode(row.payload),
    rowReferences: [{ table, sha256: hash(bytes(row)) }],
    objectReferences: [
      { store: "originals", key: originalKey, sha256: hash(originalBytes) },
    ],
  }));
}

async function fixture(t) {
  const id = crypto.randomUUID();
  const counts = { outbound: 0, targetRestores: 0 };
  function resources(side) {
    const mf = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('synthetic only')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      d1Databases: { DB: `stage8-adapters-${side}-${id}` },
      d1Persist: false,
      r2Buckets: {
        ORIGINALS: `stage8-adapters-${side}-original-${id}`,
        CLEAN: `stage8-adapters-${side}-clean-${id}`,
      },
      r2Persist: false,
      outboundService() {
        counts.outbound++;
        throw Error("External adapter calls forbidden");
      },
    });
    t.after(() => mf.dispose());
    return mf;
  }
  const sourceMf = resources("source");
  const targetMf = resources("target");
  const sourceDb = await sourceMf.getD1Database("DB");
  const targetDb = await targetMf.getD1Database("DB");
  const originals = await sourceMf.getR2Bucket("ORIGINALS");
  const clean = await sourceMf.getR2Bucket("CLEAN");
  const targetOriginals = await targetMf.getR2Bucket("ORIGINALS");
  const targetClean = await targetMf.getR2Bucket("CLEAN");
  for (const sql of [
    "CREATE TABLE fence(singleton INTEGER PRIMARY KEY,state TEXT NOT NULL,revision TEXT NOT NULL,manifest_hash TEXT NOT NULL,deployment_revision TEXT NOT NULL)",
    "CREATE TABLE material_originals(id TEXT PRIMARY KEY,object_key TEXT NOT NULL,sha256 TEXT NOT NULL)",
    "CREATE TABLE material_clean(id TEXT PRIMARY KEY,original_id TEXT NOT NULL REFERENCES material_originals(id),object_key TEXT NOT NULL,sha256 TEXT NOT NULL)",
    "CREATE TABLE durable_outbox(id TEXT PRIMARY KEY,state TEXT NOT NULL,attempt INTEGER NOT NULL,operation_id TEXT NOT NULL,request_hash TEXT NOT NULL,payload TEXT NOT NULL,original_id TEXT REFERENCES material_originals(id))",
    "CREATE TABLE private_blob(id TEXT PRIMARY KEY,payload BLOB NOT NULL)",
    // The child sorts before its parent: restore must respect foreign keys.
    "CREATE TABLE future_parent(id INTEGER PRIMARY KEY,payload BLOB NOT NULL)",
    "CREATE TABLE future_child(id TEXT PRIMARY KEY,parent_id INTEGER NOT NULL REFERENCES future_parent(id),metric REAL NOT NULL,note TEXT,optional_value TEXT)",
    "CREATE INDEX future_child_parent_idx ON future_child(parent_id)",
    "CREATE VIEW future_visible AS SELECT c.id,c.metric,p.payload FROM future_child c JOIN future_parent p ON c.parent_id=p.id",
    "CREATE TRIGGER future_child_guard BEFORE INSERT ON future_child WHEN NEW.parent_id<0 BEGIN SELECT RAISE(ABORT,'synthetic invalid parent'); END",
  ])
    await sourceDb.prepare(sql).run();
  const closedRevision = crypto.randomUUID();
  const manifestHash = hash(bytes("synthetic manifest"));
  await sourceDb
    .prepare("INSERT INTO fence VALUES(1,'closed',?,?,?)")
    .bind(closedRevision, manifestHash, "stage8-synthetic")
    .run();
  await sourceDb
    .prepare("INSERT INTO material_originals VALUES('original',?,?)")
    .bind(originalKey, hash(originalBytes))
    .run();
  await sourceDb
    .prepare("INSERT INTO material_clean VALUES('clean','original',?,?)")
    .bind(cleanKey, hash(cleanBytes))
    .run();
  await sourceDb
    .prepare("INSERT INTO private_blob VALUES('blob',?)")
    .bind(new Uint8Array([0, 255, 65]))
    .run();
  for (const [parentId, value] of [
    [1, new Uint8Array([0, 255, 65])],
    [2, new Uint8Array([])],
  ])
    await sourceDb
      .prepare("INSERT INTO future_parent VALUES(?,?)")
      .bind(parentId, value)
      .run();
  for (const [childId, parentId, metric, note] of [
    ["child-a", 1, 1.25, "SYNTHETIC_未来全行_😀"],
    ["child-b", 2, -2.5, null],
  ])
    await sourceDb
      .prepare("INSERT INTO future_child VALUES(?,?,?,?,NULL)")
      .bind(childId, parentId, metric, note)
      .run();
  for (const [jobId, state, attempt] of [
    ["job-pending", "pending", 0],
    ["job-flight", "in-flight", 2],
  ])
    await sourceDb
      .prepare("INSERT INTO durable_outbox VALUES(?,?,?,?,?,?,'original')")
      .bind(
        jobId,
        state,
        attempt,
        crypto.randomUUID(),
        hash(bytes(jobId)),
        canonical({
          intakeId: "synthetic-intake",
          kind: "parse",
          uncertain: state === "in-flight",
        }),
      )
      .run();
  await originals.put(originalKey, originalBytes, objectOptions);
  await originals.put(unreferencedKey, unreferencedBytes, objectOptions);
  await clean.put(cleanKey, cleanBytes, objectOptions);
  const dbConfig = (db, side) => ({
    db,
    resourceId: `d1:${side}:${id}`,
    limits: d1Limits,
    referenceProjector,
  });
  const jobsConfig = (db, side) => ({
    db,
    resourceId: `d1:${side}:${id}:outbox`,
    table: "durable_outbox",
    limits: { maxRows: 100, maxJobs: 100, maxBytes: 32768, pageRows: 1 },
    jobProjector,
  });
  const storageConfig = (bucket, side, store) => ({
    bucket,
    resourceId: `r2:${side}:${store}:${id}`,
    prefix: store === "originals" ? "original/" : "clean/",
    scope: "prefix",
    evidenceRef: `synthetic:inventory:${side}:${store}`,
    limits: storageLimits,
  });
  const originalPort = adapters.createR2BackupStoragePort(
    storageConfig(originals, "source", "originals"),
  );
  const database = adapters.createD1BackupPort(dbConfig(targetDb, "target"));
  const restore = database.restore;
  const targetDatabase = {
    ...database,
    async restore(image, gate) {
      counts.targetRestores++;
      await restore(image, gate);
    },
  };
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const sealerConfig = {
    key,
    limits: {
      maxPlaintextBytes: 128 * 1024,
      maxCiphertextBytes: 256 * 1024,
      maxAadBytes: 8192,
    },
  };
  const sealer = adapters.createWebCryptoBackupSealer(sealerConfig);
  // Reuse an existing source bucket; the artifact is outside collected prefixes.
  const repositoryConfig = {
    bucket: originals,
    resourceId: `r2:source:originals:${id}`,
    prefix: "artifacts/",
    evidenceRef: "synthetic:inventory:existing-local-r2",
    limits: repositoryLimits,
  };
  const repository =
    adapters.createR2ProtectedArtifactRepository(repositoryConfig);
  const ref = "artifacts/synthetic/fixed.backup";
  const options = {
    epoch: {
      async read() {
        const row = await sourceDb
          .prepare("SELECT * FROM fence WHERE singleton=1")
          .first();
        return {
          state: row.state,
          revision: row.revision,
          manifestHash: row.manifest_hash,
          deploymentRevision: row.deployment_revision,
        };
      },
    },
    source: {
      database: adapters.createD1BackupPort(dbConfig(sourceDb, "source")),
      originals: originalPort,
      clean: adapters.createR2BackupStoragePort(
        storageConfig(clean, "source", "clean"),
      ),
      jobs: adapters.createDurableOutboxBackupPort(
        jobsConfig(sourceDb, "source"),
      ),
    },
    target: {
      database: targetDatabase,
      originals: adapters.createR2BackupStoragePort(
        storageConfig(targetOriginals, "target", "originals"),
      ),
      clean: adapters.createR2BackupStoragePort(
        storageConfig(targetClean, "target", "clean"),
      ),
      jobs: adapters.createDurableOutboxBackupPort(
        jobsConfig(targetDb, "target"),
      ),
    },
    artifact: { ref, repository, crypto: sealer },
  };
  t.after(() => assert.equal(counts.outbound, 0));
  return {
    options,
    expected: { sourceRevision, closedRevision, manifestHash },
    sourceDb,
    targetDb,
    originals,
    clean,
    targetOriginals,
    targetClean,
    counts,
    key,
    sealer,
    sealerConfig,
    repository,
    repositoryConfig,
    ref,
    dbConfig,
    jobsConfig,
    storageConfig,
  };
}

async function artifactRecord(f, value = "SYNTHETIC_private_artifact") {
  const plaintext = bytes(value);
  const aad = bytes({ purpose: "synthetic adapter test" });
  const ciphertext = await f.sealer.seal(plaintext, aad);
  return {
    ciphertext,
    metadata: {
      format: "unnc-protected-backup-v1",
      ciphertextSha256: hash(ciphertext),
      ciphertextBytes: ciphertext.byteLength,
      plaintextSha256: hash(plaintext),
      plaintextBytes: plaintext.byteLength,
      aadSha256: hash(aad),
    },
  };
}

async function targetIsEmpty(f) {
  const image = await f.options.target.database.capture();
  assert.equal(image.tables.length, 0);
  assert.deepEqual(await f.options.target.originals.list(), []);
  assert.deepEqual(await f.options.target.clean.list(), []);
  assert.deepEqual(await f.options.target.jobs.capture(), []);
  assert.equal(f.counts.targetRestores, 0);
}

test("D1 enumeration captures unknown tables, full canonical rows, BLOBs and schema objects", async (t) => {
  const f = await fixture(t);
  const image = await f.options.source.database.capture();
  assert.equal(image.tables.length, 7);
  assert.equal(
    image.tables.reduce((sum, table) => sum + table.rowCount, 0),
    10,
  );
  assert.equal(image.foreignKeyViolations, 0);
  const schema = JSON.parse(new TextDecoder().decode(image.schemaBytes));
  for (const [type, name] of [
    ["index", "future_child_parent_idx"],
    ["view", "future_visible"],
    ["trigger", "future_child_guard"],
  ])
    assert.ok(schema.some((row) => row.type === type && row.name === name));
  const parent = image.tables.find((table) => table.name === "future_parent");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(parent.rowsBytes)), [
    { id: 1, payload: { blob: [0, 255, 65] } },
    { id: 2, payload: { blob: [] } },
  ]);
  const child = image.tables.find((table) => table.name === "future_child");
  assert.deepEqual(child.columns, [
    "id",
    "parent_id",
    "metric",
    "note",
    "optional_value",
  ]);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(child.rowsBytes)), [
    {
      id: "child-a",
      parent_id: 1,
      metric: 1.25,
      note: "SYNTHETIC_未来全行_😀",
      optional_value: null,
    },
    {
      id: "child-b",
      parent_id: 2,
      metric: -2.5,
      note: null,
      optional_value: null,
    },
  ]);
  assert.deepEqual(image.jobReferences, ["job-flight", "job-pending"]);
  const jobs = await f.options.source.jobs.capture();
  assert.deepEqual(
    jobs.map(({ id, state, attempt }) => ({ id, state, attempt })),
    [
      { id: "job-flight", state: "in-flight", attempt: 2 },
      { id: "job-pending", state: "pending", attempt: 0 },
    ],
  );
  for (const job of jobs) {
    assert.match(job.operationId, /^[a-f0-9-]{36}$/);
    assert.match(job.requestHash, /^[a-f0-9]{64}$/);
    assert.equal(
      JSON.parse(new TextDecoder().decode(job.payloadBytes)).uncertain,
      job.state === "in-flight",
    );
    const row = await f.sourceDb
      .prepare("SELECT * FROM durable_outbox WHERE id=?")
      .bind(job.id)
      .first();
    assert.deepEqual(job.rowReferences, [
      { table: "durable_outbox", sha256: hash(bytes(row)) },
    ]);
  }
});

test("R2 capture follows actual pagination and includes unreferenced bytes and private metadata", async (t) => {
  const f = await fixture(t);
  let pages = 0;
  const bucket = bucketView(f.originals, {
    async list(options) {
      pages++;
      return f.originals.list(options);
    },
  });
  const port = adapters.createR2BackupStoragePort(
    f.storageConfig(bucket, "source", "originals"),
  );
  const objects = await port.list();
  assert.equal(pages, 2);
  assert.deepEqual(
    objects.map((object) => object.key),
    [originalKey, unreferencedKey],
  );
  for (const [object, content] of [
    [objects[0], originalBytes],
    [objects[1], unreferencedBytes],
  ]) {
    assert.equal(object.bytes, content.byteLength);
    assert.equal(object.sha256, hash(content));
    assert.deepEqual(await port.read(object.key), content);
    assert.deepEqual(object.metadata, {
      http: {
        ...privateHttp,
        cacheExpiry: privateHttp.cacheExpiry.toISOString(),
      },
      custom: objectOptions.customMetadata,
    });
  }
  assert.equal(await port.read("original/synthetic/missing"), null);
});

test("adapter constructors reject unsafe configuration and prefix escapes before IO", async (t) => {
  const f = await fixture(t);
  for (const prefix of [
    "",
    "/original/",
    "../original/",
    "original/../",
    "original",
    "original\\bad/",
    "original/\u0000/",
  ])
    invalid(() =>
      adapters.createR2BackupStoragePort({
        ...f.storageConfig(f.originals, "source", "originals"),
        prefix,
      }),
    );
  invalid(() =>
    adapters.createR2BackupStoragePort({
      ...f.storageConfig(f.originals, "source", "originals"),
      scope: "bucket",
    }),
  );
  for (const prefix of ["", "/artifacts/", "artifacts/../", "artifacts"])
    invalid(() =>
      adapters.createR2ProtectedArtifactRepository({
        ...f.repositoryConfig,
        prefix,
      }),
    );
  for (const construct of [
    adapters.createD1BackupPort,
    adapters.createDurableOutboxBackupPort,
    adapters.createR2BackupStoragePort,
    adapters.createR2ProtectedArtifactRepository,
    adapters.createWebCryptoBackupSealer,
  ])
    invalid(() => construct(undefined));
  for (const [construct, config] of [
    [adapters.createD1BackupPort, f.dbConfig(f.sourceDb, "source")],
    [
      adapters.createDurableOutboxBackupPort,
      f.jobsConfig(f.sourceDb, "source"),
    ],
    [
      adapters.createR2BackupStoragePort,
      f.storageConfig(f.originals, "source", "originals"),
    ],
    [adapters.createR2ProtectedArtifactRepository, f.repositoryConfig],
  ])
    for (const resourceId of [undefined, null, 123, Object("r2:synthetic")])
      invalid(() => construct({ ...config, resourceId }));
  for (const table of ["durable_outbox;DROP TABLE fence", "../outbox", ""])
    invalid(() =>
      adapters.createDurableOutboxBackupPort({
        ...f.jobsConfig(f.sourceDb, "source"),
        table,
      }),
    );
  for (const key of [
    "clean/synthetic/source",
    "original/",
    "original/../outside",
    "original/bad\\key",
    "original/\u0000",
  ])
    await assert.rejects(f.options.source.originals.read(key));
  for (const ref of [
    "outside/fixed",
    "artifacts/",
    "artifacts/../outside",
    "artifacts/bad\\key",
    "artifacts/\u0000",
  ])
    await assert.rejects(f.repository.read(ref));
  await targetIsEmpty(f);
});

test("D1 and durable outbox limits reject incomplete capture and a revoked gate prevents restoration", async (t) => {
  const f = await fixture(t);
  const image = await f.options.source.database.capture();
  for (const limits of [
    { maxTables: 1 },
    { maxRows: 1 },
    { maxSchemaEntries: 1 },
    { maxDatabaseBytes: 1 },
  ])
    await reject(
      adapters
        .createD1BackupPort({
          ...f.dbConfig(f.sourceDb, "source"),
          limits: { ...d1Limits, ...limits },
        })
        .capture(),
      "CAPTURE_INCOMPLETE",
    );
  for (const limits of [{ maxRows: 1 }, { maxJobs: 1 }, { maxBytes: 1 }]) {
    const config = f.jobsConfig(f.sourceDb, "source");
    await reject(
      adapters
        .createDurableOutboxBackupPort({
          ...config,
          limits: { ...config.limits, ...limits },
        })
        .capture(),
      "CAPTURE_INCOMPLETE",
    );
  }
  const denied = {
    async run() {
      throw new api.ProductionBackupError("GATE_REVOKED");
    },
  };
  await reject(
    f.options.target.database.restore(image, denied),
    "GATE_REVOKED",
  );
  assert.equal((await f.options.target.database.capture()).tables.length, 0);
});

test("R2 invalid cursors, reported bytes, private metadata and bounded pagination fail closed", async (t) => {
  const f = await fixture(t);
  for (const limits of [
    { maxObjects: 1 },
    { maxObjectBytes: 1 },
    { maxTotalBytes: 1 },
    { maxPages: 1 },
  ])
    await reject(
      adapters
        .createR2BackupStoragePort({
          ...f.storageConfig(f.originals, "source", "originals"),
          limits: { ...storageLimits, ...limits },
        })
        .list(),
      "CAPTURE_INCOMPLETE",
    );
  for (const cursor of ["", "synthetic-repeated-cursor"]) {
    let reads = 0;
    const bucket = bucketView(f.originals, {
      async list(options) {
        reads++;
        const page = await f.originals.list({ ...options, cursor: undefined });
        return { ...page, truncated: true, cursor };
      },
    });
    await reject(
      adapters
        .createR2BackupStoragePort(
          f.storageConfig(bucket, "source", "originals"),
        )
        .list(),
      "CAPTURE_INCOMPLETE",
    );
    assert.ok(reads <= 2);
  }
  const wrongSize = bucketView(f.originals, {
    async list(options) {
      const page = await f.originals.list(options);
      return {
        ...page,
        objects: page.objects.map((object) => ({
          ...object,
          size: object.size + 1,
        })),
      };
    },
  });
  await reject(
    adapters
      .createR2BackupStoragePort(
        f.storageConfig(wrongSize, "source", "originals"),
      )
      .list(),
    "CAPTURE_INCOMPLETE",
  );
  const truncatedBody = bucketView(f.originals, {
    async get(key) {
      const object = await f.originals.get(key);
      if (!object) return null;
      await object.body.cancel();
      return {
        key: object.key,
        size: object.size,
        httpMetadata: object.httpMetadata,
        customMetadata: object.customMetadata,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([0]));
            controller.close();
          },
        }),
      };
    },
  });
  await reject(
    adapters
      .createR2BackupStoragePort(
        f.storageConfig(truncatedBody, "source", "originals"),
      )
      .read(originalKey),
    "CAPTURE_INCOMPLETE",
  );
  for (const cacheControl of [
    undefined,
    "public, no-store",
    "private, max-age=60",
  ]) {
    await f.originals.put(originalKey, originalBytes, {
      httpMetadata: {
        contentType: "application/octet-stream",
        ...(cacheControl ? { cacheControl } : {}),
      },
      customMetadata: objectOptions.customMetadata,
    });
    await reject(f.options.source.originals.list(), "CAPTURE_INCOMPLETE");
  }
  await targetIsEmpty(f);
});

test("a nonextractable AES-256-GCM key authenticates bytes and AAD with configured size bounds", async (t) => {
  const f = await fixture(t);
  assert.equal(f.key.extractable, false);
  assert.equal(f.key.algorithm.name, "AES-GCM");
  assert.equal(f.key.algorithm.length, 256);
  const plaintext = bytes("SYNTHETIC_private_😀");
  const aad = bytes({ sourceRevision });
  const ciphertext = await f.sealer.seal(plaintext, aad);
  assert.deepEqual(await f.sealer.open(ciphertext, aad), plaintext);
  assert.notDeepEqual(ciphertext, plaintext);
  const corrupt = ciphertext.slice();
  corrupt[corrupt.length - 1] ^= 1;
  await assert.rejects(f.sealer.open(corrupt, aad));
  await assert.rejects(
    f.sealer.open(ciphertext, bytes({ sourceRevision: "0".repeat(40) })),
  );
  for (const [algorithm, extractable, usages] of [
    [{ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]],
    [{ name: "AES-GCM", length: 128 }, false, ["encrypt", "decrypt"]],
    [{ name: "AES-CBC", length: 256 }, false, ["encrypt", "decrypt"]],
    [{ name: "AES-GCM", length: 256 }, false, ["encrypt"]],
  ]) {
    const key = await crypto.subtle.generateKey(algorithm, extractable, usages);
    invalid(() =>
      adapters.createWebCryptoBackupSealer({ ...f.sealerConfig, key }),
    );
  }
  for (const limits of [
    { maxPlaintextBytes: 1 },
    { maxAadBytes: 1 },
    { maxCiphertextBytes: ciphertext.byteLength - 1 },
  ]) {
    const sealer = adapters.createWebCryptoBackupSealer({
      ...f.sealerConfig,
      limits: { ...f.sealerConfig.limits, ...limits },
    });
    await assert.rejects(sealer.seal(plaintext, aad));
  }
});

test("protected R2 artifacts preserve exact metadata and fixed refs cannot overwrite content", async (t) => {
  const f = await fixture(t);
  const record = await artifactRecord(f);
  await f.repository.put(f.ref, record);
  assert.deepEqual(await f.repository.read(f.ref), record);
  const object = await f.originals.get(f.ref);
  assert.equal(object.httpMetadata.cacheControl, "private, no-store");
  assert.deepEqual(
    object.customMetadata,
    Object.fromEntries(
      Object.entries(record.metadata).map(([key, value]) => [
        key,
        String(value),
      ]),
    ),
  );
  const replacement = await artifactRecord(f, "SYNTHETIC_replacement");
  await reject(f.repository.put(f.ref, replacement), "RESTORE_MISMATCH");
  assert.deepEqual(await f.repository.read(f.ref), record);
  const replayRef = "artifacts/synthetic/identical-race";
  await Promise.all([
    f.repository.put(replayRef, record),
    f.repository.put(replayRef, record),
  ]);
  assert.deepEqual(await f.repository.read(replayRef), record);
  const raceRef = "artifacts/synthetic/different-race";
  const race = await Promise.allSettled([
    f.repository.put(raceRef, record),
    f.repository.put(raceRef, replacement),
  ]);
  assert.equal(
    race.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const rejected = race.find((result) => result.status === "rejected");
  assert.equal(rejected.reason.code, "RESTORE_MISMATCH");
  const winner = race[0].status === "fulfilled" ? record : replacement;
  assert.deepEqual(await f.repository.read(raceRef), winner);
  assert.equal(await f.repository.read("artifacts/synthetic/missing"), null);
  assert.deepEqual(
    (await f.options.source.originals.list()).map((entry) => entry.key),
    [originalKey, unreferencedKey],
  );
});

test("artifact corruption, missing metadata and decimal/byte limits cannot be accepted", async (t) => {
  const f = await fixture(t);
  const record = await artifactRecord(f);
  const metadata = Object.fromEntries(
    Object.entries(record.metadata).map(([key, value]) => [key, String(value)]),
  );
  const corrupt = record.ciphertext.slice();
  corrupt[0] ^= 1;
  await f.originals.put(f.ref, corrupt, {
    httpMetadata: { cacheControl: "private, no-store" },
    customMetadata: metadata,
  });
  await reject(f.repository.read(f.ref), "CAPTURE_INCOMPLETE");
  for (const customMetadata of [
    {},
    { ...metadata, ciphertextBytes: "01" },
    { ...metadata, ciphertextBytes: String(record.ciphertext.byteLength + 1) },
    { ...metadata, unexpected: "synthetic-extra" },
  ]) {
    await f.originals.put(f.ref, record.ciphertext, {
      httpMetadata: { cacheControl: "private, no-store" },
      customMetadata,
    });
    await reject(f.repository.read(f.ref), "CAPTURE_INCOMPLETE");
  }
  await f.originals.put(f.ref, record.ciphertext, {
    httpMetadata: { cacheControl: "public, no-store" },
    customMetadata: metadata,
  });
  await reject(f.repository.read(f.ref), "CAPTURE_INCOMPLETE");
  for (const limits of [{ maxArtifactBytes: 1 }, { maxPlaintextBytes: 1 }]) {
    const repository = adapters.createR2ProtectedArtifactRepository({
      ...f.repositoryConfig,
      limits: { ...repositoryLimits, ...limits },
    });
    await reject(
      repository.put("artifacts/synthetic/limited", record),
      "CAPTURE_INCOMPLETE",
    );
    assert.equal(await f.originals.get("artifacts/synthetic/limited"), null);
  }
});

test("protected proof comes from persisted ciphertext, independent decryption and actual D1/R2 restore", async (t) => {
  const f = await fixture(t);
  const sourceBefore = await f.options.source.database.capture();
  const sourceObjects = await f.options.source.originals.list();
  const sourceJobs = await f.options.source.jobs.capture();
  let reads = 0;
  let opens = 0;
  let seals = 0;
  let sealedAad;
  let retainedGate;
  f.options.artifact.repository = {
    ...f.repository,
    async read(ref, gate) {
      assert.equal(ref, f.ref);
      reads++;
      return f.repository.read(ref, gate);
    },
  };
  f.options.artifact.crypto = {
    ...f.sealer,
    async seal(plaintext, aad) {
      seals++;
      sealedAad = aad.slice();
      return f.sealer.seal(plaintext, aad);
    },
    async open(ciphertext, aad) {
      opens++;
      assert.deepEqual(aad, sealedAad);
      const stored = await f.originals.get(f.ref);
      assert.ok(stored);
      assert.deepEqual(ciphertext, new Uint8Array(await stored.arrayBuffer()));
      return f.sealer.open(ciphertext, aad);
    },
  };
  const restore = f.options.target.database.restore;
  f.options.target.database.restore = async (image, gate) => {
    assert.ok(reads > 0);
    assert.ok(opens > 0);
    assert.deepEqual(image, sourceBefore);
    retainedGate = gate;
    await restore(image, gate);
  };
  const originalPut = f.options.target.originals.put;
  f.options.target.originals = {
    ...f.options.target.originals,
    async put(key, content, metadata) {
      assert.ok(opens > 0);
      const expected = sourceObjects.find((object) => object.key === key);
      assert.ok(expected);
      assert.deepEqual(metadata, expected.metadata);
      assert.equal(hash(content), expected.sha256);
      await originalPut(key, content, metadata);
    },
  };
  const coordinator = api.createProtectedProductionBackupCoordinator(f.options);
  const proof = await coordinator.captureAndRestore({ sourceRevision });
  const summary = await coordinator.verify(proof, f.expected);
  assert.equal(seals, 1);
  assert.ok(reads >= 2);
  assert.ok(opens >= 1);
  assert.equal(f.counts.targetRestores, 1);
  assert.equal(summary.tableCount, 7);
  assert.equal(summary.rowCount, 10);
  assert.equal(summary.objectCount, 3);
  assert.equal(
    summary.objectBytes,
    originalBytes.byteLength +
      unreferencedBytes.byteLength +
      cleanBytes.byteLength,
  );
  assert.equal(summary.jobCount, 2);
  assert.equal(summary.jobMode, "durable-outbox");
  assert.equal(summary.protectedArtifactPersisted, true);
  assert.equal(summary.actualIndependentReadback, true);
  assert.equal(summary.grantsProductionAdmission, false);
  assert.equal(summary.protectedArtifact.ref, f.ref);
  assert.equal(
    summary.protectedArtifact.repositoryResourceId,
    f.options.source.originals.identity.resourceId,
  );
  const stored = await f.repository.read(f.ref);
  assert.ok(stored);
  assert.equal(
    summary.protectedArtifact.ciphertextSha256,
    hash(stored.ciphertext),
  );
  assert.equal(
    summary.protectedArtifact.ciphertextBytes,
    stored.ciphertext.byteLength,
  );
  const independentPlaintext = await f.sealer.open(
    stored.ciphertext,
    sealedAad,
  );
  assert.equal(hash(independentPlaintext), stored.metadata.plaintextSha256);
  assert.equal(independentPlaintext.byteLength, stored.metadata.plaintextBytes);
  assert.ok(
    new TextDecoder()
      .decode(independentPlaintext)
      .includes("SYNTHETIC_未来全行_😀"),
  );
  assert.equal(
    Buffer.from(stored.ciphertext).includes(
      Buffer.from("SYNTHETIC_未来全行_😀"),
    ),
    false,
  );
  assert.deepEqual(await f.options.source.database.capture(), sourceBefore);
  assert.deepEqual(await f.options.target.database.capture(), sourceBefore);
  assert.deepEqual(await f.options.target.originals.list(), sourceObjects);
  assert.deepEqual(await f.options.target.jobs.capture(), sourceJobs);
  assert.deepEqual(await f.options.target.clean.read(cleanKey), cleanBytes);
  assert.deepEqual(
    await f.options.target.originals.read(unreferencedKey),
    unreferencedBytes,
  );
  assert.deepEqual(
    (await f.targetDb.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  assert.equal(
    (
      await f.targetDb
        .prepare("SELECT COUNT(*) AS n FROM future_visible")
        .first()
    ).n,
    2,
  );
  assert.deepEqual(api.productionBackupProofSummary(proof), summary);
  await reject(
    coordinator.verify(structuredClone(proof), f.expected),
    "INVALID_PROOF",
  );
  await reject(
    api
      .createProtectedProductionBackupCoordinator(f.options)
      .verify(proof, f.expected),
    "INVALID_PROOF",
  );
  let lateWrites = 0;
  await reject(
    retainedGate.run(async () => {
      lateWrites++;
      await f.targetDb.prepare("DELETE FROM future_child").run();
    }),
    "GATE_REVOKED",
  );
  assert.equal(lateWrites, 0);
});

test("a lost artifact put response is reconciled at the same fixed ref without resealing", async (t) => {
  const f = await fixture(t);
  let puts = 0;
  let seals = 0;
  const refs = [];
  f.options.artifact.repository = {
    ...f.repository,
    async put(ref, record, gate) {
      puts++;
      refs.push(ref);
      await f.repository.put(ref, record, gate);
      throw Error("SYNTHETIC_PERSISTED_PUT_RESPONSE_LOST");
    },
    async read(ref, gate) {
      refs.push(ref);
      return f.repository.read(ref, gate);
    },
  };
  f.options.artifact.crypto = {
    ...f.sealer,
    async seal(plaintext, aad) {
      seals++;
      return f.sealer.seal(plaintext, aad);
    },
  };
  const coordinator = api.createProtectedProductionBackupCoordinator(f.options);
  const proof = await coordinator.captureAndRestore({ sourceRevision });
  const summary = await coordinator.verify(proof, f.expected);
  assert.equal(puts, 1);
  assert.equal(seals, 1);
  assert.ok(refs.length >= 2);
  assert.ok(refs.every((ref) => ref === f.ref));
  assert.equal(summary.protectedArtifactPersisted, true);
  assert.equal(summary.grantsProductionAdmission, false);
  assert.ok(await f.repository.read(f.ref));
});

for (const code of ["ARTIFACT_MISMATCH", "CAPTURE_INCOMPLETE"]) {
  test(`a persisted artifact does not erase native ${code} rejection`, async (t) => {
    const f = await fixture(t);
    const refusal = new api.ProductionBackupError(code);
    let puts = 0;
    let reads = 0;
    let seals = 0;
    f.options.artifact.repository = {
      ...f.repository,
      async put(ref, record, gate) {
        puts++;
        await f.repository.put(ref, record, gate);
        throw refusal;
      },
      async read(ref, gate) {
        reads++;
        return f.repository.read(ref, gate);
      },
    };
    f.options.artifact.crypto = {
      ...f.sealer,
      async seal(plaintext, aad) {
        seals++;
        return f.sealer.seal(plaintext, aad);
      },
    };
    await assert.rejects(
      api
        .createProtectedProductionBackupCoordinator(f.options)
        .captureAndRestore({ sourceRevision }),
      (error) => error === refusal,
    );
    assert.equal(puts, 1);
    assert.equal(seals, 1);
    assert.equal(reads, 1);
    assert.ok(await f.repository.read(f.ref));
    await targetIsEmpty(f);
    assert.equal(f.counts.targetRestores, 0);
  });
}

test("a dropped artifact write and corrupt or metadata-free rereads cannot start restore", async (t) => {
  for (const mode of ["dropped", "ciphertext", "metadata"]) {
    const f = await fixture(t);
    f.options.artifact.repository = {
      ...f.repository,
      async put(ref, record, gate) {
        if (mode === "dropped") return;
        await f.repository.put(ref, record, gate);
        const object = await f.originals.get(ref);
        const content = new Uint8Array(await object.arrayBuffer());
        if (mode === "ciphertext") content[content.length - 1] ^= 1;
        await f.originals.put(ref, content, {
          httpMetadata: { cacheControl: "private, no-store" },
          customMetadata: mode === "metadata" ? {} : object.customMetadata,
        });
      },
    };
    await assert.rejects(
      api
        .createProtectedProductionBackupCoordinator(f.options)
        .captureAndRestore({ sourceRevision }),
      (error) =>
        error instanceof api.ProductionBackupError &&
        ["ARTIFACT_MISMATCH", "CAPTURE_INCOMPLETE", "PORT_FAILURE"].includes(
          error.code,
        ),
    );
    await targetIsEmpty(f);
  }
});

test("restore rejects altered decrypted bytes instead of falling back to the captured graph", async (t) => {
  const f = await fixture(t);
  let opens = 0;
  f.options.artifact.crypto = {
    ...f.sealer,
    async open(ciphertext, aad) {
      opens++;
      const plaintext = await f.sealer.open(ciphertext, aad);
      plaintext[0] ^= 1;
      return plaintext;
    },
  };
  await reject(
    api
      .createProtectedProductionBackupCoordinator(f.options)
      .captureAndRestore({ sourceRevision }),
    "ARTIFACT_MISMATCH",
  );
  assert.equal(opens, 1);
  assert.ok(await f.repository.read(f.ref));
  await targetIsEmpty(f);
});

test("protected limits stop before artifact persistence or target writes", async (t) => {
  const f = await fixture(t);
  for (const limit of [
    "maxTables",
    "maxRows",
    "maxObjects",
    "maxJobs",
    "maxDatabaseBytes",
    "maxObjectBytes",
    "maxGraphBytes",
    "maxArtifactBytes",
  ]) {
    const coordinator = api.createProtectedProductionBackupCoordinator({
      ...f.options,
      artifact: { ...f.options.artifact, limits: { [limit]: 1 } },
    });
    await reject(
      coordinator.captureAndRestore({ sourceRevision }),
      "CAPTURE_LIMIT",
    );
    assert.equal(await f.repository.read(f.ref), null);
  }
  await targetIsEmpty(f);
});

test("protected admission rejects missing ports and unproven, overlapping or target artifact resources", async (t) => {
  const f = await fixture(t);
  invalid(() =>
    api.createProtectedProductionBackupCoordinator({
      ...f.options,
      artifact: undefined,
    }),
  );
  const repository = f.options.artifact.repository;
  for (const identity of [
    { ...repository.identity, namespace: undefined },
    {
      ...repository.identity,
      namespace: { ...repository.identity.namespace, prefix: "original/" },
    },
    {
      ...f.options.target.originals.identity,
      namespace: repository.identity.namespace,
    },
  ])
    assert.throws(
      () =>
        api.createProtectedProductionBackupCoordinator({
          ...f.options,
          artifact: {
            ...f.options.artifact,
            repository: { ...repository, identity },
          },
        }),
      (error) => error.code === "RESOURCE_ALIAS",
    );
  await targetIsEmpty(f);
});

test("protected verification rereads the artifact and actual restored metadata and durable rows", async (t) => {
  const f = await fixture(t);
  const coordinator = api.createProtectedProductionBackupCoordinator(f.options);
  const proof = await coordinator.captureAndRestore({ sourceRevision });
  const stored = await f.repository.read(f.ref);
  await f.targetDb
    .prepare("UPDATE durable_outbox SET attempt=3 WHERE id='job-flight'")
    .run();
  await reject(coordinator.verify(proof, f.expected), "RESTORE_MISMATCH");
  await f.targetDb
    .prepare("UPDATE durable_outbox SET attempt=2 WHERE id='job-flight'")
    .run();
  await f.targetOriginals.put(originalKey, originalBytes, {
    ...objectOptions,
    customMetadata: {
      ...objectOptions.customMetadata,
      fixture: "synthetic-altered",
    },
  });
  await reject(coordinator.verify(proof, f.expected), "RESTORE_MISMATCH");
  await f.targetOriginals.put(originalKey, originalBytes, objectOptions);
  await f.originals.put(f.ref, stored.ciphertext, {
    httpMetadata: { cacheControl: "private, no-store" },
    customMetadata: {},
  });
  await assert.rejects(
    coordinator.verify(proof, f.expected),
    (error) =>
      error instanceof api.ProductionBackupError &&
      ["ARTIFACT_MISMATCH", "CAPTURE_INCOMPLETE", "PORT_FAILURE"].includes(
        error.code,
      ),
  );
});

test("a failed invocation retains one artifact; scope replay fails and a matching retry reuses ciphertext", async (t) => {
  const f = await fixture(t);
  f.options.artifact.crypto = {
    ...f.sealer,
    async open() {
      throw Error("SYNTHETIC_FIRST_OPEN_RESPONSE_LOST");
    },
  };
  await reject(
    api
      .createProtectedProductionBackupCoordinator(f.options)
      .captureAndRestore({ sourceRevision }),
    "ARTIFACT_MISMATCH",
  );
  const stored = await f.repository.read(f.ref);
  assert.ok(stored);
  await targetIsEmpty(f);
  let opens = 0;
  let seals = 0;
  f.options.artifact.crypto = {
    ...f.sealer,
    async seal() {
      seals++;
      throw Error("SYNTHETIC_EXISTING_ARTIFACT_MUST_NOT_RESEAL");
    },
    async open(ciphertext, aad) {
      opens++;
      return f.sealer.open(ciphertext, aad);
    },
  };
  await reject(
    api
      .createProtectedProductionBackupCoordinator(f.options)
      .captureAndRestore({ sourceRevision: "a".repeat(40) }),
    "ARTIFACT_MISMATCH",
  );
  const replayRef = "artifacts/synthetic/copied-to-different-ref";
  await f.repository.put(replayRef, stored);
  await reject(
    api
      .createProtectedProductionBackupCoordinator({
        ...f.options,
        artifact: { ...f.options.artifact, ref: replayRef },
      })
      .captureAndRestore({ sourceRevision }),
    "ARTIFACT_MISMATCH",
  );
  const originals = f.options.source.originals;
  await reject(
    api
      .createProtectedProductionBackupCoordinator({
        ...f.options,
        source: {
          ...f.options.source,
          originals: {
            ...originals,
            identity: {
              ...originals.identity,
              namespace: {
                ...originals.identity.namespace,
                evidenceRef: "synthetic:changed-inventory-evidence",
              },
            },
          },
        },
      })
      .captureAndRestore({ sourceRevision }),
    "ARTIFACT_MISMATCH",
  );
  await f.sourceDb
    .prepare("UPDATE fence SET revision=?")
    .bind(crypto.randomUUID())
    .run();
  await reject(
    api
      .createProtectedProductionBackupCoordinator(f.options)
      .captureAndRestore({ sourceRevision }),
    "ARTIFACT_MISMATCH",
  );
  await f.sourceDb
    .prepare("UPDATE fence SET revision=?")
    .bind(f.expected.closedRevision)
    .run();
  assert.equal(opens, 0);
  assert.equal(seals, 0);
  await targetIsEmpty(f);
  const coordinator = api.createProtectedProductionBackupCoordinator(f.options);
  const proof = await coordinator.captureAndRestore({ sourceRevision });
  const summary = await coordinator.verify(proof, f.expected);
  assert.equal(seals, 0);
  assert.ok(opens > 0);
  assert.equal(
    summary.protectedArtifact.ciphertextSha256,
    stored.metadata.ciphertextSha256,
  );
  assert.deepEqual(await f.repository.read(f.ref), stored);
  assert.equal(summary.protectedArtifactPersisted, true);
  assert.equal(summary.grantsProductionAdmission, false);
});

test("closed epoch drift during sealing or decryption prevents protected target mutations", async (t) => {
  const f = await fixture(t);
  for (const phase of ["seal", "open"]) {
    await f.sourceDb
      .prepare("UPDATE fence SET state='closed',revision=?")
      .bind(f.expected.closedRevision)
      .run();
    f.options.artifact.crypto = {
      ...f.sealer,
      async [phase](content, aad) {
        const result = await f.sealer[phase](content, aad);
        await f.sourceDb
          .prepare("UPDATE fence SET state='open',revision=?")
          .bind(crypto.randomUUID())
          .run();
        return result;
      },
    };
    await reject(
      api
        .createProtectedProductionBackupCoordinator(f.options)
        .captureAndRestore({ sourceRevision }),
      "OPEN_OR_CHANGED_EPOCH",
    );
    await targetIsEmpty(f);
  }
});

test("cold coordinator recovers from persisted summary only after actual protected and independent readback, without writes", async (t) => {
  const f = await fixture(t);
  const first = api.createProtectedProductionBackupCoordinator(f.options);
  const proof = await first.captureAndRestore({ sourceRevision });
  const summary = api.productionBackupProofSummary(proof);
  let writes = 0;
  const noWrite = async () => {
    writes++;
    throw Error("Recovery must be read-only");
  };
  const coldOptions = {
    ...f.options,
    artifact: {
      ...f.options.artifact,
      repository: { ...f.repository, put: noWrite },
      crypto: { ...f.sealer, seal: noWrite },
    },
    target: {
      ...f.options.target,
      database: { ...f.options.target.database, restore: noWrite },
      originals: { ...f.options.target.originals, put: noWrite },
      clean: { ...f.options.target.clean, put: noWrite },
      jobs: { ...f.options.target.jobs, restore: noWrite },
    },
  };
  const cold = api.createProtectedProductionBackupCoordinator(coldOptions);
  await reject(cold.verify(proof, f.expected), "INVALID_PROOF");
  const recovered = await cold.recover(JSON.parse(JSON.stringify(summary)));
  assert.deepEqual(await cold.verify(recovered, f.expected), summary);
  await reject(first.verify(recovered, f.expected), "INVALID_PROOF");
  assert.equal(writes, 0);
  assert.equal(f.counts.targetRestores, 1);
  assert.equal(f.counts.outbound, 0);
});

test("recovery rejects edited counts, flags, hashes, extra fields and artifact scope", async (t) => {
  const f = await fixture(t);
  const first = api.createProtectedProductionBackupCoordinator(f.options);
  const summary = api.productionBackupProofSummary(
    await first.captureAndRestore({ sourceRevision }),
  );
  const cold = api.createProtectedProductionBackupCoordinator(f.options);
  for (const alter of [
    (v) => v.rowCount++,
    (v) => (v.grantsProductionAdmission = true),
    (v) => (v.actualIndependentReadback = false),
    (v) => (v.proofSha256 = "0".repeat(64)),
    (v) => (v.extra = true),
    (v) => (v.protectedArtifact.extra = true),
    (v) => (v.protectedArtifact.ref += "-other"),
    (v) => (v.protectedArtifactPersisted = false),
  ]) {
    const changed = structuredClone(summary);
    alter(changed);
    await reject(cold.recover(changed), "INVALID_PROOF");
  }
  const unprotected = api.createProductionBackupCoordinator({
    epoch: f.options.epoch,
    source: f.options.source,
    target: f.options.target,
  });
  await reject(unprotected.recover(summary), "INVALID_PROOF");
  assert.equal(f.counts.targetRestores, 1);
});

test("recovery refuses current source or target drift, missing artifact and reopened epoch", async (t) => {
  const f = await fixture(t);
  const first = api.createProtectedProductionBackupCoordinator(f.options);
  const summary = api.productionBackupProofSummary(
    await first.captureAndRestore({ sourceRevision }),
  );
  const cold = api.createProtectedProductionBackupCoordinator(f.options);
  for (const db of [f.sourceDb, f.targetDb]) {
    await db
      .prepare("UPDATE private_blob SET payload=?")
      .bind(new Uint8Array([9]))
      .run();
    await reject(cold.recover(summary), "RESTORE_MISMATCH");
    await db
      .prepare("UPDATE private_blob SET payload=?")
      .bind(new Uint8Array([0, 255, 65]))
      .run();
  }
  const missing = api.createProtectedProductionBackupCoordinator({
    ...f.options,
    artifact: {
      ...f.options.artifact,
      repository: { ...f.repository, read: async () => null },
    },
  });
  await reject(missing.recover(summary), "ARTIFACT_MISMATCH");
  await f.sourceDb.prepare("UPDATE fence SET state='open'").run();
  await reject(cold.recover(summary), "OPEN_OR_CHANGED_EPOCH");
  assert.equal(f.counts.targetRestores, 1);
});

test("protected coordinator binds a chunked original to database references and guarded restore", async (t) => {
  const f = await fixture(t);
  const owner = crypto.randomUUID(),
    id = crypto.randomUUID(),
    original = `original/${owner}/${id}`;
  const large = new Uint8Array(512).fill(37),
    sha256 = hash(large);
  await f.sourceDb
    .prepare("INSERT INTO material_originals VALUES(?,?,?)")
    .bind("large-fixture", original, sha256)
    .run();
  await f.originals.put(original, large, objectOptions);
  // Node's Miniflare proxy strips FixedLengthStream length metadata. Buffer
  // this 512-byte synthetic object only at the test proxy boundary.
  const source = bucketView(f.originals);
  const target = bucketView(f.targetOriginals, {
    async put(key, stream, options) {
      return f.targetOriginals.put(
        key,
        stream instanceof ReadableStream
          ? await new Response(stream).arrayBuffer()
          : stream,
        options,
      );
    },
  });
  f.options.source.originals = adapters.createR2BackupStoragePort(
    f.storageConfig(source, "source", "originals"),
  );
  f.options.target.originals = adapters.createR2BackupStoragePort(
    f.storageConfig(target, "target", "originals"),
  );
  let guarded = 0;
  f.options.artifact.limits = { maxObjectBytes: 128 };
  f.options.artifact.largeOriginals = {
    source,
    target,
    maxTotalBytes: 1024,
    async restore(key, digest, gate, action) {
      assert.equal(key, original);
      assert.equal(digest, sha256);
      guarded++;
      return gate.run(action);
    },
  };
  const old = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    f.options.artifact.largeOriginals.maxTotalBytes = 511;
    await reject(
      api
        .createProtectedProductionBackupCoordinator(f.options)
        .captureAndRestore({ sourceRevision }),
      "CAPTURE_LIMIT",
    );
    await targetIsEmpty(f);
    f.options.artifact.largeOriginals.maxTotalBytes = 1024;
    const coordinator = api.createProtectedProductionBackupCoordinator(
      f.options,
    );
    const proof = await coordinator.captureAndRestore({ sourceRevision });
    assert.equal(guarded, 1);
    const summary = await coordinator.verify(proof, f.expected);
    assert.equal(summary.objectCount, 4);
    assert.equal(
      hash(
        new Uint8Array(
          await (await f.targetOriginals.get(original)).arrayBuffer(),
        ),
      ),
      sha256,
    );
    const requestHash = hash(bytes({ key: original, sha256 })),
      sourceImage = await f.options.source.database.capture();
    const decode = (raw) => JSON.parse(new TextDecoder().decode(raw));
    const snapshotSha = hash(
      bytes({
        schema: decode(sourceImage.schemaBytes),
        tables: sourceImage.tables.map((table) => ({
          name: table.name,
          columns: [...table.columns],
          rows: decode(table.rowsBytes),
        })),
        foreignKeyViolations: sourceImage.foreignKeyViolations,
      }),
    );
    const resolved = await coordinator.resolveProtectedLargeOriginal(
      summary,
      requestHash,
      snapshotSha,
    );
    assert.equal(resolved.original.ownerId, owner);
    assert.equal(resolved.original.originalId, id);
    assert.equal(resolved.original.serverSha256, sha256);
    await assert.rejects(
      coordinator.resolveProtectedLargeOriginal(
        summary,
        "0".repeat(64),
        snapshotSha,
      ),
    );
    await assert.rejects(
      coordinator.resolveProtectedLargeOriginal(
        summary,
        requestHash,
        "0".repeat(64),
      ),
    );
    await assert.rejects(
      coordinator.resolveProtectedLargeOriginal(
        { ...summary, contentSha256: "0".repeat(64) },
        requestHash,
        snapshotSha,
      ),
    );
    const targetIdentity = f.options.target.originals.identity;
    const scope = {
      operationId: crypto.randomUUID(),
      snapshotSha256: snapshotSha,
      epoch: await f.options.epoch.read(),
      resources: [
        {
          role: "target-originals",
          resourceId: targetIdentity.resourceId,
          namespace: targetIdentity.namespace ?? null,
        },
      ],
    };
    const preparedBody = {
      format: "unnc-production-backup-prepared-v1",
      phase: "core-prepared",
      operationId: scope.operationId,
      sourceRevision,
      scopeHash: hash(bytes(scope)),
      snapshotSha256: scope.snapshotSha256,
      core: summary,
      grantsProductionAdmission: false,
    };
    let record = bytes({
      ...preparedBody,
      preparedSha256: hash(bytes(preparedBody)),
    });
    const resolver = createAuthenticatedOriginalResolver({
      async readOperation() {
        return record;
      },
      coordinator,
      maxRecordBytes: 65536,
    });
    assert.equal(
      (await resolver(requestHash, scope)).original.serverSha256,
      sha256,
    );
    const factory = createAuthenticatedOriginalVerifierFactory({
      async readOperation() {
        return record;
      },
      coordinator,
      maxRecordBytes: 65536,
      target: {
        bucket: target,
        resourceId: targetIdentity.resourceId,
        namespace: targetIdentity.namespace ?? null,
      },
      epoch: () => f.options.epoch.read(),
    });
    const verifier = factory({ run: (work) => work() });
    const input = {
      scope,
      scopeHash: hash(bytes(scope)),
      write: {
        writeId: `restore-large-original:${requestHash}`,
        resourceId: targetIdentity.resourceId,
        namespace: targetIdentity.namespace ?? null,
        requestHash,
        condition: "create-only",
      },
    };
    await reject(verifier.prepare(input), "TARGET_NOT_EMPTY");
    await assert.rejects(
      resolver(requestHash, { ...scope, operationId: crypto.randomUUID() }),
    );
    record = bytes({ ...preparedBody, preparedSha256: "0".repeat(64) });
    await assert.rejects(resolver(requestHash, scope));
    const rows = await f.targetDb
      .prepare("SELECT sha256 FROM material_originals WHERE id='large-fixture'")
      .first();
    assert.equal(rows.sha256, sha256);
    const chunks = (await f.originals.list({ prefix: `${f.ref}/large-` }))
      .objects;
    assert.ok(chunks.length >= 2);
    await f.originals.put(chunks[0].key, Uint8Array.of(1, 2, 3), objectOptions);
    await assert.rejects(coordinator.verify(proof, f.expected));
  } finally {
    globalThis.FixedLengthStream = old;
  }
});
