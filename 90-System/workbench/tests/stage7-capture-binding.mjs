import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { denyNetwork } from "../harness/ai-acceptance/deny-network.mjs";
import { loadProduction } from "../harness/ai-acceptance/load-production.mjs";
import { verifyCapture } from "../harness/ai-acceptance/captures.mjs";
import {
  hash,
  inputFor,
  manifest,
  oracleDraft,
} from "../harness/ai-acceptance/suite-data.mjs";

// Synthetic captures check local byte binding, never provider or ledger evidence.
const asset = manifest.assets.find((item) => item.id === "png-printed");
const input = inputFor(asset);
const transport = {
  model: "deepseek-flash",
  responseModel: "deepseek-flash",
  finishReason: "stop",
  choiceCount: 1,
  modelVersion: "SYNTHETIC_NOT_A_RECEIPT",
  requestId: "SYNTHETIC_NOT_SENT",
  priceVersion: "SYNTHETIC_UNVERIFIED",
  boundProofRef: "SYNTHETIC_NO_BOUND",
  permitRef: "SYNTHETIC_NO_PERMIT",
  budgetReservationRef: "SYNTHETIC_NO_RESERVATION",
  dispatchRef: "SYNTHETIC_NOT_DISPATCHED",
  settlementRef: "SYNTHETIC_NO_SETTLEMENT",
  requestBodySha256: "0".repeat(64),
  inputSourceSha256: asset.sha256,
  upstreamOcrCaptureSha256: null,
  usage: { inputTokens: 0, outputTokens: 0 },
  chargedCostMicros: 0,
  currency: "CNY",
};
const ocrText = (text) =>
  JSON.stringify({
    schemaVersion: "unnc-ai-capture-v1",
    fixtureId: asset.id,
    fixtureSha256: asset.sha256,
    operation: "ocr",
    rawOutput: JSON.stringify({ text }),
    transport,
  });
const goodText = ocrText(asset.pages[0].text);
const badText = ocrText(
  asset.pages[0].text.replace("2030-10-18", "2030-10-19"),
);
const draftText = (bytes) =>
  JSON.stringify({
    schemaVersion: "unnc-ai-capture-v1",
    fixtureId: asset.id,
    fixtureSha256: asset.sha256,
    operation: "draft",
    rawOutput: JSON.stringify(oracleDraft(asset)),
    transport: {
      ...transport,
      inputSourceSha256: hash(JSON.stringify(input.extractedPages)),
      upstreamOcrCaptureSha256: hash(bytes),
    },
  });

let loaded;
let outbound;
before(async () => {
  outbound = denyNetwork();
  loaded = await loadProduction();
});
after(() => {
  loaded?.cleanup();
  assert.equal(outbound.attempted, 0);
  assert.equal(outbound.completed, 0);
});
const verify = (upstream) =>
  verifyCapture(draftText(upstream.bytes), loaded.modules, upstream);
const rejected = (upstream, code) =>
  assert.rejects(
    () => verify(upstream),
    (error) => error.code === code,
  );

test("bytes-only OCR capture stays unverified and binds its actual text", async () => {
  const verdict = await verify({ bytes: Buffer.from(goodText) });
  assert.equal(verdict.status, "passed");
  assert.equal(verdict.provenance, "coordinator_capture_unverified");
  assert.equal(verdict.dispatchVerified, false);
  assert.equal(verdict.realModelAcceptance, "not_established");
});

test("matching legacy text and bytes remain accepted", async () => {
  const verdict = await verify({
    bytes: Buffer.from(goodText),
    text: goodText,
  });
  assert.equal(verdict.status, "passed");
});

test("correct text cannot replace incorrect hashed OCR bytes", async () => {
  await rejected(
    { bytes: Buffer.from(badText), text: goodText },
    "INVALID_UPSTREAM_OCR_CAPTURE",
  );
});

test("optional text cannot contradict correctly hashed OCR bytes", async () => {
  await rejected(
    { bytes: Buffer.from(goodText), text: badText },
    "INVALID_UPSTREAM_OCR_CAPTURE",
  );
});

test("OCR checking uses byte-derived text when optional text is absent", async () => {
  await rejected({ bytes: Buffer.from(badText) }, "OCR_GROUND_TRUTH_MISMATCH");
});

test("malformed UTF-8 cannot be paired with a valid OCR text", async () => {
  await rejected(
    { bytes: Uint8Array.of(0xff), text: goodText },
    "INVALID_UPSTREAM_OCR_CAPTURE",
  );
});
