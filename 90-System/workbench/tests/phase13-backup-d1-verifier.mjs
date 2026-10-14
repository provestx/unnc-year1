// <!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->
// New acceptance only: disposable D1 application images and synthetic rows.
// CONTROL is a local held-gate fixture, not an all-writers production provider.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-phase13-d1-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: [
      'export * from "./cloud/production-backup-d1-verifier.ts";',
      'export * from "./cloud/production-backup.ts";',
      'export * from "./cloud/production-backup-adapters.ts";',
    ].join("\n"),
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "verifier.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "verifier.mjs")));
const canonical = api.productionBackupCanonicalJson;
const encode = (value) => new TextEncoder().encode(canonical(value));
const decode = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const quoted = (value) => '"' + value.replaceAll('"', '""') + '"';
const code = (expected) => (error) => {
  assert.equal(error.code, expected);
  return true;
};
const fail = (expected) => {
  throw new api.ProductionBackupError(expected);
};
const limits = Object.freeze({
  maxTables: 8,
  maxRows: 32,
  maxSchemaEntries: 16,
  maxDatabaseBytes: 262144,
  pageRows: 1,
});
const schemaQuery = `SELECT type,name,tbl_name AS tableName,sql FROM sqlite_master
  WHERE lower(name) NOT GLOB 'sqlite_*' AND name NOT IN ('_cf_METADATA','_cf_KV')
  AND sql IS NOT NULL ORDER BY type,name`;
