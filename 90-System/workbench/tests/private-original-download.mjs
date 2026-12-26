// Real authenticated /materials/original route, material checks, immutable
// object proof and stream reader. Only object storage and metadata are fixtures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  ALICE,
  BOB,
  runtimeFixture,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { textPdf, officeSample } from "./fixtures/stage2-dataset.mjs";

const MiB = 1024 * 1024;
const digest = (data) => createHash("sha256").update(data).digest("hex");

// A real text PDF with whitespace before xref. Adjust the xref pointer and
// synthesize only requested bytes, so the fixture never buffers the whole PDF.
function largePdf() {
  const text = Buffer.from(textPdf()).toString("ascii");
  const point = text.indexOf("xref\n"),
    padding = 90 * MiB;
  const prefix = Buffer.from(text.slice(0, point));
  const trailer = Buffer.from(
    text
      .slice(point)
      .replace("startxref\n" + point, "startxref\n" + (point + padding)),
  );
  const size = point + padding + trailer.length;
  function read(offset, count) {
    const bytes = Buffer.alloc(count, 32);
    if (offset < point) prefix.copy(bytes, 0, offset);
    const start = Math.max(offset, point + padding);
    if (start < offset + count)
      trailer.copy(bytes, start - offset, start - point - padding);
    return bytes;
  }
  const hash = createHash("sha256");
  for (let i = 0; i < size; i += MiB)
    hash.update(read(i, Math.min(MiB, size - i)));
  return { size, read, sha256: hash.digest("hex") };
}

async function download(response, hash = createHash("sha256")) {
  let length = 0;
  for await (const chunk of response.body) {
    assert.ok(chunk.length <= MiB);
    length += chunk.length;
    hash.update(chunk);
  }
  assert.equal(String(length), response.headers.get("Content-Length"));
  return { length, sha256: hash.digest("hex") };
}

