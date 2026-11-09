// Real workerd (Miniflare) + D1. Cross-request I/O promises are not shared;
// synthetic schema only, no remote services.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { Miniflare, NoOpLog } from "miniflare";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-inflight-workerd-"));
fs.chmodSync(temp, 0o700);
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const bundle = path.join(temp, "worker.mjs");
await build({
  stdin: {
    contents: `import { inflightReadOn, withInflightReadScope } from './cloud/access/inflight-read.ts';
      const delay = (ms) => scheduler.wait(ms);
      let cachedResponse = null;
      let runs = 0;
      async function readShared(env, waitMs) {
        return inflightReadOn(env.DB, 'auth-session:synthetic', async () => {
          runs += 1;
          const run = runs;
          await delay(waitMs);
          const row = await env.DB.prepare('SELECT 1 AS n').first();
          return { n: row.n, run };
        });
      }
      export default { async fetch(request, env) {
        const url = new URL(request.url);
        const started = Date.now();
        const mode = url.searchParams.get('mode') || 'once';
        const waitMs = Number(url.searchParams.get('wait') || '400');
        try {
          if (mode === 'cached-response') {
            if (cachedResponse) return cachedResponse;
            cachedResponse = new Response(JSON.stringify({ ok: true, cached: true }), {
              headers: { 'Content-Type': 'application/json' },
            });
            await delay(800);
            return cachedResponse;
          }
          const fetchId = crypto.randomUUID();
          const value = await withInflightReadScope(async () => {
            if (mode === 'twice') {
              const [first, second] = await Promise.all([
                readShared(env, waitMs),
                readShared(env, waitMs),
              ]);
              return { ok: true, fetchId, first, second, ms: Date.now() - started };
            }
            if (mode === 'sequential') {
              const first = await readShared(env, waitMs);
              const second = await readShared(env, 0);
              return { ok: true, fetchId, first, second, ms: Date.now() - started };
            }
            const row = await readShared(env, waitMs);
            return { ok: true, fetchId, ...row, ms: Date.now() - started };
          });
          return Response.json(value);
        } catch (error) {
          return Response.json({
            ok: false,
            error: String(error && error.message ? error.message : error),
            ms: Date.now() - started,
          }, { status: 500 });
        }
      }};`,
    resolveDir: app,
    sourcefile: "synthetic-inflight-workerd.mjs",
  },
  outfile: bundle,
  bundle: true,
  platform: "neutral",
  format: "esm",
  mainFields: ["module", "main"],
  external: ["node:*"],
  logLevel: "silent",
});

async function withRuntime(run) {
  const runtime = new Miniflare({
    modules: true,
    scriptPath: bundle,
    modulesRoot: temp,
    compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"],
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "synthetic-inflight-only" },
    d1Persist: false,
    outboundService: () => {
      throw new Error("External requests are forbidden in synthetic tests");
    },
  });
  try {
    const DB = await runtime.getD1Database("DB");
    await DB.exec("CREATE TABLE IF NOT EXISTS ping(n INTEGER)");
    return await run(runtime);
  } finally {
    await runtime.dispose();
  }
}

async function timedHttp(url, ms, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort("request-timeout"), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

test("workerd concurrent HTTP reads each run their own D1 work and all finish", async () => {
  await withRuntime(async (runtime) => {
    const origin = await runtime.ready;
    const started = Date.now();
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => timedHttp(origin + "/?wait=400", 4000)),
    );
    const bodies = await Promise.all(
      responses.map((response) => response.json()),
    );
    const elapsed = Date.now() - started;
    assert.equal(
      bodies.filter((body) => body.ok !== true).length,
      0,
      JSON.stringify({ elapsed, bodies }),
    );
    assert.equal(new Set(bodies.map((body) => body.fetchId)).size, 6);
    assert.equal(new Set(bodies.map((body) => body.run)).size, 6);
    assert.ok(elapsed < 4000, `concurrent reads took ${elapsed}ms`);
    for (const body of bodies) assert.equal(body.n, 1);
  });
});

test("workerd one request reuses a completed D1 read for a sequential follow-up", async () => {
  await withRuntime(async (runtime) => {
    const origin = await runtime.ready;
    const response = await timedHttp(
      origin + "/?mode=sequential&wait=200",
      4000,
    );
    const body = await response.json();
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.first.run, body.second.run);
    assert.equal(body.first.n, 1);
  });
});

test("workerd one request coalesces two in-flight D1 reads", async () => {
  await withRuntime(async (runtime) => {
    const origin = await runtime.ready;
    const response = await timedHttp(origin + "/?mode=twice&wait=400", 4000);
    const body = await response.json();
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.first.run, body.second.run);
    assert.equal(body.first.n, 1);
  });
});

test("workerd HTTP abort of one read does not hang the next request", async () => {
  await withRuntime(async (runtime) => {
    const origin = await runtime.ready;
    const first = timedHttp(origin + "/?wait=1500", 120);
    await new Promise((resolve) => setTimeout(resolve, 40));
    await first.then(
      () => {},
      () => {},
    );
    const response = await timedHttp(origin + "/?wait=400", 4000);
    const body = await response.json();
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.n, 1);
  });
});

test("workerd overlapping reuse of one Response body is rejected", async () => {
  await withRuntime(async (runtime) => {
    const origin = await runtime.ready;
    const results = await Promise.all(
      Array.from({ length: 3 }, async (_, i) => {
        await new Promise((resolve) => setTimeout(resolve, i * 30));
        try {
          const response = await timedHttp(
            origin + "/?mode=cached-response",
            4000,
          );
          return { status: response.status, body: await response.text() };
        } catch (error) {
          return { error: String(error) };
        }
      }),
    );
    assert.equal(results[0].status, 200);
    assert.match(results[0].body, /cached/);
    assert.ok(
      results.slice(1).every((result) => result.status === 500),
      JSON.stringify(results),
    );
    assert.match(
      results[1].body,
      /Cannot perform I\/O on behalf of a different request/,
    );
  });
});
