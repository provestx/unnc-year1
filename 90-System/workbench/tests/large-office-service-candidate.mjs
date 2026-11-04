import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { unzipSync, zipSync } from "fflate";
import { officeSample, SOURCE } from "./fixtures/stage2-dataset.mjs";
import { prepareLargeOfficeContext } from "../scripts/prepare-large-office-context.mjs";
import { patchConfig } from "../scripts/patch-production-config.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  root = fs.mkdtempSync(path.join(os.tmpdir(), "office-service-test-"));
const service = path.join(root, "service"),
  files = path.join(root, "private");
fs.mkdirSync(service);
fs.mkdirSync(files);
for (const name of ["server.mjs", "runner.mjs"])
  fs.copyFileSync(
    path.join(app, "services/large-office", name),
    path.join(service, name),
  );
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "lib/intake/parsing.ts")],
  outfile: path.join(service, "office-parser.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
await build({
  entryPoints: [path.join(app, "cloud/intake/large-office-parser.ts")],
  outfile: path.join(service, "adapter.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
await build({
  entryPoints: [path.join(app, "cloud/large-pdf-container.ts")],
  outfile: path.join(service, "durable.mjs"),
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
const { createLargeOfficeServer } = await import(
  pathToFileURL(path.join(service, "server.mjs"))
);
const { withLargeOfficeParser } = await import(
  pathToFileURL(path.join(service, "adapter.mjs"))
);
const { LargeOfficeContainer } = await import(
  pathToFileURL(path.join(service, "durable.mjs"))
);
const previous = process.env.TMPDIR;
process.env.TMPDIR = files;
const server = createLargeOfficeServer();
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  if (previous === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previous;
  fs.rmSync(root, { recursive: true, force: true });
});
const send = async (
  bytes,
  kind,
  sha = createHash("sha256").update(bytes).digest("hex"),
) => {
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/parse`,
    {
      method: "POST",
      headers: {
        "Content-Length": String(bytes.length),
        "X-Source-Sha256": sha,
        "X-Source-Kind": kind,
      },
      body: bytes,
    },
  );
  const payload = await response.json();
  assert.deepEqual(
    fs.readdirSync(files),
    [],
    "temporary input removed before response",
  );
  return { status: response.status, payload };
};
test("container context includes only pinned build inputs and reports the parser digest", async () => {
  const built = await prepareLargeOfficeContext();
  try {
    assert.deepEqual(fs.readdirSync(built.directory).sort(), [
      "Dockerfile",
      "office-parser.mjs",
      "runner.mjs",
      "server.mjs",
    ]);
    assert.equal(
      createHash("sha256")
        .update(
          fs.readFileSync(path.join(built.directory, "office-parser.mjs")),
        )
        .digest("hex"),
      built.parserSha256,
    );
  } finally {
    fs.rmSync(built.directory, { recursive: true, force: true });
  }
});
test("Office container configuration requires an intact prepared context and does not enable uploads", async () => {
  const built = await prepareLargeOfficeContext(),
    cwd = process.cwd(),
    directory = path.join(root, "config");
  fs.mkdirSync(path.join(directory, "dist/server"), { recursive: true });
  fs.mkdirSync(path.join(directory, "data"));
  fs.writeFileSync(
    path.join(directory, "data/cloud-settings.json"),
    JSON.stringify({ domain: "synthetic.invalid", database_id: "synthetic" }),
  );
  fs.writeFileSync(
    path.join(directory, "dist/server/wrangler.json"),
    JSON.stringify({
      vars: {},
      durable_objects: { bindings: [] },
      migrations: [],
    }),
  );
  try {
    process.chdir(directory);
    assert.throws(() => patchConfig({ largeOfficeContext: built }), /opt-in/);
    patchConfig({ prepareLargePdfContainer: true, largeOfficeContext: built });
    const result = JSON.parse(fs.readFileSync("dist/server/wrangler.json"));
    assert.equal(result.vars.LARGE_UPLOADS_ENABLED, undefined);
    assert.equal(result.vars.LARGE_OFFICE_UPLOADS_ENABLED, undefined);
    assert.ok(
      result.durable_objects.bindings.some(
        (item) => item.name === "LARGE_OFFICE_CONTAINER",
      ),
    );
    assert.ok(result.migrations.some((item) => item.tag === "v3-large-office"));
    assert.equal(
      result.containers.find(
        (item) => item.class_name === "LargeOfficeContainer",
      ).max_instances,
      1,
    );
    patchConfig({ prepareLargePdfContainer: true, largeOfficeContext: built });
    fs.appendFileSync(
      path.join(built.directory, "runner.mjs"),
      "\n// altered\n",
    );
    assert.throws(
      () =>
        patchConfig({
          prepareLargePdfContainer: true,
          largeOfficeContext: built,
        }),
      /differs/,
    );
  } finally {
    process.chdir(cwd);
    fs.rmSync(built.directory, { recursive: true, force: true });
  }
});
function makeOffice(kind, target) {
  if (!target) return officeSample(kind);
  assert.ok(
    Number.isSafeInteger(target) &&
      target > 20 * 1024 * 1024 &&
      target <= 100_000_000,
  );
  const entries = unzipSync(officeSample(kind)),
    prefix = kind === "docx" ? "word" : "ppt";
  const chunk = new Uint8Array(
    process.env.LARGE_OFFICE_SINGLE_MEDIA ? target - 10_000 : 19_000_000,
  ).fill(31);
  let name = "";
  for (let i = 0, left = target - 10_000; left > 0; i++) {
    const length = Math.min(left, chunk.length);
    name = `${prefix}/media/synthetic-${i}.jpg`;
    entries[name] = chunk.subarray(0, length);
    left -= length;
  }
  let archive = zipSync(entries, { level: 0 });
  const lastSize = entries[name].length + target - archive.length;
  assert.ok(
    lastSize > 0 &&
      lastSize <=
        (process.env.LARGE_OFFICE_SINGLE_MEDIA
          ? 100_000_000
          : 20 * 1024 * 1024),
  );
  entries[name] = new Uint8Array(lastSize).fill(31);
  archive = zipSync(entries, { level: 0 });
  assert.equal(archive.length, target);
  return archive;
}
for (const kind of ["docx", "pptx"])
  test(`private Office service parses verified synthetic ${kind}`, async () => {
    const bytes = makeOffice(
      kind,
      process.env.LARGE_OFFICE_SERVICE_TEST_BYTES
        ? Number(process.env.LARGE_OFFICE_SERVICE_TEST_BYTES)
        : 0,
    );
    const sha = createHash("sha256").update(bytes).digest("hex");
    const { status, payload } = await send(bytes, kind, sha);
    assert.equal(status, 200);
    assert.equal(payload.format, "unnc-large-office-v1");
    assert.equal(payload.sha256, sha);
    assert.equal(payload.kind, kind);
    assert.equal(
      payload.document.unitKind,
      kind === "docx" ? "document" : "slide",
    );
    assert.ok(payload.document.pages[0].text.includes(SOURCE));
  });
test("private Office service rejects mismatched digest, type, and active content", async () => {
  const doc = officeSample("docx");
  assert.equal((await send(doc, "docx", "0".repeat(64))).status, 422);
  assert.equal((await send(doc, "pptx")).status, 422);
  const macro = unzipSync(doc);
  macro["word/vbaProject.bin"] = new Uint8Array([1]);
  assert.equal((await send(zipSync(macro), "docx")).status, 422);
});
for (const kind of ["docx", "pptx"])
  test(`range adapter and durable object stream a verified ${kind} source and reject a forged response`, async () => {
    const bytes = makeOffice(
        kind,
        process.env.LARGE_OFFICE_SERVICE_TEST_BYTES
          ? Number(process.env.LARGE_OFFICE_SERVICE_TEST_BYTES)
          : 0,
      ),
      sha = createHash("sha256").update(bytes).digest("hex");
    const source = {
      byteLength: bytes.length,
      serverSha256: sha,
      async read(offset, length) {
        return bytes.slice(offset, offset + length);
      },
    };
    const old = globalThis.FixedLengthStream;
    globalThis.FixedLengthStream = class extends TransformStream {
      constructor() {
        super();
      }
    };
    let starts = 0;
    const container = {
      running: false,
      start(options) {
        assert.deepEqual(options, { enableInternet: false });
        starts++;
        this.running = true;
      },
      async setInactivityTimeout(ms) {
        assert.equal(ms, 60_000);
      },
      getTcpPort(port) {
        assert.equal(port, 8080);
        return {
          async fetch(url, options = {}) {
            const target = `http://127.0.0.1:${server.address().port}${new URL(url).pathname}`;
            return fetch(target, {
              ...options,
              ...(options.body ? { duplex: "half" } : {}),
            });
          },
        };
      },
    };
    const durable = new LargeOfficeContainer({ container });
    const forward = (request) => durable.fetch(request);
    const base = {
      async parse() {
        throw Error("unexpected");
      },
    };
    try {
      const parser = withLargeOfficeParser(base, { fetch: forward });
      const result = await parser.parseRange(source, `synthetic.${kind}`, {
        signal: new AbortController().signal,
        allowEmptyPdf: false,
      });
      assert.equal(result.sourceUnit, kind === "docx" ? "document" : "slide");
      assert.ok(result.pages[0].text.includes(SOURCE));
      assert.equal(starts, 1);
      assert.equal(
        (
          await durable.fetch(
            new Request("https://internal/parse", {
              method: "POST",
              headers: {
                "Content-Length": "1",
                "X-Source-Sha256": sha,
                "X-Source-Kind": "pdf",
              },
              body: "x",
            }),
          )
        ).status,
        400,
      );
      const forged = withLargeOfficeParser(base, {
        async fetch(request) {
          const response = await forward(request),
            payload = await response.json();
          payload.sha256 = "0".repeat(64);
          return Response.json(payload);
        },
      });
      await assert.rejects(
        forged.parseRange(source, `synthetic.${kind}`, {
          signal: new AbortController().signal,
          allowEmptyPdf: false,
        }),
        { code: "INVALID_INPUT" },
      );
    } finally {
      globalThis.FixedLengthStream = old;
    }
  });

