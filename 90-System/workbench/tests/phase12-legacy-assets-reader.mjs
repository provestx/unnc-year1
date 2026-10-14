// Mock Fetcher and memory archive only; no sockets, D1, R2 or credentials.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-phase12-reader-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/production-legacy-assets-reader.ts"; export {productionBackupCanonicalJson} from "./cloud/production-backup.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "reader.mjs"),
  platform: "node",
  format: "esm",
  bundle: true,
});
const api = await import(pathToFileURL(path.join(temp, "reader.mjs")));
const encode = (value) =>
  new TextEncoder().encode(api.productionBackupCanonicalJson(value));
const hash = (value) => createHash("sha256").update(value).digest("hex");
const VERSION = "00000000-0000-4000-8000-000000000012";
const PREFIX = "__private/files/";
const objects = [
  [`${PREFIX}referenced.bin`, new Uint8Array([0, 128, 255, 12])],
  [
    `${PREFIX}unreferenced.bin`,
    new TextEncoder().encode("SYNTHETIC_ONLY_unreferenced"),
  ],
  [`${PREFIX}合成😀.bin`, new Uint8Array([9, 8, 7])],
];
const defaults = {
  maxArchiveBytes: 8192,
  maxObjects: 10,
  maxObjectBytes: 1024,
  maxTotalBytes: 4096,
  timeoutMs: 500,
  maxOperationMs: 5000,
};
function fixture({
  entries = objects,
  editArchive,
  response,
  limits = {},
} = {}) {
  const data = new Map(entries);
  const requests = [];
  const state = { version: VERSION, archiveReads: 0, response };
  const fetcher = {
    async fetch(request) {
      requests.push(request);
      if (state.response) return state.response(request, requests.length);
      const key = decodeURIComponent(new URL(request.url).pathname.slice(1));
      const bytes = data.get(key);
      assert.ok(bytes, "Fetcher must never be asked for an unknown key");
      return new Response(bytes.slice(), {
        headers: { "Content-Length": String(bytes.byteLength) },
      });
    },
  };
  let manifest = {
    format: "unnc-upload-inventory-sha256-v1",
    sourceResourceId: "synthetic-assets-version-12",
    versionId: VERSION,
    namespacePrefix: PREFIX,
    entries: entries.map(([key, bytes]) => ({
      key,
      bytes: bytes.byteLength,
      sha256: hash(bytes),
    })),
  };
  if (editArchive) manifest = editArchive(manifest);
  state.archive = encode(manifest);
  const versionedAssets = {
    fetcher,
    async version() {
      return state.version;
    },
  };
  const inventory = {
    async readArchive(ref, signal) {
      assert.equal(ref, "original-upload:synthetic-v12");
      assert.ok(signal instanceof AbortSignal);
      state.archiveReads++;
      return state.archive.slice();
    },
  };
  const options = {
    identity: {
      resourceId: manifest.sourceResourceId,
      handle: fetcher,
      namespace: {
        prefix: PREFIX,
        evidenceRef: "synthetic-upload-inventory:12",
      },
    },
    versionId: VERSION,
    namespacePrefix: PREFIX,
    versionedAssets,
    inventory,
    archiveRef: "original-upload:synthetic-v12",
    expectedArchiveSha256: hash(state.archive),
    limits: { ...defaults, ...limits },
  };
  return {
    options,
    state,
    requests,
    data,
    reader: () => api.createProductionLegacyAssetsReader(options),
  };
}
const rejects = (promise, code) =>
  assert.rejects(promise, (error) => {
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    return true;
  });

test("complete independent archive yields every real byte including unreferenced keys and exact GET paths", async () => {
  const f = fixture();
  const port = f.reader();
  assert.equal(await port.version(), VERSION);
  const inventory = await port.list();
  assert.deepEqual(
    inventory,
    objects.map(([key, bytes]) => ({
      key,
      bytes: bytes.byteLength,
      sha256: hash(bytes),
    })),
  );
  assert.equal(f.requests.length, objects.length);
  for (const [index, request] of f.requests.entries()) {
    assert.equal(request.method, "GET");
    assert.equal(request.redirect, "error");
    assert.equal(
      request.url,
      `https://legacy-assets.invalid/${objects[index][0].split("/").map(encodeURIComponent).join("/")}`,
    );
    assert.equal(request.headers.get("Accept-Encoding"), "identity");
  }
  assert.deepEqual(await port.read(objects[1][0]), objects[1][1]);
  const before = f.requests.length;
  assert.equal(await port.read(`${PREFIX}absent.bin`), null);
  assert.equal(f.requests.length, before);
  assert.ok(Object.isFrozen(port));
  assert.ok(Object.isFrozen(port.identity));
  assert.ok(Object.isFrozen(inventory));
});

