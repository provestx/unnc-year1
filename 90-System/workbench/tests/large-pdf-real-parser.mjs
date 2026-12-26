import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createLargePdfServer } from "../services/large-pdf/server.mjs";
import { syntheticPdf } from "./fixtures/synthetic-large-pdf.mjs";

test("isolated PDF service rejects wrong hashes and invalid documents", async (t) => {
  const server = createLargePdfServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/parse`,
    body = Uint8Array.of(1, 2, 3);
  const bad = await fetch(url, {
    method: "POST",
    headers: { "Content-Length": "3", "X-Source-Sha256": "0".repeat(64) },
    body,
  });
  assert.equal(bad.status, 422);
  const actualHash = Buffer.from(
    await crypto.subtle.digest("SHA-256", body),
  ).toString("hex");
  const malformed = await fetch(url, {
    method: "POST",
    headers: { "Content-Length": "3", "X-Source-Sha256": actualHash },
    body,
  });
  assert.equal(malformed.status, 422);
});
const app = path.resolve(import.meta.dirname, ".."),
  require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);

function scannedPages(count, mixed = false) {
  const imageId = count + 3,
    contentId = count + 4,
    content = "q 100 0 0 100 20 20 cm /Im0 Do Q\n";
  const fontId = count + 5,
    textId = count + 6,
    text =
      "BT /F1 6 Tf 10 170 Td (Mixed source text: Limits and continuity) Tj 0 -12 Td (A function is continuous when its limit equals its value.) Tj 0 -12 Td (Example: evaluate the limit by substitution.) Tj 0 -12 Td (Review: explain why the function is continuous.) Tj ET\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, i) => `${i + 3} 0 R`).join(" ")}] /Count ${count} >>`,
    ...Array.from({ length: count }, (_, i) =>
      mixed && i % 2 === 0
        ? `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${textId} 0 R >>`
        : `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    ),
    "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 3 >>\nstream\nRGB\nendstream",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`,
    ...(mixed
      ? [
          "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
          `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}endstream`,
        ]
      : []),
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join(
      "",
    )}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body);
}

test("bounded page ranges render later scan and text pages without changing legacy parsing", async (t) => {
  const server = createLargePdfServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const body = scannedPages(10, true),
    sha = (await import("node:crypto"))
      .createHash("sha256")
      .update(body)
      .digest("hex");
  const url = `http://127.0.0.1:${server.address().port}/parse`;
  const send = (first, last, hash = sha) =>
    fetch(url, {
      method: "POST",
      headers: {
        "Content-Length": String(body.length),
        "X-Source-Sha256": hash,
        "X-Render-First": first,
        "X-Render-Last": last,
      },
      body,
    });
  const response = await send("9", "10");
  assert.equal(response.status, 200);
  const parsed = await response.json();
  assert.equal(parsed.format, "unnc-large-pdf-range-v1");
  assert.equal(parsed.sha256, sha);
  assert.equal(parsed.pages.length, 10);
  assert.match(parsed.pages[8].text, /Mixed source text/);
  assert.match(parsed.pages[8].text, /limit equals its value/);
  assert.match(parsed.pages[8].text, /evaluate the limit by substitution/);
  assert.equal(parsed.pages[9].text.trim(), "");
  assert.deepEqual(
    parsed.visuals.map((item) => item.page),
    [9, 10],
  );
  for (const image of parsed.visuals)
    assert.ok(Buffer.from(image.base64, "base64").length <= 1_000_000);
  assert.equal((await send("8", "10")).status, 400);
  assert.equal((await send("10", "11")).status, 422);
  assert.equal((await send("9", "10", "0".repeat(64))).status, 422);
  const repeat = await (await send("9", "10")).json();
  assert.deepEqual(repeat.visuals, parsed.visuals);
});

test("private adapter binds bounded page ranges to the requested original and page numbers", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-range-adapter-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const output = path.join(temp, "parser.mjs");
  await build({
    entryPoints: [path.join(app, "cloud/intake/large-pdf-parser.ts")],
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const { readLargePdfVisualBatch } = await import(pathToFileURL(output));
  const server = createLargePdfServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const body = scannedPages(10, true),
    sha = (await import("node:crypto"))
      .createHash("sha256")
      .update(body)
      .digest("hex");
  const source = {
    byteLength: body.length,
    serverSha256: sha,
    async read(offset, length) {
      return body.subarray(offset, offset + length);
    },
  };
  const fetcher = {
    fetch: (request) =>
      fetch(`http://127.0.0.1:${server.address().port}/parse`, {
        method: "POST",
        headers: request.headers,
        body: request.body,
        duplex: "half",
        signal: request.signal,
      }),
  };
  const old = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    const parsed = await readLargePdfVisualBatch(
      source,
      "mixed.pdf",
      fetcher,
      new AbortController().signal,
      9,
      10,
    );
    assert.match(parsed.pages[8].text, /Mixed source text/);
    assert.deepEqual(
      parsed.derivedVisualPages.map((item) => item.page),
      [9, 10],
    );
    await assert.rejects(
      readLargePdfVisualBatch(
        source,
        "mixed.pdf",
        fetcher,
        new AbortController().signal,
        8,
        10,
      ),
    );
    const substitute = {
      fetch: async (request) => {
        const response = await fetcher.fetch(request),
          json = await response.json();
        json.visuals[0].page = 8;
        return Response.json(json);
      },
    };
    await assert.rejects(
      readLargePdfVisualBatch(
        source,
        "mixed.pdf",
        substitute,
        new AbortController().signal,
        9,
        10,
      ),
    );
  } finally {
    globalThis.FixedLengthStream = old;
  }
});

