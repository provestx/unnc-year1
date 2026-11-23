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
      'export * from "./cloud/model-response.ts"; export * from "./lib/intake/validation.ts"; export * from "./cloud/intake/automatic-processing.ts"; export { INTAKE_TRANSITIONS } from "./lib/stage2-contracts.ts"; export { modelOutputDiagnostic } from "./lib/model-output-diagnostics.ts";',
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

test("not-sent source_characters after unneeded is owner-enqueueable and not auto-claimed", () => {
  const id = "22222222-2222-4222-8222-222222222222";
  const hash = "c".repeat(64);
  const revision = "c45d6eb7-35c3-4cba-adaf-43926594318c";
  const record = {
    ownerId: id,
    filename: "thinkpython2.pdf",
    uploadedAt: "2026-11-24T02:10:44.155+08:00",
    touchedAt: "2026-11-24T02:10:44.155+08:00",
    original: { ownerId: id, serverSha256: hash },
    parsedRevision: revision,
    pages: Array.from({ length: 161 }, (_, index) => ({
      page: index + 1,
      text: "x".repeat(1000),
    })),
    images: Array.from({ length: 8 }, () => ({
      sha256: hash,
      byteLength: 8,
      mediaType: "image/png",
    })),
    visualPreparation: { version: 1, state: "unneeded", images: [] },
    autoProcess: {
      version: 1,
      authorizationRevision: id,
      grantRevision: "1",
      courseId: id,
      courseName: "Synthetic course",
      generateExercises: true,
      requestedAt: "2026-11-24T02:10:44.155+08:00",
      uploadOperationId: id,
      uploadRequestHash: hash,
      sourceSha256: hash,
      parseOperationId: id,
      archiveOperationId: id,
      revokedAt: null,
      reviewRequired: true,
      state: "failed",
      stage: "recognize",
      errorCode: "INVALID_INPUT",
      lease: null,
    },
    status: {
      draft: null,
      receipt: {
        receiptId: id,
        intakeId: id,
        accountId: id,
        serverSha256: hash,
        byteLength: 907689,
        originalId: id,
        verifiedAt: "2026-11-24T02:10:44.155+08:00",
        materialVersionId: null,
        committedAt: null,
      },
      state: "awaiting_confirmation",
      intakeId: id,
      revision,
      attempt: 2,
      failure: { code: "INVALID_INPUT", retryable: false },
      modelJob: {
        operationId: "9d36e6b7-0dff-4ce0-bfa0-017c27cc72f4",
        state: "failed",
        revision,
        attempt: 2,
      },
      document: {
        mediaType: "application/pdf",
        sourceUnit: "page",
        unitCount: 161,
        visualPageCount: 8,
      },
    },
    failureDiagnostic: { revision, reason: "source_characters" },
  };
  assert.equal(Object.hasOwn(record, "textParse"), false);
  assert.equal(Object.hasOwn(record, "textBatches"), false);
  assert.equal(api.INTAKE_AI_LIMITS.sourceCharacters, 160_000);
  assert.equal(api.notSentClassifyEnvelopeFailure(record), true);
  assert.equal(api.resumableFailedRecognize(record), false);
  assert.equal(api.restartableFailedAutomatic(record), false);
  assert.equal(api.terminalAutomaticParseFailure(record), true);
  assert.equal(api.automaticClaim(record, new Date()), null);
  assert.equal(
    api.classifyEnvelopeRefusalFromPages(record.pages),
    "source_characters",
  );
  assert.equal(api.envelopeNotSentDraftStatus(record.status), true);
  const leftover = structuredClone(record);
  leftover.status.failure = null;
  leftover.failureDiagnostic = undefined;
  leftover.status.modelJob = {
    ...leftover.status.modelJob,
    state: "queued",
  };
  leftover.autoProcess = {
    ...leftover.autoProcess,
    state: "failed",
    errorCode: "IDEMPOTENCY_CONFLICT",
  };
  assert.equal(api.notSentClassifyEnvelopeFailure(leftover), false);
  assert.equal(api.resumableFailedRecognize(leftover), false);
  assert.equal(
    api.currentAllowsEnvelopeParentReplacement(leftover, record.status),
    true,
  );
  const unknownJob = structuredClone(leftover);
  unknownJob.status.modelJob = {
    ...unknownJob.status.modelJob,
    state: "unknown",
  };
  assert.equal(
    api.currentAllowsEnvelopeParentReplacement(unknownJob, record.status),
    false,
  );
  const unknown = structuredClone(record);
  unknown.status.modelJob.state = "unknown";
  assert.equal(api.notSentClassifyEnvelopeFailure(unknown), false);
  assert.equal(api.resumableFailedRecognize(unknown), false);
  assert.equal(
    api.classifyEnvelopeRefusalFromPages([
      { page: 1, text: "中".repeat(100000) },
    ]),
    "request_bytes",
  );
  const historic = structuredClone(record.status);
  delete historic.failureDiagnostic;
  leftover.failureDiagnostic = undefined;
  leftover.status.failure = null;
  leftover.status.failureDiagnostic = undefined;
  assert.equal(Object.hasOwn(historic, "failureDiagnostic"), false);
  assert.equal(
    api.rebuildClassifyEnvelopeRefusal(leftover),
    "source_characters",
  );
  assert.equal(
    api.currentAllowsEnvelopeParentReplacement(leftover, historic),
    true,
  );
  const otherInvalid = structuredClone(leftover);
  otherInvalid.pages = [{ page: 1, text: "short" }];
  otherInvalid.status.document = {
    ...otherInvalid.status.document,
    unitCount: 1,
  };
  assert.equal(api.rebuildClassifyEnvelopeRefusal(otherInvalid), null);
  assert.equal(
    api.currentAllowsEnvelopeParentReplacement(otherInvalid, historic),
    false,
  );
  const malformed = structuredClone(leftover);
  malformed.pages = [
    { page: 1, text: "x".repeat(80_000) },
    { page: 1, text: "x".repeat(80_001) },
  ];
  malformed.status.document = {
    ...malformed.status.document,
    unitCount: 2,
  };
  assert.equal(api.rebuildClassifyEnvelopeRefusal(malformed), null);
  assert.equal(
    api.currentAllowsEnvelopeParentReplacement(malformed, historic),
    false,
  );
  const disagreed = structuredClone(historic);
  disagreed.failureDiagnostic = "request_bytes";
  assert.equal(
    api.currentAllowsEnvelopeParentReplacement(leftover, disagreed),
    false,
  );
});

