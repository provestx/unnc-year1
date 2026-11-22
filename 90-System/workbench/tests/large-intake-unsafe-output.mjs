// Synthetic intake JSON only. No network, real uploads, or model calls.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { denyNetwork } from "../harness/ai-acceptance/deny-network.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-large-intake-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/model-response.ts"; export * from "./lib/intake/validation.ts"; export * from "./cloud/intake/automatic-processing.ts"; export { modelOutputDiagnostic } from "./lib/model-output-diagnostics.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "api.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "api.mjs")));
const network = denyNetwork();
after(() => {
  fs.rmSync(temp, { recursive: true, force: true });
  assert.equal(network.attempted, 0);
  assert.equal(network.completed, 0);
});

const cjk = (count) => "界".repeat(count);

test("CJK intake JSON that exceeds the old 128k-byte scanner still parses", () => {
  const raw = JSON.stringify({ text: cjk(45_000) });
  assert.ok(Buffer.byteLength(raw, "utf8") > 128_000);
  assert.equal(api.parseIntakeModelJson(raw).text.length, 45_000);
});

test("two visual OCR pages plus a draft stay inside the intake JSON byte budget", () => {
  const raw = JSON.stringify({
    visualPages: [
      { page: 1, unit: "page", text: cjk(32_000) },
      { page: 2, unit: "page", text: cjk(32_000) },
    ],
    draft: {
      schemaVersion: "unnc-stage2-v1",
      classification: {
        courseId: null,
        academicYear: null,
        term: null,
        officialWeek: null,
        title: "扫描件",
        materialType: "other",
        confidence: "low",
        evidence: [],
      },
      tasks: [],
      warnings: [],
    },
  });
  assert.ok(Buffer.byteLength(raw, "utf8") > 128_000);
  const parsed = api.parseIntakeModelJson(raw);
  assert.equal(parsed.visualPages[0].text.length, 32_000);
  assert.equal(parsed.visualPages[1].text.length, 32_000);
});

test("UNSAFE_OUTPUT from an unknown model job stays failed and is not auto-claimed", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const hash = "a".repeat(64);
  const stamp = "2026-11-22T00:00:00.000Z";
  const record = {
    ownerId: id,
    filename: "scan.pdf",
    uploadedAt: stamp,
    touchedAt: stamp,
    original: { ownerId: id, serverSha256: hash },
    autoProcess: {
      version: 1,
      authorizationRevision: id,
      grantRevision: "grant",
      courseId: id,
      courseName: "Synthetic",
      generateExercises: true,
      requestedAt: "2026-11-22T00:00:00.000Z",
      uploadOperationId: id,
      uploadRequestHash: hash,
      sourceSha256: hash,
      parseOperationId: id,
      archiveOperationId: id,
      revokedAt: null,
      reviewRequired: true,
      state: "unknown",
      stage: "recognize",
      errorCode: "UNSAFE_OUTPUT",
      lease: null,
    },
    draft: undefined,
    status: {
      draft: null,
      receipt: null,
      state: "awaiting_confirmation",
      intakeId: id,
      revision: "r1",
      failure: { code: "UNSAFE_OUTPUT", retryable: false },
      modelJob: {
        operationId: id,
        state: "unknown",
        revision: "r1",
        attempt: 1,
      },
      document: { unitCount: 120 },
    },
    largePdfPreparation: {
      state: "ready",
      images: Array.from({ length: 120 }, (_, index) => ({ page: index + 1 })),
    },
    visualBatches: { parentOperationId: id, batches: [{ state: "pending" }] },
    pages: [{ page: 1, text: "" }],
    textParse: undefined,
  };
  assert.equal(api.terminalAutomaticParseFailure(record), true);
  assert.equal(api.automaticClaim(record, new Date()), null);
  assert.equal(api.recoverableSingleScan(record, new Date(), true), false);
  assert.equal(api.resumableFailedRecognize(record), true);
  assert.equal(api.automaticQueueItem(record).state, "failed");
  assert.equal(api.automaticQueueItem(record).errorCode, "UNSAFE_OUTPUT");
});

test("scan receive copy that claimed no recognition is gated on generateExercises false", () => {
  const hook = fs.readFileSync(
    path.join(app, "hooks/use-background-intake-uploads.tsx"),
    "utf8",
  );
  assert.match(
    hook,
    /generateExercises === false\s*\n\s*\? "原件已接收。有文字层的文件会提取文字；扫描件需要之后补识别，本次未调用识别模型。"/,
  );
  assert.match(hook, /originalOnly && entry\.generateExercises === false/);
});