test("concurrent large original reads, exact resume, failures and account isolation", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {MaterialService} from "./cloud/materials/service.ts"; export {R2LargeUploadStorage} from "./cloud/intake/large-upload-storage.ts";',
  });
  const source = largePdf(),
    originalId = randomUUID(),
    key = `original/large/${ALICE}/${originalId}`;
  const metadata = {
    original: {
      ownerId: ALICE,
      originalId,
      privateStorageKey: key,
      serverSha256: source.sha256,
    },
    intakeId: randomUUID(),
    mediaType: "application/pdf",
    revision: randomUUID(),
  };
  const reads = [];
  let version = "one",
    badDigest = false,
    available = true,
    failures = 0,
    stall,
    cancelled = 0,
    truncate = false,
    heads = 0;
  const bucket = {
    async head(ref) {
      assert.equal(ref, key);
      heads++;
      const sha256 = Uint8Array.from(
        Buffer.from(badDigest ? "ff".repeat(32) : source.sha256, "hex"),
      ).buffer;
      return { key, size: source.size, version, checksums: { sha256 } };
    },
    async get(ref, { range }) {
      assert.equal(ref, key);
      const { offset, length } = range;
      assert.ok(length > 0 && length <= MiB);
      reads.push([offset, length]);
      if (failures > 0) {
        failures--;
        throw new Error("synthetic interrupted object read");
      }
      if (stall) {
        stall();
        stall = undefined;
        return {
          key,
          size: source.size,
          version,
          body: new ReadableStream({
            cancel() {
              cancelled++;
            },
          }),
        };
      }
      const bytes = source.read(offset, length - (truncate ? 1 : 0));
      return {
        key,
        size: source.size,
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
  const f = await runtimeFixture(t, {
    api,
    extendModules(ports, options, { DB }) {
      const modules = api.createStage2Modules(DB, ports, options);
      const service = new api.MaterialService(
        {
          original: async (id) => (id === originalId ? metadata : null),
          originalAvailable: async (owner, id) =>
            owner === ALICE && id === originalId && available,
        },
        {
          get() {
            throw Error("unexpected full-file fetch");
          },
        },
        new api.R2LargeUploadStorage(bucket),
      );
      modules.materials.original = service.original.bind(service);
      return modules;
    },
  });
  const route = "/materials/original?originalId=" + originalId;
  const get = (headers = {}, actor = ALICE) =>
    f.call(actor, route, { headers });
  const both = await Promise.all([get(), get()]);
  assert.equal(
    reads.length,
    0,
    "must not consume either body to compute a PDF validator",
  );
  const tag = both[0].headers.get("ETag");
  assert.ok(tag);
  for (const response of both) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("ETag"), tag);
    assert.equal(response.headers.get("Accept-Ranges"), "bytes");
    assert.equal(response.headers.get("Content-Length"), String(source.size));
  }
  const expected = { length: source.size, sha256: source.sha256 };
  assert.deepEqual(await Promise.all(both.map((r) => download(r))), [
    expected,
    expected,
  ]);
  reads.length = 0;
  const cached = await get({ "If-None-Match": tag });
  assert.equal(cached.status, 304);
  assert.equal((await get({ Range: "bytes=-0" })).status, 416);
  const before = heads;
  const forbidden = await get({ Range: "bytes=1-", "If-Range": tag }, BOB);
  assert.equal(forbidden.status, 404);
  assert.equal(forbidden.headers.get("Content-Range"), null);
  assert.equal(heads, before);
  assert.equal(reads.length, 0);
  const tail = await get({ Range: "bytes=-256" });
  assert.equal(tail.status, 206);
  assert.deepEqual(
    Buffer.from(await tail.arrayBuffer()),
    source.read(source.size - 256, 256),
  );
  assert.deepEqual(reads, [[source.size - 256, 256]]);
  const reader = (await get()).body.getReader();
  const first = (await reader.read()).value;
  await reader.cancel();
  const offset = first.length;
  const rest = await get({ Range: `bytes=${offset}-`, "If-Range": tag });
  assert.equal(rest.status, 206);
  assert.equal(
    rest.headers.get("Content-Range"),
    `bytes ${offset}-${source.size - 1}/${source.size}`,
  );
  const joined = await download(rest, createHash("sha256").update(first));
  assert.equal(joined.length + offset, source.size);
  assert.equal(joined.sha256, source.sha256);
  reads.length = 0;
  failures = 1;
  const retry = await get({ Range: "bytes=0-15" });
  assert.deepEqual(Buffer.from(await retry.arrayBuffer()), source.read(0, 16));
  assert.deepEqual(reads, [
    [0, 16],
    [0, 16],
  ]);
  // Avoid waiting for a real timeout: hang one R2 response after GET and advance the
  // actual deadline. Cancellation must release it before retrying the same range.
  const timed = await get({ Range: "bytes=8-23" });
  const firstRead = new Promise((resolve) => {
    stall = resolve;
  });
  reads.length = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const recovered = timed.arrayBuffer();
    await firstRead;
    t.mock.timers.tick(15001);
    assert.deepEqual(Buffer.from(await recovered), source.read(8, 16));
    assert.deepEqual(reads, [
      [8, 16],
      [8, 16],
    ]);
    assert.equal(cancelled, 1);
  } finally {
    t.mock.timers.reset();
  }
  const abandoned = (await get({ Range: "bytes=22-77" })).body.getReader();
  const nextRead = new Promise((resolve) => {
    stall = resolve;
  });
  reads.length = 0;
  const pending = abandoned.read();
  await nextRead;
  await abandoned.cancel();
  assert.equal((await pending).done, true);
  assert.equal(cancelled, 2);
  assert.deepEqual(reads, [[22, 56]]);
  truncate = true;
  await assert.rejects((await get({ Range: "bytes=0-15" })).arrayBuffer());
  truncate = false;
  const changing = (await get()).body.getReader();
  await changing.read();
  version = "two";
  const count = reads.length;
  await assert.rejects(changing.read(), { code: "SOURCE_UNAVAILABLE" });
  assert.equal(reads.length, count + 1, "version mismatch must not retry");
  badDigest = true;
  assert.equal((await get({ "If-None-Match": tag })).status, 503);
  badDigest = false;
  available = false;
  assert.equal((await get({ Range: "bytes=0-15" })).status, 404);
  assert.equal(reads.length, count + 1);
  console.log(
    "ORIGINAL_DOWNLOAD_INTEGRITY",
    JSON.stringify({ ...expected, concurrent: 2, resumeAt: offset }),
  );
});

test("Office originals have a usable extension and preserve exact uploaded bytes", async (t) => {
  const f = await runtimeFixture(t);
  for (const ext of ["pptx", "docx"]) {
    const bytes = officeSample(ext);
    const upload = await f.upload(ALICE, bytes, "Synthetic." + ext);
    const route = "/materials/original?originalId=" + upload.receipt.originalId;
    const response = await f.call(ALICE, route);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get("Content-Disposition").endsWith(`.${ext}"`));
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(
      digest(new Uint8Array(await response.arrayBuffer())),
      digest(bytes),
    );
    assert.equal((await f.call(BOB, route)).status, 404);
  }
});