test("only pinned canonical SHA256 archive is accepted; complete flags, raw Wrangler hashes and ambiguous inventory fail", async () => {
  const wrong = fixture();
  wrong.options.expectedArchiveSha256 = "0".repeat(64);
  await rejects(wrong.reader().list(), "ARTIFACT_MISMATCH");
  const changes = [
    (value) => ({ ...value, complete: true }),
    () => ({ "/__private/files/a.bin": { hash: "a".repeat(32), size: 4 } }),
    (value) => ({ ...value, entries: [value.entries[0], value.entries[0]] }),
    (value) => ({
      ...value,
      versionId: "00000000-0000-4000-8000-000000000099",
    }),
    (value) => ({ ...value, sourceResourceId: "other-upload" }),
    (value) => ({ ...value, namespacePrefix: "other/" }),
  ];
  for (const editArchive of changes) {
    const f = fixture({ editArchive });
    // Identity must remain the independent expected identity for mismatch case.
    f.options.identity.resourceId = "synthetic-assets-version-12";
    await rejects(f.reader().list(), "ARTIFACT_MISMATCH");
    assert.equal(f.requests.length, 0);
  }
  const duplicateJson = fixture();
  const text = new TextDecoder().decode(duplicateJson.state.archive);
  duplicateJson.state.archive = new TextEncoder().encode(
    text.replace('"format":', '"format":"ignored","format":'),
  );
  duplicateJson.options.expectedArchiveSha256 = hash(
    duplicateJson.state.archive,
  );
  await rejects(duplicateJson.reader().list(), "ARTIFACT_MISMATCH");
});

test("version and archive drift before or during a read reject instead of reusing cached inventory", async () => {
  const initial = fixture();
  const port = initial.reader();
  await port.list();
  initial.state.version = "00000000-0000-4000-8000-000000000098";
  await rejects(port.read(objects[0][0]), "CAPTURE_INCOMPLETE");
  const drift = fixture({
    response: () => {
      drift.state.version = "00000000-0000-4000-8000-000000000098";
      return new Response(objects[0][1]);
    },
  });
  await rejects(drift.reader().read(objects[0][0]), "CAPTURE_INCOMPLETE");
  const archiveDrift = fixture({
    response: () => {
      archiveDrift.state.archive = encode({ changed: true });
      return new Response(objects[0][1]);
    },
  });
  await rejects(archiveDrift.reader().read(objects[0][0]), "ARTIFACT_MISMATCH");
});

test("namespace and canonical path checks prevent traversal, encoding aliases and cross namespace reads", async () => {
  const keys = [
    "../bad",
    `${PREFIX}../bad`,
    `${PREFIX}a//b`,
    `${PREFIX}%2e%2e/b`,
    `${PREFIX}a?query`,
    `${PREFIX}a#fragment`,
    `${PREFIX}a\\b`,
    `${PREFIX}a\n`,
    `${PREFIX}bad\ud800`,
    "other/a.bin",
    `/${PREFIX}a.bin`,
  ];
  for (const key of keys) {
    const f = fixture({
      editArchive: (value) => ({
        ...value,
        entries: [{ ...value.entries[0], key }],
      }),
    });
    await rejects(f.reader().list(), "ARTIFACT_MISMATCH");
    assert.equal(f.requests.length, 0);
    const valid = fixture();
    await rejects(valid.reader().read(key), "INVALID_PORT");
    assert.equal(valid.requests.length, 0);
  }
});

