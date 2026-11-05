import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomFillSync } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { prepareLargeImageContext } from "../scripts/prepare-large-image-context.mjs";
import { prepareLargeOfficeContext } from "../scripts/prepare-large-office-context.mjs";
import { patchConfig } from "../scripts/patch-production-config.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "large-image-preview-"));
after(() => fs.rmSync(directory, { recursive: true, force: true }));
fs.symlinkSync(
  path.join(app, "node_modules"),
  path.join(directory, "node_modules"),
  "dir",
);
const require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
await build({
  entryPoints: [path.join(app, "services/large-image/preview.ts")],
  outfile: path.join(directory, "preview.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["sharp"],
});
await build({
  entryPoints: [path.join(app, "cloud/intake/large-image-parser.ts")],
  outfile: path.join(directory, "adapter.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
await build({
  entryPoints: [path.join(app, "cloud/large-pdf-container.ts")],
  outfile: path.join(directory, "durable.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "synthetic-durable-object",
      setup(b) {
        b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({
          path: "cloudflare:workers",
          namespace: "synthetic",
        }));
        b.onLoad({ filter: /.*/, namespace: "synthetic" }, () => ({
          contents:
            "export class DurableObject { constructor(ctx) { this.ctx = ctx; } }",
          loader: "js",
        }));
      },
    },
  ],
});
for (const name of ["server.mjs", "runner.mjs"])
  fs.copyFileSync(
    path.join(app, "services/large-image", name),
    path.join(directory, name),
  );
const { createLargeStaticImagePreview } = await import(
  pathToFileURL(path.join(directory, "preview.mjs"))
);
const { createLargeImageServer } = await import(
  pathToFileURL(path.join(directory, "server.mjs"))
);
const { readLargeImagePreview, withLargeImageParser } = await import(
  pathToFileURL(path.join(directory, "adapter.mjs"))
);
const { LargeImageContainer } = await import(
  pathToFileURL(path.join(directory, "durable.mjs"))
);
const digest = (value) => createHash("sha256").update(value).digest("hex");
let syntheticPng;
test("image container context is isolated and repeatably hashed", async () => {
  const first = await prepareLargeImageContext(),
    second = await prepareLargeImageContext();
  try {
    assert.deepEqual(fs.readdirSync(first.directory).sort(), [
      "Dockerfile",
      "node_modules",
      "preview.mjs",
      "runner.mjs",
      "server.mjs",
    ]);
    assert.equal(first.fileCount, second.fileCount);
    assert.equal(first.treeSha256, second.treeSha256);
  } finally {
    fs.rmSync(first.directory, { recursive: true, force: true });
    fs.rmSync(second.directory, { recursive: true, force: true });
  }
});
test("image container configuration requires verified prepared contexts and remains disabled", async () => {
  const image = await prepareLargeImageContext(),
    office = await prepareLargeOfficeContext(),
    cwd = process.cwd(),
    config = path.join(directory, "config");
  fs.mkdirSync(path.join(config, "dist/server"), { recursive: true });
  fs.mkdirSync(path.join(config, "data"));
  fs.writeFileSync(
    path.join(config, "data/cloud-settings.json"),
    JSON.stringify({ domain: "synthetic.invalid", database_id: "synthetic" }),
  );
  fs.writeFileSync(
    path.join(config, "dist/server/wrangler.json"),
    JSON.stringify({
      vars: {},
      durable_objects: { bindings: [] },
      migrations: [],
    }),
  );
  try {
    process.chdir(config);
    assert.throws(
      () =>
        patchConfig({
          prepareLargePdfContainer: true,
          largeImageContext: image,
        }),
      /contexts required/,
    );
    patchConfig({
      prepareLargePdfContainer: true,
      largeOfficeContext: office,
      largeImageContext: image,
    });
    const result = JSON.parse(fs.readFileSync("dist/server/wrangler.json"));
    assert.ok(
      result.durable_objects.bindings.some(
        (row) => row.name === "LARGE_IMAGE_CONTAINER",
      ),
    );
    assert.ok(result.migrations.some((row) => row.tag === "v4-large-image"));
    assert.equal(result.vars.LARGE_UPLOADS_ENABLED, undefined);
    assert.equal(result.vars.LARGE_IMAGE_UPLOADS_ENABLED, undefined);
    patchConfig({
      prepareLargePdfContainer: true,
      largeOfficeContext: office,
      largeImageContext: image,
    });
    fs.appendFileSync(
      path.join(image.directory, "runner.mjs"),
      "\n// altered\n",
    );
    assert.throws(
      () =>
        patchConfig({
          prepareLargePdfContainer: true,
          largeOfficeContext: office,
          largeImageContext: image,
        }),
      /differs/,
    );
  } finally {
    process.chdir(cwd);
    fs.rmSync(image.directory, { recursive: true, force: true });
    fs.rmSync(office.directory, { recursive: true, force: true });
  }
});
async function makeSyntheticPng(
  full = process.env.LARGE_IMAGE_PREVIEW_FULL === "1",
) {
  const width = full ? 6000 : 3000,
    height = full ? 5500 : 2500;
  const pixels = randomFillSync(Buffer.allocUnsafe(width * height * 3));
  let input = await sharp(pixels, { raw: { width, height, channels: 3 } })
    .png({ compressionLevel: 0 })
    .toBuffer();
  if (full) {
    const target = 100_000_000,
      extra = target - input.length,
      end = input.length - 12;
    assert.ok(extra >= 12 && extra < 8 * 1024 * 1024);
    const padded = Buffer.alloc(target);
    input.copy(padded, 0, 0, end);
    padded.writeUInt32BE(extra - 12, end);
    padded.write("aaAa", end + 4, "ascii");
    padded.writeUInt32BE(
      crc32(padded.subarray(end + 4, end + extra - 4)),
      end + extra - 4,
    );
    input.copy(padded, end + extra, end);
    input = padded;
  }
  return { input, width, height };
}
async function getSyntheticPng() {
  if (!syntheticPng) syntheticPng = (await makeSyntheticPng()).input;
  return syntheticPng;
}
test("bounded preview decodes actual synthetic pixels and preserves the original", async () => {
  const { input, width, height } = await makeSyntheticPng();
  assert.ok(input.length > 20 * 1024 * 1024 && input.length <= 100_000_000);
  const sourceHash = digest(input),
    result = await createLargeStaticImagePreview(input, "synthetic.png");
  syntheticPng = input;
  assert.equal(digest(input), sourceHash);
  assert.equal(result.inspection.width, width);
  assert.equal(result.inspection.height, height);
  input[input.length - 1] ^= 1;
  await assert.rejects(createLargeStaticImagePreview(input, "synthetic.png"), {
    code: "INVALID_INPUT",
  });
  input[input.length - 1] ^= 1;
  assert.equal(digest(input), sourceHash);
  assert.equal(result.mediaType, "image/jpeg");
  assert.ok(result.bytes.length > 0 && result.bytes.length <= 3 * 1024 * 1024);
  const metadata = await sharp(result.bytes).metadata();
  assert.equal(metadata.format, "jpeg");
  assert.ok(metadata.width <= 1600 && metadata.height <= 1600);
  assert.equal(metadata.exif, undefined);
  assert.equal(metadata.icc, undefined);
});
test("private image service binds preview to verified source and removes its input", async () => {
  await getSyntheticPng();
  const files = path.join(directory, "private"),
    prior = process.env.TMPDIR;
  fs.mkdirSync(files);
  process.env.TMPDIR = files;
  const server = createLargeImageServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const sha = digest(syntheticPng),
      url = `http://127.0.0.1:${server.address().port}/parse`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Length": String(syntheticPng.length),
        "X-Source-Sha256": sha,
        "X-Source-Kind": "png",
      },
      body: syntheticPng,
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.format, "unnc-large-image-v1");
    assert.equal(result.sha256, sha);
    assert.equal(result.kind, "png");
    const preview = Buffer.from(result.preview.base64, "base64");
    assert.ok(preview.length <= 2_900_000);
    assert.equal((await sharp(preview).metadata()).format, "jpeg");
    assert.deepEqual(fs.readdirSync(files), []);
    const mismatch = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Length": "3",
        "X-Source-Sha256": "0".repeat(64),
        "X-Source-Kind": "png",
      },
      body: Uint8Array.of(1, 2, 3),
    });
    assert.equal(mismatch.status, 422);
    assert.deepEqual(fs.readdirSync(files), []);
    const bad = Uint8Array.of(1, 2, 3);
    const malformed = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Length": "3",
        "X-Source-Sha256": digest(bad),
        "X-Source-Kind": "png",
      },
      body: bad,
    });
    assert.equal(malformed.status, 422);
    assert.deepEqual(fs.readdirSync(files), []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prior === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = prior;
  }
});
test("bounded preview rejects malformed and non-image input", async () => {
  await assert.rejects(
    createLargeStaticImagePreview(Uint8Array.of(1, 2, 3), "synthetic.png"),
  );
  await assert.rejects(
    createLargeStaticImagePreview(Uint8Array.of(1, 2, 3), "synthetic.pdf"),
  );
});
test("bounded preview decodes a large synthetic JPEG", async () => {
  const base = await sharp({
    create: { width: 8, height: 6, channels: 3, background: "white" },
  })
    .jpeg()
    .toBuffer();
  const target =
    process.env.LARGE_IMAGE_PREVIEW_FULL === "1" ? 100_000_000 : 25_000_000;
  const input = Buffer.alloc(target);
  base.copy(input, 0, 0, 2);
  let offset = 2,
    remaining = target - base.length;
  while (remaining) {
    let size = Math.min(65537, remaining);
    if (remaining > size && remaining - size < 4)
      size -= 4 - (remaining - size);
    assert.ok(size >= 4);
    input[offset] = 255;
    input[offset + 1] = 225;
    input.writeUInt16BE(size - 2, offset + 2);
    offset += size;
    remaining -= size;
  }
  base.copy(input, offset, 2);
  const before = digest(input),
    result = await createLargeStaticImagePreview(input, "synthetic.jpeg");
  assert.equal(digest(input), before);
  assert.equal(result.inspection.width, 8);
  assert.equal(result.inspection.height, 6);
  assert.equal(result.width, 8);
  assert.equal(result.height, 6);
  assert.equal((await sharp(result.bytes).metadata()).format, "jpeg");
  const server = createLargeImageServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/parse`,
      {
        method: "POST",
        headers: {
          "Content-Length": String(input.length),
          "X-Source-Sha256": before,
          "X-Source-Kind": "jpeg",
        },
        body: input,
      },
    );
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.sha256, before);
    assert.equal(payload.kind, "jpeg");
    assert.equal(payload.preview.inspection.width, 8);
    const oldFixed = globalThis.FixedLengthStream;
    globalThis.FixedLengthStream = class extends TransformStream {
      constructor() {
        super();
      }
    };
    try {
      const source = {
        byteLength: input.length,
        serverSha256: before,
        async read(offset, length) {
          return input.subarray(offset, offset + length);
        },
      };
      const container = {
        running: false,
        start(options) {
          assert.deepEqual(options, { enableInternet: false });
          this.running = true;
        },
        async setInactivityTimeout(ms) {
          assert.equal(ms, 60_000);
        },
        getTcpPort(port) {
          assert.equal(port, 8080);
          return {
            fetch(url, options = {}) {
              return fetch(
                `http://127.0.0.1:${server.address().port}${new URL(url).pathname}`,
                { ...options, ...(options.body ? { duplex: "half" } : {}) },
              );
            },
          };
        },
      };
      const durable = new LargeImageContainer({ container });
      const forward = (request) => durable.fetch(request);
      const parsed = await withLargeImageParser(
        {
          async parse() {
            throw Error("unexpected");
          },
        },
        { fetch: forward },
      ).parseRange(source, "synthetic.jpeg", {
        signal: new AbortController().signal,
        allowEmptyPdf: false,
      });
      assert.equal(parsed.sourceUnit, "image");
      assert.equal(parsed.mediaType, "image/jpeg");
      assert.equal(parsed.pages[0].text, "");
      const forged = {
        async fetch(request) {
          const result = await (await forward(request)).json();
          result.sha256 = "0".repeat(64);
          return Response.json(result);
        },
      };
      await assert.rejects(
        readLargeImagePreview(
          source,
          "synthetic.jpeg",
          forged,
          new AbortController().signal,
        ),
        { code: "INVALID_INPUT" },
      );
    } finally {
      globalThis.FixedLengthStream = oldFixed;
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
test("large animated images use their existing default still and retain the original", async () => {
  const target =
    process.env.LARGE_IMAGE_PREVIEW_FULL === "1" ? 100_000_000 : 25_000_000;
  const apng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAABAAAAAQAAAAAAAAAAAAEACgAAWn8w0AAAAA1JREFUeJxj+M/A8B8ABQAB/4mZPR0AAAAaZmNUTAAAAAEAAAABAAAAAQAAAAAAAAAAAAEACgAAwQzaBAAAABFmZEFUAAAAAnicY2Bg+P8fAAMCAf/1e6XXAAAAAElFTkSuQmCC",
    "base64",
  );
  const extra = target - apng.length,
    end = apng.length - 12,
    padded = Buffer.alloc(target);
  apng.copy(padded, 0, 0, end);
  let at = end,
    left = extra;
  while (left) {
    let size = Math.min(4 * 1024 * 1024, left);
    if (left > size && left - size < 12) size -= 12 - (left - size);
    assert.ok(size >= 12);
    padded.writeUInt32BE(size - 12, at);
    padded.write("aaAa", at + 4, "ascii");
    padded.writeUInt32BE(
      crc32(padded.subarray(at + 4, at + size - 4)),
      at + size - 4,
    );
    at += size;
    left -= size;
  }
  apng.copy(padded, at, end);
  const firstHash = digest(padded),
    first = await createLargeStaticImagePreview(padded, "synthetic.png");
  assert.equal(digest(padded), firstHash);
  assert.equal(first.inspection.defaultImageDerived, true);
  assert.equal(first.inspection.byteLength, target);
  const jpeg = await sharp({
    create: { width: 1, height: 1, channels: 3, background: "white" },
  })
    .jpeg()
    .toBuffer();
  const motion = Buffer.alloc(target);
  jpeg.copy(motion);
  let offset = jpeg.length;
  motion.writeUInt32BE(16, offset);
  motion.write("ftyp", offset + 4, "ascii");
  motion.write("isom", offset + 8, "ascii");
  offset += 16;
  motion.writeUInt32BE(target - offset, offset);
  motion.write("mdat", offset + 4, "ascii");
  const secondHash = digest(motion),
    second = await createLargeStaticImagePreview(motion, "synthetic.jpg");
  assert.equal(digest(motion), secondHash);
  assert.equal(second.inspection.defaultImageDerived, true);
  assert.equal(second.inspection.byteLength, target);
});