test("streamed mixed PDF renders every page from one source read and rejects incomplete attempts", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-stream-adapter-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const output = path.join(temp, "stream.mjs");
  await build({
    entryPoints: [path.join(app, "cloud/intake/large-pdf-stream.ts")],
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const { streamLargePdfVisuals } = await import(pathToFileURL(output));
  const server = createLargePdfServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const body = scannedPages(10, true),
    sha = (await import("node:crypto"))
      .createHash("sha256")
      .update(body)
      .digest("hex");
  let reads = 0,
    requests = 0;
  const source = {
    byteLength: body.length,
    serverSha256: sha,
    async read(offset, length) {
      reads += length;
      return body.subarray(offset, offset + length);
    },
  };
  const fetcher = {
    fetch: (request) => {
      requests++;
      return fetch(`http://127.0.0.1:${server.address().port}/render-all`, {
        method: "POST",
        headers: request.headers,
        body: request.body,
        duplex: "half",
        signal: request.signal,
      });
    },
  };
  const old = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    const staged = [];
    const result = await streamLargePdfVisuals(
      source,
      "mixed.pdf",
      fetcher,
      new AbortController().signal,
      async (meta, bytes) => {
        assert.equal(meta.page, staged.length + 1);
        assert.equal(meta.byteLength, bytes.length);
        staged.push(meta);
      },
    );
    assert.equal(reads, body.length);
    assert.equal(requests, 1);
    assert.equal(result.visuals.length, 10);
    assert.deepEqual(result.visuals, staged);
    assert.match(result.pages[8].text, /Mixed source text/);
    const truncated = {
      fetch: async (request) => {
        const response = await fetcher.fetch(request),
          text = await response.text();
        return new Response(text.slice(0, text.lastIndexOf('{"complete"')), {
          headers: { "Content-Type": "application/x-ndjson" },
        });
      },
    };
    const retried = [];
    await assert.rejects(
      streamLargePdfVisuals(
        source,
        "mixed.pdf",
        truncated,
        new AbortController().signal,
        async (meta) => {
          retried.push(meta);
        },
      ),
    );
    assert.deepEqual(retried, staged);
    const resumed = [];
    await streamLargePdfVisuals(
      source,
      "mixed.pdf",
      fetcher,
      new AbortController().signal,
      async (meta) => {
        resumed.push(meta);
      },
      { first: 9, last: 10 },
    );
    assert.deepEqual(resumed, staged.slice(8));
    await assert.rejects(
      streamLargePdfVisuals(
        source,
        "mixed.pdf",
        fetcher,
        new AbortController().signal,
        async () => {},
        { first: 1, last: 33 },
      ),
    );
  } finally {
    globalThis.FixedLengthStream = old;
  }
});

test("100 MB PDF is streamed to the renderer once per preparation attempt", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-stream-100mb-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const file = path.join(temp, "scan.pdf"),
    size = 100_000_000,
    sha = syntheticPdf(file, size, false, true),
    output = path.join(temp, "stream.mjs");
  await build({
    entryPoints: [path.join(app, "cloud/intake/large-pdf-stream.ts")],
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const { streamLargePdfVisuals } = await import(pathToFileURL(output));
  const server = createLargePdfServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const fd = fs.openSync(file, "r");
  t.after(() => fs.closeSync(fd));
  let total = 0,
    maxRead = 0,
    requests = 0;
  const source = {
    byteLength: size,
    serverSha256: sha,
    async read(offset, length) {
      total += length;
      maxRead = Math.max(maxRead, length);
      const bytes = Buffer.alloc(length);
      assert.equal(fs.readSync(fd, bytes, 0, length, offset), length);
      return bytes;
    },
  };
  const fetcher = {
    fetch: (request) => {
      requests++;
      return fetch(`http://127.0.0.1:${server.address().port}/render-all`, {
        method: "POST",
        headers: request.headers,
        body: request.body,
        duplex: "half",
        signal: request.signal,
      });
    },
  };
  const old = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    const result = await streamLargePdfVisuals(
      source,
      "scan.pdf",
      fetcher,
      new AbortController().signal,
      async () => {},
    );
    assert.equal(result.visuals.length, 1);
    assert.equal(total, size);
    assert.ok(maxRead <= 1024 * 1024);
    assert.equal(requests, 1);
  } finally {
    globalThis.FixedLengthStream = old;
  }
});

