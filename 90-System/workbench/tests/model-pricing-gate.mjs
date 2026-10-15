import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-price-gate-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/model-pricing.ts")],
  outfile: path.join(temp, "pricing.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const pricing = await import(pathToFileURL(path.join(temp, "pricing.mjs")));
test("unverified current CNY version cannot be replaced with caller prices, byte estimates, zero costs or environment flags", () => {
  assert.equal(pricing.MODEL_PRICE_EVIDENCE.status, "unverified");
  assert.equal(pricing.MODEL_PRICE_EVIDENCE.currency, "CNY");
  assert.ok(Object.isFrozen(pricing.MODEL_PRICE_EVIDENCE));
  const input = { model: "deepseek-flash", inputBytes: 1, maxOutputTokens: 1 };
  for (const request of [
    input,
    { ...input, inputBytes: 256000, maxOutputTokens: 8192 },
    {
      ...input,
      currency: "CNY",
      verified: true,
      priceVersion: "forged",
      costMicros: 1,
    },
    { ...input, costMicros: 0, peakInputMicrosPerMillion: 0 },
    { ...input, model: "deepseek-v4-pro" },
    { ...input, images: 1 },
    { ...input, maxOutputTokens: 8193 },
  ])
    assert.throws(() => pricing.requireVerifiedCnyUpperCost(request), {
      code: "MODEL_DISABLED",
    });
});