const wireImage = (image) => ({
  ...image,
  schemaBytes: [...image.schemaBytes],
  tables: image.tables.map((table) => ({
    ...table,
    rowsBytes: [...table.rowsBytes],
  })),
});
const applicationSnapshot = (image) => ({
  schema: decode(image.schemaBytes),
  tables: image.tables.map((table) => ({
    name: table.name,
    columns: [...table.columns],
    rows: decode(table.rowsBytes),
  })),
  foreignKeyViolations: image.foreignKeyViolations,
});
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixture(t) {
  const suffix = randomUUID();
  const counters = {
    sourceReads: 0,
    targetReads: 0,
    sourcePrepares: 0,
    targetPrepares: 0,
    sourceWrites: 0,
    targetWrites: 0,
    controlReads: 0,
    epochCalls: 0,
    projectorEmptyCalls: 0,
    restores: 0,
    outbound: 0,
  };
  const mf = new Miniflare({
    modules: true,
    script:
      "export default {fetch(){return new Response('synthetic D1 verifier')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: {
      SOURCE: `phase13-source-${suffix}`,
      TARGET: `phase13-target-${suffix}`,
      CONTROL: `phase13-control-${suffix}`,
    },
    d1Persist: path.join(temp, `d1-${suffix}`),
    outboundService: () => {
      counters.outbound++;
      throw Error("External D1 verifier calls forbidden");
    },
  });
  t.after(async () => {
    await mf.dispose();
    assert.equal(counters.outbound, 0);
  });
  const sourceDb = await mf.getD1Database("SOURCE");
  const targetDb = await mf.getD1Database("TARGET");
  const controlDb = await mf.getD1Database("CONTROL");
  const sourceId = `synthetic-source-d1-${suffix}`;
  const targetId = `synthetic-target-d1-${suffix}`;
  const operationId = randomUUID();
  const epoch = {
    state: "closed",
    revision: randomUUID(),
    manifestHash: hash(encode("synthetic phase13 manifest")),
    deploymentRevision: "phase13-synthetic",
  };
  const blob = Uint8Array.from(
    { length: 12289 },
    (_, i) => (i * 17 + 23) % 256,
  );
  const originalSha = hash(encode("synthetic private original"));
  const cleanSha = hash(encode("synthetic clean copy"));
  for (const sql of [
    "CREATE TABLE materials(id TEXT PRIMARY KEY,original_key TEXT NOT NULL,original_sha TEXT NOT NULL,clean_key TEXT NOT NULL,clean_sha TEXT NOT NULL,title TEXT NOT NULL,title_upper TEXT GENERATED ALWAYS AS (upper(title)) STORED)",
    "CREATE TABLE private_blob(id TEXT PRIMARY KEY,material_id TEXT NOT NULL REFERENCES materials(id),payload BLOB NOT NULL)",
    "CREATE TABLE durable_outbox(id TEXT PRIMARY KEY,material_id TEXT NOT NULL REFERENCES materials(id),state TEXT NOT NULL CHECK(state IN ('pending','in-flight')),request_hash TEXT NOT NULL)",
    "CREATE TABLE trigger_log(id INTEGER PRIMARY KEY,note TEXT NOT NULL)",
    "CREATE INDEX blob_material_idx ON private_blob(material_id)",
    "CREATE VIEW material_preview AS SELECT id,title,title_upper FROM materials",
    "CREATE TRIGGER private_blob_after_insert AFTER INSERT ON private_blob BEGIN INSERT INTO trigger_log(note) VALUES('synthetic insert observed'); END",
  ])
    await sourceDb.prepare(sql).run();
  await sourceDb
    .prepare(
      "INSERT INTO materials(id,original_key,original_sha,clean_key,clean_sha,title) VALUES(?,?,?,?,?,?)",
    )
    .bind(
      "material-1",
      "original/synthetic/course-v1",
      originalSha,
      "clean/synthetic/course-v1",
      cleanSha,
      "Synthetic lesson",
    )
    .run();
  await sourceDb
    .prepare("INSERT INTO private_blob VALUES(?,?,?)")
    .bind("blob-1", "material-1", blob)
    .run();
  for (const [job, state] of [
    ["job-pending", "pending"],
    ["job-flight", "in-flight"],
  ])
    await sourceDb
      .prepare("INSERT INTO durable_outbox VALUES(?,?,?,?)")
      .bind(job, "material-1", state, hash(encode(job)))
      .run();
  await controlDb
    .prepare(
      "CREATE TABLE guard_state(singleton INTEGER PRIMARY KEY,held TEXT NOT NULL,epoch TEXT NOT NULL,operation_id TEXT NOT NULL)",
    )
    .run();
  await controlDb
    .prepare("INSERT INTO guard_state VALUES(1,'held',?,?)")
    .bind(canonical(epoch), operationId)
    .run();
  await controlDb
    .prepare(
      "CREATE TABLE intents(operation_id TEXT PRIMARY KEY,payload TEXT NOT NULL,sha256 TEXT NOT NULL)",
    )
    .run();

  // This server-owned projection derives both reference sets from captured rows.
  // Empty DB diagnostics are handled by the verifier, not by this projector.
  function referenceProjector(snapshot) {
    if (snapshot.schema.length === 0 || snapshot.tables.length === 0) {
      counters.projectorEmptyCalls++;
      fail("CAPTURE_INCOMPLETE");
    }
    const byName = new Map(snapshot.tables.map((table) => [table.name, table]));
    for (const name of [
      "materials",
      "private_blob",
      "durable_outbox",
      "trigger_log",
    ])
      if (!byName.has(name)) fail("CAPTURE_INCOMPLETE");
    const materials = byName.get("materials").rows;
    const jobs = byName.get("durable_outbox").rows;
    const objectReferences = materials.flatMap((row) => [
      { store: "originals", key: row.original_key, sha256: row.original_sha },
      { store: "clean", key: row.clean_key, sha256: row.clean_sha },
    ]);
    for (const row of jobs)
      if (
        !materials.some((material) => material.id === row.material_id) ||
        !["pending", "in-flight"].includes(row.state)
      )
        fail("CAPTURE_INCOMPLETE");
    return { objectReferences, jobReferences: jobs.map((row) => row.id) };
  }
  const actualPort = (db, resourceId) =>
    api.createD1BackupPort({
      db,
      resourceId,
      limits,
      referenceProjector: (snapshot) =>
        snapshot.schema.length === 0
          ? { objectReferences: [], jobReferences: [] }
          : referenceProjector(snapshot),
    });
  const sourceImage = await actualPort(sourceDb, sourceId).capture();
  assert.equal(sourceImage.foreignKeyViolations, 0);
  const snapshotSha256 = hash(encode(applicationSnapshot(sourceImage)));
  const requestHash = hash(encode(wireImage(sourceImage)));
  const ns = (prefix) => ({ prefix, evidenceRef: `fixture:${prefix}` });
  const scope = {
    format: "unnc-legacy-assets-producer-scope-v1",
    operationId,
    snapshotSha256,
    artifactRef: "backups/phase13-synthetic.bin",
    source: {
      resourceId: `assets-source-${suffix}`,
      namespace: ns("legacy/"),
      version: randomUUID(),
    },
    target: {
      resourceId: `assets-target-${suffix}`,
      namespace: ns("assets/"),
      version: randomUUID(),
    },
    repository: {
      resourceId: `repository-${suffix}`,
      namespace: ns("backups/"),
    },
    epoch,
    resources: [
      {
        role: "source-assets",
        resourceId: `assets-source-${suffix}`,
        namespace: ns("legacy/"),
      },
      {
        role: "target-assets",
        resourceId: `assets-target-${suffix}`,
        namespace: ns("assets/"),
      },
      {
        role: "protected-repository",
        resourceId: `repository-${suffix}`,
        namespace: ns("backups/"),
      },
      {
        role: "operation-store",
        resourceId: `journal-${suffix}`,
        namespace: ns("journals/"),
      },
      { role: "native-fence", resourceId: `fence-${suffix}`, namespace: null },
      { role: "source-database", resourceId: sourceId, namespace: null },
      { role: "target-database", resourceId: targetId, namespace: null },
      { role: "source-jobs", resourceId: sourceId, namespace: null },
      { role: "target-jobs", resourceId: targetId, namespace: null },
    ],
  };
  const input = {
    scope,
    scopeHash: hash(encode(scope)),
    write: {
      writeId: `restore-database:${requestHash}`,
      resourceId: targetId,
      namespace: null,
      condition: "create-only",
      requestHash,
    },
  };
  let active = true;
  const flags = {
    delayEpochNumber: null,
    entered: deferred(),
    resume: deferred(),
  };
  async function controlState() {
    counters.controlReads++;
    const row = await controlDb
      .prepare(
        "SELECT held,epoch,operation_id FROM guard_state WHERE singleton=1",
      )
      .first();
    assert.ok(row);
    assert.equal(row.operation_id, operationId);
    return { ...row, epoch: JSON.parse(row.epoch) };
  }
  async function held() {
    if (!active) fail("GATE_REVOKED");
    const state = await controlState();
    if (!active || state.held !== "held") fail("GATE_REVOKED");
  }
  const gate = Object.freeze({
    async run(work) {
      await held();
      if (!active) fail("GATE_REVOKED");
      const value = await work();
      await held();
      return value;
    },
  });
  async function readEpoch() {
    counters.epochCalls++;
    const state = await controlState();
    if (counters.epochCalls === flags.delayEpochNumber) {
      flags.entered.resolve();
      await flags.resume.promise;
    }
    return state.epoch;
  }
  function readonlyDb(db, side) {
    function statement(raw) {
      return Object.freeze({
        bind(...args) {
          return statement(raw.bind(...args));
        },
        async all(...args) {
          counters[`${side}Reads`]++;
          return raw.all(...args);
        },
        async first(...args) {
          counters[`${side}Reads`]++;
          return raw.first(...args);
        },
        async run() {
          counters[`${side}Writes`]++;
          throw Error("Verifier D1 writes forbidden");
        },
      });
    }
    return Object.freeze({
      prepare(sql) {
        counters[`${side}Prepares`]++;
        return statement(db.prepare(sql));
      },
      async batch() {
        counters[`${side}Writes`]++;
        throw Error("Verifier D1 batches forbidden");
      },
    });
  }
  const sourceReadOnly = readonlyDb(sourceDb, "source");
  const targetReadOnly = readonlyDb(targetDb, "target");
  const options = {
    source: { db: sourceReadOnly, resourceId: sourceId, limits },
    target: { db: targetReadOnly, resourceId: targetId, limits },
    referenceProjector,
    epoch: readEpoch,
    gate,
  };
  const createVerifier = (overrides = {}) =>
    api.createProductionBackupD1Verifier({ ...options, ...overrides });
  async function restore() {
    counters.restores++;
    await actualPort(targetDb, targetId).restore(sourceImage, gate);
  }
  async function setEpoch(next) {
    await controlDb
      .prepare("UPDATE guard_state SET epoch=? WHERE singleton=1")
      .bind(canonical(next))
      .run();
  }
  async function revoke(locally = true) {
    await controlDb
      .prepare("UPDATE guard_state SET held='revoked' WHERE singleton=1")
      .run();
    if (locally) active = false;
  }
  async function observation(db) {
    const schema = (await db.prepare(schemaQuery).all()).results;
    const tables = [];
    for (const entry of schema.filter((row) => row.type === "table")) {
      const rows = (
        await db.prepare(`SELECT * FROM ${quoted(entry.name)}`).all()
      ).results;
      rows.sort((a, b) => canonical(a).localeCompare(canonical(b)));
      tables.push({ name: entry.name, rows });
    }
    const fk = (await db.prepare("PRAGMA foreign_key_check").all()).results;
    return encode({ schema, tables, fk });
  }
  return {
    sourceDb,
    targetDb,
    controlDb,
    sourceId,
    targetId,
    operationId,
    sourceImage,
    blob,
    epoch,
    scope,
    input,
    counters,
    flags,
    options,
    createVerifier,
    restore,
    setEpoch,
    revoke,
    controlState,
    observation,
    captureSource: () => actualPort(sourceDb, sourceId).capture(),
    captureTarget: () => actualPort(targetDb, targetId).capture(),
  };
}