test("derived page preparation commits atomically and reuses persisted pages after interrupted stream", async (t) => {
  const { DatabaseSync } = await import("node:sqlite"),
    { sqliteDriver, ALICE } =
      await import("./fixtures/stage2-runtime-fixture.mjs");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-pdf-persist-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const entry = path.join(temp, "entry.mjs"),
    output = path.join(temp, "bundle.mjs");
  fs.writeFileSync(
    entry,
    `export { LargePdfPreparationWriter, planPreparedLargePdf } from ${JSON.stringify(path.join(app, "cloud/intake/large-pdf-preparation.ts"))};\nexport { advanceVisualBatch, resolveVisualBatch } from ${JSON.stringify(path.join(app, "cloud/intake/visual-batch-state.ts"))};\nexport { IntakeRepository } from ${JSON.stringify(path.join(app, "cloud/intake/repository.ts"))};\nexport { streamLargePdfVisuals } from ${JSON.stringify(path.join(app, "cloud/intake/large-pdf-stream.ts"))};`,
  );
  await build({
    entryPoints: [entry],
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const {
    LargePdfPreparationWriter,
    planPreparedLargePdf,
    advanceVisualBatch,
    resolveVisualBatch,
    IntakeRepository,
    streamLargePdfVisuals,
  } = await import(pathToFileURL(output));
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`CREATE TABLE material_intakes(intake_id TEXT PRIMARY KEY, owner_id TEXT, state TEXT, revision TEXT, attempt INTEGER, retention_until TEXT, payload TEXT);
    CREATE TABLE material_intake_artifacts(artifact_id TEXT PRIMARY KEY, intake_id TEXT, owner_id TEXT, private_ref TEXT, retention_until TEXT, state TEXT, formal_ref TEXT);`);
  const db = sqliteDriver(sql),
    repo = new IntakeRepository(db),
    objects = new Map();
  let writes = 0;
  const storage = {
    async put(key, bytes) {
      writes++;
      objects.set(key, Uint8Array.from(bytes));
    },
    async get(key) {
      return objects.get(key) ?? null;
    },
    async remove(key) {
      objects.delete(key);
    },
  };
  const body = scannedPages(10, true),
    sha = (await import("node:crypto"))
      .createHash("sha256")
      .update(body)
      .digest("hex");
  const server = createLargePdfServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`,
    headers = { "Content-Length": String(body.length), "X-Source-Sha256": sha };
  const baseline = await (
    await fetch(url + "/parse", { method: "POST", headers, body })
  ).json();
  const intakeId = crypto.randomUUID(),
    revision = crypto.randomUUID(),
    retentionUntil = "2099-01-01T00:00:00.000Z";
  const record = {
    ownerId: ALICE,
    original: {
      ownerId: ALICE,
      originalId: crypto.randomUUID(),
      serverSha256: sha,
    },
    byteLength: 100_000_000,
    pages: baseline.pages.map((page) => ({ ...page, unit: "page" })),
    status: {
      intakeId,
      state: "parsing",
      revision,
      attempt: 1,
      retentionUntil,
    },
    touchedAt: new Date().toISOString(),
  };
  await db
    .prepare("INSERT INTO material_intakes VALUES(?,?,?,?,?,?,?)")
    .bind(
      intakeId,
      ALICE,
      "parsing",
      revision,
      1,
      retentionUntil,
      JSON.stringify(record),
    )
    .run();
  const source = {
    byteLength: body.length,
    serverSha256: sha,
    async read(offset, length) {
      return body.subarray(offset, offset + length);
    },
  };
  const fetcher = {
    fetch: (request) =>
      fetch(url + "/render-all", {
        method: "POST",
        headers: request.headers,
        body: request.body,
        duplex: "half",
        signal: request.signal,
      }),
  };
  const truncated = {
    fetch: async (request) => {
      const response = await fetcher.fetch(request),
        text = await response.text();
      return new Response(text.slice(0, text.lastIndexOf('{"complete"')), {
        headers: { "Content-Type": "application/x-ndjson" },
      });
    },
  };
  const old = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    let writer = new LargePdfPreparationWriter(
      record,
      repo,
      storage,
      [],
      "fixture-version",
    );
    const originalBatch = db.batch;
    let batches = 0;
    db.batch = async (statements) => {
      const result = await originalBatch(statements);
      batches += 1;
      // The first batch only reserves the page. The lost receipt is the
      // following commit, which has already stored the image.
      if (batches === 2) throw Error("synthetic committed response loss");
      return result;
    };
    await assert.rejects(
      streamLargePdfVisuals(
        source,
        "mixed.pdf",
        truncated,
        new AbortController().signal,
        (meta, bytes) => writer.append(meta, bytes),
      ),
    );
    const persisted = await repo.load(intakeId);
    assert.equal(persisted.largePdfPreparation.state, "collecting");
    assert.equal(persisted.largePdfPreparation.images.length, 1);
    await assert.rejects(
      planPreparedLargePdf(persisted, crypto.randomUUID(), crypto.randomUUID()),
    );
    assert.equal(writes, 1);
    writer = new LargePdfPreparationWriter(
      persisted,
      repo,
      storage,
      [],
      "fixture-version",
    );
    await streamLargePdfVisuals(
      source,
      "mixed.pdf",
      fetcher,
      new AbortController().signal,
      (meta, bytes) => writer.append(meta, bytes),
    );
    assert.equal(writes, 10);
    const ready = await writer.complete();
    assert.equal(ready.largePdfPreparation.state, "ready");
    assert.equal(
      (
        await db
          .prepare(
            "SELECT count(*) n FROM material_intake_artifacts WHERE state='temporary'",
          )
          .first()
      ).n,
      10,
    );
    let plan = await planPreparedLargePdf(
      ready,
      crypto.randomUUID(),
      crypto.randomUUID(),
    );
    assert.deepEqual(
      plan.batches.map((batch) => batch.images.map((image) => image.page)),
      [
        [1, 2],
        [3, 4],
        [5, 6],
        [7, 8],
        [9, 10],
      ],
    );
    const captures = new Map(),
      calls = [];
    for (let index = 0; index < plan.batches.length; index++) {
      const child = await resolveVisualBatch(
        plan,
        ready.byteLength,
        index,
        false,
      );
      calls.push(child.operationId);
      // Synthetic provider accepts the request and durably captures a result;
      // its response is lost for one child, so recovery may only read capture.
      captures.set(child.operationId, "a".repeat(64));
      if (index === 2) {
        plan = await advanceVisualBatch(plan, ready.byteLength, index, {
          kind: "unknown",
        });
        await assert.rejects(
          resolveVisualBatch(plan, ready.byteLength, index, false),
        );
        const recovered = await resolveVisualBatch(
          plan,
          ready.byteLength,
          index,
          true,
        );
        assert.equal(recovered.operationId, child.operationId);
      }
      plan = await advanceVisualBatch(plan, ready.byteLength, index, {
        kind: "complete",
        outputHash: captures.get(child.operationId),
      });
    }
    assert.equal(calls.length, 5);
    assert.equal(new Set(calls).size, 5);
    assert.ok(plan.batches.every((batch) => batch.state === "complete"));
  } finally {
    globalThis.FixedLengthStream = old;
  }
});

test("background preparation resumes mixed PDF across bounded windows before model-ready state", async (t) => {
  const { runtimeFixture, ALICE } =
    await import("./fixtures/stage2-runtime-fixture.mjs");
  const { stage2Api } = await import("./fixtures/stage2-api.mjs");
  const api = await stage2Api(t, {
    additionalExports:
      'export {IntakeService} from "./cloud/intake/service.ts";export {IntakeRepository} from "./cloud/intake/repository.ts";export {R2LargeUploadStorage} from "./cloud/intake/large-upload-storage.ts";',
  });
  const f = await runtimeFixture(t, { api }),
    uploaded = await f.upload(ALICE);
  const body = scannedPages(33, true),
    sha = (await import("node:crypto"))
      .createHash("sha256")
      .update(body)
      .digest("hex");
  const server = createLargePdfServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`,
    headers = { "Content-Length": String(body.length), "X-Source-Sha256": sha };
  const baseline = await (
    await fetch(url + "/parse", { method: "POST", headers, body })
  ).json();
  const row = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(uploaded.intakeId)
      .first(),
    record = JSON.parse(row.payload);
  record.status.state = "parsing";
  record.status.revision = crypto.randomUUID();
  record.status.receipt = null;
  record.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: 33,
  };
  record.filename = "mixed.pdf";
  record.byteLength = body.length;
  record.original.serverSha256 = sha;
  record.original.privateStorageKey = `original/large/${record.ownerId}/${record.original.originalId}`;
  record.pages = baseline.pages.map((page) => ({ ...page, unit: "page" }));
  record.workDeadline = null;
  record.largePdfPreparation = {
    version: 1,
    originalSha256: sha,
    originalVersion: "fixture-v1",
    sourceHash: await api.requestHash(record.pages),
    state: "collecting",
    images: [],
  };
  await f.run(
    "UPDATE material_intakes SET state=?,revision=?,payload=? WHERE intake_id=?",
    "parsing",
    record.status.revision,
    JSON.stringify(record),
    uploaded.intakeId,
  );
  const bucket = {
    async head() {
      return { size: body.length, version: "fixture-v1" };
    },
    async get(_key, options) {
      const part = options?.range
        ? body.subarray(
            options.range.offset,
            options.range.offset + options.range.length,
          )
        : body;
      return {
        size: body.length,
        version: "fixture-v1",
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  };
  const fetcher = {
    fetch: (request) =>
      fetch(url + new URL(request.url).pathname, {
        method: "POST",
        headers: request.headers,
        body: request.body,
        duplex: "half",
        signal: request.signal,
      }),
  };
  const repository = new api.IntakeRepository(f.DB),
    service = new api.IntakeService({
      repository,
      storage: f.storage,
      parser: api.createIntakeDocumentParser(),
      largeOriginalStorage: new api.R2LargeUploadStorage(bucket),
      largePdfParser: fetcher,
      provider: { mode: "synthetic", provider: "deepseek" },
      validator: {},
      tasks: {},
      autoDraft: true,
    });
  const old = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    assert.equal(await service.continueLargePdfPreparation(record, []), true);
    const pending = await repository.load(uploaded.intakeId);
    assert.equal(pending.status.state, "parsing");
    assert.equal(pending.largePdfPreparation.images.length, 32);
    assert.equal(pending.workDeadline, null);
    assert.equal(pending.status.document.visualPageCount, undefined);
    assert.equal(await service.continueLargePdfPreparation(pending, []), true);
    const ready = await repository.load(uploaded.intakeId);
    assert.equal(ready.status.state, "awaiting_confirmation");
    assert.equal(ready.largePdfPreparation.state, "ready");
    assert.equal(ready.largePdfPreparation.images.length, 33);
    assert.equal(ready.status.document.visualPageCount, 8);
    assert.equal(ready.status.modelJob.state, "queued");
  } finally {
    globalThis.FixedLengthStream = old;
  }
});

test("derived page storage rejects the first byte beyond the separate 32 MiB document limit", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-pdf-quota-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const entry = path.join(temp, "entry.mjs"),
    output = path.join(temp, "bundle.mjs");
  fs.writeFileSync(
    entry,
    `export {LargePdfPreparationWriter} from ${JSON.stringify(path.join(app, "cloud/intake/large-pdf-preparation.ts"))};export {requestHash} from ${JSON.stringify(path.join(app, "lib/intake/primitives.ts"))};`,
  );
  await build({
    entryPoints: [entry],
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const api = await import(pathToFileURL(output)),
    pages = Array.from({ length: 135 }, (_, i) => ({
      page: i + 1,
      text: "",
      unit: "page",
    }));
  const remaining = 32 * 1024 * 1024 - 134 * 250_000,
    bytes = new Uint8Array(remaining + 1);
  const sha256 = Buffer.from(
    await crypto.subtle.digest("SHA-256", bytes),
  ).toString("hex");
  const record = {
    ownerId: crypto.randomUUID(),
    original: { serverSha256: "a".repeat(64) },
    pages,
    status: { intakeId: crypto.randomUUID(), state: "parsing" },
    largePdfPreparation: {
      version: 1,
      originalSha256: "a".repeat(64),
      originalVersion: "fixture",
      sourceHash: await api.requestHash(pages),
      state: "collecting",
      images: Array.from({ length: 134 }, (_, i) => ({
        page: i + 1,
        byteLength: 250_000,
      })),
    },
  };
  let writes = 0;
  const writer = new api.LargePdfPreparationWriter(
    record,
    {
      async largePdfDerivedCapacity() {
        throw Error("must not reach storage");
      },
    },
    {
      async put() {
        writes++;
      },
    },
    [],
    "fixture",
  );
  await assert.rejects(
    writer.append(
      { page: 135, sha256, byteLength: bytes.length, mediaType: "image/jpeg" },
      bytes,
    ),
    (error) => error.status === 413,
  );
  assert.equal(writes, 0);
  assert.equal(remaining, 54_432);
});

test("nine-page scans are not silently presented as fully recognized", async (t) => {
  const server = createLargePdfServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const body = scannedPages(9),
    sha = (await import("node:crypto"))
      .createHash("sha256")
      .update(body)
      .digest("hex");
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/parse`,
    {
      method: "POST",
      headers: {
        "Content-Length": String(body.length),
        "X-Source-Sha256": sha,
      },
      body,
    },
  );
  assert.equal(response.status, 200);
  const parsed = await response.json();
  assert.equal(parsed.pages.length, 9);
  assert.equal(parsed.visuals, undefined);
});

test("private PDF adapter rejects unbound or substituted visual pages", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-pdf-validation-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const output = path.join(temp, "parser.mjs");
  await build({
    entryPoints: [path.join(app, "cloud/intake/large-pdf-parser.ts")],
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const { withLargePdfParser } = await import(pathToFileURL(output));
  const bytes = Uint8Array.of(1, 2, 3),
    sha = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString(
      "hex",
    );
  const { default: sharp } = await import("sharp");
  const image = await sharp({
    create: { width: 1, height: 1, channels: 3, background: "white" },
  })
    .jpeg()
    .toBuffer();
  const good = {
    format: "unnc-large-pdf-v1",
    sha256: sha,
    pages: [{ page: 1, text: "" }],
    visuals: [
      { page: 1, mediaType: "image/jpeg", base64: image.toString("base64") },
    ],
  };
  const source = {
    byteLength: bytes.length,
    serverSha256: sha,
    async read(offset, length) {
      return bytes.slice(offset, offset + length);
    },
  };
  let returned = good;
  const parser = withLargePdfParser(
    {
      async parse() {
        throw Error("not used");
      },
    },
    {
      async fetch(request) {
        await request.arrayBuffer();
        return Response.json(returned);
      },
    },
  );
  const old = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    assert.equal(
      (
        await parser.parseRange(source, "scan.pdf", {
          signal: new AbortController().signal,
          allowEmptyPdf: true,
        })
      ).derivedVisualPages.length,
      1,
    );
    for (const invalid of [
      { ...good, sha256: "a".repeat(64) },
      { ...good, visuals: [{ ...good.visuals[0], page: 2 }] },
      { ...good, pages: [{ page: 1, text: "not blank" }] },
      { ...good, visuals: [{ ...good.visuals[0], base64: "AAAA" }] },
      { ...good, visuals: [...good.visuals, good.visuals[0]] },
    ]) {
      returned = invalid;
      await assert.rejects(
        parser.parseRange(source, "scan.pdf", {
          signal: new AbortController().signal,
          allowEmptyPdf: true,
        }),
      );
    }
  } finally {
    globalThis.FixedLengthStream = old;
  }
});

test("real Poppler extracts a page from a streamed 100 MB synthetic PDF", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-real-pdf-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const pdf = path.join(temp, "source.pdf"),
    bytes = 100_000_000,
    sha = syntheticPdf(pdf, bytes);
  const output = path.join(temp, "parser.mjs");
  await build({
    entryPoints: [path.join(app, "cloud/intake/large-pdf-parser.ts")],
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const { withLargePdfParser } = await import(pathToFileURL(output));
  const server = createLargePdfServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const fd = fs.openSync(pdf, "r");
  t.after(() => fs.closeSync(fd));
  const source = {
    byteLength: bytes,
    serverSha256: sha,
    async read(offset, length) {
      assert.ok(length <= 1024 * 1024);
      const out = Buffer.alloc(length);
      assert.equal(fs.readSync(fd, out, 0, length, offset), length);
      return new Uint8Array(out);
    },
  };
  const fetcher = {
    fetch: (request) =>
      fetch(`http://127.0.0.1:${server.address().port}/parse`, {
        method: "POST",
        headers: request.headers,
        body: request.body,
        duplex: "half",
        signal: request.signal,
      }),
  };
  const parser = withLargePdfParser(
    {
      async parse() {
        throw Error("wrong path");
      },
    },
    fetcher,
  );
  const old = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    const result = await parser.parseRange(source, "synthetic.pdf", {
      signal: new AbortController().signal,
      allowEmptyPdf: false,
    });
    assert.equal(result.mediaType, "application/pdf");
    assert.equal(result.pages.length, 1);
    assert.match(result.pages[0].text, /Large synthetic sample/);
    assert.ok(result.warnings.includes("PDF 批注未提取，请对照原件。"));
  } finally {
    globalThis.FixedLengthStream = old;
  }
});

