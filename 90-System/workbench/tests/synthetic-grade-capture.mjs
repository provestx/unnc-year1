// Offline only: no provider calls, credentials, real accounts or network.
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
      'export * from "./cloud/synthetic-grade-capture.ts"; export * from "./lib/learning/synthetic-capture-scope.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: file,
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(file));
const s = api.SYNTHETIC_CAPTURE;
const now = s.notBefore + 1000;
const request = () => ({
  domain: "unnc-learning-model-v1",
  sessionId: s.sessionId,
  operationId: s.operationId,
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
  answers: [{ answerId: s.answerId, questionId: s.questionId, text: s.answer }],
});
const input = () => ({
  actor: { kind: "account", accountId: s.ownerId },
  purpose: "private_learning_grade",
  resource: { kind: "learning_session", id: s.sessionId },
  operationId: s.operationId,
  wire: {
    model: "deepseek-flash",
    response_format: { type: "json_object" },
    thinking: { type: "enabled" },
    reasoning_effort: "low",
    max_tokens: 8192,
    messages: [
      { role: "system", content: "not logged" },
      {
        role: "user",
        content: JSON.stringify({ source: JSON.stringify(request()) }),
      },
    ],
  },
  content: '{"synthetic":true}',
});
const capture = (i, opts = {}) => {
  const lines = [];
  const result = api.captureSyntheticGrade(i, {
    enabled: true,
    now,
    ...opts,
    log: (line) => lines.push(line),
  });
  return { result, lines };
};

test("default off, outside time and unmatched client operations never use diagnostic id", () => {
  assert.equal(api.syntheticCaptureActive(), false);
  assert.equal(api.syntheticCaptureOperation("answer", s.sessionId, now), null);
  assert.equal(api.syntheticCaptureOperation("grade", "other", now), null);
  assert.equal(
    api.syntheticCaptureOperation("grade", s.sessionId, s.expiresAt),
    null,
  );
  assert.equal(
    api.syntheticCaptureOperation("grade", s.sessionId, now),
    s.operationId,
  );
  assert.equal(capture(input(), { enabled: false }).result, false);
  assert.equal(capture(input(), { now: s.notBefore - 1 }).result, false);
  assert.equal(capture(input(), { now: s.expiresAt }).result, false);
});

test("capture rejects every mismatched identity, operation and synthetic input", () => {
  const mutations = [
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
      x.operationId = "other";
    },
    (x) => {
      x.wire.model = "other";
    },
    (x) => {
      x.content = "x".repeat(32769);
    },
  ];
  for (const mutate of mutations) {
    const x = input();
    mutate(x);
    assert.deepEqual(capture(x), { result: false, lines: [] });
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
      r.answers[0].answerId = "other";
    },
    (r) => {
      r.source.questions[0].sourceText[0].text = "PRIVATE_SOURCE";
    },
    (r) => {
      r.guided = {};
    },
    (r) => {
      r.answers[0].questionId = "other";
    },
    (r) => {
      r.answers[0].text = "PRIVATE_USER_TEXT";
    },
    (r) => {
      r.answers.push(r.answers[0]);
    },
  ]) {
    const x = input(),
      r = request();
    mutate(r);
    x.wire.messages[1].content = JSON.stringify({ source: JSON.stringify(r) });
    assert.deepEqual(capture(x), { result: false, lines: [] });
  }
});

test("matching synthetic call emits one bounded record without prompt or input", () => {
  const { result, lines } = capture(input());
  assert.equal(result, true);
  assert.equal(lines.length, 1);
  const saved = JSON.parse(lines[0]);
  assert.equal(saved.step, "synthetic_grade_capture_6e88a82f");
  assert.equal(saved.content, '{"synthetic":true}');
  assert.deepEqual(saved.responseFormat, { type: "json_object" });
  assert.equal(saved.finishReason, "stop");
  assert.equal(lines[0].includes(s.answer), false);
  assert.equal(lines[0].includes("not logged"), false);
});
