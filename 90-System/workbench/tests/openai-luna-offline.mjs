import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "luna-offline-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/openai-luna-offline.ts")],
  outfile: path.join(temp, "module.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "module.mjs")));
const body = () => ({
  model: "gpt-6-luna",
  choices: [
    {
      index: 0,
      finish_reason: "stop",
      message: { role: "assistant", refusal: null, content: '{"items":[]}' },
    },
  ],
  usage: {
    prompt_tokens: 100,
    completion_tokens: 20,
    total_tokens: 120,
    prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 40 },
    completion_tokens_details: { reasoning_tokens: 5 },
  },
});

test("offline request has explicit model, bounded output and no persistence", () => {
  const req = api.prepareLunaTextRequest({
    system: "synthetic",
    user: "synthetic",
    maxOutputTokens: 40,
    effort: "none",
  });
  assert.equal(req.model, "gpt-6-luna");
  assert.equal(req.store, false);
  assert.equal(req.max_completion_tokens, 40);
  assert.equal("thinking" in req, false);
  assert.throws(() =>
    api.prepareLunaTextRequest({
      system: "x",
      user: "y",
      maxOutputTokens: 8193,
      effort: "low",
    }),
  );
});
test("refusal, truncation, ambiguous JSON and wrong model fail closed", () => {
  assert.deepEqual(api.parseLunaResponse(body()), { items: [] });
  for (const mutate of [
    (x) => {
      x.choices[0].message.refusal = "no";
    },
    (x) => {
      x.choices[0].finish_reason = "length";
    },
    (x) => {
      x.choices[0].message.content = '{"a":1,"a":2}';
    },
    (x) => {
      x.model = "other";
    },
  ]) {
    const x = body();
    mutate(x);
    assert.throws(() => api.parseLunaResponse(x));
  }
});
test("usage preserves unknown and validates separate cache write accounting", () => {
  assert.equal(api.lunaUsage(body()).cacheWriteTokens, 40);
  const missing = body();
  delete missing.usage;
  assert.equal(api.lunaUsage(missing), null);
  const invalid = body();
  invalid.usage.prompt_tokens_details.cache_write_tokens = 80;
  assert.equal(api.lunaUsage(invalid), null);
  const absent = body();
  delete absent.usage.prompt_tokens_details;
  assert.equal(api.lunaUsage(absent).cacheReadTokens, null);
});
