import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { screenshotPng } from "./fixtures/stage2-dataset.mjs";
import {
  inspectLargeStaticPngRanges,
  inspectLargeStaticJpegRanges,
  inspectLargeJpegRanges,
} from "../cloud/intake/large-range-image.ts";
import { renderLargeStaticImageInBrowser } from "../cloud/intake/large-range-image-browser.ts";
import { withLargeRangeImageParser } from "../cloud/intake/large-range-image-parser.ts";
import { createBrowserRunRangeRenderers } from "../cloud/intake/large-range-browser-run.ts";
import { chromium } from "playwright";
import { createCanvas } from "@napi-rs/canvas";

const asRange = (bytes) => ({
  byteLength: bytes.length,
  serverSha256: "a".repeat(64),
  async read(offset, length) {
    return bytes.subarray(offset, offset + length);
  },
});
function pngChunk(type, data) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  bytes.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of bytes.subarray(4, bytes.length - 4)) {
    crc ^= byte;
    for (let i = 0; i < 8; i++)
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  bytes.writeUInt32BE((crc ^ 0xffffffff) >>> 0, bytes.length - 4);
  return bytes;
}
function animatedPng() {
  const png = Buffer.from(screenshotPng()),
    control = Buffer.alloc(8),
    first = Buffer.alloc(26),
    second = Buffer.alloc(26);
  control.writeUInt32BE(2, 0);
  first.writeUInt32BE(1, 4);
  first.writeUInt32BE(1, 8);
  second.writeUInt32BE(1, 0);
  second.writeUInt32BE(1, 4);
  second.writeUInt32BE(1, 8);
  const length = png.readUInt32BE(33),
    data = Buffer.alloc(4 + length);
  data.writeUInt32BE(2);
  png.copy(data, 4, 41, 41 + length);
  return Buffer.concat([
    png.subarray(0, 33),
    pngChunk("acTL", control),
    pngChunk("fcTL", first),
    png.subarray(33, png.length - 12),
    pngChunk("fcTL", second),
    pngChunk("fdAT", data),
    png.subarray(png.length - 12),
  ]);
}
test("animated PNG and motion JPEG expose only checked static image bytes", async (t) => {
  const png = animatedPng(),
    signal = new AbortController().signal;
  const indexed = await inspectLargeStaticPngRanges(
    asRange(png),
    "animated.png",
    signal,
    true,
  );
  assert.equal(indexed.derivedAnimation, true);
  assert.deepEqual(
    Buffer.concat(
      indexed.segments.map(({ start, end }) => png.subarray(start, end)),
    ),
    Buffer.from(screenshotPng()),
  );
  const invalid = Buffer.from(png);
  invalid[invalid.length - 14] ^= 1;
  await assert.rejects(
    inspectLargeStaticPngRanges(asRange(invalid), "animated.png", signal, true),
  );
  const canvas = createCanvas(16, 16),
    jpeg = canvas.toBuffer("image/jpeg"),
    ftyp = Buffer.alloc(16),
    mdat = Buffer.alloc(12);
  ftyp.writeUInt32BE(16);
  ftyp.write("ftyp", 4);
  ftyp.write("isom", 8);
  mdat.writeUInt32BE(12);
  mdat.write("mdat", 4);
  mdat.writeUInt32BE(0xffd9ffd9, 8);
  const motion = Buffer.concat([jpeg, Buffer.alloc(3), ftyp, mdat]),
    jpegIndex = await inspectLargeJpegRanges(
      asRange(motion),
      "motion.jpg",
      signal,
    );
  assert.equal(jpegIndex.derivedAnimation, true);
  assert.deepEqual(jpegIndex.segments, [{ start: 0, end: jpeg.length }]);
  // Metadata may contain EOI-like bytes before the actual image end.
  const metadata = Buffer.from([255, 225, 0, 6, 255, 217, 0, 0]);
  const embedded = Buffer.concat([
    jpeg.subarray(0, 2),
    metadata,
    jpeg.subarray(2),
    ftyp,
    mdat,
  ]);
  const embeddedIndex = await inspectLargeJpegRanges(
    asRange(embedded),
    "embedded.jpg",
    signal,
  );
  assert.deepEqual(embeddedIndex.segments, [
    { start: 0, end: jpeg.length + metadata.length },
  ]);
  const broken = Buffer.from(motion);
  broken.write("xxxx", jpeg.length + 3 + 4);
  await assert.rejects(
    inspectLargeJpegRanges(asRange(broken), "motion.jpg", signal),
  );
  if (!fs.existsSync("/usr/bin/chromium"))
    return t.skip("local Chromium unavailable");
  const browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    headless: true,
  });
  try {
    for (const [bytes, name] of [
      [png, "animated.png"],
      [motion, "motion.jpg"],
    ]) {
      const preview = await renderLargeStaticImageInBrowser(
        browser,
        asRange(bytes),
        name,
        signal,
      );
      assert.equal(preview.derivedAnimation, true);
      const base = {
          async parse() {
            throw Error("unexpected");
          },
        },
        renderer = {
          async render() {
            return preview;
          },
        };
      const parsed = await withLargeRangeImageParser(base, renderer).parseRange(
        asRange(bytes),
        name,
        { signal },
      );
      assert.ok(
        parsed.warnings.includes("动态图像仅使用静态默认画面，请对照原件。"),
      );
    }
  } finally {
    await browser.close();
  }
});