function assertNoVerifierWrites(f) {
  assert.equal(f.counters.sourceWrites, 0);
  assert.equal(f.counters.targetWrites, 0);
}
const bounded = { timeout: 64000 };

test(
  "large full D1 restore verifies after JSON intent cold-open with actual schema, references, FK and no trigger replay",
  bounded,
  async (t) => {
    const f = await fixture(t);
    const verifier = f.createVerifier();
    const intent = await verifier.prepare(f.input);
    assert.ok(encode(wireImage(f.sourceImage)).byteLength > 8192);
    assert.ok(encode(intent).byteLength <= 4096);
    assert.equal(Object.isFrozen(intent), true);
    assert.equal(
      intent.beforeSnapshotSha256,
      hash(encode({ schema: [], tables: [], foreignKeyViolations: 0 })),
    );
    await f.controlDb
      .prepare("INSERT INTO intents VALUES(?,?,?)")
      .bind(f.operationId, canonical(intent), hash(encode(intent)))
      .run();
    await f.restore();
    const persisted = await f.controlDb
      .prepare("SELECT payload,sha256 FROM intents WHERE operation_id=?")
      .bind(f.operationId)
      .first();
    assert.equal(
      hash(new TextEncoder().encode(persisted.payload)),
      persisted.sha256,
    );
    const coldIntent = JSON.parse(persisted.payload);
    const cold = f.createVerifier();
    const verified = await cold.verify(
      coldIntent,
      JSON.parse(canonical(f.input)),
    );
    assert.equal(verified.outcome, "applied");
    assert.equal(verified.grantsProductionAdmission, false);
    assert.equal(verified.afterSnapshotSha256, f.scope.snapshotSha256);
    assert.equal(verified.foreignKeyViolations, 0);
    assert.equal(Object.isFrozen(verified), true);
    const source = await f.captureSource();
    const target = await f.captureTarget();
    assert.deepEqual(wireImage(source), wireImage(target));
    assert.equal(hash(encode(wireImage(target))), f.input.write.requestHash);
    assert.equal(
      hash(encode(applicationSnapshot(target))),
      f.scope.snapshotSha256,
    );
    assert.deepEqual(target.jobReferences, ["job-flight", "job-pending"]);
    assert.equal(target.objectReferences.length, 2);
    assert.deepEqual(
      target.objectReferences.map((ref) => ref.store),
      ["clean", "originals"],
    );
    const targetSnapshot = applicationSnapshot(target);
    for (const type of ["table", "index", "view", "trigger"])
      assert.ok(targetSnapshot.schema.some((entry) => entry.type === type));
    const material = targetSnapshot.tables.find(
      (table) => table.name === "materials",
    );
    assert.equal(material.rows[0].title_upper, "SYNTHETIC LESSON");
    assert.ok(material.columns.includes("title_upper"));
    const capturedBlob = targetSnapshot.tables.find(
      (table) => table.name === "private_blob",
    ).rows[0].payload.blob;
    assert.deepEqual(Uint8Array.from(capturedBlob), f.blob);
    assert.ok(capturedBlob.length > 8192);
    assert.equal(
      await f.targetDb
        .prepare("SELECT count(*) AS count FROM trigger_log")
        .first("count"),
      1,
    );
    const before = await f.observation(f.targetDb);
    assert.deepEqual(
      await f.createVerifier().verify(coldIntent, f.input),
      verified,
    );
    assert.deepEqual(await f.observation(f.targetDb), before);
    assert.equal(f.counters.restores, 1);
    assert.equal(f.counters.projectorEmptyCalls, 0);
    const control = await f.controlState();
    assert.equal(control.held, "held");
    assert.deepEqual(control.epoch, f.epoch);
    assert.ok(
      f.counters.sourceReads > 0 &&
        f.counters.targetReads > 0 &&
        f.counters.controlReads > 0,
    );
    assertNoVerifierWrites(f);
  },
);