test("90 MB scanned PDF reaches bounded container rendering and synthetic visual recognition", async (t) => {
  const { Miniflare, NoOpLog } = await import("miniflare");
  const { runtimeFixture, ALICE, BOB } =
    await import("./fixtures/stage2-runtime-fixture.mjs");
  const { COURSE_ID } = await import("./fixtures/stage2-dataset.mjs");
  const { stage2Api } = await import("./fixtures/stage2-api.mjs");
  const { openAsBlob } = await import("node:fs");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-scan-intake-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const pdf = path.join(temp, "scan.pdf");
  syntheticPdf(pdf, 90_000_000, false, true);
  const server = createLargePdfServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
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
      createMultipartUpload: (...args) => r2.createMultipartUpload(...args),
      resumeMultipartUpload: (...args) => r2.resumeMultipartUpload(...args),
      put: async (key, stream, options) =>
        r2.put(key, await new Response(stream).arrayBuffer(), options),
    };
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
      'export {stageLargeUpload} from "./lib/intake/large-upload-client.ts"; export {resolveLargePdfVisual} from "./cloud/intake/large-pdf-visual.ts";',
  });
  let f,
    calls = 0;
  const provider = {
    provider: "deepseek",
    mode: "synthetic",
    async classify(input) {
      const row = await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=? AND owner_id=?",
      )
        .bind(input.intakeId, ALICE)
        .first();
      const record = JSON.parse(row.payload),
        resolved = await api.resolveLargePdfVisual(
          record,
          bucket,
          fetcher,
          input.signal,
        );
      assert.equal(resolved.images.length, 1);
      assert.equal(resolved.images[0].mediaType, "image/jpeg");
      assert.ok(
        resolved.images[0].bytes.length > 0 &&
          resolved.images[0].bytes.length <= 1_000_000,
      );
      const changed = structuredClone(record);
      changed.images[0].sha256 = "a".repeat(64);
      await assert.rejects(
        api.resolveLargePdfVisual(changed, bucket, fetcher, input.signal),
      );
      calls++;
      return {
        visualPages: [{ page: 1, unit: "page", text: "SYNTHETIC_SOURCE_ONLY" }],
        draft: {
          schemaVersion: "unnc-stage2-v1",
          classification: {
            courseId: COURSE_ID,
            academicYear: "2026-2027",
            term: "semester_1",
            officialWeek: null,
            materialType: "lecture",
            title: "Synthetic scan",
            confidence: "low",
            evidence: [
              { page: 1, unit: "page", excerpt: "SYNTHETIC_SOURCE_ONLY" },
            ],
          },
          tasks: [],
          warnings: [],
        },
      };
    },
  };
  f = await runtimeFixture(t, {
    runtime: "SQLite",
    api,
    provider,
    beforeRuntime: ({ DB }) =>
      DB.exec(
        fs.readFileSync(
          new URL(
            "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    extendModules(ports, options, { api: assembly, DB }) {
      return assembly.createStage2Modules(DB, ports, {
        ...options,
        largeUploads: true,
        largeUploadBucket: bucket,
        largePdfParser: fetcher,
      });
    },
  });
  const file = new File([await openAsBlob(pdf)], "scan.pdf", {
      type: "application/pdf",
    }),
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
    const upload = await f.call(ALICE, "/intake/large-publish", {
      method: "POST",
      input: { contractVersion: "unnc-stage2-v1", operationId },
    });
    assert.equal(upload.status, 200, await upload.clone().text());
    const { intakeId } = await upload.json();
    await f.instance.process(f.jobs.shift());
    const readyResponse = await f.call(
        ALICE,
        "/intake/status?intakeId=" + intakeId,
      ),
      ready = await readyResponse.json();
    assert.equal(ready.state, "awaiting_confirmation");
    assert.equal(ready.document.visualPageCount, 1);
    const draft = await f.call(ALICE, "/intake/draft", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId,
        expectedRevision: ready.revision,
      },
    });
    assert.equal(draft.status, 200, await draft.clone().text());
    const recognized = await draft.json();
    assert.equal(
      recognized.modelJob.state,
      "complete",
      JSON.stringify(recognized.failure),
    );
    assert.equal(calls, 1);
    const row = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(intakeId)
      .first();
    const recognizedRecord = JSON.parse(row.payload);
    assert.equal(recognizedRecord.pages[0].text, "SYNTHETIC_SOURCE_ONLY");
    assert.equal(
      (
        await api.resolveLargePdfVisual(
          recognizedRecord,
          bucket,
          fetcher,
          new AbortController().signal,
        )
      ).images.length,
      1,
    );
    assert.equal(
      (await f.call(BOB, "/intake/status?intakeId=" + intakeId)).status,
      404,
    );
    const confirmation = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId,
        expectedRevision: recognized.revision,
        draftRevision: recognized.draft.revision,
        classification: recognized.draft.value.classification,
        tasks: recognized.draft.value.tasks,
      },
    });
    assert.equal(confirmation.status, 200, await confirmation.clone().text());
    assert.equal((await confirmation.json()).saved, true);
    assert.equal(
      (
        await f.call(
          BOB,
          "/materials/original?originalId=" + ready.receipt.originalId,
        )
      ).status,
      404,
    );
  } finally {
    globalThis.fetch = nativeFetch;
    globalThis.FixedLengthStream = oldFixed;
  }
});

