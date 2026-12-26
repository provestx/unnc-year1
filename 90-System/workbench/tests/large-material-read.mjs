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

for (const isolated of [false, true])
  test(`owner can stream a verified ${isolated ? "isolated" : "legacy"} large original; another owner and changed versions fail`, async (t) => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-material-read-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const entry = path.join(temp, "entry.mjs");
    fs.writeFileSync(
      entry,
      [
        "export { MaterialService } from " +
          JSON.stringify(path.join(app, "cloud/materials/service.ts")) +
          ";",
        "export { R2LargeUploadStorage } from " +
          JSON.stringify(
            path.join(app, "cloud/intake/large-upload-storage.ts"),
          ) +
          ";",
      ].join("\n"),
    );
    await build({
      entryPoints: [entry],
      outfile: path.join(temp, "bundle.mjs"),
      bundle: true,
      platform: "node",
      format: "esm",
    });
    const { MaterialService, R2LargeUploadStorage } = await import(
      pathToFileURL(path.join(temp, "bundle.mjs"))
    );
    const ownerId = randomUUID(),
      originalId = randomUUID(),
      intakeId = randomUUID(),
      key = `original/${isolated ? "large/" : ""}${ownerId}/${originalId}`;
    const data = new Uint8Array(21 * 1024 * 1024).fill(18),
      hash = createHash("sha256").update(data).digest("hex");
    let version = "v1";
    const bucket = {
      async head(ref) {
        return ref === key ? { key, size: data.length, version } : null;
      },
      async get(ref, options) {
        if (ref !== key) return null;
        const bytes = options?.range
          ? data.subarray(
              options.range.offset,
              options.range.offset + options.range.length,
            )
          : data;
        return {
          key,
          size: data.length,
          version,
          body: new ReadableStream({
            start(c) {
              c.enqueue(bytes);
              c.close();
            },
          }),
        };
      },
    };
    const original = {
      original: {
        ownerId,
        originalId,
        privateStorageKey: key,
        serverSha256: hash,
      },
      intakeId,
      mediaType: "application/pdf",
      revision: randomUUID(),
    };
    const repo = {
      async original(id) {
        return id === originalId ? original : null;
      },
      async originalAvailable(owner) {
        return owner === ownerId;
      },
    };
    const service = new MaterialService(
      repo,
      {
        async get() {
          throw Error("full-file read forbidden");
        },
      },
      new R2LargeUploadStorage(bucket),
    );
    const principal = {
      kind: "account",
      accountId: ownerId,
      dataOwner: ownerId,
      capabilities: [],
    };
    const response = await service.original(principal, originalId);
    assert.equal(response.headers.get("content-length"), String(data.length));
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const digest = createHash("sha256"),
      reader = response.body.getReader();
    let total = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.length;
      assert.ok(part.value.length <= 1024 * 1024);
      digest.update(part.value);
    }
    assert.equal(total, data.length);
    assert.equal(digest.digest("hex"), hash);
    await assert.rejects(
      service.original(
        { ...principal, accountId: randomUUID(), dataOwner: randomUUID() },
        originalId,
      ),
    );
    const changed = await service.original(principal, originalId);
    version = "v2";
    const changedReader = changed.body.getReader();
    // No speculative first read before the route's final authorization.
    await assert.rejects(changedReader.read(), { code: "SOURCE_UNAVAILABLE" });
  });