test("UNSAFE_OUTPUT awaiting confirmation is failed for queue and cancel, not a live draft", () => {
  assert.equal(
    api.INTAKE_TRANSITIONS.awaiting_confirmation.includes("failed"),
    true,
  );
});

test("client visual continuation while text parse is running stays on parse, not recognize", () => {
  const id = "22222222-2222-4222-8222-222222222222";
  const hash = "b".repeat(64);
  const stamp = "2026-11-22T00:36:59.000Z";
  const record = {
    ownerId: id,
    filename: "text-450.pdf",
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
      requestedAt: stamp,
      uploadOperationId: id,
      uploadRequestHash: hash,
      sourceSha256: hash,
      parseOperationId: id,
      archiveOperationId: id,
      revokedAt: null,
      reviewRequired: true,
      state: "processing",
      stage: "recognize",
      errorCode: null,
      lease: null,
    },
    status: {
      draft: null,
      receipt: { materialVersionId: null },
      state: "awaiting_confirmation",
      intakeId: "3d2e1e83-8204-4bb2-b10f-769499f6537b",
      revision: "r2",
      attempt: 1,
      failure: null,
      modelJob: {
        operationId: id,
        state: "queued",
        revision: "r2",
        attempt: 1,
      },
      document: { mediaType: "application/pdf", unitCount: 450 },
    },
    visualPreparation: { version: 1, state: "collecting", images: [] },
    pages: Array.from({ length: 256 }, (_, index) => ({
      page: index + 1,
      text: "layer",
    })),
    textParse: { version: 1, totalPages: 450, emptyPages: 0 },
  };
  const item = api.automaticQueueItem(record);
  assert.equal(item.state, "processing");
  assert.equal(item.stage, "parse");
  assert.deepEqual(item.parseProgress, { parsedPages: 256, totalPages: 450 });
  assert.deepEqual(item.visualProgress, { preparedPages: 8, totalPages: 450 });
  const leased = structuredClone(record);
  leased.autoProcess.lease = {
    token: id,
    until: "2099-01-01T00:00:00.000Z",
  };
  const progress = api.visualContinuationProgress(leased);
  assert.equal(progress.state, "parsing");
  assert.equal(progress.parsedPages, 256);
  assert.equal(progress.stagedThrough, 8);
  assert.equal(progress.totalPages, 450);
  assert.equal(api.incompleteVisualCollection(leased), true);
  assert.equal(api.clientVisualHandoffReady(leased), false);
  const handoff = structuredClone(record);
  handoff.status.state = "awaiting_confirmation";
  handoff.autoProcess.state = "queued";
  handoff.autoProcess.lease = null;
  assert.equal(api.clientVisualHandoffReady(handoff), true);
  assert.equal(api.visualContinuationProgress(handoff).state, "collecting");
  const large = structuredClone(record);
  delete large.visualPreparation;
  large.largePdfPreparation = {
    state: "collecting",
    images: Array.from({ length: 12 }, (_, index) => ({ page: index + 1 })),
  };
  const largeProgress = api.visualContinuationProgress(large);
  assert.equal(largeProgress.state, "parsing");
  assert.equal(largeProgress.stagedThrough, 12);
  assert.equal(largeProgress.parsedPages, 256);
  assert.equal(api.incompleteVisualCollection(large), true);
  assert.equal(api.clientVisualHandoffReady(large), false);
  const idle = structuredClone(record);
  idle.status.state = "parsing";
  delete idle.status.modelJob;
  idle.autoProcess.state = "processing";
  idle.autoProcess.lease = null;
  assert.equal(api.clientVisualHandoffReady(idle), false);
  assert.equal(api.visualContinuationProgress(idle).state, "parsing");
  assert.equal(api.visualContinuationProgress(idle).parsedPages, 256);
});