test("Browser Run adapter closes launched sessions on success, failure and cancellation", async (t) => {
  if (!fs.existsSync("/usr/bin/chromium"))
    return t.skip("local Chromium unavailable");
  const bytes = screenshotPng(),
    binding = {},
    calls = [];
  const source = {
    byteLength: bytes.length,
    serverSha256: "a".repeat(64),
    async read(offset, length) {
      return bytes.subarray(offset, offset + length);
    },
  };
  const renderers = createBrowserRunRangeRenderers(
    binding,
    async (arg, options) => {
      assert.equal(arg, binding);
      assert.deepEqual(options, { guardrails: { allowedDomains: [] } });
      const browser = await chromium.launch({
        executablePath: "/usr/bin/chromium",
        headless: true,
      });
      calls.push(browser);
      return browser;
    },
    {
      pdfModule: new Uint8Array(),
      pdfWorker: new Uint8Array(),
      pdfModuleSha256: "",
      pdfWorkerSha256: "",
    },
  );
  assert.equal(
    (
      await renderers.image.render(
        source,
        "x.png",
        new AbortController().signal,
      )
    ).sourceMediaType,
    "image/png",
  );
  assert.equal(calls[0].isConnected(), false);
  await assert.rejects(
    renderers.pdf.render(source, 1, new AbortController().signal),
  );
  assert.equal(calls[1].isConnected(), false);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    renderers.image.render(source, "x.png", controller.signal),
  );
  assert.equal(calls.length, 2);
});

test("Browser Run adapter closes a browser that opens after cancellation", async () => {
  let finishLaunch,
    closed = false;
  const renderers = createBrowserRunRangeRenderers(
    {},
    () =>
      new Promise((resolve) => {
        finishLaunch = resolve;
      }),
    {
      pdfModule: new Uint8Array(),
      pdfWorker: new Uint8Array(),
      pdfModuleSha256: "",
      pdfWorkerSha256: "",
    },
  );
  const controller = new AbortController();
  const work = renderers.image.render({}, "x.png", controller.signal);
  controller.abort();
  await assert.rejects(work);
  finishLaunch({
    async close() {
      closed = true;
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, true);
});

test("image parser accepts verified preview and rejects a substituted preview", async (t) => {
  if (!fs.existsSync("/usr/bin/chromium"))
    return t.skip("local Chromium unavailable");
  const bytes = screenshotPng();
  const source = {
    byteLength: bytes.length,
    serverSha256: "a".repeat(64),
    async read(offset, length) {
      return bytes.subarray(offset, offset + length);
    },
  };
  const browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    headless: true,
  });
  try {
    const base = {
      async parse() {
        throw new Error("unexpected fallback");
      },
    };
    const renderer = {
      render: (s, filename, signal) =>
        renderLargeStaticImageInBrowser(browser, s, filename, signal),
    };
    const parsed = await withLargeRangeImageParser(base, renderer).parseRange(
      source,
      "source.png",
      { signal: new AbortController().signal },
    );
    assert.equal(parsed.mediaType, "image/png");
    assert.equal(parsed.sourceUnit, "image");
    const bad = {
      async render(...args) {
        return { ...(await renderer.render(...args)), sha256: "0".repeat(64) };
      },
    };
    await assert.rejects(
      withLargeRangeImageParser(base, bad).parseRange(source, "source.png", {
        signal: new AbortController().signal,
      }),
    );
  } finally {
    await browser.close();
  }
});

