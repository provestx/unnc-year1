// Synthetic local SQLite and Miniflare R2 only. This copies a verified mirror
// to simulate a restored artifact; it is not an encrypted backup workflow.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteD1, principal } from "./stage2-intake-storage-helper.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-mirror-recovery-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
const entry = path.join(temp, "entry.mjs");
fs.writeFileSync(
  entry,
  [
    "large-upload-service",
    "large-upload-storage",
    "large-upload-repository",
    "large-upload-mirror-snapshot",
    "large-upload-mirror-recovery",
  ]
    .map(
      (name) =>
        `export * from ${JSON.stringify(path.join(app, `cloud/intake/${name}.ts`))};`,
    )
    .join("\n"),
);
await build({
  entryPoints: [entry],
  outfile: path.join(temp, "bundle.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  LargeUploadService,
  R2LargeUploadStorage,
  D1LargeUploadRepository,
  rebuildRestoredMirroredUpload,
} = await import(pathToFileURL(path.join(temp, "bundle.mjs")));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function makeDb(who) {
  const d = sqliteD1();
  d.db.exec(
    "CREATE TABLE auth_users(id TEXT PRIMARY KEY); CREATE TABLE material_intakes(owner_id TEXT,payload TEXT); CREATE TABLE material_ocr_artifacts(owner_id TEXT,byte_length INTEGER,created_at TEXT)",
  );
  d.db.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/stage2-drafts/0024-large-upload.sql"),
      "utf8",
    ),
  );
  d.db.prepare("INSERT INTO auth_users VALUES(?)").run(who.accountId);
  return d;
}
test("restored mirrored prefix is rebuilt in a fresh real local multipart upload", async (t) => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: ["SOURCE", "TARGET"],
    r2Persist: false,
    outboundService: () => {
      throw Error("external requests forbidden");
    },
  });
  t.after(() => mf.dispose());
  const sourceBucket = await mf.getR2Bucket("SOURCE"),
    rawTarget = await mf.getR2Bucket("TARGET"),
    who = principal(),
    sourceDb = makeDb(who),
    targetDb = makeDb(who);
  t.after(() => {
    sourceDb.db.close();
    targetDb.db.close();
  });
  const full = process.env.LARGE_MIRROR_RECOVERY_FULL === "1",
    count = full ? 19 : 1;
  const first = new Uint8Array(5 * 1024 * 1024).fill(18),
    last = full
      ? new Uint8Array(100_000_000 - count * first.length).fill(6)
      : Uint8Array.of(4, 5, 6);
  const whole = createHash("sha256");
  for (let i = 0; i < count; i++) whole.update(first);
  const hash = whole.update(last).digest("hex");
  const metadata = {
    operationId: randomUUID(),
    filename: "synthetic.pdf",
    byteLength: first.length * count + last.length,
    originalSha256: hash,
    courseId: randomUUID(),
    generateExercises: false,
    reviewBeforeArchive: true,
  };
  const auth = async () => [{ sql: "SELECT 1", bindings: [] }];
  const sourceRepo = new D1LargeUploadRepository(sourceDb, auth),
    sourceStorage = new R2LargeUploadStorage(sourceBucket),
    sourceService = new LargeUploadService(
      sourceRepo,
      sourceStorage,
      undefined,
      false,
      false,
      true,
    );
  const started = await sourceService.start(who, metadata);
  let partial = started;
  for (let number = 1; number <= count; number++)
    partial = await sourceService.part(
      who,
      metadata,
      number,
      digest(first),
      first,
    );
  assert.equal(partial.state, "uploading");
  assert.equal(partial.parts.length, count);
  const prefix = `upload-parts/${who.accountId}/${metadata.operationId}/${partial.attemptId}`,
    key = `${prefix}/1`;
  for (let number = 1; number <= count; number++) {
    const name = `${prefix}/${number}`,
      mirror = await sourceBucket.get(name);
    assert.ok(mirror);
    await rawTarget.put(name, await mirror.arrayBuffer(), {
      httpMetadata: {
        contentType: "application/octet-stream",
        cacheControl: "private, no-store",
      },
    });
  }
  const row = sourceDb.db
    .prepare(
      "SELECT * FROM material_large_upload_operations WHERE owner_id=? AND operation_id=?",
    )
    .get(who.accountId, metadata.operationId);
  targetDb.db
    .prepare("INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)")
    .run(
      row.owner_id,
      row.operation_id,
      row.request_hash,
      row.revision,
      row.state,
      row.payload,
    );
  const ids = [],
    targetBucket = {
      createMultipartUpload: (...args) =>
        rawTarget.createMultipartUpload(...args),
      get: (...args) => rawTarget.get(...args),
      put: (...args) => rawTarget.put(...args),
      resumeMultipartUpload(key, id) {
        ids.push(id);
        assert.notEqual(id, started.uploadId);
        return rawTarget.resumeMultipartUpload(key, id);
      },
    };
  let checks = 0;
  const fence = async () => {
    checks++;
  };
  const repo = new D1LargeUploadRepository(targetDb, auth),
    storage = new R2LargeUploadStorage(targetBucket, fence),
    service = new LargeUploadService(
      repo,
      storage,
      undefined,
      false,
      false,
      true,
    );
  const restored = await rebuildRestoredMirroredUpload({
    principal: who,
    snapshot: partial,
    repository: repo,
    storage,
    service,
    assertRestoreFence: fence,
  });
  assert.equal(restored.state, "uploading");
  assert.equal(restored.parts.length, count);
  assert.notEqual(restored.uploadId, started.uploadId);
  assert.notEqual(restored.attemptId, started.attemptId);
  await service.part(who, metadata, count + 1, digest(last), last);
  const complete = await service.finish(who, metadata);
  assert.equal(complete.state, "complete");
  assert.equal(complete.originalSha256, hash);
  assert.ok(ids.length >= 3);
  assert.ok(checks >= 4);
  assert.ok(
    await rawTarget.get(key),
    "restored source mirror remains available",
  );
  const lostDb = makeDb(who);
  t.after(() => lostDb.db.close());
  lostDb.db
    .prepare("INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)")
    .run(
      row.owner_id,
      row.operation_id,
      row.request_hash,
      row.revision,
      row.state,
      row.payload,
    );
  let attempts = 0;
  const lostBucket = {
    createMultipartUpload: (...args) =>
      rawTarget.createMultipartUpload(...args),
    get: (...args) => rawTarget.get(...args),
    put: (...args) => rawTarget.put(...args),
    resumeMultipartUpload(name, id) {
      assert.notEqual(id, started.uploadId);
      const upload = rawTarget.resumeMultipartUpload(name, id);
      return {
        async uploadPart(number, bytes) {
          attempts++;
          await upload.uploadPart(number, bytes);
          throw Error("synthetic lost response");
        },
        complete: (...args) => upload.complete(...args),
      };
    },
  };
  const lostRepo = new D1LargeUploadRepository(lostDb, auth),
    lostStorage = new R2LargeUploadStorage(lostBucket, fence),
    lostService = new LargeUploadService(
      lostRepo,
      lostStorage,
      undefined,
      false,
      false,
      true,
    );
  await assert.rejects(
    rebuildRestoredMirroredUpload({
      principal: who,
      snapshot: partial,
      repository: lostRepo,
      storage: lostStorage,
      service: lostService,
      assertRestoreFence: fence,
    }),
    /lost response/,
  );
  const uncertain = await lostRepo.read(who.accountId, metadata.operationId);
  assert.equal(uncertain.state, "unknown");
  assert.equal(uncertain.pending.sha256, digest(first));
  assert.equal(attempts, 1);
  assert.ok(
    await rawTarget.get(key),
    "uncertain recovery retains its protected source mirror",
  );
});
