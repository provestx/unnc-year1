// Disposable independent D1/R2 resources and synthetic rows/bytes only.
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage8-backup-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/production-backup.ts")],
  outfile: path.join(temp, "backup.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "backup.mjs")));
const sourceRevision = "ea4ecf991f31c244a8bb6353e3bb3d2e6b38df3a";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const canonical = api.productionBackupCanonicalJson;
const bytes = (value) => new TextEncoder().encode(canonical(value));
const quoted = (value) => '"' + value.replaceAll('"', '""') + '"';
const reject = (promise, code) =>
  assert.rejects(promise, (error) => error.code === code);
const schemaSql = `SELECT type,name,tbl_name AS tableName,sql FROM sqlite_master
  WHERE name NOT LIKE 'sqlite_%' AND name NOT IN ('_cf_METADATA','_cf_KV') AND sql IS NOT NULL ORDER BY type,name`;
const originalKey = "original/synthetic/source";
const cleanKey = "clean/synthetic/source";
const originalBytes = new Uint8Array([0, 255, 17, 128, 1, 2, 3]);
const cleanBytes = new TextEncoder().encode("SYNTHETIC_净副本_only");

async function fixture(t, { absent = false } = {}) {
  const id = crypto.randomUUID();
  let outboundCalls = 0;
  function miniflare(side) {
    const mf = new Miniflare({
      modules: true,
      script:
        "export default {fetch(){return new Response('synthetic backup')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      d1Databases: { DB: `stage8-${side}-${id}` },
      d1Persist: false,
      r2Buckets: absent
        ? {}
        : {
            ORIGINALS: `stage8-${side}-original-${id}`,
            CLEAN: `stage8-${side}-clean-${id}`,
          },
      r2Persist: false,
      outboundService: () => {
        outboundCalls++;
        throw Error("External backup calls forbidden");
      },
    });
    t.after(() => mf.dispose());
    return mf;
  }
  const sourceMf = miniflare("source"),
    targetMf = miniflare("target");
  const sourceDb = await sourceMf.getD1Database("DB"),
    targetDb = await targetMf.getD1Database("DB");
  const originals = absent ? null : await sourceMf.getR2Bucket("ORIGINALS");
  const clean = absent ? null : await sourceMf.getR2Bucket("CLEAN");
  const targetOriginals = absent
    ? null
    : await targetMf.getR2Bucket("ORIGINALS");
  const targetClean = absent ? null : await targetMf.getR2Bucket("CLEAN");
  for (const sql of [
    "CREATE TABLE fence(singleton INTEGER PRIMARY KEY,state TEXT NOT NULL,revision TEXT NOT NULL,manifest_hash TEXT NOT NULL,deployment_revision TEXT NOT NULL)",
    "CREATE TABLE material_originals(id TEXT PRIMARY KEY,object_key TEXT NOT NULL,sha256 TEXT NOT NULL)",
    "CREATE TABLE material_clean(id TEXT PRIMARY KEY,original_id TEXT NOT NULL REFERENCES material_originals(id),object_key TEXT NOT NULL,sha256 TEXT NOT NULL)",
    "CREATE TABLE durable_outbox(id TEXT PRIMARY KEY,state TEXT NOT NULL,attempt INTEGER NOT NULL,operation_id TEXT NOT NULL,request_hash TEXT NOT NULL,payload TEXT NOT NULL,original_id TEXT REFERENCES material_originals(id))",
    "CREATE TABLE private_blob(id TEXT PRIMARY KEY,payload BLOB NOT NULL)",
    "CREATE INDEX clean_original_idx ON material_clean(original_id)",
  ])
    await sourceDb.prepare(sql).run();
  const closedRevision = crypto.randomUUID(),
    manifestHash = hash(bytes("synthetic manifest"));
  await sourceDb
    .prepare("INSERT INTO fence VALUES(1,'closed',?,?,?)")
    .bind(closedRevision, manifestHash, "stage8-synthetic")
    .run();
  await sourceDb
    .prepare("INSERT INTO private_blob VALUES('blob',?)")
    .bind(new Uint8Array([0, 255, 65]))
    .run();
  if (!absent) {
    await sourceDb
      .prepare("INSERT INTO material_originals VALUES('original',?,?)")
      .bind(originalKey, hash(originalBytes))
      .run();
    await sourceDb
      .prepare("INSERT INTO material_clean VALUES('clean','original',?,?)")
      .bind(cleanKey, hash(cleanBytes))
      .run();
    await originals.put(originalKey, originalBytes);
    await originals.put(
      "original/synthetic/unreferenced",
      new Uint8Array([8, 9]),
    );
    await clean.put(cleanKey, cleanBytes);
  }
  for (const [jobId, state, attempt] of [
    ["job-pending", "pending", 0],
    ["job-flight", "in-flight", 2],
  ])
    await sourceDb
      .prepare("INSERT INTO durable_outbox VALUES(?,?,?,?,?,?,?)")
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
        absent ? null : "original",
      )
      .run();
  const counts = { sourceCaptures: 0, targetRestores: 0, puts: 0 };
  function normalizedRow(row) {
    return Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        Array.isArray(value) ? { blob: value } : value,
      ]),
    );
  }
  async function databaseCapture(db) {
    const schema = (await db.prepare(schemaSql).all()).results;
    const tables = [];
    for (const row of schema.filter((r) => r.type === "table")) {
      const columns = (
        await db.prepare(`PRAGMA table_info(${quoted(row.name)})`).all()
      ).results.map((r) => r.name);
      const rows = (
        await db.prepare(`SELECT * FROM ${quoted(row.name)}`).all()
      ).results.map(normalizedRow);
      rows.sort((a, b) =>
        canonical(a) < canonical(b) ? -1 : canonical(a) > canonical(b) ? 1 : 0,
      );
      tables.push({
        name: row.name,
        columns,
        rowsBytes: bytes(rows),
        rowCount: rows.length,
      });
    }
    const originalsRows = tables.find((r) => r.name === "material_originals");
    const cleanRows = tables.find((r) => r.name === "material_clean");
    const outbox = tables.find((r) => r.name === "durable_outbox");
    return {
      schemaBytes: bytes(schema),
      tables,
      objectReferences: [
        ...(originalsRows
          ? JSON.parse(new TextDecoder().decode(originalsRows.rowsBytes)).map(
              (r) => ({
                store: "originals",
                key: r.object_key,
                sha256: r.sha256,
              }),
            )
          : []),
        ...(cleanRows
          ? JSON.parse(new TextDecoder().decode(cleanRows.rowsBytes)).map(
              (r) => ({ store: "clean", key: r.object_key, sha256: r.sha256 }),
            )
          : []),
      ],
      jobReferences: outbox
        ? JSON.parse(new TextDecoder().decode(outbox.rowsBytes)).map(
            (r) => r.id,
          )
        : [],
      foreignKeyViolations: (await db.prepare("PRAGMA foreign_key_check").all())
        .results.length,
    };
  }
  async function restoreDatabase(db, image, gate) {
    const schema = JSON.parse(new TextDecoder().decode(image.schemaBytes));
    const pending = new Map(image.tables.map((table) => [table.name, table]));
    for (const row of schema.filter((r) => r.type === "table"))
      await gate.run(() => db.prepare(row.sql).run());
    const complete = new Set();
    while (pending.size) {
      let advanced = false;
      for (const [name, table] of pending) {
        const fk = (
          await db.prepare(`PRAGMA foreign_key_list(${quoted(name)})`).all()
        ).results;
        if (fk.some((r) => r.table !== name && !complete.has(r.table)))
          continue;
        const rows = JSON.parse(new TextDecoder().decode(table.rowsBytes));
        if (rows.length) {
          const sql = `INSERT INTO ${quoted(name)}(${table.columns.map(quoted).join(",")}) VALUES(${table.columns.map(() => "?").join(",")})`;
          await gate.run(() =>
            db.batch(
              rows.map((row) =>
                db
                  .prepare(sql)
                  .bind(
                    ...table.columns.map((column) =>
                      row[column] && typeof row[column] === "object"
                        ? new Uint8Array(row[column].blob)
                        : row[column],
                    ),
                  ),
              ),
            ),
          );
        }
        complete.add(name);
        pending.delete(name);
        advanced = true;
      }
      if (!advanced) throw Error("SYNTHETIC_RESTORE_FK_CYCLE");
    }
    for (const row of schema.filter((r) => r.type !== "table"))
      await gate.run(() => db.prepare(row.sql).run());
  }
  function databasePort(db, side) {
    return {
      identity: { resourceId: `d1:${side}:${id}`, handle: db },
      async capture() {
        if (side === "source") counts.sourceCaptures++;
        return databaseCapture(db);
      },
      async restore(image, gate) {
        counts.targetRestores++;
        await restoreDatabase(db, image, gate);
      },
    };
  }
  function storagePort(bucket, side, store) {
    if (absent)
      return {
        state: "absent",
        evidenceRef: `synthetic:inventory:${side}:${store}:absent`,
      };
    return {
      state: "present",
      identity: { resourceId: `r2:${side}:${store}:${id}`, handle: bucket },
      async list() {
        const objects = [];
        let cursor;
        do {
          const page = await bucket.list(cursor ? { cursor } : {});
          for (const entry of page.objects) {
            const object = await bucket.get(entry.key);
            const content = new Uint8Array(await object.arrayBuffer());
            objects.push({
              key: entry.key,
              bytes: entry.size,
              sha256: hash(content),
            });
          }
          cursor = page.truncated ? page.cursor : undefined;
        } while (cursor);
        return objects;
      },
      async read(key) {
        const object = await bucket.get(key);
        return object ? new Uint8Array(await object.arrayBuffer()) : null;
      },
      async put(key, value) {
        counts.puts++;
        await bucket.put(key, value);
      },
    };
  }
  function jobsPort(db, side) {
    return {
      mode: "durable-outbox",
      identity: { resourceId: `d1:${side}:${id}:outbox`, handle: db },
      async capture() {
        const present = await db
          .prepare("SELECT name FROM sqlite_master WHERE name='durable_outbox'")
          .first();
        if (!present) return [];
        const rows = (await db.prepare("SELECT * FROM durable_outbox").all())
          .results;
        return rows.map((row) => ({
          id: row.id,
          state: row.state,
          attempt: row.attempt,
          operationId: row.operation_id,
          requestHash: row.request_hash,
          payloadBytes: new TextEncoder().encode(row.payload),
          rowReferences: [
            { table: "durable_outbox", sha256: hash(bytes(row)) },
          ],
          objectReferences: absent
            ? []
            : [
                {
                  store: "originals",
                  key: originalKey,
                  sha256: hash(originalBytes),
                },
              ],
        }));
      },
      // Full D1 restore already restored the durable rows; no Queue or job execution.
      async restore(_jobs, gate) {
        await gate.run(async () => {});
      },
    };
  }
  const options = {
    epoch: {
      async read() {
        const r = await sourceDb
          .prepare("SELECT * FROM fence WHERE singleton=1")
          .first();
        return {
          state: r.state,
          revision: r.revision,
          manifestHash: r.manifest_hash,
          deploymentRevision: r.deployment_revision,
        };
      },
    },
    source: {
      database: databasePort(sourceDb, "source"),
      originals: storagePort(originals, "source", "originals"),
      clean: storagePort(clean, "source", "clean"),
      jobs: jobsPort(sourceDb, "source"),
    },
    target: {
      database: databasePort(targetDb, "target"),
      originals: storagePort(targetOriginals, "target", "originals"),
      clean: storagePort(targetClean, "target", "clean"),
      jobs: jobsPort(targetDb, "target"),
    },
  };
  t.after(() => assert.equal(outboundCalls, 0));
  return {
    options,
    sourceDb,
    targetDb,
    originals,
    targetOriginals,
    clean,
    targetClean,
    counts,
    closedRevision,
    manifestHash,
    expected: { sourceRevision, closedRevision, manifestHash },
    capture: () =>
      api
        .createProductionBackupCoordinator(options)
        .captureAndRestore({ sourceRevision }),
    databaseCapture,
    restoreDatabase,
    async changeEpoch(state = "closed") {
      await sourceDb
        .prepare("UPDATE fence SET state=?,revision=?")
        .bind(state, crypto.randomUUID())
        .run();
    },
  };
}

