// Real response-reader and existing strict client/repository schemas. The
// parallel-owned client file is not edited; its request-limit adapter is kept
// separate until the B lane is integrated. No model or production connection.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-session-capacity-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    resolveDir: app,
    contents:
      'export * from "./lib/learning/response-capacity.ts"; export {validatedLearningSession} from "./lib/learning/client.ts"; export {D1LearningRepository} from "./cloud/learning/repository.ts";',
  },
  outfile: path.join(temp, "capacity.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  boundedLearningJson,
  LEARNING_DEFAULT_RESPONSE_MAX_BYTES,
  LEARNING_SESSION_ENVELOPE_UPPER_BYTES,
  LEARNING_SESSION_RESPONSE_MAX_BYTES,
  validatedLearningSession,
  D1LearningRepository,
} = await import(pathToFileURL(path.join(temp, "capacity.mjs")));
const id = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const ownerId = id(1),
  sessionId = id(2),
  date = "2026-10-13T03:00:00.000Z";
function session({
  count = 44,
  text = "合".repeat(8000),
  extreme = false,
} = {}) {
  const questions = Array.from({ length: extreme ? 20 : 1 }, (_, i) => ({
    questionId: extreme ? String(i).padEnd(120, "\u0000") : "Q1",
    prompt: (extreme ? "\u0000" : "合").repeat(extreme ? 4000 : 20),
    sources: Array.from({ length: extreme ? 20 : 1 }, (_, j) => ({
      page: j + 1,
      excerptHash: "a".repeat(64),
      unit: "document",
    })),
  }));
  if (extreme)
    for (const question of questions)
      question.sourceText = question.sources.map((source) => ({
        ...source,
        text: "\u0000".repeat(4000),
      }));
  const value = {
    ownerId,
    sessionId,
    revision: id(3),
    source: {
      selection: {
        materialVersionId: id(4),
        setId: id(5),
        setRevision: extreme ? "\u0000".repeat(120) : "source-1",
        questionIds: questions.map((q) => q.questionId),
      },
      questions,
      fingerprint: "b".repeat(64),
      qualificationRevision: id(6),
    },
    answers: [],
    job: null,
    state: "active",
    createdAt: date,
    updatedAt: date,
    archivedAt: null,
    retentionUntil: null,
  };
  value.answers = Array.from({ length: count }, (_, i) => {
    const question = questions[i % questions.length],
      answerId = id(100 + i);
    return {
      answerId,
      questionId: question.questionId,
      text,
      savedAt: date,
      grade: extreme
        ? {
            answerId,
            questionId: question.questionId,
            verdict: "incorrect",
            errorKind: "core",
            feedback: "\u0000".repeat(2000),
            report: {
              missingPoints: Array.from({ length: 12 }, () =>
                "\u0000".repeat(300),
              ),
              allPoints: Array.from({ length: 12 }, () => "\u0000".repeat(300)),
            },
            nextPrompt: "\u0000".repeat(4000),
            sources: question.sources,
          }
        : null,
    };
  });
  if (extreme)
    value.job = {
      operationId: id(7),
      attemptId: id(8),
      requestHash: "c".repeat(64),
      state: "validated",
      answerIds: value.answers.slice(0, 20).map((a) => a.answerId),
      validatedGrade: {
        schemaVersion: "unnc-private-grade-v1",
        items: value.answers.slice(0, 20).map((a) => a.grade),
      },
      delivery: "possibly_sent",
    };
  return value;
}
const envelope = (value) => ({
  contractVersion: "unnc-stage2-v1",
  session: value,
});
const response = (value) =>
  new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" },
  });