test("redirects, response URL aliases, missing objects, SPA fallback and length/hash corruption fail closed", async () => {
  const badResponses = [
    () =>
      new Response(null, { status: 302, headers: { Location: "/index.html" } }),
    () => new Response("SYNTHETIC_SPA_FALLBACK"),
    () => new Response(null, { status: 404 }),
    () => new Response(objects[0][1], { headers: { "Content-Length": "999" } }),
    () => new Response(objects[0][1], { headers: { "Content-Length": "04" } }),
    () =>
      new Response(objects[0][1], { headers: { "Content-Encoding": "gzip" } }),
    () => new Response(new Uint8Array([0, 128, 255, 13])),
    () => new Response(new Uint8Array([0, 128, 255])),
    () => new Response(new Uint8Array([0, 128, 255, 12, 1])),
    () =>
      Object.defineProperty(new Response(objects[0][1]), "url", {
        value: "https://cross-namespace.invalid/x",
      }),
    () =>
      Object.defineProperty(new Response(objects[0][1]), "url", {
        value: `https://legacy-assets.invalid/${PREFIX}different.bin`,
      }),
    () =>
      Object.defineProperty(new Response(objects[0][1]), "redirected", {
        value: true,
      }),
  ];
  for (const response of badResponses)
    await rejects(
      fixture({ response }).reader().read(objects[0][0]),
      "CAPTURE_INCOMPLETE",
    );
  const privateError = fixture({
    response: () => {
      throw new Error("DO_NOT_LEAK_PRIVATE_PROVIDER_ERROR");
    },
  });
  await rejects(privateError.reader().read(objects[0][0]), "PORT_FAILURE");
});

test("archive, object, total and IO deadlines are bounded; stalled bodies are cancelled", async () => {
  for (const limits of [
    { maxArchiveBytes: 1 },
    { maxObjects: 1 },
    { maxObjectBytes: 1 },
    { maxTotalBytes: 1 },
  ]) {
    const f = fixture({ limits });
    await rejects(f.reader().list(), "CAPTURE_LIMIT");
    assert.equal(f.requests.length, 0);
  }
  let cancelled = false;
  const stream = fixture({
    limits: { timeoutMs: 20 },
    response: () =>
      new Response(
        new ReadableStream({
          pull() {
            return new Promise(() => {});
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
  });
  await rejects(stream.reader().read(objects[0][0]), "CAPTURE_LIMIT");
  assert.equal(cancelled, true);
  const archive = fixture({ limits: { timeoutMs: 20 } });
  let archiveAborted = false;
  archive.options.inventory.readArchive = (_, signal) =>
    new Promise(() => {
      signal.addEventListener(
        "abort",
        () => {
          archiveAborted = true;
        },
        { once: true },
      );
    });
  await rejects(archive.reader().list(), "CAPTURE_LIMIT");
  assert.equal(archiveAborted, true);
  const cumulative = fixture({
    limits: { timeoutMs: 200, maxOperationMs: 20 },
  });
  cumulative.options.versionedAssets.version = async () => {
    await new Promise((resolve) => setTimeout(resolve, 12));
    return VERSION;
  };
  await rejects(cumulative.reader().list(), "CAPTURE_LIMIT");
});

test("constructor snapshots exact provider functions/identity/config and accepts zero only from a verified explicit archive", async () => {
  const f = fixture();
  const port = f.reader();
  f.options.versionedAssets.fetcher.fetch = async () => {
    throw new Error("replaced");
  };
  f.options.versionedAssets.version = async () => "replaced";
  f.options.inventory.readArchive = async () => null;
  f.options.identity.resourceId = "replaced";
  f.options.identity.namespace.prefix = "other/";
  f.options.namespacePrefix = "other/";
  f.options.versionId = "00000000-0000-4000-8000-000000000098";
  f.options.expectedArchiveSha256 = "0".repeat(64);
  f.options.limits.maxTotalBytes = 1;
  assert.deepEqual(await port.read(objects[0][0]), objects[0][1]);
  assert.equal(port.identity.resourceId, "synthetic-assets-version-12");
  assert.equal(port.identity.namespace.prefix, PREFIX);
  const alias = fixture();
  alias.options.identity.handle = {};
  assert.throws(
    () => alias.reader(),
    (error) => error.code === "INVALID_PORT",
  );
  const empty = fixture({ entries: [] });
  assert.deepEqual(await empty.reader().list(), []);
  assert.equal(empty.requests.length, 0);
  assert.ok(empty.state.archiveReads >= 2);
  empty.options.inventory.readArchive = async () => null;
  await rejects(empty.reader().list(), "ARTIFACT_MISMATCH");
});
