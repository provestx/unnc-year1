import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import { screenshotPng } from "./fixtures/stage2-dataset.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "large-image-inspection-"));
after(() => fs.rmSync(directory, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
await build({
  entryPoints: [path.join(app, "lib/intake/parsing.ts")],
  outfile: path.join(directory, "parser.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { inspectDocument, inspectLargeStaticImageForContainer } = await import(
  pathToFileURL(path.join(directory, "parser.mjs"))
);
const target = process.env.LARGE_IMAGE_TEST_BYTES
  ? Number(process.env.LARGE_IMAGE_TEST_BYTES)
  : 25_000_000;
assert.ok(
  Number.isSafeInteger(target) &&
    target > 20 * 1024 * 1024 &&
    target <= 100_000_000,
);
function largePng() {
  const base = screenshotPng(),
    extra = target - base.length,
    result = new Uint8Array(target),
    view = new DataView(result.buffer),
    end = base.length - 12;
  result.set(base.subarray(0, end));
  view.setUint32(end, extra - 12);
  result.set(new TextEncoder().encode("aaAa"), end + 4);
  view.setUint32(
    end + extra - 4,
    crc32(result.subarray(end + 4, end + extra - 4)),
  );
  result.set(base.subarray(end), end + extra);
  return result;
}
async function largeJpeg() {
  const base = await sharp({
    create: { width: 1, height: 1, channels: 3, background: "white" },
  })
    .jpeg()
    .toBuffer();
  const result = new Uint8Array(target),
    view = new DataView(result.buffer);
  result.set(base.subarray(0, 2));
  let offset = 2,
    remaining = target - base.length;
  while (remaining) {
    let size = Math.min(65537, remaining);
    if (remaining > size && remaining - size < 4)
      size -= 4 - (remaining - size);
    assert.ok(size >= 4);
    result[offset] = 255;
    result[offset + 1] = 225;
    view.setUint16(offset + 2, size - 2);
    offset += size;
    remaining -= size;
  }
  result.set(base.subarray(2), offset);
  return result;
}
for (const kind of ["png", "jpeg"])
  test(`isolated static ${kind} inspection bounds large synthetic input`, async () => {
    const bytes = kind === "png" ? largePng() : await largeJpeg(),
      filename = `synthetic.${kind}`;
    assert.equal(bytes.length, target);
    const result = inspectLargeStaticImageForContainer(bytes, filename);
    assert.equal(result.mediaType, `image/${kind}`);
    assert.equal(result.byteLength, target);
    assert.equal(result.width, 1);
    assert.equal(result.height, 1);
    assert.throws(() => inspectDocument(bytes, filename), {
      code: "INVALID_INPUT",
      status: 413,
    });
    assert.throws(
      () => inspectLargeStaticImageForContainer(bytes, "synthetic.docx"),
      { code: "INVALID_INPUT" },
    );
    if (kind === "png") {
      bytes[bytes.length - 1] ^= 1;
      assert.throws(
        () => inspectLargeStaticImageForContainer(bytes, filename),
        { code: "INVALID_INPUT" },
      );
    }
  });
