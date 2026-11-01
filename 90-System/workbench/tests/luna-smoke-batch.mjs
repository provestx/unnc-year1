import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-luna-batch-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const req = createRequire(path.join(app, "package.json"));
const { build } = createRequire(req.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./scripts/luna-smoke-batch.ts"; export * from "./cloud/model-request-proof.ts"; export {INTAKE_SYSTEM_PROMPT} from "./cloud/intake/deepseek.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "batch.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "batch.mjs")));
const originalFetch = globalThis.fetch;
let outbound = 0;
globalThis.fetch = () => {
  outbound++;
  throw Error("NETWORK_DISABLED");
};
after(() => {
  globalThis.fetch = originalFetch;
  assert.equal(outbound, 0);
});
const now = () => Date.parse("2026-11-01T12:00:00Z");
const templates = [
  {
    id: "intake-v1",
    purpose: "intake_draft",
    text: api.INTAKE_SYSTEM_PROMPT,
  },
];
function authority(inputTokens = 1000) {
  return api.createSyntheticModelProofAuthority(
    {
      provider: "openai",
      evidenceRef: "synthetic-only",
      modelVersion: "gpt-6-luna",
      priceVersion: "synthetic-only",
      checkedAt: "2026-11-01T00:00:00Z",
      expiresAt: "2026-11-02T00:00:00Z",
      purposes: ["intake_draft"],
      bound: {
        kind: "hosted_complete_input",
        inputTokens,
        completeAcceptedBillableInput: true,
        evidenceSha256: "a".repeat(64),
      },
      settlement: {
        currency: "CNY",
        peakUncachedInputMicrosPerMillion: 5_000_000,
        peakOutputMicrosPerMillion: 6_000_000,
        outputIncludesReasoning: true,
        roundingQuantumMicros: 1,
        minimumChargeMicros: 0,
        fixedRequestChargeMicros: 0,
        noOtherChargesInSupportedScope: true,
        evidenceSha256: "b".repeat(64),
      },
      maxOutputTokens: 512,
    },
    templates,
  );
}
const marker = () => path.join(temp, crypto.randomUUID());
const response = (
  usage = { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
) =>
  Response.json({
    model: "gpt-6-luna",
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: { role: "assistant", content: '{"ok":true}', refusal: null },
      },
    ],
    ...(usage ? { usage } : {}),
  });

test("exactly three fixed complete requests, explicit no-cache, and one-shot durable marker", async () => {
  const file = marker();
  let calls = 0;
  const fetch = async (url, init) => {
    calls++;
    assert.equal(url, "https://api.openai.com/v1/chat/completions");
    assert.ok(Buffer.byteLength(init.body) <= 16_000);
    const wire = JSON.parse(init.body);
    assert.equal(wire.model, "gpt-6-luna");
    assert.equal(wire.max_completion_tokens, 512);
    assert.deepEqual(wire.prompt_cache_options, { mode: "explicit" });
    assert.equal(wire.messages.length, 2);
    assert.equal("tools" in wire, false);
    assert.equal(wire.store, false);
    return response();
  };
  const options = {
    authority: authority(),
    markerPath: file,
    now,
    fetch,
  };
  const result = await api.runSyntheticLunaSmoke(options);
  assert.equal(calls, 3);
  assert.equal(result.calls, 3);
  assert.equal("maxCostUsd" in result, false);
  assert.equal(fs.existsSync(file), true);
  await assert.rejects(() => api.runSyntheticLunaSmoke(options));
  assert.equal(calls, 3);
});

test("unknown delivery, timeout and missing usage stop immediately with no retry", async () => {
  for (const failure of ["transport", "missing-usage", "invalid-json"]) {
    const file = marker();
    let calls = 0;
    const fetch = async () => {
      calls++;
      if (failure === "transport") throw Error("SYNTHETIC_TIMEOUT");
      if (failure === "missing-usage") return response(null);
      return Response.json({
        model: "gpt-6-luna",
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: '{"x":1,"x":2}',
              refusal: null,
            },
          },
        ],
        usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
      });
    };
    const options = {
      authority: authority(),
      markerPath: file,
      now,
      fetch,
    };
    await assert.rejects(
      () => api.runSyntheticLunaSmoke(options),
      /BATCH_STOPPED_UNKNOWN_OR_INVALID/,
    );
    await assert.rejects(() => api.runSyntheticLunaSmoke(options));
    assert.equal(calls, 1);
  }
});

test("concurrent batch attempts share one permanent marker", async () => {
  const file = marker();
  let calls = 0;
  const options = {
    authority: authority(),
    markerPath: file,
    now,
    fetch: async () => {
      calls++;
      return response();
    },
  };
  const outcomes = await Promise.allSettled([
    api.runSyntheticLunaSmoke(options),
    api.runSyntheticLunaSmoke(options),
  ]);
  assert.equal(outcomes.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(outcomes.filter((x) => x.status === "rejected").length, 1);
  assert.equal(calls, 3);
});

test("unproven or excessive whole-request bound is rejected before marker or transport", async () => {
  const file = marker();
  let calls = 0;
  await assert.rejects(
    () =>
      api.runSyntheticLunaSmoke({
        authority: authority(20_001),
        markerPath: file,
        now,
        fetch: async () => {
          calls++;
          return response();
        },
      }),
    /BOUND_OR_WIRE_REJECTED/,
  );
  assert.equal(calls, 0);
  assert.equal(fs.existsSync(file), false);
  await assert.rejects(() =>
    api.runReviewedLunaSmoke({
      authority: authority(),
      env: {},
    }),
  );
});