test("range PNG inspection validates a 100 MB synthetic animated original without buffering it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "range-png-")),
    file = path.join(dir, "source.png"),
    fd = fs.openSync(file, "wx");
  try {
    const original = animatedPng(),
      target = 100_000_000,
      padding = target - original.length - 12;
    fs.writeSync(fd, original.subarray(0, original.length - 12));
    const header = Buffer.alloc(8);
    header.writeUInt32BE(padding);
    header.write("tEXt", 4);
    fs.writeSync(fd, header);
    const table = Uint32Array.from({ length: 256 }, (_, value) => {
      let n = value;
      for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
      return n >>> 0;
    });
    let crc = 0xffffffff;
    const update = (bytes) => {
      for (const b of bytes) crc = (table[(crc ^ b) & 255] ^ (crc >>> 8)) >>> 0;
    };
    update(header.subarray(4));
    const chunk = Buffer.alloc(1024 * 1024, 42);
    for (let left = padding; left > 0; left -= chunk.length) {
      const part = chunk.subarray(0, Math.min(left, chunk.length));
      update(part);
      fs.writeSync(fd, part);
    }
    const footer = Buffer.alloc(4);
    footer.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    fs.writeSync(fd, footer);
    fs.writeSync(fd, original.subarray(original.length - 12));
    fs.closeSync(fd);
    assert.equal(fs.statSync(file).size, target);
    const handle = await fs.promises.open(file, "r");
    try {
      let maxRead = 0;
      const source = {
        byteLength: target,
        serverSha256: "a".repeat(64),
        async read(offset, length) {
          maxRead = Math.max(maxRead, length);
          const bytes = new Uint8Array(length);
          assert.equal(
            (await handle.read(bytes, 0, length, offset)).bytesRead,
            length,
          );
          return bytes;
        },
      };
      const indexed = await inspectLargeStaticPngRanges(
        source,
        "x.png",
        new AbortController().signal,
        true,
      );
      assert.equal(indexed.width, 1);
      assert.equal(indexed.height, 1);
      assert.equal(indexed.derivedAnimation, true);
      assert.ok(maxRead <= 65536);
      if (fs.existsSync("/usr/bin/chromium")) {
        const browser = await chromium.launch({
          executablePath: "/usr/bin/chromium",
          headless: true,
        });
        try {
          const preview = await renderLargeStaticImageInBrowser(
            browser,
            source,
            "x.png",
            new AbortController().signal,
          );
          assert.equal(preview.sourceMediaType, "image/png");
          assert.equal(preview.derivedAnimation, true);
          assert.equal(preview.mediaType, "image/jpeg");
          assert.ok(
            preview.bytes.length > 0 && preview.bytes.length <= 250_000,
          );
        } finally {
          await browser.close();
        }
      }
    } finally {
      await handle.close();
    }
  } finally {
    try {
      fs.closeSync(fd);
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("range PNG inspection rejects corrupted, animated and non-PNG inputs", async () => {
  const source = (bytes) => ({
    byteLength: bytes.length,
    serverSha256: "a".repeat(64),
    async read(offset, length) {
      return bytes.subarray(offset, offset + length);
    },
  });
  const corrupt = Uint8Array.from(screenshotPng());
  corrupt[20] ^= 1;
  await assert.rejects(
    inspectLargeStaticPngRanges(
      source(corrupt),
      "x.png",
      new AbortController().signal,
    ),
  );
  const animated = Uint8Array.from(screenshotPng());
  const idat = new TextEncoder().encode("IDAT"),
    control = new TextEncoder().encode("acTL");
  for (let i = 0; i < animated.length - 4; i++)
    if (idat.every((v, j) => animated[i + j] === v)) {
      animated.set(control, i);
      break;
    }
  await assert.rejects(
    inspectLargeStaticPngRanges(
      source(animated),
      "x.png",
      new AbortController().signal,
    ),
  );
  await assert.rejects(
    inspectLargeStaticPngRanges(
      source(screenshotPng()),
      "x.jpeg",
      new AbortController().signal,
    ),
  );
});
test("range JPEG inspection and browser preview handle 100 MB synthetic static and motion images", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "range-jpeg-")),
    file = path.join(dir, "source.jpg"),
    fd = fs.openSync(file, "wx");
  try {
    const canvas = createCanvas(16, 16);
    canvas.getContext("2d").fillRect(0, 0, 16, 16);
    const base = canvas.toBuffer("image/jpeg"),
      target = 99_999_972;
    fs.writeSync(fd, base.subarray(0, 2));
    let remaining = target - base.length;
    while (remaining) {
      let size = Math.min(remaining, 65537);
      if (remaining - size > 0 && remaining - size < 4)
        size -= 4 - (remaining - size);
      if (size < 4) throw Error("invalid synthetic padding");
      const part = Buffer.alloc(size);
      part[0] = 255;
      part[1] = 239;
      part.writeUInt16BE(size - 2, 2);
      fs.writeSync(fd, part);
      remaining -= size;
    }
    fs.writeSync(fd, base.subarray(2));
    fs.closeSync(fd);
    const handle = await fs.promises.open(file, "r");
    try {
      let calls = 0;
      const source = {
        byteLength: target,
        serverSha256: "a".repeat(64),
        async read(offset, length) {
          calls++;
          const bytes = new Uint8Array(length);
          assert.equal(
            (await handle.read(bytes, 0, length, offset)).bytesRead,
            length,
          );
          return bytes;
        },
      };
      assert.deepEqual(
        await inspectLargeStaticJpegRanges(
          source,
          "x.jpg",
          new AbortController().signal,
        ),
        { width: 16, height: 16, mediaType: "image/jpeg" },
      );
      assert.ok(calls < 4096);
      if (fs.existsSync("/usr/bin/chromium")) {
        const browser = await chromium.launch({
          executablePath: "/usr/bin/chromium",
          headless: true,
        });
        try {
          const preview = await renderLargeStaticImageInBrowser(
            browser,
            source,
            "x.jpg",
            new AbortController().signal,
          );
          assert.equal(preview.sourceMediaType, "image/jpeg");
          assert.ok(preview.bytes.length <= 250_000);
          const ftyp = Buffer.alloc(16),
            mdat = Buffer.alloc(12);
          ftyp.writeUInt32BE(16);
          ftyp.write("ftyp", 4);
          ftyp.write("isom", 8);
          mdat.writeUInt32BE(12);
          mdat.write("mdat", 4);
          fs.appendFileSync(file, Buffer.concat([ftyp, mdat]));
          source.byteLength = 100_000_000;
          calls = 0;
          const motion = await renderLargeStaticImageInBrowser(
            browser,
            source,
            "x.jpg",
            new AbortController().signal,
          );
          assert.equal(motion.derivedAnimation, true);
          assert.ok(calls < 4096);
        } finally {
          await browser.close();
        }
      }
    } finally {
      await handle.close();
    }
  } finally {
    try {
      fs.closeSync(fd);
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
