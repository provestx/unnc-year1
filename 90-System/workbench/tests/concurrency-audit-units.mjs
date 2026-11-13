// Unit-level concurrency probes. Local only, no network, no Cloudflare.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

async function bundle(t, contents) {
  const app = path.resolve(import.meta.dirname, "..");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-audit-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const require = createRequire(path.join(app, "package.json"));
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  await build({
    stdin: { contents, resolveDir: app, loader: "ts" },
    outfile: path.join(temp, "m.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["playwright", "@cloudflare/playwright"],
    plugins: [
      {
        name: "cf",
        setup(b) {
          b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({
            path: "w",
            namespace: "s",
          }));
          b.onLoad({ filter: /.*/, namespace: "s" }, () => ({
            contents:
              "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }",
          }));
        },
      },
    ],
  });
  return import(pathToFileURL(path.join(temp, "m.mjs")));
}
const sha = "a".repeat(64);
globalThis.FixedLengthStream ??= class extends TransformStream {
  constructor() {
    super();
  }
};
function parseRequest(signal) {
  return new Request("http://do/parse", {
    method: "POST",
    body: new Uint8Array(10),
    headers: { "content-length": "10", "x-source-sha256": sha },
    signal,
    duplex: "half",
  });
}

test("LargePdfContainer: a second concurrent parse (any account) gets 503 while the first is in flight", async (t) => {
  const { LargePdfContainer } = await bundle(
    t,
    'export {LargePdfContainer} from "./cloud/large-pdf-container.ts";',
  );
  let inflight = 0,
    maxInflight = 0;
  const port = {
    async fetch(url, init) {
      if (String(url).endsWith("/ready"))
        return new Response(null, { status: 404 });
      inflight++;
      maxInflight = Math.max(maxInflight, inflight);
      await new Response(init.body).arrayBuffer();
      await new Promise((r) => setTimeout(r, 300));
      inflight--;
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      });
    },
  };
  const ctx = {
    container: {
      running: true,
      start() {},
      async setInactivityTimeout() {},
      getTcpPort: () => port,
    },
  };
  const d = new LargePdfContainer(ctx, {});
  const [a, b] = await Promise.all([
    d.fetch(parseRequest()),
    (async () => {
      await new Promise((r) => setTimeout(r, 20));
      return d.fetch(parseRequest());
    })(),
  ]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 503, "busy gate rejects instead of queueing");
  assert.equal(maxInflight, 1);
});

test("Range browser renderer: a rejected browser launch is a retryable 503 IntakeError", async (t) => {
  const m = await bundle(
    t,
    'export {createBrowserRunRangeRenderers} from "./cloud/intake/large-range-browser-run.ts"; export {IntakeError} from "./lib/intake/errors.ts";',
  );
  const launch = async () => {
    throw new Error(
      "Unable to create new browser: code: 429: message: Too many browsers already running",
    );
  };
  const r = m.createBrowserRunRangeRenderers({}, launch, {
    pdfModule: new Uint8Array(1),
    pdfWorker: new Uint8Array(1),
  });
  const err = await r.pdf
    .render({}, 1, new AbortController().signal)
    .catch((e) => e);
  assert.equal(err instanceof m.IntakeError, true);
  assert.equal(err.code, "UNAVAILABLE");
  assert.equal(err.status, 503);
  assert.equal(err.retryable, true);
  assert.equal(err.failureReason, "parser_engine");
});

test("KDF slots: a request that never releases its slot keeps the slot in that isolate", async (t) => {
  const m = await bundle(
    t,
    'export {kdfSlot} from "./cloud/account-crypto.mjs";',
  );
  const leaked = await m.kdfSlot(3);
  void leaked;
  const err = await m.kdfSlot(1).catch((e) => e);
  assert.ok(err instanceof Error);
});

test("range read pool: an abort-ignoring read that never settles holds a slot", async (t) => {
  const m = await bundle(
    t,
    'export {boundedRangeRead, withRangeReadPool} from "./cloud/intake/range-read-pool.ts";',
  );
  const never = () => new Promise(() => {});
  for (let i = 0; i < 4; i++)
    void m
      .boundedRangeRead(new AbortController().signal, never)
      .catch(() => {});
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 200);
  const err = await m
    .boundedRangeRead(ac.signal, async () => "ok")
    .catch((e) => e);
  assert.notEqual(err, "ok");
});

test("range read pool: waiters stay inside one request and do not block another", async (t) => {
  const m = await bundle(
    t,
    'export {boundedRangeRead, withRangeReadPool} from "./cloud/intake/range-read-pool.ts";',
  );
  const never = () => new Promise(() => {});
  await m.withRangeReadPool(async () => {
    for (let i = 0; i < 4; i++)
      void m
        .boundedRangeRead(new AbortController().signal, never)
        .catch(() => {});
  });
  const value = await m.withRangeReadPool(() =>
    m.boundedRangeRead(new AbortController().signal, async () => "other"),
  );
  assert.equal(value, "other");
});