test("complete text coverage reports staged screenshots instead of the initial eight", () => {
  const id = "22222222-2222-4222-8222-222222222222";
  const hash = "c".repeat(64);
  const stamp = "2026-11-22T00:36:59.000Z";
  const record = {
    ownerId: id,
    filename: "text-450.pdf",
    uploadedAt: stamp,
    touchedAt: stamp,
    original: { ownerId: id, serverSha256: hash },
    parsedRevision: id,
    status: {
      state: "awaiting_confirmation",
      intakeId: "3d2e1e83-8204-4bb2-b10f-769499f6537b",
      revision: id,
      document: {
        mediaType: "application/pdf",
        sourceUnit: "page",
        unitCount: 450,
        visualPageCount: 8,
      },
    },
    pages: Array.from({ length: 450 }, (_, index) => ({
      page: index + 1,
      text: "layer",
    })),
    textParse: {
      version: 1,
      originalSha256: hash,
      totalPages: 450,
      emptyPages: 0,
    },
    visualPreparation: {
      version: 1,
      state: "collecting",
      images: [],
    },
  };
  const eight = api.intakeRecordFacts(record);
  assert.equal(eight.coverage.visualPagesProvided, 8);
  assert.deepEqual(eight.visualProgress, { preparedPages: 8, totalPages: 450 });
  const continued = structuredClone(record);
  continued.visualPreparation.images = Array.from(
    { length: 40 },
    (_, index) => ({
      page: index + 9,
    }),
  );
  const forty = api.intakeRecordFacts(continued);
  assert.equal(forty.coverage.visualPagesProvided, null);
  assert.deepEqual(forty.visualProgress, {
    preparedPages: 48,
    totalPages: 450,
  });
  const ready = structuredClone(record);
  ready.visualPreparation.state = "ready";
  ready.status.document.visualPageCount = 8;
  const finished = api.intakeRecordFacts(ready);
  assert.equal(finished.coverage.visualPagesProvided, null);
  assert.equal(finished.visualProgress, undefined);
  const unneeded = structuredClone(record);
  unneeded.visualPreparation.state = "unneeded";
  unneeded.status.document.visualPageCount = 8;
  const released = api.intakeRecordFacts(unneeded);
  assert.equal(released.coverage.visualPagesProvided, null);
  assert.equal(released.visualProgress, undefined);
  assert.equal(released.coverage.textLayerEmptyPages, 0);
  const legacy = structuredClone(record);
  delete legacy.visualPreparation;
  delete legacy.status.document.visualPageCount;
  delete legacy.parsedRevision;
  legacy.pages = legacy.pages.slice(0, 256);
  const missing = api.intakeRecordFacts(legacy);
  assert.equal(missing.coverage, undefined);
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
