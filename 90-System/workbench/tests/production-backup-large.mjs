import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const app = path.resolve(import.meta.dirname, ".."),
  require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);

test("encrypted large-original backup restores bounded chunks and refuses tampering", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-backup-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const entry = path.join(temp, "entry.mjs");
  fs.writeFileSync(
    entry,
    [
      "cloud/production-backup.ts",
      "cloud/production-backup-large.ts",
      "cloud/production-backup-original-verifier.ts",
      "cloud/production-backup-adapters.ts",
      "cloud/intake/large-upload-storage.ts",
    ]
      .map((file) => `export * from ${JSON.stringify(path.join(app, file))};`)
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
    captureLargeOriginal,
    verifyLargeOriginalBackup,
    verifyLargeOriginalRestored,
    restoreLargeOriginal,
    createWebCryptoBackupSealer,
    R2LargeUploadStorage,
    createProductionBackupOriginalVerifier,
    productionBackupCanonicalJson,
    largeOriginalKey,
  } = await import(pathToFileURL(path.join(temp, "bundle.mjs")));
  const targetBytes = process.env.LARGE_BACKUP_TEST_BYTES
    ? Number(process.env.LARGE_BACKUP_TEST_BYTES)
    : 2 * 1024 * 1024 + 37;
  assert.ok(
    Number.isSafeInteger(targetBytes) &&
      targetBytes > 1024 * 1024 &&
      targetBytes <= 100_000_000,
  );
  const bytes = new Uint8Array(targetBytes);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  const hash = createHash("sha256").update(bytes).digest("hex");
  const original = {
    ownerId: randomUUID(),
    originalId: randomUUID(),
    byteLength: bytes.length,
    serverSha256: hash,
  };
  const key = `original/${original.ownerId}/${original.originalId}`,
    objects = new Map([[key, bytes]]);
  const metadata = {
    http: { contentType: "application/pdf", cacheControl: "private, no-store" },
    custom: { kind: "synthetic" },
  };
  function bucket(map, initial = new Map()) {
    const metadata = new Map(initial);
    return {
      async head(name) {
        return map.has(name) ? { size: map.get(name).length } : null;
      },
      async get(name, options) {
        const value = map.get(name);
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
          ...metadata.get(name),
          body: new ReadableStream({
            start(c) {
              c.enqueue(body);
              c.close();
            },
          }),
        };
      },
      async put(name, stream, options) {
        if (map.has(name)) return null;
        const value = new Uint8Array(await new Response(stream).arrayBuffer());
        assert.equal(
          createHash("sha256").update(value).digest("hex"),
          options.sha256,
        );
        map.set(name, value);
        metadata.set(name, {
          httpMetadata: options.httpMetadata,
          customMetadata: options.customMetadata,
        });
        return { size: value.length };
      },
    };
  }
  const records = new Map(),
    repository = {
      async read(ref) {
        return records.get(ref) ?? null;
      },
      async put(ref, record) {
        if (records.has(ref)) throw Error("unexpected overwrite");
        records.set(ref, structuredClone(record));
      },
    };
  const cryptoKey = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const sealer = createWebCryptoBackupSealer({
    key: cryptoKey,
    limits: {
      maxPlaintextBytes: 2 * 1024 * 1024,
      maxCiphertextBytes: 2 * 1024 * 1024 + 1024,
      maxAadBytes: 4096,
    },
  });
  const context = {
    scope: "closed-synthetic-epoch",
    ref: "synthetic/backup-1",
    repository,
    crypto: sealer,
    gate: { run: (fn) => fn() },
  };
  const source = new R2LargeUploadStorage(
    bucket(
      objects,
      new Map([
        [key, { httpMetadata: metadata.http, customMetadata: metadata.custom }],
      ]),
    ),
  );
  await captureLargeOriginal(context, source, original, metadata);
  assert.equal(records.size, Math.ceil(bytes.length / (1024 * 1024)) + 1);
  await captureLargeOriginal(context, source, original, metadata);
  await verifyLargeOriginalBackup(context, original);
  const saved = records.get("synthetic/backup-1/chunk-1");
  records.delete("synthetic/backup-1/chunk-1");
  await assert.rejects(verifyLargeOriginalBackup(context, original));
  const altered = structuredClone(saved);
  altered.ciphertext[altered.ciphertext.length - 1] ^= 1;
  records.set("synthetic/backup-1/chunk-1", altered);
  await assert.rejects(verifyLargeOriginalBackup(context, original));
  records.set("synthetic/backup-1/chunk-1", saved);
  await assert.rejects(
    verifyLargeOriginalBackup({ ...context, scope: "other-epoch" }, original),
  );
  const destination = new Map(),
    target = bucket(destination),
    old = globalThis.FixedLengthStream;
  let epoch = {
    state: "closed",
    revision: randomUUID(),
    manifestHash: "b".repeat(64),
    deploymentRevision: "synthetic_restore",
  };
  const scope = {
    operationId: randomUUID(),
    epoch,
    resources: [
      {
        role: "target-originals",
        resourceId: "synthetic-target",
        namespace: null,
      },
    ],
  };
  const hashJson = (v) =>
    createHash("sha256").update(productionBackupCanonicalJson(v)).digest("hex");
  const requestHash = hashJson({ key, sha256: hash });
  const input = {
    scope,
    scopeHash: hashJson(scope),
    write: {
      writeId: `restore-large-original:${requestHash}`,
      resourceId: "synthetic-target",
      namespace: null,
      requestHash,
      condition: "create-only",
    },
  };
  const verifier = createProductionBackupOriginalVerifier({
    target: { bucket: target, resourceId: "synthetic-target", namespace: null },
    async epoch() {
      return epoch;
    },
    gate: context.gate,
    async resolve() {
      return { original, context };
    },
  });
  const intent = await verifier.prepare(input);
  await assert.rejects(
    verifier.prepare({
      ...input,
      write: { ...input.write, requestHash: "a".repeat(64) },
    }),
  );
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    await restoreLargeOriginal(context, target, original);
    assert.deepEqual(destination.get(key), bytes);
    await verifyLargeOriginalRestored(context, target, original);
    assert.equal(
      (await verifier.verify(intent, input)).grantsProductionAdmission,
      false,
    );
    await assert.rejects(verifier.prepare(input));
    await assert.rejects(
      verifier.verify({ ...intent, backupRef: "different" }, input),
    );
    epoch = { ...epoch, revision: randomUUID() };
    await assert.rejects(verifier.verify(intent, input));
    epoch = scope.epoch;
    await assert.rejects(restoreLargeOriginal(context, target, original));
    destination.set(key, Uint8Array.of(1, 2, 3));
    await assert.rejects(
      verifyLargeOriginalRestored(context, target, original),
    );
    await assert.rejects(verifier.verify(intent, input));
    const staged = {
      ...original,
      originalId: randomUUID(),
      stagingAttemptId: randomUUID(),
    };
    const stagedKey = `upload-staging/${staged.ownerId}/${staged.originalId}/${staged.stagingAttemptId}`;
    const stagedObjects = new Map([[stagedKey, bytes]]);
    const stagedSource = new R2LargeUploadStorage(
      bucket(
        stagedObjects,
        new Map([
          [
            stagedKey,
            { httpMetadata: metadata.http, customMetadata: metadata.custom },
          ],
        ]),
      ),
    );
    const stagedContext = { ...context, ref: "synthetic/backup-staging" };
    await captureLargeOriginal(stagedContext, stagedSource, staged, metadata);
    await verifyLargeOriginalBackup(stagedContext, staged);
    const stagedDestination = new Map(),
      stagedTarget = bucket(stagedDestination);
    await restoreLargeOriginal(stagedContext, stagedTarget, staged);
    assert.deepEqual(stagedDestination.get(stagedKey), bytes);
    await verifyLargeOriginalRestored(stagedContext, stagedTarget, staged);
    await assert.rejects(
      verifyLargeOriginalBackup(stagedContext, {
        ...staged,
        stagingAttemptId: randomUUID(),
      }),
    );
    await assert.rejects(
      restoreLargeOriginal(stagedContext, stagedTarget, staged),
    );
    // A large original and a legacy original can have the same IDs without
    // sharing an R2 key or letting restoration overwrite the legacy object.
    const isolated = { ...original, isolated: true };
    const isolatedKey = largeOriginalKey(isolated);
    assert.equal(
      isolatedKey,
      `original/large/${original.ownerId}/${original.originalId}`,
    );
    assert.notEqual(isolatedKey, key);
    const isolatedSource = new R2LargeUploadStorage(
      bucket(
        new Map([[isolatedKey, bytes]]),
        new Map([
          [
            isolatedKey,
            { httpMetadata: metadata.http, customMetadata: metadata.custom },
          ],
        ]),
      ),
    );
    const isolatedContext = { ...context, ref: "synthetic/backup-isolated" };
    await captureLargeOriginal(
      isolatedContext,
      isolatedSource,
      isolated,
      metadata,
    );
    await verifyLargeOriginalBackup(isolatedContext, isolated);
    await assert.rejects(verifyLargeOriginalBackup(isolatedContext, original));
    const legacy = Uint8Array.of(99),
      combined = new Map([[key, legacy]]),
      isolatedTarget = bucket(combined);
    await restoreLargeOriginal(isolatedContext, isolatedTarget, isolated);
    assert.deepEqual(combined.get(key), legacy);
    assert.deepEqual(combined.get(isolatedKey), bytes);
    await verifyLargeOriginalRestored(
      isolatedContext,
      isolatedTarget,
      isolated,
    );
    await assert.rejects(
      restoreLargeOriginal(isolatedContext, isolatedTarget, isolated),
    );
    assert.deepEqual(combined.get(key), legacy);
    assert.throws(() => largeOriginalKey({ ...staged, isolated: true }));
  } finally {
    globalThis.FixedLengthStream = old;
  }
});