test(
  "verification before restore refuses an actually empty target without using an empty reference projector",
  bounded,
  async (t) => {
    const f = await fixture(t);
    const intent = await f.createVerifier().prepare(f.input);
    const sourceBefore = await f.observation(f.sourceDb);
    const targetBefore = await f.observation(f.targetDb);
    await assert.rejects(
      f.createVerifier().verify(intent, f.input),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.deepEqual(await f.observation(f.targetDb), targetBefore);
    assert.deepEqual(await f.observation(f.sourceDb), sourceBefore);
    assert.equal(
      (await f.targetDb.prepare(schemaQuery).all()).results.length,
      0,
    );
    assert.equal(f.counters.projectorEmptyCalls, 0);
    assert.equal(f.counters.restores, 0);
    assertNoVerifierWrites(f);
  },
);

test(
  "a partial target schema stays partial and neither prepare nor verify attempts repair",
  bounded,
  async (t) => {
    const f = await fixture(t);
    const intent = await f.createVerifier().prepare(f.input);
    const materialsSql = applicationSnapshot(f.sourceImage).schema.find(
      (entry) => entry.name === "materials",
    ).sql;
    await f.targetDb.prepare(materialsSql).run();
    const before = await f.observation(f.targetDb);
    await assert.rejects(
      f.createVerifier().verify(intent, f.input),
      code("CAPTURE_INCOMPLETE"),
    );
    await assert.rejects(
      f.createVerifier().prepare(f.input),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.deepEqual(await f.observation(f.targetDb), before);
    assert.equal(
      (await f.targetDb.prepare(schemaQuery).all()).results.length,
      1,
    );
    assert.equal(f.counters.restores, 0);
    assertNoVerifierWrites(f);
  },
);

test(
  "same-length BLOB and missing-trigger target drift both refuse complete-image verification without repair",
  bounded,
  async (t) => {
    const f = await fixture(t);
    const intent = await f.createVerifier().prepare(f.input);
    await f.restore();
    const wrongBlob = Uint8Array.from(f.blob);
    wrongBlob[8193] ^= 255;
    await f.targetDb
      .prepare("UPDATE private_blob SET payload=? WHERE id='blob-1'")
      .bind(wrongBlob)
      .run();
    const wrongBytes = await f.observation(f.targetDb);
    await assert.rejects(
      f.createVerifier().verify(intent, f.input),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.deepEqual(await f.observation(f.targetDb), wrongBytes);
    assert.equal(
      await f.targetDb
        .prepare("SELECT count(*) AS count FROM private_blob")
        .first("count"),
      1,
    );
    await f.targetDb
      .prepare("UPDATE private_blob SET payload=? WHERE id='blob-1'")
      .bind(f.blob)
      .run();
    await f.targetDb.prepare("DROP TRIGGER private_blob_after_insert").run();
    const wrongSchema = await f.observation(f.targetDb);
    await assert.rejects(
      f.createVerifier().verify(intent, f.input),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.deepEqual(await f.observation(f.targetDb), wrongSchema);
    assert.equal(
      await f.targetDb
        .prepare("SELECT count(*) AS count FROM trigger_log")
        .first("count"),
      1,
    );
    assertNoVerifierWrites(f);
  },
);

test(
  "source content and reference drift with unchanged counts refuse the frozen snapshot and wire request",
  bounded,
  async (t) => {
    const f = await fixture(t);
    const intent = await f.createVerifier().prepare(f.input);
    await f.restore();
    const targetBefore = await f.observation(f.targetDb);
    await f.sourceDb
      .prepare(
        "UPDATE materials SET title='Changed lesson',original_sha=? WHERE id='material-1'",
      )
      .bind(hash(encode("synthetic changed original")))
      .run();
    await f.sourceDb
      .prepare(
        "UPDATE durable_outbox SET id='job-pending-changed' WHERE id='job-pending'",
      )
      .run();
    const drift = await f.captureSource();
    assert.deepEqual(
      drift.tables.map((table) => [table.name, table.rowCount]),
      f.sourceImage.tables.map((table) => [table.name, table.rowCount]),
    );
    assert.notEqual(
      hash(encode(applicationSnapshot(drift))),
      f.scope.snapshotSha256,
    );
    assert.notEqual(hash(encode(wireImage(drift))), f.input.write.requestHash);
    assert.notDeepEqual(drift.objectReferences, f.sourceImage.objectReferences);
    assert.notDeepEqual(drift.jobReferences, f.sourceImage.jobReferences);
    const sourceBefore = await f.observation(f.sourceDb);
    await assert.rejects(
      f.createVerifier().verify(intent, f.input),
      code("ARTIFACT_MISMATCH"),
    );
    await assert.rejects(
      f.createVerifier().prepare(f.input),
      code("ARTIFACT_MISMATCH"),
    );
    assert.deepEqual(await f.observation(f.sourceDb), sourceBefore);
    assert.deepEqual(await f.observation(f.targetDb), targetBefore);
    assertNoVerifierWrites(f);
  },
);

test(
  "fixed D1 tuples, scope hash, restore request and strict intent reject foreign bindings including cross-side outbox aliases",
  bounded,
  async (t) => {
    const f = await fixture(t);
    const verifier = f.createVerifier();
    const intent = await verifier.prepare(f.input);
    const targetBefore = await f.observation(f.targetDb);
    const invalidInputs = [];
    function changed(transform) {
      const value = JSON.parse(canonical(f.input));
      transform(value);
      value.scopeHash = hash(encode(value.scope));
      return value;
    }
    invalidInputs.push([
      changed((value) => {
        value.scope.resources.find(
          (r) => r.role === "source-database",
        ).resourceId = "foreign-source";
      }),
      "ARTIFACT_MISMATCH",
    ]);
    invalidInputs.push([
      changed((value) => {
        value.scope.resources.find((r) => r.role === "source-jobs").resourceId =
          f.targetId;
      }),
      "ARTIFACT_MISMATCH",
    ]);
    invalidInputs.push([
      changed((value) => {
        value.scope.resources.find((r) => r.role === "target-jobs").namespace =
          { prefix: "foreign/", evidenceRef: "fixture:foreign" };
      }),
      "ARTIFACT_MISMATCH",
    ]);
    invalidInputs.push([
      changed((value) => {
        value.write.resourceId = f.sourceId;
      }),
      "ARTIFACT_MISMATCH",
    ]);
    invalidInputs.push([
      changed((value) => {
        value.write.requestHash = "f".repeat(64);
        value.write.writeId = `restore-database:${value.write.requestHash}`;
      }),
      "ARTIFACT_MISMATCH",
    ]);
    invalidInputs.push([
      changed((value) => {
        value.write.writeId = "restore-database:foreign";
      }),
      "ARTIFACT_MISMATCH",
    ]);
    invalidInputs.push([
      changed((value) => {
        value.write.namespace = {
          prefix: "foreign/",
          evidenceRef: "fixture:foreign",
        };
      }),
      "CAPTURE_INCOMPLETE",
    ]);
    invalidInputs.push([
      { ...f.input, scopeHash: "e".repeat(64) },
      "ARTIFACT_MISMATCH",
    ]);
    for (const [input, expected] of invalidInputs)
      await assert.rejects(verifier.prepare(input), code(expected));
    for (const foreign of [
      { ...intent, sourceResourceId: "foreign-source" },
      { ...intent, beforeSnapshotSha256: "a".repeat(64) },
      { ...intent, operationId: randomUUID() },
    ])
      await assert.rejects(
        verifier.verify(foreign, f.input),
        code("ARTIFACT_MISMATCH"),
      );
    await assert.rejects(
      verifier.verify({ ...intent, verified: true }, f.input),
      code("CAPTURE_INCOMPLETE"),
    );
    const readsBeforeLimit = f.counters.sourceReads;
    await assert.rejects(
      f
        .createVerifier({
          source: {
            ...f.options.source,
            limits: { ...limits, maxDatabaseBytes: 64 },
          },
        })
        .prepare(f.input),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.ok(f.counters.sourceReads > readsBeforeLimit);
    const readsBeforeReferences = f.counters.sourceReads;
    await assert.rejects(
      f
        .createVerifier({
          referenceProjector(snapshot) {
            const projected = f.options.referenceProjector(snapshot);
            return {
              ...projected,
              objectReferences: projected.objectReferences.map((ref, index) =>
                index === 0 ? { ...ref, sha256: "invalid" } : ref,
              ),
            };
          },
        })
        .prepare(f.input),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.ok(f.counters.sourceReads > readsBeforeReferences);
    assert.throws(
      () => f.createVerifier({ target: f.options.source }),
      code("RESOURCE_ALIAS"),
    );
    assert.throws(
      () => f.createVerifier({ gate: { verify: true } }),
      code("INVALID_PORT"),
    );
    assert.deepEqual(await f.observation(f.targetDb), targetBefore);
    assertNoVerifierWrites(f);
  },
);

test(
  "persisted open or changed maintenance epoch and revoked held state deny D1 verification",
  bounded,
  async (t) => {
    const f = await fixture(t);
    const verifier = f.createVerifier();
    const intent = await verifier.prepare(f.input);
    const readsBefore = f.counters.sourceReads + f.counters.targetReads;
    await f.setEpoch({ ...f.epoch, state: "open" });
    await assert.rejects(
      verifier.verify(intent, f.input),
      code("OPEN_OR_CHANGED_EPOCH"),
    );
    await f.setEpoch({ ...f.epoch, revision: randomUUID() });
    await assert.rejects(
      verifier.prepare(f.input),
      code("OPEN_OR_CHANGED_EPOCH"),
    );
    assert.equal(f.counters.sourceReads + f.counters.targetReads, readsBefore);
    await f.setEpoch(f.epoch);
    await f.revoke(false);
    await assert.rejects(
      verifier.verify(intent, f.input),
      code("GATE_REVOKED"),
    );
    assert.equal(f.counters.sourceReads + f.counters.targetReads, readsBefore);
    const control = await f.controlState();
    assert.equal(control.held, "revoked");
    assert.deepEqual(control.epoch, f.epoch);
    assert.equal(
      (await f.targetDb.prepare(schemaQuery).all()).results.length,
      0,
    );
    assertNoVerifierWrites(f);
  },
);

test(
  "revocation while pre-dispatch epoch IO is delayed dispatches zero source SQL after resumption",
  bounded,
  async (t) => {
    const f = await fixture(t);
    f.flags.delayEpochNumber = 3;
    const pending = f.createVerifier().prepare(f.input);
    const rejected = assert.rejects(pending, code("GATE_REVOKED"));
    await f.flags.entered.promise;
    assert.equal(f.counters.sourceReads, 0);
    assert.equal(f.counters.sourcePrepares, 0);
    await f.revoke();
    assert.equal((await f.controlState()).held, "revoked");
    f.flags.resume.resolve();
    await rejected;
    assert.equal(f.counters.sourceReads, 0);
    assert.equal(f.counters.sourcePrepares, 0);
    assert.equal(f.counters.targetReads, 0);
    assert.equal(f.counters.targetPrepares, 0);
    assert.equal(f.counters.restores, 0);
    assertNoVerifierWrites(f);
  },
);