for (const kind of ["docx", "pptx"])
  test(`synthetic large ${kind} upload reaches archived original through intake`, async (t) => {
    const { Miniflare, NoOpLog } = await import("miniflare");
    const { runtimeFixture, ALICE, BOB } =
      await import("./fixtures/stage2-runtime-fixture.mjs");
    const { COURSE_ID } = await import("./fixtures/stage2-dataset.mjs");
    const { stage2Api } = await import("./fixtures/stage2-api.mjs");
    const bytes = makeOffice(
      kind,
      process.env.LARGE_OFFICE_SERVICE_TEST_BYTES
        ? Number(process.env.LARGE_OFFICE_SERVICE_TEST_BYTES)
        : 21 * 1024 * 1024 + 100,
    );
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
          largeOfficeParser: fetcher,
        });
      },
    });
    const file = new File([bytes], `synthetic.${kind}`),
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
      assert.ok(JSON.parse(row.payload).pages[0].text.includes(SOURCE));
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
            title: "Synthetic Office",
            confidence: "low",
            evidence: [],
          },
          tasks: [],
        },
      });
      assert.equal(confirm.status, 200, await confirm.clone().text());
      assert.equal((await confirm.json()).saved, true);
      const originalId = ready.receipt.originalId;
      assert.equal(
        (await f.call(BOB, "/materials/original?originalId=" + originalId))
          .status,
        404,
      );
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
      assert.equal(count, bytes.length);
      assert.equal(hash.digest("hex"), staged.originalSha256);
    } finally {
      globalThis.fetch = nativeFetch;
      globalThis.FixedLengthStream = oldFixed;
    }
  });
