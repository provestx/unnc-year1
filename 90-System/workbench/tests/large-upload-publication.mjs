import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { sqliteD1, fixtureSchema } from "./stage2-intake-storage-helper.mjs";
const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "large-upload-publication-"),
);
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const entry = path.join(temp, "entry.mjs");
fs.writeFileSync(
  entry,
  ["repository", "large-upload-repository", "large-upload-storage"]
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
const { IntakeRepository, D1LargeUploadRepository, R2LargeUploadStorage } =
  await import(pathToFileURL(path.join(temp, "bundle.mjs")));

for (const isolated of [false, true])
  test(`publication transfers a verified ${isolated ? "isolated" : "legacy"} original and reservation atomically`, async () => {
    const db = sqliteD1();
    const oldFixed = globalThis.FixedLengthStream;
    globalThis.FixedLengthStream = class extends TransformStream {
      constructor() {
        super();
      }
    };
    try {
      db.db.exec(fixtureSchema);
      db.db.exec("CREATE TABLE auth_users(id TEXT PRIMARY KEY)");
      db.db.exec(
        fs.readFileSync(
          path.join(
            app,
            "cloud/migrations/stage2-drafts/0024-large-upload.sql",
          ),
          "utf8",
        ),
      );
      const ownerId = randomUUID(),
        courseId = randomUUID(),
        bytes = Uint8Array.of(1, 2, 3),
        hash = createHash("sha256").update(bytes).digest("hex"),
        stamp = "2026-11-03T12:00:00.000Z";
      db.db.prepare("INSERT INTO auth_users(id) VALUES(?)").run(ownerId);
      const repo = new IntakeRepository(db, { largeUploads: true });
      const large = new D1LargeUploadRepository(
        db,
        async () => [{ sql: "SELECT 1", bindings: [] }],
        () => new Date(stamp),
      );
      const objects = new Map();
      const bucket = {
        async head(key) {
          const value = objects.get(key);
          return value
            ? {
                size: value.length,
                version: createHash("sha256").update(value).digest("hex"),
              }
            : null;
        },
        async get(key, options) {
          const value = objects.get(key);
          if (!value) return null;
          const body = options?.range
            ? value.subarray(
                options.range.offset,
                options.range.offset + options.range.length,
              )
            : value;
          return {
            size: value.length,
            version: createHash("sha256").update(value).digest("hex"),
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(body);
                controller.close();
              },
            }),
          };
        },
        async put(key, stream) {
          if (objects.has(key)) return null;
          const reader = stream.getReader(),
            chunks = [];
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            chunks.push(part.value);
          }
          const result = Buffer.concat(
            chunks.map((chunk) => Buffer.from(chunk)),
          );
          objects.set(key, result);
          return { size: result.length };
        },
      };
      const storage = new R2LargeUploadStorage(
        bucket,
        undefined,
        undefined,
        isolated,
      );
      async function prepare() {
        const operationId = randomUUID(),
          input = {
            ownerId,
            operationId,
            requestHash: hash,
            originalSha256: hash,
            byteLength: 3,
            filename: "synthetic.pdf",
            courseId,
            generateExercises: false,
            reviewBeforeArchive: true,
          };
        let state = await large.create(input);
        state = await large.started(state, "synthetic-upload-id");
        state = await large.claimPart(state, {
          partNumber: 1,
          byteLength: 3,
          sha256: hash,
        });
        state = await large.recordPart(state, {
          partNumber: 1,
          byteLength: 3,
          sha256: hash,
          etag: "synthetic-etag",
        });
        state = await large.claimCompletion(state);
        state = await large.completed(state);
        const session = {
          ownerId,
          operationId,
          attemptId: state.attemptId,
          uploadId: state.uploadId,
          byteLength: 3,
          originalSha256: hash,
        };
        objects.set(
          `upload-staging/${ownerId}/${operationId}/${state.attemptId}`,
          bytes,
        );
        const verified = await storage.verify(session);
        state = await large.verified(state, verified);
        const proof = await storage.promote(session, verified);
        const intakeId = randomUUID(),
          revision = randomUUID(),
          retentionUntil = "2026-11-10T12:00:00.000Z";
        const status = {
          contractVersion: "unnc-stage2-v1",
          intakeId,
          revision,
          state: "staged",
          attempt: 0,
          receipt: null,
          draft: null,
          failure: null,
          retentionUntil,
          document: {
            mediaType: "application/pdf",
            sourceUnit: "page",
            unitCount: null,
          },
        };
        const record = {
          ownerId,
          filename: input.filename,
          byteLength: 3,
          original: {
            originalId: proof.originalId,
            ownerId,
            serverSha256: hash,
            privateStorageKey: proof.privateStorageKey,
          },
          status,
          pages: [],
          parsedRevision: null,
          draft: null,
          touchedAt: stamp,
          uploadedAt: stamp,
          parseAttempts: 0,
          workDeadline: null,
          autoProcess: {
            version: 1,
            state: "queued",
            lease: null,
            courseId,
            generateExercises: false,
            reviewBeforeArchive: true,
          },
        };
        const op = {
          actorId: ownerId,
          route: "/intake/upload",
          operationId,
          requestHash: hash,
          state: "complete",
          receipt: status,
          intakeId,
        };
        await assert.rejects(
          repo.stageLargeArtifact(record, [{ sql: "SELECT 0", bindings: [] }]),
        );
        assert.equal(
          db.db
            .prepare(
              "SELECT count(*) n FROM material_intake_artifacts WHERE artifact_id=?",
            )
            .get(record.original.originalId).n,
          0,
        );
        await repo.stageLargeArtifact(record, [
          { sql: "SELECT 1", bindings: [] },
        ]);
        await repo.stageLargeArtifact(record);
        return { record, op, state, proof };
      }
      const first = await prepare();
      assert.equal(
        first.proof.privateStorageKey,
        `original/${isolated ? "large/" : ""}${ownerId}/${first.proof.originalId}`,
      );
      if (isolated) {
        // A failed/uncertain publication can share a key with pre-existing
        // bytes. Time alone must not authorize the orphan cleaner to delete it.
        const future = "2030-01-01T00:00:00.000Z";
        assert.equal(
          (await repo.orphanArtifacts(future)).some(
            (a) => a.artifactId === first.proof.originalId,
          ),
          false,
        );
        assert.equal(
          await repo.claimOrphanArtifact(
            first.proof.originalId,
            first.proof.privateStorageKey,
            future,
          ),
          false,
        );
        assert.deepEqual(
          objects.get(first.proof.privateStorageKey),
          Buffer.from(bytes),
        );
      }
      await assert.rejects(
        repo.create(first.record, first.op, [], [], {
          state: first.state,
          proof: { ...first.proof },
        }),
      );
      await repo.create(first.record, first.op, [], [], {
        state: first.state,
        proof: first.proof,
      });
      await repo.stageLargeArtifact(first.record);
      assert.equal(
        (await large.read(ownerId, first.op.operationId)).state,
        "published",
      );
      assert.equal((await repo.usage(ownerId, "2026-11-03", stamp)).bytes, 3);
      const original = {
        ownerId,
        originalId: first.record.original.originalId,
        byteLength: 3,
        serverSha256: hash,
        ...(isolated ? { isolated: true } : {}),
      };
      const originalProof = await storage.verifyOriginal(original);
      assert.ok(originalProof);
      assert.deepEqual(
        await storage.readOriginalRange(original, originalProof, 1, 2),
        Uint8Array.of(2, 3),
      );
      await assert.rejects(
        storage.readOriginalRange(
          { ...original, ownerId: randomUUID() },
          originalProof,
          1,
          2,
        ),
      );
      objects.set(
        first.record.original.privateStorageKey,
        Uint8Array.of(4, 5, 6),
      );
      await assert.rejects(
        storage.readOriginalRange(original, originalProof, 1, 2),
      );
      const second = await prepare();
      await assert.rejects(
        repo.create(
          second.record,
          second.op,
          [],
          [{ sql: "SELECT 0", bindings: [] }],
          { state: second.state, proof: second.proof },
        ),
      );
      assert.equal(
        (await large.read(ownerId, second.op.operationId)).state,
        "complete",
      );
      assert.equal(await repo.load(second.record.status.intakeId), null);
    } finally {
      globalThis.FixedLengthStream = oldFixed;
      db.db.close();
    }
  });