test("the audited 44-answer committed session reads in full under the bounded session contract", async () => {
  const value = session(),
    payload = envelope(value),
    bytes = Buffer.byteLength(JSON.stringify(payload));
  assert.ok(bytes > LEARNING_DEFAULT_RESPONSE_MAX_BYTES);
  assert.ok(bytes < LEARNING_SESSION_RESPONSE_MAX_BYTES);
  await assert.rejects(
    boundedLearningJson(response(payload)),
    /INVALID_RESPONSE/,
  );
  const actual = validatedLearningSession(
    await boundedLearningJson(
      response(payload),
      LEARNING_SESSION_RESPONSE_MAX_BYTES,
    ),
    ownerId,
    sessionId,
  );
  assert.equal(actual.answers.length, 44);
  assert.deepEqual(actual.answers, value.answers);
  console.log(
    "STAGE7_SESSION_READ_CAPACITY " +
      JSON.stringify({
        bytes,
        answers: 44,
        allTextRetained: true,
        wireChanged: false,
      }),
  );
});
test("maximum arrays, fields and JSON escaping fit the proven cap and strict stored/readback schemas", async () => {
  const value = session({
      count: 100,
      text: "\u0000".repeat(8000),
      extreme: true,
    }),
    payload = envelope(value),
    encoded = JSON.stringify(payload),
    bytes = Buffer.byteLength(encoded);
  assert.ok(bytes > 9 * 1024 * 1024);
  assert.ok(bytes <= LEARNING_SESSION_ENVELOPE_UPPER_BYTES);
  assert.ok(
    LEARNING_SESSION_ENVELOPE_UPPER_BYTES < LEARNING_SESSION_RESPONSE_MAX_BYTES,
  );
  const repository = new D1LearningRepository({
    prepare() {
      return {
        bind(...args) {
          assert.deepEqual(args, [ownerId, sessionId]);
          return this;
        },
        async first() {
          return {
            owner_id: ownerId,
            session_id: sessionId,
            revision: value.revision,
            state: value.state,
            payload: JSON.stringify(value),
            created_at: date,
            updated_at: date,
          };
        },
      };
    },
  });
  const stored = await repository.session(ownerId, sessionId);
  assert.deepEqual(stored, value);
  const start = performance.now();
  const actual = validatedLearningSession(
    await boundedLearningJson(
      new Response(encoded, {
        headers: { "content-type": "application/json" },
      }),
      LEARNING_SESSION_RESPONSE_MAX_BYTES,
    ),
    ownerId,
    sessionId,
  );
  assert.deepEqual(actual, value);
  console.log(
    "STAGE7_MAX_SESSION_SCHEMA " +
      JSON.stringify({
        bytes,
        answers: actual.answers.length,
        questions: actual.source.questions.length,
        jobGrades: actual.job.validatedGrade.items.length,
        elapsedMs: performance.now() - start,
        heapUsed: process.memoryUsage().heapUsed,
        scope:
          "Node reader/schema stress; not Worker platform memory certification",
      }),
  );
});
test("ASCII, CJK, emoji, quoting and lone-surrogate chunks retain exact values", async () => {
  for (const text of [
    "a".repeat(8000),
    "合".repeat(8000),
    "🙂".repeat(4000),
    '"\\\n'.repeat(2000),
    "\ud800".repeat(8000),
  ]) {
    const payload = envelope(session({ text })),
      bytes = Buffer.from(JSON.stringify(payload));
    let offset = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        const length = Math.min(97, bytes.length - offset);
        controller.enqueue(bytes.subarray(offset, offset + length));
        offset += length;
      },
    });
    const actual = validatedLearningSession(
      await boundedLearningJson(
        new Response(stream, {
          headers: { "content-type": "application/json" },
        }),
        LEARNING_SESSION_RESPONSE_MAX_BYTES,
      ),
      ownerId,
      sessionId,
    );
    assert.equal(actual.answers[43].text, text);
  }
});
test("oversized streams and invalid UTF-8 fail before any value can be used", async () => {
  let cancelled = 0;
  const stream = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(1024 * 1024));
    },
    cancel() {
      cancelled++;
    },
  });
  await assert.rejects(
    boundedLearningJson(
      new Response(stream, { headers: { "content-type": "application/json" } }),
      LEARNING_SESSION_RESPONSE_MAX_BYTES,
    ),
    /INVALID_RESPONSE/,
  );
  assert.equal(cancelled, 1);
  await assert.rejects(
    boundedLearningJson(
      new Response(new Uint8Array([0xff]), {
        headers: { "content-type": "application/json" },
      }),
      LEARNING_SESSION_RESPONSE_MAX_BYTES,
    ),
    /INVALID_RESPONSE/,
  );
});
