// Offline-only: synthetic data, no provider, credential or network.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const app = resolve(import.meta.dirname, "..");
const require = createRequire(join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const dir = mkdtempSync(join(tmpdir(), "synthetic-capture-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const file = join(dir, "capture.mjs");
await build({
  stdin: {
    contents:
      'export * from "./cloud/synthetic-grade-capture.ts";export * from "./lib/learning/synthetic-capture-scope.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: file,
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(file)),
  s = api.SYNTHETIC_CAPTURE;
const now = s.expiresAt - 1000,
  op = s.operationIds[0];
const request = () => ({
  domain: "unnc-learning-model-v1",
  sessionId: s.sessionId,
  operationId: op,
  source: {
    fingerprint: s.sourceFingerprint,
    selection: { materialVersionId: s.materialId, questionIds: [s.questionId] },
    questions: [
      {
        questionId: s.questionId,
        prompt: s.prompt,
        sourceText: [{ text: s.sourceText, excerptHash: s.excerptHash }],
      },
    ],
  },
  answers: [
    {
      answerId: "33333333-3333-4333-8333-333333333333",
      questionId: s.questionId,
      text: s.answer,
    },
  ],
});
const input = () => ({
  actor: { kind: "account", accountId: s.ownerId },
  purpose: "private_learning_grade",
  resource: { kind: "learning_session", id: s.sessionId },
  operationId: op,
  wire: {
    model: "deepseek-flash",
    response_format: { type: "json_object" },
    thinking: { type: "enabled" },
    reasoning_effort: "low",
    max_tokens: 8192,
    messages: [
      { role: "system", content: "never logged" },
      {
        role: "user",
        content: JSON.stringify({ source: JSON.stringify(request()) }),
      },
    ],
  },
  content: '{"synthetic":1',
  reason: "json_expected_separator",
});
const capture = (i, opts = {}) =>
  api.captureSyntheticGrade(i, { enabled: true, now, ...opts });
test("default disabled, expiry and twenty-operation bound", () => {
  assert.equal(api.syntheticCaptureActive(), false);
  assert.equal(capture(input(), { enabled: false }), null);
  assert.equal(capture(input(), { now: s.expiresAt }), null);
  assert.equal(s.operationIds.length, 20);
  assert.equal(new Set(s.operationIds).size, 20);
  assert.equal(
    api.syntheticCaptureOperation(
      "grade",
      s.sessionId,
      s.previousOperationId,
      now,
    ),
    s.operationIds[0],
  );
  for (let i = 0; i < 19; i++)
    assert.equal(
      api.syntheticCaptureOperation(
        "grade",
        s.sessionId,
        s.operationIds[i],
        now,
      ),
      s.operationIds[i + 1],
    );
  assert.equal(
    api.syntheticCaptureOperation(
      "grade",
      s.sessionId,
      s.operationIds[19],
      now,
    ),
    null,
  );
  assert.equal(
    api.syntheticCaptureOperation("grade", s.sessionId, op, s.expiresAt),
    null,
  );
  assert.equal(
    api.syntheticCaptureOperation("grade", s.sessionId, "unknown", now),
    null,
  );
  assert.equal(
    api.syntheticCaptureOperation("grade", "other", op, now),
    undefined,
  );
  assert.equal(
    api.syntheticCaptureOperation("answer", s.sessionId, op, now),
    undefined,
  );
});
test("capture accepts only the previous or planned token limit", () => {
  const x = input();
  x.wire.max_tokens = 6144;
  assert.equal(capture(x).maxTokens, 6144);
  x.wire.max_tokens = 4096;
  assert.equal(capture(x), null);
});
test("rejects mismatched account, session, operation, source and answer", () => {
  for (const mutate of [
    (x) => {
      x.actor.accountId = "other";
    },
    (x) => {
      x.actor.kind = "legacy";
    },
    (x) => {
      x.purpose = "intake_draft";
    },
    (x) => {
      x.resource.kind = "intake";
    },
    (x) => {
      x.resource.id = "other";
    },
    (x) => {
      x.operationId = "22222222-2222-4222-8222-222222222222";
    },
    (x) => {
      x.wire.model = "other";
    },
    (x) => {
      x.content = "x".repeat(32769);
    },
  ]) {
    const x = input();
    mutate(x);
    assert.equal(capture(x), null);
  }
  for (const mutate of [
    (r) => {
      r.sessionId = "other";
    },
    (r) => {
      r.operationId = "other";
    },
    (r) => {
      r.source.fingerprint = "other";
    },
    (r) => {
      r.source.selection.questionIds.push("other");
    },
    (r) => {
      r.source.questions[0].sourceText[0].text = "PRIVATE_SOURCE";
    },
    (r) => {
      r.answers[0].text = "PRIVATE_ANSWER";
    },
    (r) => {
      r.answers.push(r.answers[0]);
    },
    (r) => {
      r.guided = {};
    },
  ]) {
    const x = input(),
      r = request();
    mutate(r);
    x.wire.messages[1].content = JSON.stringify({ source: JSON.stringify(r) });
    assert.equal(capture(x), null);
  }
});
test("matching synthetic failure retains only output and fixed metadata", () => {
  const saved = capture(input());
  assert.ok(saved);
  assert.equal(saved.content, '{"synthetic":1');
  assert.equal(saved.reason, "json_expected_separator");
  assert.equal(saved.sessionId, s.sessionId);
  assert.equal(saved.operationId, op);
  assert.equal(saved.responseFormat, "json_object");
  assert.equal(JSON.stringify(saved).includes(s.answer), false);
  assert.equal(JSON.stringify(saved).includes("never logged"), false);
});