for (const size of ["full", "intermediate", "jpeg"])
  test(`synthetic ${size} large image can be uploaded, parsed and retained for its owner`, async (t) => {
    const { Miniflare, NoOpLog } = await import("miniflare");
    const { runtimeFixture, ALICE, BOB } =
      await import("./fixtures/stage2-runtime-fixture.mjs");
    const { COURSE_ID } = await import("./fixtures/stage2-dataset.mjs");
    const { stage2Api } = await import("./fixtures/stage2-api.mjs");
    const mf = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('synthetic')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      r2Buckets: ["ORIGINALS"],
      r2Persist: false,
      outboundService: () => {
        throw Error("external requests forbidden");
      },
    });
    t.after(() => mf.dispose());
    const r2 = await mf.getR2Bucket("ORIGINALS"),
      bucket = {
        get: (...args) => r2.get(...args),
        head: (...args) => r2.head(...args),
        list: (...args) => r2.list(...args),
        createMultipartUpload: (...args) => r2.createMultipartUpload(...args),
        resumeMultipartUpload: (...args) => r2.resumeMultipartUpload(...args),
        put: async (key, stream, options) =>
          r2.put(key, await new Response(stream).arrayBuffer(), options),
      };
    const server = createLargeImageServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const nativeFetch = globalThis.fetch,
      fetcher = {
        fetch: (request) =>
          nativeFetch(`http://127.0.0.1:${server.address().port}/parse`, {
            method: "POST",
            headers: request.headers,
            body: request.body,
            duplex: "half",
            signal: request.signal,
          }),
      };
    const api = await stage2Api(t, {
      additionalExports:
        'export {stageLargeUpload} from "./lib/intake/large-upload-client.ts";',
    });
    const f = await runtimeFixture(t, {
      runtime: "SQLite",
      api,
      beforeRuntime: ({ DB }) =>
        DB.exec(
          fs.readFileSync(
            path.join(
              app,
              "cloud/migrations/stage2-drafts/0024-large-upload.sql",
            ),
            "utf8",
          ),
        ),
      extendModules(ports, options, { api: assembly, DB }) {
        return assembly.createStage2Modules(DB, ports, {
          ...options,
          largeUploads: true,
          largeUploadBucket: bucket,
          isolatedLargeOriginals: true,
          largeImageParser: fetcher,
        });
      },
    });
    let sourceBytes;
    if (size === "full") sourceBytes = await getSyntheticPng();
    else if (size === "intermediate")
      sourceBytes = await sharp({
        create: { width: 2000, height: 1500, channels: 3, background: "white" },
      })
        .png({ compressionLevel: 0 })
        .toBuffer();
    else {
      const base = await sharp({
        create: { width: 8, height: 6, channels: 3, background: "white" },
      })
        .jpeg()
        .toBuffer();
      sourceBytes = Buffer.alloc(
        process.env.LARGE_IMAGE_PREVIEW_FULL === "1" ? 100_000_000 : 9_000_000,
      );
      base.copy(sourceBytes, 0, 0, 2);
      let offset = 2,
        left = sourceBytes.length - base.length;
      while (left) {
        let n = Math.min(65537, left);
        if (left > n && left - n < 4) n -= 4 - (left - n);
        sourceBytes[offset] = 255;
        sourceBytes[offset + 1] = 225;
        sourceBytes.writeUInt16BE(n - 2, offset + 2);
        offset += n;
        left -= n;
      }
      base.copy(sourceBytes, offset, 2);
    }
    assert.ok(sourceBytes.length > 8 * 1024 * 1024);
    if (
      size === "intermediate" ||
      (size === "jpeg" && process.env.LARGE_IMAGE_PREVIEW_FULL !== "1")
    )
      assert.ok(sourceBytes.length < 20 * 1024 * 1024);
    const file = new File(
        [sourceBytes],
        size === "jpeg" ? "synthetic.jpg" : "synthetic.png",
      ),
      operationId = crypto.randomUUID(),
      oldFixed = globalThis.FixedLengthStream;
    globalThis.FixedLengthStream = class extends TransformStream {
      constructor() {
        super();
      }
    };
    try {
      globalThis.fetch = async (url, init) => {
        const headers = { ...init.headers };
        delete headers["X-Workbench-CSRF"];
        return api.cloudRequest(
          await f.request(ALICE, String(url), {
            method: init.method,
            form: init.body,
            headers,
          }),
          f.env,
        );
      };
      const staged = await api.stageLargeUpload(file, {
        operationId,
        courseId: COURSE_ID,
        generateExercises: false,
        reviewBeforeArchive: true,
        csrfToken: "fixture",
        signal: new AbortController().signal,
      });
      assert.equal(staged.state, "verified");
      const response = await f.call(ALICE, "/intake/large-publish", {
        method: "POST",
        input: { contractVersion: "unnc-stage2-v1", operationId },
      });
      if (response.status !== 200) {
        const operations = await f.DB.prepare(
          "SELECT state FROM material_large_upload_operations WHERE operation_id=?",
        )
          .bind(operationId)
          .all();
        const artifacts = await f.DB.prepare(
          "SELECT state FROM material_intake_artifacts WHERE owner_id=?",
        )
          .bind(ALICE)
          .all();
        const objects = await bucket.list();
        assert.fail(
          `${await response.text()} synthetic states=${JSON.stringify({ operations: operations.results, artifacts: artifacts.results, objectCount: objects.objects.length })}`,
        );
      }
      const { intakeId } = await response.json();
      assert.equal(f.jobs.length, 1);
      await f.instance.process(f.jobs.shift());
      const result = await f.call(ALICE, "/intake/status?intakeId=" + intakeId);
      assert.equal(result.status, 200, await result.clone().text());
      const ready = await result.json();
      assert.equal(ready.state, "awaiting_confirmation");
      assert.equal(ready.document.sourceUnit, "image");
      assert.equal(
        ready.document.mediaType,
        size === "jpeg" ? "image/jpeg" : "image/png",
      );
      const row = await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE owner_id=?",
      )
        .bind(ALICE)
        .first();
      const stored = JSON.parse(row.payload);
      assert.equal(stored.pages[0].text, "");
      assert.ok(
        stored.sourceWarnings.includes(
          "大图片已转换为预览用于识别，请对照原件。",
        ),
      );
      assert.equal(
        stored.original.privateStorageKey,
        `original/large/${ALICE}/${stored.original.originalId}`,
      );
      const originalId = ready.receipt.originalId;
      assert.equal(
        (await f.call(BOB, "/materials/original?originalId=" + originalId))
          .status,
        404,
      );
      const confirm = await f.call(ALICE, "/intake/confirm", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          intakeId,
          expectedRevision: ready.revision,
          draftRevision: ready.revision,
          classification: {
            courseId: COURSE_ID,
            academicYear: "2026-2027",
            term: "semester_1",
            officialWeek: null,
            materialType: "lecture",
            title: "Synthetic image",
            confidence: "low",
            evidence: [],
          },
          tasks: [],
        },
      });
      assert.equal(confirm.status, 200, await confirm.clone().text());
      assert.equal((await confirm.json()).saved, true);
      const original = await f.call(
        ALICE,
        "/materials/original?originalId=" + originalId,
      );
      assert.equal(original.status, 200);
      const hash = createHash("sha256"),
        reader = original.body.getReader();
      let count = 0;
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        count += part.value.length;
        hash.update(part.value);
      }
      assert.equal(count, sourceBytes.length);
      assert.equal(hash.digest("hex"), staged.originalSha256);
    } finally {
      globalThis.fetch = nativeFetch;
      globalThis.FixedLengthStream = oldFixed;
    }
  });