test("independent actual D1/R2 restore preserves full schema, BLOB rows, all objects, references and uncertain durable outbox", async (t) => {
  const f = await fixture(t);
  const sourceBefore = await f.databaseCapture(f.sourceDb);
  let savedGate;
  const restore = f.options.target.database.restore;
  f.options.target.database.restore = async (image, gate) => {
    savedGate = gate;
    await restore(image, gate);
  };
  const coordinator = api.createProductionBackupCoordinator(f.options);
  const proof = await coordinator.captureAndRestore({ sourceRevision });
  const summary = await coordinator.verify(proof, f.expected);
  assert.equal(summary.tableCount, 5);
  assert.equal(summary.rowCount, 6);
  assert.equal(summary.objectCount, 3);
  assert.equal(
    summary.objectBytes,
    originalBytes.byteLength + cleanBytes.byteLength + 2,
  );
  assert.equal(summary.jobCount, 2);
  assert.equal(summary.jobMode, "durable-outbox");
  assert.equal(summary.actualIndependentReadback, true);
  assert.equal(summary.grantsProductionAdmission, false);
  assert.deepEqual(summary.absentStores, []);
  assert.match(summary.proofSha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(await f.databaseCapture(f.sourceDb), sourceBefore);
  const restored = await f.databaseCapture(f.targetDb);
  assert.deepEqual(restored, sourceBefore);
  assert.deepEqual(
    new Uint8Array(
      await (await f.targetOriginals.get(originalKey)).arrayBuffer(),
    ),
    originalBytes,
  );
  assert.deepEqual(
    new Uint8Array(await (await f.targetClean.get(cleanKey)).arrayBuffer()),
    cleanBytes,
  );
  assert.deepEqual(
    new Uint8Array(
      await (
        await f.targetOriginals.get("original/synthetic/unreferenced")
      ).arrayBuffer(),
    ),
    new Uint8Array([8, 9]),
  );
  assert.deepEqual(
    (
      await f.targetDb
        .prepare("SELECT state,attempt FROM durable_outbox ORDER BY id")
        .all()
    ).results,
    [
      { state: "in-flight", attempt: 2 },
      { state: "pending", attempt: 0 },
    ],
  );
  const cloned = structuredClone(proof);
  await reject(coordinator.verify(cloned, f.expected), "INVALID_PROOF");
  await reject(
    api.createProductionBackupCoordinator(f.options).verify(proof, f.expected),
    "INVALID_PROOF",
  );
  await reject(
    coordinator.verify(proof, {
      ...f.expected,
      sourceRevision: "a".repeat(40),
    }),
    "INVALID_PROOF",
  );
  let lateWrites = 0;
  await reject(
    savedGate.run(async () => {
      lateWrites++;
      await f.targetDb.prepare("DELETE FROM private_blob").run();
    }),
    "GATE_REVOKED",
  );
  assert.equal(lateWrites, 0);
});

test("explicit absent R2 and durable outbox require no bucket or Queue subscription", async (t) => {
  const f = await fixture(t, { absent: true });
  const coordinator = api.createProductionBackupCoordinator(f.options);
  const summary = await coordinator.verify(
    await coordinator.captureAndRestore({ sourceRevision }),
    f.expected,
  );
  assert.deepEqual(summary.absentStores, ["originals", "clean"]);
  assert.equal(summary.objectCount, 0);
  assert.equal(summary.jobCount, 2);
  assert.equal(f.counts.puts, 0);
});

test("physical resource IDs, cross-role handles and non-string identities fail before IO", async (t) => {
  const f = await fixture(t);
  const base = f.options.target.database.identity;
  f.options.target.database.identity = {
    ...base,
    resourceId: f.options.source.database.identity.resourceId,
  };
  assert.throws(
    () => api.createProductionBackupCoordinator(f.options),
    (e) => e.code === "RESOURCE_ALIAS",
  );
  f.options.target.database.identity = {
    ...base,
    handle: f.options.source.originals.identity.handle,
  };
  assert.throws(
    () => api.createProductionBackupCoordinator(f.options),
    (e) => e.code === "RESOURCE_ALIAS",
  );
  for (const value of [123, Object("r2:alias"), null, undefined]) {
    f.options.target.database.identity = { ...base, resourceId: value };
    assert.throws(
      () => api.createProductionBackupCoordinator(f.options),
      (e) => e.code === "INVALID_PORT",
    );
  }
  assert.equal(f.counts.sourceCaptures, 0);
  assert.equal(f.counts.targetRestores, 0);
});

test("missing controlled ports and non-string source revision fail without capture", async (t) => {
  const f = await fixture(t);
  const restore = f.options.target.database.restore;
  f.options.target.database.restore = undefined;
  assert.throws(
    () => api.createProductionBackupCoordinator(f.options),
    (e) => e.code === "INVALID_PORT",
  );
  f.options.target.database.restore = restore;
  const read = f.options.source.originals.read;
  f.options.source.originals.read = undefined;
  assert.throws(
    () => api.createProductionBackupCoordinator(f.options),
    (e) => e.code === "INVALID_PORT",
  );
  f.options.source.originals.read = read;
  await reject(
    api
      .createProductionBackupCoordinator(f.options)
      .captureAndRestore({ sourceRevision: Object(sourceRevision) }),
    "INVALID_PORT",
  );
  assert.equal(f.counts.sourceCaptures, 0);
});

test("same-side D1 outbox is allowed, but unnamespaced shared R2 and aliased Queue handles are refused", async (t) => {
  const f = await fixture(t);
  assert.equal(
    f.options.source.database.identity.handle,
    f.options.source.jobs.identity.handle,
  );
  assert.notEqual(
    f.options.source.database.identity.resourceId,
    f.options.source.jobs.identity.resourceId,
  );
  const originalIdentity = f.options.source.originals.identity;
  f.options.source.originals.identity = {
    ...originalIdentity,
    handle: f.options.source.clean.identity.handle,
  };
  assert.throws(
    () => api.createProductionBackupCoordinator(f.options),
    (e) => e.code === "RESOURCE_ALIAS",
  );
  f.options.source.originals.identity = originalIdentity;
  f.options.source.jobs.mode = "queue";
  f.options.target.jobs.mode = "queue";
  assert.throws(
    () => api.createProductionBackupCoordinator(f.options),
    (e) => e.code === "RESOURCE_ALIAS",
  );
  f.options.source.jobs.mode = "durable-outbox";
  f.options.target.jobs.mode = "durable-outbox";
  f.options.target.jobs.identity = {
    ...f.options.target.jobs.identity,
    handle: {},
  };
  assert.throws(
    () => api.createProductionBackupCoordinator(f.options),
    (e) => e.code === "INVALID_PORT",
  );
  assert.equal(f.counts.sourceCaptures, 0);
  assert.equal(f.counts.targetRestores, 0);
});

test("open start and source-read closed revision drift issue no proof or restore", async (t) => {
  const f = await fixture(t);
  await f.changeEpoch("open");
  await reject(f.capture(), "OPEN_OR_CHANGED_EPOCH");
  await f.changeEpoch("closed");
  const read = f.options.source.originals.read;
  f.options.source.originals.read = async (key) => {
    const result = await read(key);
    await f.changeEpoch();
    return result;
  };
  await reject(f.capture(), "OPEN_OR_CHANGED_EPOCH");
  assert.equal(f.counts.targetRestores, 0);
  assert.equal(f.counts.puts, 0);
});

test("epoch drift at an actual restore mutation boundary stops the next write and preserves partial failure", async (t) => {
  const f = await fixture(t);
  let writes = 0,
    retainedGate;
  f.options.target.database.restore = async (_image, gate) => {
    retainedGate = gate;
    await gate.run(async () => {
      writes++;
      await f.targetDb.prepare("CREATE TABLE partial(id INTEGER)").run();
    });
    await f.changeEpoch();
    await gate.run(async () => {
      writes++;
      await f.targetDb.prepare("INSERT INTO partial VALUES(1)").run();
    });
  };
  await reject(f.capture(), "OPEN_OR_CHANGED_EPOCH");
  assert.equal(writes, 1);
  assert.equal(
    (await f.targetDb.prepare("SELECT COUNT(*) n FROM partial").first()).n,
    0,
  );
  assert.equal(f.counts.puts, 0);
  await reject(
    retainedGate.run(async () => {
      writes++;
    }),
    "GATE_REVOKED",
  );
  assert.equal(writes, 1);
});

test("a failed adapter revokes retained gate even if the source stays at the same closed epoch", async (t) => {
  const f = await fixture(t);
  let retainedGate;
  f.options.target.database.restore = async (_image, gate) => {
    retainedGate = gate;
    await gate.run(() =>
      f.targetDb.prepare("CREATE TABLE partial(id INTEGER)").run(),
    );
    throw Error("SYNTHETIC_PARTIAL_RESTORE_FAILURE");
  };
  await reject(f.capture(), "PORT_FAILURE");
  let lateWrites = 0;
  await reject(
    retainedGate.run(async () => {
      lateWrites++;
      await f.targetDb.prepare("INSERT INTO partial VALUES(1)").run();
    }),
    "GATE_REVOKED",
  );
  assert.equal(lateWrites, 0);
  assert.equal(
    (await f.targetDb.prepare("SELECT COUNT(*) n FROM partial").first()).n,
    0,
  );
});

test("target object-byte corruption invalidates actual independent readback", async (t) => {
  const f = await fixture(t);
  const put = f.options.target.originals.put;
  f.options.target.originals.put = async (key, value) => {
    const copy = value.slice();
    copy[0] ^= 255;
    await put(key, copy);
  };
  await reject(f.capture(), "RESTORE_MISMATCH");
  assert.equal(
    (
      await f.sourceDb
        .prepare("SELECT COUNT(*) n FROM material_originals")
        .first()
    ).n,
    1,
  );
  assert.deepEqual(
    new Uint8Array(await (await f.originals.get(originalKey)).arrayBuffer()),
    originalBytes,
  );
});

test("source drift after restoration but before proof is rejected", async (t) => {
  const f = await fixture(t);
  const restore = f.options.target.jobs.restore;
  f.options.target.jobs.restore = async (jobs, gate) => {
    await restore(jobs, gate);
    await f.originals.put(originalKey, new Uint8Array([42]));
  };
  await reject(f.capture(), "CAPTURE_INCOMPLETE");
});

test("row drift and invalid outbox row references cannot produce complete proof", async (t) => {
  const f = await fixture(t);
  const restore = f.options.target.database.restore;
  f.options.target.database.restore = async (image, gate) => {
    await restore(image, gate);
    await gate.run(() =>
      f.targetDb
        .prepare("UPDATE private_blob SET payload=?")
        .bind(new Uint8Array([7]))
        .run(),
    );
  };
  await reject(f.capture(), "RESTORE_MISMATCH");
  const g = await fixture(t);
  const capture = g.options.source.jobs.capture;
  g.options.source.jobs.capture = async () =>
    (await capture()).map((j) => ({
      ...j,
      rowReferences: [{ table: "durable_outbox", sha256: "0".repeat(64) }],
    }));
  await reject(g.capture(), "CAPTURE_INCOMPLETE");
  assert.equal(g.counts.targetRestores, 0);
});

test("a missing actual source object rejects database references before target writes", async (t) => {
  const f = await fixture(t);
  await f.clean.delete(cleanKey);
  await reject(f.capture(), "CAPTURE_INCOMPLETE");
  assert.equal(f.counts.targetRestores, 0);
  assert.equal(f.counts.puts, 0);
});

test("a database capture omitting a schema table is incomplete before any restoration", async (t) => {
  const f = await fixture(t);
  const capture = f.options.source.database.capture;
  f.options.source.database.capture = async () => {
    const image = await capture();
    return {
      ...image,
      tables: image.tables.filter((r) => r.name !== "private_blob"),
    };
  };
  await reject(f.capture(), "CAPTURE_INCOMPLETE");
  assert.equal(f.counts.targetRestores, 0);
});

test("verification checks current independent rows, objects and epoch instead of a saved boolean", async (t) => {
  const f = await fixture(t);
  const coordinator = api.createProductionBackupCoordinator(f.options);
  const proof = await coordinator.captureAndRestore({ sourceRevision });
  await f.targetDb
    .prepare("UPDATE durable_outbox SET attempt=3 WHERE id='job-flight'")
    .run();
  await reject(coordinator.verify(proof, f.expected), "RESTORE_MISMATCH");
  await f.targetDb
    .prepare("UPDATE durable_outbox SET attempt=2 WHERE id='job-flight'")
    .run();
  await f.targetClean.put(cleanKey, new Uint8Array([1]));
  await reject(coordinator.verify(proof, f.expected), "RESTORE_MISMATCH");
  await f.changeEpoch();
  await reject(coordinator.verify(proof, f.expected), "OPEN_OR_CHANGED_EPOCH");
});

test("target already containing any schema is refused without overwriting it", async (t) => {
  const f = await fixture(t);
  await f.targetDb.prepare("CREATE TABLE unrelated(id INTEGER)").run();
  await f.targetDb.prepare("INSERT INTO unrelated VALUES(71)").run();
  await reject(f.capture(), "TARGET_NOT_EMPTY");
  assert.deepEqual(
    (await f.targetDb.prepare("SELECT * FROM unrelated").all()).results,
    [{ id: 71 }],
  );
  assert.equal(f.counts.targetRestores, 0);
});
