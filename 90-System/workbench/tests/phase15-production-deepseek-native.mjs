// Native workerd fetch with a local outbound port; no provider, keys or DB.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { Miniflare, NoOpLog } = require("miniflare");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const endpoint = "https://api.deepseek.com/chat/completions";
const responseBody = '{"synthetic":true}';
const body = JSON.stringify({
  model: "deepseek-flash",
  messages: [
    { role: "system", content: "Synthetic offline transport check." },
    {
      role: "user",
      content: JSON.stringify({
        source: "Synthetic offline source.",
        originalSha256: "a".repeat(64),
        upstreamOcrCaptureSha256: null,
      }),
    },
  ],
  thinking: { type: "enabled" },
  reasoning_effort: "low",
  response_format: { type: "json_object" },
  max_tokens: 64,
  stream: false,
});
const { outputFiles } = await build({
  stdin: {
    contents: `
      import { createProductionDeepSeekTransport } from "./cloud/production-deepseek.ts";
      export default { async fetch(request) {
        try {
          if (new URL(request.url).pathname === "/legacy-redirect") {
            await fetch(${JSON.stringify(endpoint)}, {
              method: "POST", body: "Synthetic offline probe.",
              signal: AbortSignal.abort(), redirect: "error",
            });
            return Response.json({ unexpectedSuccess: true });
          }
          const transport = createProductionDeepSeekTransport({
            GRADER_API_KEY: "SYNTHETIC_ONLY",
          });
          const response = await transport(${JSON.stringify(body)}, AbortSignal.timeout(2000));
          return Response.json({ status: response.status, body: await response.text() });
        } catch (error) {
          return Response.json({ name: error.name, message: error.message, code: error.code, status: error.status });
        }
      }};
    `,
    resolveDir: app,
    loader: "js",
  },
  bundle: true,
  write: false,
  platform: "browser",
  external: ["node:async_hooks"],
  format: "esm",
});

test(
  "native Workers transport sends once with manual redirects and never follows 3xx",
  { timeout: 20000 },
  async () => {
    let status = 200;
    const outbound = [];
    const mf = new Miniflare({
      modules: true,
      script: outputFiles[0].text,
      compatibilityDate: "2026-05-15",
      compatibilityFlags: ["nodejs_compat"],
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      async outboundService(request) {
        outbound.push(request.url);
        assert.equal(request.url, endpoint);
        assert.equal(request.method, "POST");
        const sent = await request.json();
        assert.deepEqual(sent.thinking, { type: "enabled" });
        assert.equal(sent.reasoning_effort, "low");
        assert.equal(sent.max_tokens, 64);
        assert.equal(sent.stream, false);
        return new Response(responseBody, {
          status,
          headers:
            status === 200
              ? {}
              : { Location: "https://redirect.invalid/never-follow" },
        });
      },
    });
    try {
      const legacy = await (
        await mf.dispatchFetch("http://localhost/legacy-redirect")
      ).json();
      assert.equal(legacy.name, "TypeError");
      assert.match(legacy.message, /Invalid redirect value/);
      assert.equal(outbound.length, 0);

      const accepted = await (
        await mf.dispatchFetch("http://localhost/transport")
      ).json();
      assert.deepEqual(accepted, { status: 200, body: responseBody });
      assert.deepEqual(outbound, [endpoint]);

      for (status of [302, 307]) {
        outbound.length = 0;
        const rejected = await (
          await mf.dispatchFetch("http://localhost/transport")
        ).json();
        assert.equal(rejected.code, "UNAVAILABLE");
        assert.equal(rejected.status, status);
        assert.deepEqual(outbound, [endpoint]);
      }
    } finally {
      await mf.dispose();
    }
  },
);