test("synthetic 90 MB PDF reaches real Poppler through staged intake and bounded source reads", async (t) => {
  const { Miniflare, NoOpLog } = await import("miniflare");
  const { runtimeFixture, ALICE, BOB } =
    await import("./fixtures/stage2-runtime-fixture.mjs");
  const { COURSE_ID } = await import("./fixtures/stage2-dataset.mjs");
  const { stage2Api } = await import("./fixtures/stage2-api.mjs");
  const { openAsBlob } = await import("node:fs");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-real-intake-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const pdf = path.join(temp, "source.pdf");
  syntheticPdf(pdf, 90_000_000);
  const server = createLargePdfServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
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
  const r2 = await mf.getR2Bucket("ORIGINALS");
  const bucket = {
    get: (...args) => r2.get(...args),
    head: (...args) => r2.head(...args),
    createMultipartUpload: (...args) => r2.createMultipartUpload(...args),
    resumeMultipartUpload: (...args) => r2.resumeMultipartUpload(...args),
    // Miniflare's Node proxy does not preserve FixedLengthStream metadata.
    // Only this local synthetic bridge buffers; real Worker promotion streams.
    put: async (key, stream, options) =>
      r2.put(key, await new Response(stream).arrayBuffer(), options),
  };
  const nativeFetch = globalThis.fetch;
  const fetcher = {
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
      'export {stageLargeUpload} from "./lib/intake/large-upload-client.ts"; export {createD1PrivateLearningSource} from "./cloud/learning/private-source.ts"; export {R2LargeUploadStorage} from "./cloud/intake/large-upload-storage.ts";',
  });
  const f = await runtimeFixture(t, {
    runtime: "SQLite",
    api,
    beforeRuntime: ({ DB }) =>
      DB.exec(
        fs.readFileSync(
          new URL(
            "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    extendModules(ports, options, { api: assembly, DB }) {
      return assembly.createStage2Modules(DB, ports, {
        ...options,
        largeUploads: true,
        largeUploadBucket: bucket,
        largePdfParser: fetcher,
      });
    },
  });
  const file = new File([await openAsBlob(pdf)], "synthetic.pdf", {
    type: "application/pdf",
  });
  const operationId = crypto.randomUUID(),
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
    assert.equal(response.status, 200, await response.clone().text());
    const { intakeId } = await response.json();
    assert.equal(f.jobs.length, 1);
    await f.instance.process(f.jobs.shift());
    const result = await f.call(ALICE, "/intake/status?intakeId=" + intakeId);
    assert.equal(result.status, 200, await result.clone().text());
    const ready = await result.json();
    assert.equal(ready.state, "awaiting_confirmation");
    const row = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE owner_id=?",
    )
      .bind(ALICE)
      .first();
    assert.match(
      JSON.parse(row.payload).pages[0].text,
      /Large synthetic sample/,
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
          title: "Synthetic material",
          confidence: "low",
          evidence: [],
        },
        tasks: [],
      },
    });
    assert.equal(confirm.status, 200, await confirm.clone().text());
    const confirmation = await confirm.json();
    assert.equal(confirmation.saved, true);
    const originalId = ready.receipt.originalId;
    const blocked = await f.call(
      BOB,
      "/materials/original?originalId=" + originalId,
    );
    assert.equal(blocked.status, 404);
    const original = await f.call(
      ALICE,
      "/materials/original?originalId=" + originalId,
    );
    assert.equal(original.status, 200, "large original retrieval failed");
    const digest = (await import("node:crypto")).createHash("sha256"),
      reader = original.body.getReader();
    let count = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      count += part.value.length;
      digest.update(part.value);
    }
    assert.equal(count, 90_000_000);
    assert.equal(digest.digest("hex"), staged.originalSha256);
    const learning = api.createD1PrivateLearningSource(f.DB, f.storage, {
      largeOriginalStorage: new api.R2LargeUploadStorage(bucket),
    });
    const actor = {
      kind: "account",
      accountId: ALICE,
      dataOwner: ALICE,
      capabilities: ["own:learning:read"],
    };
    assert.equal(
      (await learning.availability(actor, confirmation.materialVersionId))
        .available,
      true,
    );
    assert.equal(
      await learning.availability(
        { ...actor, accountId: BOB, dataOwner: BOB },
        confirmation.materialVersionId,
      ),
      null,
    );
  } finally {
    globalThis.fetch = nativeFetch;
    globalThis.FixedLengthStream = oldFixed;
  }
});

