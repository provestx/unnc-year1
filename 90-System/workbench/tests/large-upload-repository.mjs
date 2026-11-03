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
const { build } = createRequire(require.resolve("wrangler/package.json"))("esbuild");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-upload-repository-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({ entryPoints: [path.join(app, "cloud/intake/large-upload-repository.ts")], outfile: path.join(temp, "repository.mjs"), bundle: true, platform: "node", format: "esm" });
const { D1LargeUploadRepository } = await import(pathToFileURL(path.join(temp, "repository.mjs")));
const hash = "a".repeat(64);

test("durable multipart operations enforce owner, replay and atomic claim conflicts", async () => {
  const d1 = sqliteD1();
  try {
    d1.db.exec("PRAGMA foreign_keys=ON; CREATE TABLE auth_users(id TEXT PRIMARY KEY)");
    d1.db.exec(fs.readFileSync(path.join(app, "cloud/migrations/stage2-drafts/0024-large-upload.sql"), "utf8"));
    const ownerId = randomUUID(), other = randomUUID(), operationId = randomUUID();
    d1.db.prepare("INSERT INTO auth_users(id) VALUES(?)").run(ownerId);
    d1.db.prepare("INSERT INTO auth_users(id) VALUES(?)").run(other);
    const repo = new D1LargeUploadRepository(d1, async () => [{ sql: "SELECT 1", bindings: [] }]);
    const input = { ownerId, operationId, requestHash: hash, originalSha256: hash, byteLength: 3, filename: "synthetic.pdf", courseId: randomUUID(), generateExercises: false, reviewBeforeArchive: true };
    const created = await repo.create(input);
    assert.deepEqual(await repo.create(input), created);
    await assert.rejects(repo.create({ ...input, originalSha256: "b".repeat(64) }), (error) => error.code === "IDEMPOTENCY_CONFLICT");
    assert.equal(await repo.read(other, operationId), null);
    const started = await repo.started(created, "synthetic-upload-id");
    const denied = new D1LargeUploadRepository(d1, async () => [{ sql: "SELECT 0", bindings: [] }]);
    await assert.rejects(denied.claimPart(started, { partNumber: 1, byteLength: 3, sha256: hash }));
    assert.deepEqual(await repo.read(ownerId, operationId), started);
    const claim = { partNumber: 1, byteLength: 3, sha256: hash };
    const attempts = await Promise.allSettled([repo.claimPart(started, claim), repo.claimPart(started, claim)]);
    assert.equal(attempts.filter((item) => item.status === "fulfilled").length, 1);
    assert.equal(attempts.filter((item) => item.status === "rejected" && item.reason.code === "REVISION_CONFLICT").length, 1);
    const writing = attempts.find((item) => item.status === "fulfilled").value;
    const unknown = await repo.unknown(writing);
    const restarted = await repo.restart(unknown);
    assert.equal(restarted.operationId, created.operationId);
    assert.notEqual(restarted.attemptId, created.attemptId);
    assert.equal((await repo.read(ownerId, operationId)).revision, restarted.revision);
  } finally { d1.db.close(); }
});
