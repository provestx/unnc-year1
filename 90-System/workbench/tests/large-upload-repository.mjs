import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { sqliteD1 } from "./stage2-intake-storage-helper.mjs";
const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-upload-repository-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({
  entryPoints: [path.join(app, "cloud/intake/large-upload-repository.ts")],
  outfile: path.join(temp, "repository.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { D1LargeUploadRepository } = await import(
  pathToFileURL(path.join(temp, "repository.mjs"))
);
const hash = "a".repeat(64);

test("durable multipart operations enforce owner, replay and atomic claim conflicts", async () => {
  const d1 = sqliteD1();
  try {
    d1.db.exec(
      "PRAGMA foreign_keys=ON; CREATE TABLE auth_users(id TEXT PRIMARY KEY); CREATE TABLE material_intakes(owner_id TEXT,payload TEXT); CREATE TABLE material_ocr_artifacts(owner_id TEXT,byte_length INTEGER,created_at TEXT)",
    );
    d1.db.exec(
      fs.readFileSync(
        path.join(app, "cloud/migrations/stage2-drafts/0024-large-upload.sql"),
        "utf8",
      ),
    );
    const ownerId = randomUUID(),
      other = randomUUID(),
      operationId = randomUUID();
    d1.db.prepare("INSERT INTO auth_users(id) VALUES(?)").run(ownerId);
    d1.db.prepare("INSERT INTO auth_users(id) VALUES(?)").run(other);
    const repo = new D1LargeUploadRepository(d1, async () => [
      { sql: "SELECT 1", bindings: [] },
    ]);
    const input = {
      ownerId,
      operationId,
      requestHash: hash,
      originalSha256: hash,
      byteLength: 3,
      filename: "synthetic.pdf",
      courseId: randomUUID(),
      generateExercises: false,
      reviewBeforeArchive: true,
    };
    const created = await repo.create(input);
    assert.deepEqual(await repo.create(input), created);
    await assert.rejects(
      repo.create({ ...input, originalSha256: "b".repeat(64) }),
      (error) => error.code === "IDEMPOTENCY_CONFLICT",
    );
    assert.equal(await repo.read(other, operationId), null);
    const originalPayload = d1.db
      .prepare(
        "SELECT payload FROM material_large_upload_operations WHERE owner_id=? AND operation_id=?",
      )
      .get(ownerId, operationId).payload;
    const sortedPayload = JSON.stringify(
      JSON.parse(originalPayload),
      Object.keys(JSON.parse(originalPayload)).sort(),
    );
    d1.db
      .prepare(
        "UPDATE material_large_upload_operations SET payload=? WHERE owner_id=? AND operation_id=?",
      )
      .run(sortedPayload, ownerId, operationId);
    const conflicting = new D1LargeUploadRepository(d1, async () => {
      d1.db
        .prepare(
          "UPDATE material_large_upload_operations SET payload=? WHERE owner_id=? AND operation_id=?",
        )
        .run(originalPayload, ownerId, operationId);
      return [{ sql: "SELECT 1", bindings: [] }];
    });
    await assert.rejects(conflicting.started(created, "synthetic-upload-id"), {
      code: "REVISION_CONFLICT",
    });
    const started = await repo.started(created, "synthetic-upload-id");
    const denied = new D1LargeUploadRepository(d1, async () => [
      { sql: "SELECT 0", bindings: [] },
    ]);
    await assert.rejects(
      denied.claimPart(started, { partNumber: 1, byteLength: 3, sha256: hash }),
    );
    assert.deepEqual(await repo.read(ownerId, operationId), started);
    const claim = { partNumber: 1, byteLength: 3, sha256: hash };
    const attempts = await Promise.allSettled([
      repo.claimPart(started, claim),
      repo.claimPart(started, claim),
    ]);
    assert.equal(
      attempts.filter((item) => item.status === "fulfilled").length,
      1,
    );
    assert.equal(
      attempts.filter(
        (item) =>
          item.status === "rejected" &&
          item.reason.code === "REVISION_CONFLICT",
      ).length,
      1,
    );
    const writing = attempts.find((item) => item.status === "fulfilled").value;
    const unknown = await repo.unknown(writing);
    const restarted = await repo.restart(unknown);
    assert.equal(restarted.operationId, created.operationId);
    assert.notEqual(restarted.attemptId, created.attemptId);
    assert.equal(
      (await repo.read(ownerId, operationId)).revision,
      restarted.revision,
    );
  } finally {
    d1.db.close();
  }
});

test("large upload reservations share the existing daily byte cap atomically", async () => {
  const d1 = sqliteD1();
  try {
    d1.db.exec(
      "CREATE TABLE auth_users(id TEXT PRIMARY KEY); CREATE TABLE material_intakes(owner_id TEXT,payload TEXT); CREATE TABLE material_ocr_artifacts(owner_id TEXT,byte_length INTEGER,created_at TEXT)",
    );
    d1.db.exec(
      fs.readFileSync(
        path.join(app, "cloud/migrations/stage2-drafts/0024-large-upload.sql"),
        "utf8",
      ),
    );
    const ownerId = randomUUID();
    d1.db.prepare("INSERT INTO auth_users(id) VALUES(?)").run(ownerId);
    const repo = new D1LargeUploadRepository(
      d1,
      async () => [{ sql: "SELECT 1", bindings: [] }],
      () => new Date("2026-11-03T12:00:00.000Z"),
    );
    const base = {
      ownerId,
      requestHash: hash,
      originalSha256: hash,
      byteLength: 60_000_000,
      filename: "synthetic.pdf",
      courseId: randomUUID(),
      generateExercises: false,
      reviewBeforeArchive: true,
    };
    const results = await Promise.allSettled([
      repo.create({ ...base, operationId: randomUUID() }),
      repo.create({ ...base, operationId: randomUUID() }),
    ]);
    assert.equal(
      results.filter((item) => item.status === "fulfilled").length,
      1,
    );
    assert.equal(
      d1.db
        .prepare("SELECT count(*) AS n FROM material_large_upload_operations")
        .get().n,
      1,
    );
    const other = randomUUID();
    d1.db.prepare("INSERT INTO auth_users(id) VALUES(?)").run(other);
    d1.db
      .prepare("INSERT INTO material_intakes(owner_id,payload) VALUES(?,?)")
      .run(
        other,
        JSON.stringify({
          uploadedAt: "2026-11-03T10:00:00.000Z",
          byteLength: 5_000_000,
        }),
      );
    await assert.rejects(
      repo.create({
        ...base,
        ownerId: other,
        operationId: randomUUID(),
        byteLength: 100_000_000,
      }),
    );
    assert.equal(
      d1.db
        .prepare(
          "SELECT count(*) AS n FROM material_large_upload_operations WHERE owner_id=?",
        )
        .get(other).n,
      0,
    );
  } finally {
    d1.db.close();
  }
});
test("a retained 100 MB zero-part upload blocks a new 90 MB reservation on the same day", async () => {
  const d1 = sqliteD1();
  try {
    d1.db.exec(
      "CREATE TABLE auth_users(id TEXT PRIMARY KEY); CREATE TABLE material_intakes(owner_id TEXT,payload TEXT); CREATE TABLE material_ocr_artifacts(owner_id TEXT,byte_length INTEGER,created_at TEXT)",
    );
    d1.db.exec(
      fs.readFileSync(
        path.join(app, "cloud/migrations/stage2-drafts/0024-large-upload.sql"),
        "utf8",
      ),
    );
    const ownerId = randomUUID(),
      oldId = randomUUID(),
      nextId = randomUUID();
    d1.db.prepare("INSERT INTO auth_users(id) VALUES(?)").run(ownerId);
    const repo = new D1LargeUploadRepository(
      d1,
      async () => [{ sql: "SELECT 1", bindings: [] }],
      () => new Date("2026-11-06T05:00:00.000Z"),
    );
    const base = {
      ownerId,
      requestHash: hash,
      originalSha256: hash,
      byteLength: 100_000_000,
      filename: "candidate-acceptance.pdf",
      courseId: randomUUID(),
      generateExercises: false,
      reviewBeforeArchive: true,
    };
    const old = await repo.started(
      await repo.create({ ...base, operationId: oldId }),
      "synthetic-upload",
    );
    assert.equal(old.parts.length, 0);
    await assert.rejects(
      repo.create({ ...base, operationId: nextId, byteLength: 90_000_000 }),
    );
    assert.equal(await repo.read(ownerId, nextId), null);
    assert.deepEqual(await repo.read(ownerId, oldId), old);
    // Merely marking the existing record failed does not free the byte quota.
    d1.db
      .prepare(
        "UPDATE material_large_upload_operations SET state='failed',payload=json_set(payload,'$.state','failed') WHERE owner_id=? AND operation_id=?",
      )
      .run(ownerId, oldId);
    await assert.rejects(
      repo.create({ ...base, operationId: nextId, byteLength: 90_000_000 }),
    );
    assert.equal(await repo.read(ownerId, nextId), null);
  } finally {
    d1.db.close();
  }
});