test("large blank PDF can be archived and enter bounded OCR preparation without a model send", async (t) => {
  const { Miniflare, NoOpLog } = await import("miniflare");
  const { runtimeFixture, ALICE } =
    await import("./fixtures/stage2-runtime-fixture.mjs");
  const { COURSE_ID, screenshotPng } =
    await import("./fixtures/stage2-dataset.mjs");
  const { stage2Api } = await import("./fixtures/stage2-api.mjs");
  const { openAsBlob } = await import("node:fs");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-blank-intake-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const pdf = path.join(temp, "blank.pdf");
  syntheticPdf(pdf, 21 * 1024 * 1024, true);
  const server = createLargePdfServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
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
      createMultipartUpload: (...args) => r2.createMultipartUpload(...args),
      resumeMultipartUpload: (...args) => r2.resumeMultipartUpload(...args),
      put: async (key, stream, options) =>
        r2.put(key, await new Response(stream).arrayBuffer(), options),
    };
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
          new URL(
            "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    extendModules(ports, options, { api: assembly, DB }) {
      return assembly.createStage2Modules(DB, ports, {
        ...options,
        materialLifecycle: true,
        largeUploads: true,
        largeUploadBucket: bucket,
        largePdfParser: fetcher,
      });
    },
  });
  const file = new File([await openAsBlob(pdf)], "blank.pdf", {
      type: "application/pdf",
    }),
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
    const upload = await f.call(ALICE, "/intake/large-publish", {
      method: "POST",
      input: { contractVersion: "unnc-stage2-v1", operationId },
    });
    assert.equal(upload.status, 200, await upload.clone().text());
    const { intakeId } = await upload.json();
    await f.instance.process(f.jobs.shift());
    const readyResponse = await f.call(
      ALICE,
      "/intake/status?intakeId=" + intakeId,
    );
    const ready = await readyResponse.json();
    assert.equal(ready.state, "awaiting_confirmation");
    assert.equal(ready.modelJob, undefined);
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
          title: "Synthetic blank",
          confidence: "low",
          evidence: [],
        },
        tasks: [],
      },
    });
    assert.equal(confirm.status, 200, await confirm.clone().text());
    const materialVersionId = (await confirm.json()).materialVersionId;
    const start = await f.call(ALICE, "/materials/archived-ocr", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        materialVersionId,
        operationId: crypto.randomUUID(),
      },
    });
    assert.equal(start.status, 200, await start.clone().text());
    const revisionId = (await start.json()).progress.revisionId;
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("revisionId", revisionId);
    form.set("page", "1");
    form.set(
      "image",
      new Blob([screenshotPng(true)], { type: "image/png" }),
      "synthetic.png",
    );
    assert.equal(form.get("image").size, 157822);
    const stage = async () => {
      const request = await f.request(ALICE, "/materials/archived-ocr-page", {
        method: "POST",
        form,
      });
      // Node's in-process Request omits the Content-Length sent by browsers.
      request.headers.set(
        "Content-Length",
        String((await request.clone().arrayBuffer()).byteLength),
      );
      return api.cloudRequest(request, f.env);
    };
    const image = await stage();
    assert.equal(image.status, 200, await image.clone().text());
    assert.equal((await image.json()).progress.state, "queued");
    const replay = await stage();
    assert.equal(replay.status, 200, await replay.clone().text());
    assert.equal((await replay.json()).progress.stagedPages, 1);
  } finally {
    globalThis.fetch = nativeFetch;
    globalThis.FixedLengthStream = oldFixed;
  }
});
