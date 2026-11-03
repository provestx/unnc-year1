import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "structured-grade-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
await createRequire(require.resolve("wrangler/package.json"))("esbuild").build({
  stdin: {
    contents:
      'export * from "./cloud/learning/structured-grade-format.ts"; export * from "./cloud/production-openai.ts"; export {prepareLunaTextRequest} from "./cloud/openai-luna-offline.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "api.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "api.mjs")));
const answers = [
  {
    answerId: "11111111-1111-4111-8111-111111111111",
    questionId: "PRIVATE-ONE",
  },
  {
    answerId: "22222222-2222-4222-8222-222222222222",
    questionId: "PRIVATE-TWO",
  },
];
const domain = () => ({
  domain: "unnc-learning-model-v1",
  source: { questions: answers.map(({ questionId }) => ({ questionId })) },
  answers,
});
const request = () => ({
  ...api.prepareLunaTextRequest({
    system: "synthetic",
    user: JSON.stringify({
      source: JSON.stringify(domain()),
      originalSha256: "a".repeat(64),
      upstreamOcrCaptureSha256: null,
    }),
    maxOutputTokens: 128,
    effort: "low",
  }),
  response_format: api.structuredRecallFormat(answers),
});

test("structured format ties each answer to its own question and retains report fields", () => {
  const format = api.structuredRecallFormat(answers);
  assert.equal(
    createHash("sha256").update(JSON.stringify(format)).digest("hex"),
    "b8b7b7dc026ae85cb13addc20ca48884e18a94e83819e5a659020ccf02f38c49",
  );
  const choices = format.json_schema.schema.properties.items.items.anyOf;
  assert.equal(choices.length, 2);
  assert.deepEqual(
    choices.map((v) => [
      v.properties.answerId.enum[0],
      v.properties.questionId.enum[0],
    ]),
    answers.map((v) => [v.answerId, v.questionId]),
  );
  assert.equal(
    choices.some(
      (v) =>
        v.properties.answerId.enum.includes(answers[0].answerId) &&
        v.properties.questionId.enum.includes(answers[1].questionId),
    ),
    false,
    "a valid answer cannot be paired with another valid question",
  );
  assert.ok(
    choices.every(
      (v) => v.required.includes("report") && v.required.includes("keyPoints"),
    ),
  );
  assert.throws(() => api.structuredRecallFormat([answers[0], answers[0]]));
});

test("transport accepts only the schema derived from the exact recall input", async () => {
  let sends = 0;
  const send = api.createProductionOpenAITransport(
    { OPENAI_API_KEY: "synthetic" },
    {
      fetch: async () => {
        sends++;
        return Response.json({ synthetic: true });
      },
    },
  );
  assert.equal(
    (await send(JSON.stringify(request()), new AbortController().signal))
      .status,
    200,
  );
  for (const mutate of [
    (r) => {
      r.response_format.json_schema.schema.properties.items.items.anyOf[0].properties.questionId.enum =
        ["FOREIGN"];
    },
    (r) => {
      const x = JSON.parse(r.messages[1].content);
      const d = JSON.parse(x.source);
      d.understanding = { question: "synthetic" };
      x.source = JSON.stringify(d);
      r.messages[1].content = JSON.stringify(x);
    },
    (r) => {
      r.response_format.json_schema.strict = false;
    },
  ]) {
    const bad = request();
    mutate(bad);
    await assert.rejects(
      send(JSON.stringify(bad), new AbortController().signal),
      { code: "INVALID_INPUT" },
    );
  }
  assert.equal(sends, 1);
});

test("maximum twenty-question schema stays accepted by the bounded transport", async () => {
  const many = Array.from({ length: 20 }, (_, i) => ({
    answerId: crypto.randomUUID(),
    questionId: `SYN-${i}`,
  }));
  const d = {
    domain: "unnc-learning-model-v1",
    source: { questions: many.map(({ questionId }) => ({ questionId })) },
    answers: many,
  };
  const wire = request();
  const content = JSON.parse(wire.messages[1].content);
  content.source = JSON.stringify(d);
  wire.messages[1].content = JSON.stringify(content);
  wire.response_format = api.structuredRecallFormat(many);
  let sends = 0;
  const send = api.createProductionOpenAITransport(
    { OPENAI_API_KEY: "synthetic" },
    {
      fetch: async () => {
        sends++;
        return Response.json({ synthetic: true });
      },
    },
  );
  assert.equal(
    (await send(JSON.stringify(wire), new AbortController().signal)).status,
    200,
  );
  assert.equal(sends, 1);
});
