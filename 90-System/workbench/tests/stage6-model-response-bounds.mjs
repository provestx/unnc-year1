// Offline helper evidence only: no business schemas, handlers or model transport.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { denyNetwork } from "../harness/ai-acceptance/deny-network.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-response-bounds-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const bundle = path.join(temp, "response.mjs");
await build({
  stdin: {
    contents:
      'export * from "./cloud/model-response.ts"; export { modelOutputDiagnostic } from "./lib/model-output-diagnostics.ts";',
    resolveDir: app,
    sourcefile: "synthetic-response-bounds.ts",
    loader: "ts",
  },
  outfile: bundle,
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  parseStrictModelJson,
  parseIntakeModelJson,
  parseUploadedImageJson,
  parseScanBatchJson,
  INTAKE_MODEL_JSON_MAX_BYTES,
  parseGradeModelJson,
  readModelResponse,
  modelResponseContent,
  modelOutputDiagnostic,
  sanitizeModelJsonEscapes,
  extractModelJson,
  GRADE_MODEL_JSON_MAX_BYTES,
} = await import(pathToFileURL(bundle));
const network = denyNetwork();
after(() => {
  fs.rmSync(temp, { recursive: true, force: true });
  assert.equal(network.attempted, 0, "helper test attempted network egress");
  assert.equal(network.completed, 0);
});

const unsafe = (error) => error.code === "UNSAFE_OUTPUT";
const model = "deepseek-flash";
const content = '{"synthetic":true}';
const envelope = () => ({
  model,
  choices: [{ finish_reason: "stop", message: { content } }],
});
const signal = () => new AbortController().signal;

test("intake wire allowance accounts for escaped content while retaining byte bounds", () => {
  const payload = JSON.stringify({ text: "\\".repeat(25_000) });
  assert.ok(payload.length > 48_000);
  const body = envelope();
  body.choices[0].message.content = payload;
  assert.throws(() => modelResponseContent(body, model), unsafe);
  assert.deepEqual(
    parseIntakeModelJson(modelResponseContent(body, model, 128_000)),
    { text: "\\".repeat(25_000) },
  );
  body.choices[0].message.content = "x".repeat(128_001);
  assert.throws(() => modelResponseContent(body, model, 128_000), unsafe);
});

test("length finish permits only intake parsing of a complete object", () => {
  const body = envelope();
  body.choices[0].finish_reason = "length";
  assert.throws(() => modelResponseContent(body, model), unsafe);
  assert.deepEqual(
    parseIntakeModelJson(modelResponseContent(body, model, 128_000, true)),
    { synthetic: true },
  );
  body.choices[0].message.content = '{"synthetic":';
  assert.throws(
    () =>
      parseIntakeModelJson(modelResponseContent(body, model, 128_000, true)),
    unsafe,
  );
});

test("intake accepts only a single fenced object and narrowly repairs illegal math escapes", () => {
  assert.deepEqual(parseIntakeModelJson('```json\n{"text":"\\alpha"}\n```'), {
    text: "\\alpha",
  });
  for (const raw of [
    '```json\n{"x":1,"x":2}\n```',
    "```json\n{}\n```\n```json\n{}\n```",
    "prose\n```json\n{}\n```",
    "```javascript\n{}\n```",
    '{"x":"\\unknown"}',
  ]) {
    assert.throws(() => parseIntakeModelJson(raw), unsafe);
  }
});

const gradeJson = JSON.stringify({
  schemaVersion: "unnc-private-grade-v1",
  items: [{ answerId: "synthetic-only", feedback: '引号 "，公式 \\alpha，🙂' }],
});

test("one missing final item brace is repaired only for the observed report shape", () => {
  const grade = {
    schemaVersion: "unnc-private-grade-v1",
    items: [
      {
        answerId: "synthetic",
        report: {
          missingPoints: [],
          allPoints: [],
          review: { options: [{ reason: '嵌套 ] } 与转义 \\"' }] },
        },
      },
    ],
  };
  const valid = JSON.stringify(grade);
  const damaged = valid.replace(/\}\}\}\]\}$/u, "}}]}");
  assert.notEqual(damaged, valid);
  assert.throws(() => JSON.parse(damaged));
  assert.deepEqual(parseGradeModelJson(damaged), grade);
  assert.deepEqual(parseGradeModelJson("```json\n" + damaged + "\n```"), grade);
  assert.throws(() => parseStrictModelJson(damaged), unsafe);
  for (const raw of [
    damaged.replace('"unnc-private-grade-v1"', '"other"'),
    damaged.replace('"options"', '"wrong"'),
    damaged.replace(
      '"answerId":"synthetic"',
      '"answerId":"synthetic","answerId":"other"',
    ),
    damaged.slice(0, -1),
    damaged + " trailing",
    damaged.replace('"reason":', '"reason" '),
  ])
    assert.throws(() => parseGradeModelJson(raw), unsafe);
});

test("intake inner JSON keeps the structural class and still rejects the same payload", () => {
  const secret = "SYNTHETIC_SECRET_EXCERPT";
  for (const [input, reason] of [
    [`{"excerpt":"${secret}`, "json_unexpected_end"],
    [`{"excerpt":"${secret}"} trailing`, "json_trailing_text"],
    [`{"excerpt":"line\n${secret}"}`, "json_invalid_string"],
    [`{"excerpt":"${secret}" "other":1}`, "json_expected_separator"],
    [`{"excerpt":"\\q${secret}"}`, "json_invalid_escape"],
    ["PRIVATE_NON_JSON", "json_invalid_token"],
  ]) {
    assert.throws(
      () => parseIntakeModelJson(input),
      (error) => {
        assert.equal(error.code, "UNSAFE_OUTPUT");
        assert.deepEqual(modelOutputDiagnostic(error), { reason });
        assert.equal(modelOutputDiagnostic(error).schemaPath, undefined);
        assert.equal(modelOutputDiagnostic(error).schemaIssue, undefined);
        assert.equal(
          JSON.stringify(modelOutputDiagnostic(error)).includes(secret),
          false,
        );
        assert.equal(
          JSON.stringify(modelOutputDiagnostic(error)).includes("PRIVATE"),
          false,
        );
        return true;
      },
    );
  }
  assert.deepEqual(parseIntakeModelJson(`{"excerpt":"${secret}"}`), {
    excerpt: secret,
  });
});

test("grading syntax diagnostics classify structure without retaining content", () => {
  for (const [input, reason] of [
    ["{secret:1}", "json_expected_key"],
    ['{"secret" 1}', "json_expected_colon"],
    ['{"secret":1 "other":2}', "json_expected_separator"],
    ['{"secret":oops}', "json_invalid_token"],
    ['{"secret":"line\nbreak"}', "json_invalid_string"],
  ]) {
    assert.throws(
      () => parseGradeModelJson(input),
      (error) => {
        assert.equal(error.code, "UNSAFE_OUTPUT");
        assert.deepEqual(modelOutputDiagnostic(error), { reason });
        assert.doesNotMatch(
          JSON.stringify(modelOutputDiagnostic(error)),
          /secret|other|oops|line|break/,
        );
        return true;
      },
    );
    assert.throws(
      () => parseStrictModelJson(input),
      (error) => {
        assert.deepEqual(modelOutputDiagnostic(error), {
          reason: "json_structure",
        });
        return true;
      },
    );
  }
});
for (const [name, wrap] of [
  ["plain JSON", (json) => json],
  ["whitespace", (json) => ` \r\n${json}\t`],
  ["BOM", (json) => `\uFEFF${json}`],
  ["JSON fence", (json) => "```json\n" + json + "\n```"],
  ["plain fence", (json) => "```\n" + json + "\n```"],
  ["CRLF and uppercase fence", (json) => "```JSON \r\n" + json + "\r\n```"],
  ["BOM and fenced JSON", (json) => "\uFEFF \n```json\n" + json + "\n```\n"],
  ["JSON string wrapper", (json) => JSON.stringify(json)],
  [
    "fenced JSON string",
    (json) => "```json\n" + JSON.stringify(json) + "\n```",
  ],
  ["double JSON string", (json) => JSON.stringify(JSON.stringify(json))],
])
  test(`grading parser accepts only presentation changes: ${name}`, () => {
    const raw = wrap(gradeJson);
    assert.deepEqual(parseGradeModelJson(raw), JSON.parse(gradeJson));
    if (!raw.startsWith("{") && !/^[ \r\n\t]*\{/u.test(raw))
      assert.throws(() => parseStrictModelJson(raw), unsafe);
  });

test("CJK private grade JSON over the old 128k-byte scanner still unwraps", () => {
  const grade = {
    schemaVersion: "unnc-private-grade-v1",
    items: [
      {
        answerId: "46109010-47d9-4935-a739-1b1c9a1cea26",
        feedback: "界".repeat(43_000),
      },
    ],
  };
  const json = JSON.stringify(grade);
  assert.ok(Buffer.byteLength(json, "utf8") > 128_000);
  assert.ok(Buffer.byteLength(json, "utf8") <= GRADE_MODEL_JSON_MAX_BYTES);
  assert.equal(parseGradeModelJson(json).items[0].feedback.length, 43_000);
  const shownOnPage = JSON.stringify(json);
  assert.equal(shownOnPage[0], '"');
  assert.equal(
    parseGradeModelJson(shownOnPage).items[0].feedback.length,
    43_000,
  );
});

test("DeepSeek string-wrapped private grade JSON unwraps to the business object", () => {
  const option = (afterDays, reason) => ({
    afterDays,
    localTime: "19:00",
    durationMinutes: 10,
    reason,
  });
  const item = (answerId, questionId, feedback, nextPrompt) => ({
    answerId,
    questionId,
    verdict: "incorrect",
    errorKind: "core",
    feedback,
    nextPrompt,
    report: {
      missingPoints: ["三类互动项目名称"],
      allPoints: ["摆摊活动用于互动的三类项目名称"],
      review: {
        options: [
          option(1, "先对照资料补全互动项目名称。"),
          option(3, "隔几天再用自己的话复述三类项目。"),
        ],
      },
    },
  });
  const grade = {
    schemaVersion: "unnc-private-grade-v1",
    items: [
      item(
        "46109010-47d9-4935-a739-1b1c9a1cea26",
        "PRIVATE-32d7826631cadce5-1",
        "答案“sad1”未回答题目……",
        "请说出该摆摊活动用于互动的三类项目名称。",
      ),
      item(
        "56109010-47d9-4935-a739-1b1c9a1cea26",
        "PRIVATE-32d7826631cadce5-2",
        "第二题仍未抓住要点。",
        "请用资料里的原词回答第二问。",
      ),
      item(
        "66109010-47d9-4935-a739-1b1c9a1cea26",
        "PRIVATE-32d7826631cadce5-3",
        "第三题缺少必要条件。",
        "请补上该活动成立的必要条件。",
      ),
    ],
  };
  const json = JSON.stringify(grade);
  const shownOnPage = JSON.stringify(json);
  assert.equal(shownOnPage[0], '"');
  assert.match(
    shownOnPage,
    /^"\{\\"schemaVersion\\":\\"unnc-private-grade-v1\\"/,
  );
  assert.deepEqual(parseGradeModelJson(json), grade);
  assert.deepEqual(parseGradeModelJson(shownOnPage), grade);
  assert.deepEqual(parseGradeModelJson(JSON.stringify(shownOnPage)), grade);
  assert.deepEqual(
    parseGradeModelJson("```json\n" + shownOnPage + "\n```"),
    grade,
  );
  assert.throws(() => parseStrictModelJson(shownOnPage), unsafe);
});

test("one complete grading object may be extracted from prose or a single fence", () => {
  for (const raw of [
    "Here is the result:\n" + gradeJson,
    gradeJson + "\nDone.",
    "Result:\n```json\n" + gradeJson + "\n```\nDone.",
  ])
    assert.deepEqual(parseGradeModelJson(raw), JSON.parse(gradeJson));
  const tricky = JSON.stringify({
    schemaVersion: "unnc-private-grade-v1",
    items: [
      { feedback: "braces } ] { [ and ``` inside", value: { nested: [1] } },
    ],
  });
  assert.deepEqual(
    parseGradeModelJson("Result: " + tricky + " done"),
    JSON.parse(tricky),
  );
  assert.throws(() => extractModelJson("First: {} Second: {}"), unsafe);
  assert.throws(
    () => extractModelJson("Before [comment] " + gradeJson),
    unsafe,
  );
  assert.throws(
    () => extractModelJson("```json\n" + gradeJson + "\n```\n```json\n{}\n```"),
    unsafe,
  );
});

test("LaTeX sanitization changes only unambiguous illegal escapes inside strings", () => {
  const safe = JSON.stringify({
    text: 'literal \\alpha, escaped "quote", \n\t, 🙂, ```',
  });
  assert.equal(sanitizeModelJsonEscapes(safe), safe);
  const broken = '{"text":"equation $\\alpha + \\sigma$"}';
  assert.deepEqual(parseGradeModelJson(broken), {
    text: "equation $\\alpha + \\sigma$",
  });
  for (const raw of [
    '{"text":"\\frac"}',
    '{"text":"\\beta"}',
    '{"text":"\\n"}',
    '{"text":"\\u0041"}',
    '{"text":"\\\\alpha"}',
  ])
    assert.equal(sanitizeModelJsonEscapes(raw), raw);
  for (const count of [1, 2, 3, 4]) {
    const raw = '{"text":"' + "\\".repeat(count) + 'alpha"}';
    const normalized = sanitizeModelJsonEscapes(raw);
    const expectedSlashes = count + (count % 2);
    assert.equal(
      normalized,
      '{"text":"' + "\\".repeat(expectedSlashes) + 'alpha"}',
    );
    assert.deepEqual(parseGradeModelJson(raw), {
      text: "\\".repeat(expectedSlashes / 2) + "alpha",
    });
  }
  assert.throws(() => parseGradeModelJson('{"text":"\\unknown"}'), unsafe);
  assert.throws(() => parseGradeModelJson('{"text":"\\alpha'), unsafe);
});

for (const [name, raw] of [
  ["two objects", gradeJson + "\n" + gradeJson],
  [
    "two fences",
    "```json\n" + gradeJson + "\n```\n```json\n" + gradeJson + "\n```",
  ],
  ["incomplete fence", "```json\n" + gradeJson],
  ["different language", "```javascript\n" + gradeJson + "\n```"],
  ["truncated object", '{"items":[{"feedback":"incomplete'],
  ["missing value", '{"items":}'],
  ["trailing comma", '{"items":[],}'],
  ["JSON comment", '{"items":[]/*comment*/}'],
  ["duplicate key", '```json\n{"items":[],"items":[1]}\n```'],
  ["escaped duplicate", '```json\n{"items":[],"\\u0069tems":[1]}\n```'],
  ["nonfinite number", '```json\n{"score":1e400}\n```'],
  ["array root", "```json\n[]\n```"],
  ["embedded control", '{"feedback":"bad\u0000control"}'],
])
  test(`grading parser does not guess or repair ambiguous content: ${name}`, () => {
    assert.throws(() => parseGradeModelJson(raw), unsafe);
  });

test("grading parser checks raw size before stripping whitespace or fences", () => {
  for (const raw of [
    " ".repeat(GRADE_MODEL_JSON_MAX_BYTES) + "{}",
    "```json\n{}\n```" + " ".repeat(GRADE_MODEL_JSON_MAX_BYTES),
  ])
    assert.throws(() => parseGradeModelJson(raw), unsafe);
  assert.throws(
    () =>
      parseGradeModelJson("```json\n" + JSON.stringify(nested(9)) + "\n```"),
    unsafe,
  );
});
function nested(depth) {
  let value = 0;
  // The outermost object is depth zero; the leaf is at the named depth.
  for (let level = 0; level < depth; level++) value = { value };
  return value;
}
test("stored receipt wrapper has a separate bounded depth without weakening response limits", () => {
  const body = JSON.stringify(nested(9));
  assert.throws(() => parseStrictModelJson(body), unsafe);
  assert.deepEqual(parseStrictModelJson(body, 600000, false, 12), nested(9));
  assert.throws(
    () => parseStrictModelJson(JSON.stringify(nested(13)), 600000, false, 12),
    unsafe,
  );
  assert.throws(
    () => parseStrictModelJson('{"x":1,"x":2}', 600000, false, 12),
    unsafe,
  );
});
function chunksResponse(chunks) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
  );
}
function unopenedResponse(contentLength) {
  const calls = { pull: 0, cancel: 0 };
  const response = new Response(
    new ReadableStream(
      {
        pull() {
          calls.pull++;
          return new Promise(() => {});
        },
        cancel() {
          calls.cancel++;
          return new Promise(() => {});
        },
      },
      { highWaterMark: 0 },
    ),
    { headers: { "content-length": contentLength } },
  );
  return { response, calls };
}
async function settlesWithin(promise) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("local response operation did not settle")),
          250,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test("scanner: rejects duplicate keys after decoding escaped quotes", () => {
  const raw = String.raw`{"key\"":1,"key\u0022":2}`;
  assert.throws(() => parseStrictModelJson(raw), unsafe);
});

test("scanner: rejects duplicate keys after decoding escaped backslashes", () => {
  const raw = String.raw`{"key\\":1,"key\u005c":2}`;
  assert.throws(() => parseStrictModelJson(raw), unsafe);
});

test("scanner: preserves legal quotes, backslashes and bracket text", () => {
  const expected = {
    'key"\\': 'Text "quote" \\ {brace} [array] (round) 汉字\n',
  };
  assert.deepEqual(parseStrictModelJson(JSON.stringify(expected)), expected);
});

test("scanner: accepts a leaf at depth eight with root at zero", () => {
  const expected = nested(8);
  assert.deepEqual(parseStrictModelJson(JSON.stringify(expected)), expected);
});

test("scanner: rejects a leaf at depth nine with root at zero", () => {
  assert.throws(() => parseStrictModelJson(JSON.stringify(nested(9))), unsafe);
});

test("scanner: accepts exactly six thousand value nodes", () => {
  // Root + array + 5998 null leaves = 6000; member names are not value nodes.
  const expected = { items: Array(5998).fill(null) };
  assert.deepEqual(parseStrictModelJson(JSON.stringify(expected)), expected);
});

test("scanner: rejects six thousand and one value nodes", () => {
  const raw = JSON.stringify({ items: Array(5999).fill(null) });
  assert.throws(() => parseStrictModelJson(raw), unsafe);
});

test("scanner: accepts finite JSON numbers and rejects overflow or invalid grammar", () => {
  const raw = '{"zero":-0,"fraction":-1.25,"exponent":1e+20}';
  const parsed = parseStrictModelJson(raw);
  assert.equal(Object.is(parsed.zero, -0), true);
  assert.equal(parsed.fraction, -1.25);
  assert.equal(parsed.exponent, 1e20);
  for (const number of ["1e400", "-1e400", "NaN", "Infinity", "01", "+1", "1."])
    assert.throws(() => parseStrictModelJson(`{"number":${number}}`), unsafe);
});

test("scanner: enforces the 128000 UTF-8 byte boundary", () => {
  const limit = 128_000;
  const overhead = Buffer.byteLength(JSON.stringify({ text: "" }), "utf8");
  const payloadBytes = limit - overhead;
  const text =
    "界".repeat(Math.floor(payloadBytes / 3)) + "x".repeat(payloadBytes % 3);
  const raw = JSON.stringify({ text });
  assert.equal(Buffer.byteLength(raw, "utf8"), limit);
  assert.equal(parseStrictModelJson(raw).text, text);
  assert.throws(() => parseStrictModelJson(raw + " "), unsafe);
});

test("reader: preserves UTF-8 characters split across byte chunks", async () => {
  const expected = { text: '汉🙂 "quote" \\ {bracket}' };
  const bytes = new TextEncoder().encode(JSON.stringify(expected));
  const chunks = Array.from(bytes, (byte) => Uint8Array.of(byte));
  assert.deepEqual(
    await readModelResponse(chunksResponse(chunks), signal()),
    expected,
  );
});

test("reader: rejects malformed UTF-8 across byte chunks", async () => {
  const prefix = new TextEncoder().encode('{"text":"');
  const suffix = new TextEncoder().encode('"}');
  const response = chunksResponse([prefix, Uint8Array.of(0xc3), suffix]);
  await assert.rejects(readModelResponse(response, signal()), unsafe);
});

test("reader: rejects invalid content length and cancels without reading", async () => {
  const { response, calls } = unopenedResponse("not-a-number");
  await assert.rejects(
    settlesWithin(readModelResponse(response, signal())),
    unsafe,
  );
  assert.deepEqual(calls, { pull: 0, cancel: 1 });
});

test("reader: rejects declared oversized content and cancels without reading", async () => {
  const { response, calls } = unopenedResponse("256001");
  await assert.rejects(
    settlesWithin(readModelResponse(response, signal())),
    unsafe,
  );
  assert.deepEqual(calls, { pull: 0, cancel: 1 });
});

test("reader: abort ends a stalled read even when cancellation never settles", async () => {
  const { response, calls } = unopenedResponse("1");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15);
  try {
    await assert.rejects(
      settlesWithin(readModelResponse(response, controller.signal)),
      (error) => error.code === "UNAVAILABLE",
    );
    assert.deepEqual(calls, { pull: 1, cancel: 1 });
    assert.equal(response.body.locked, false);
  } finally {
    clearTimeout(timer);
  }
});

test("envelope: rejects an unknown root field", () => {
  const body = { ...envelope(), extra: true };
  assert.throws(() => modelResponseContent(body, model), unsafe);
});

test("envelope: rejects an unknown choice field", () => {
  const body = envelope();
  body.choices[0].extra = true;
  assert.throws(() => modelResponseContent(body, model), unsafe);
});

test("envelope: rejects an unknown message field", () => {
  const body = envelope();
  body.choices[0].message.extra = true;
  assert.throws(() => modelResponseContent(body, model), unsafe);
});

test("envelope: accepts bounded reasoning and returns only final content", () => {
  const body = envelope();
  body.choices[0].message.reasoning_content =
    'Synthetic thinking is not business JSON: {"synthetic":false}';
  const final = modelResponseContent(body, model);
  assert.equal(final, content);
  assert.deepEqual(parseStrictModelJson(final), { synthetic: true });
});

test("envelope: rejects non-string reasoning metadata", () => {
  for (const value of [{}, [], 0, false, undefined]) {
    const body = envelope();
    body.choices[0].message.reasoning_content = value;
    assert.throws(() => modelResponseContent(body, model), unsafe);
  }
});

test("envelope: bounds reasoning characters and UTF-8 bytes", () => {
  const body = envelope();
  const message = body.choices[0].message;
  message.reasoning_content = "x".repeat(128_000);
  assert.equal(modelResponseContent(body, model), content);
  message.reasoning_content += "x";
  assert.throws(() => modelResponseContent(body, model), unsafe);
  message.reasoning_content = "界".repeat(42_666) + "xx";
  assert.equal(Buffer.byteLength(message.reasoning_content, "utf8"), 128_000);
  assert.equal(modelResponseContent(body, model), content);
  message.reasoning_content += "x";
  assert.throws(() => modelResponseContent(body, model), unsafe);
});

test("envelope: reasoning cannot replace absent or invalid final JSON", () => {
  const body = envelope();
  body.choices[0].message.reasoning_content = content;
  for (const value of [undefined, null, {}, []]) {
    body.choices[0].message.content = value;
    assert.throws(() => modelResponseContent(body, model), unsafe);
  }
  for (const value of [
    "",
    "not JSON",
    '{"synthetic":true,"synthetic":false}',
  ]) {
    body.choices[0].message.content = value;
    assert.throws(
      () => parseStrictModelJson(modelResponseContent(body, model)),
      unsafe,
    );
  }
});

test("envelope: reasoning does not relax final content or streamed byte bounds", async () => {
  const body = envelope();
  const message = body.choices[0].message;
  message.reasoning_content = "Synthetic reasoning.";
  message.content = "x".repeat(48_000);
  assert.equal(modelResponseContent(body, model).length, 48_000);
  message.content += "x";
  assert.throws(() => modelResponseContent(body, model), unsafe);
  message.reasoning_content = "x".repeat(128_000);
  message.content = "界".repeat(48_000);
  const raw = JSON.stringify(body);
  assert.ok(Buffer.byteLength(raw, "utf8") > 256_000);
  await assert.rejects(readModelResponse(new Response(raw), signal()), unsafe);
});

test("envelope: rejects nonempty tool calls", () => {
  const body = envelope();
  body.choices[0].message.tool_calls = [
    { id: "synthetic", type: "function", function: { name: "synthetic" } },
  ];
  assert.throws(() => modelResponseContent(body, model), unsafe);
});

test("envelope: accepts optional metadata and empty reasoning/tool alternatives", () => {
  assert.equal(modelResponseContent(envelope(), model), content);
  const body = envelope();
  Object.assign(body, {
    id: "synthetic-only",
    object: "chat.completion",
    created: 1,
    system_fingerprint: "synthetic-only",
  });
  Object.assign(body.choices[0], { index: 0, logprobs: null });
  Object.assign(body.choices[0].message, {
    role: "assistant",
    reasoning_content: "",
    tool_calls: [],
  });
  assert.equal(modelResponseContent(body, model), content);
  body.choices[0].message.reasoning_content = null;
  assert.equal(modelResponseContent(body, model), content);
});

test("only scan output tolerates identical escaped duplicate members", () => {
  const raw =
    '{"visualPages":[{"p\\u0061ge":17,"page":17,"text":"A","text":"A"}],"draft":{}}';
  assert.throws(() => parseIntakeModelJson(raw), unsafe);
  assert.deepEqual(parseScanBatchJson(raw).visualPages, [
    { page: 17, text: "A" },
  ]);
  for (const invalid of [
    raw.replace('"page":17', '"page":18'),
    raw.replace('"text":"A"', '"text":"B"'),
    raw.replace('"draft":{}', '"draft":{"version":1,"version":2}'),
    raw.replace('"draft":{}', '"draft":{},"draft":{"warnings":[]}'),
    raw + "{}",
    raw + " ".repeat(INTAKE_MODEL_JSON_MAX_BYTES),
  ])
    assert.throws(() => parseScanBatchJson(invalid), unsafe);
});

test("conflicting suggestions leave independent OCR and other fields intact", () => {
  const raw =
    '{"visualPages":[{"page":17,"text":"A"}],"draft":{"classification":{"title":"bad1","title":"bad2"},"tasks":[],"recallQuestions":[{"q":"bad3","q":"bad4"}],"warnings":["prior"]}}';
  const result = parseScanBatchJson(raw);
  assert.deepEqual(result.visualPages, [{ page: 17, text: "A" }]);
  assert.equal(result.draft.classification.confidence, "low");
  assert.deepEqual(result.draft.tasks, []);
  assert.ok(!("recallQuestions" in result.draft));
  assert.equal(result.draft.warnings[0], "prior");
  assert.match(result.draft.warnings[1], /前后不一致/);
  assert.doesNotMatch(JSON.stringify(result), /bad/);
  assert.throws(() => parseIntakeModelJson(raw), unsafe);
});

test("intake and scan repair one bounded JSON wrapper while retaining duplicate-key and syntax checks", () => {
  const value = {
    text: 'quoted ",} and ,] content',
    flags: [true, false, null],
  };
  const raw = JSON.stringify(value).replace("null]}", "null,],}");
  for (const parse of [parseIntakeModelJson, parseScanBatchJson]) {
    for (const input of [
      "\uFEFF~~~ JSON\r\n" + raw + "\r\n~~~",
      "```application/json\n" + raw + "\n```",
      JSON.stringify(raw),
      JSON.stringify("```json\n" + raw + "\n```"),
    ])
      assert.deepEqual(parse(input), value);
    for (const input of [
      '{"x":[,]}',
      '{"x":[1,,]}',
      '{"x":true,"x":false,}',
      "{}\n{}",
      "~~~json\n{}\n~~~\n~~~json\n{}\n~~~",
      "before {} after",
    ]) {
      assert.throws(() => parse(input), { code: "UNSAFE_OUTPUT" });
    }
  }
  assert.throws(() => parseStrictModelJson(raw, 4096), {
    code: "UNSAFE_OUTPUT",
  });
});

test("JSON-control collisions are repaired only for known commands inside delimited math", () => {
  const text = String.raw`$\frac{1}{2}\times\beta$ and \(\theta\neq\rho\) and \[\sqrt{x}\]`;
  assert.equal(parseIntakeModelJson('{"body":"' + text + '"}').body, text);
  assert.equal(parseIntakeModelJson(JSON.stringify({ text })).text, text);
  assert.equal(
    parseIntakeModelJson(String.raw`{"v":"one\ntwo\tthree"}`).v,
    "one\ntwo\tthree",
  );
  assert.throws(() => parseIntakeModelJson(String.raw`{"v":"$\guess{x}$"}`), {
    code: "UNSAFE_OUTPUT",
  });
});

test("image uploads ignore only short, unstructured suffixes after one complete object", () => {
  const result = {
    visualPages: [{ text: 'quote " and } stay in OCR' }],
    draft: {},
  };
  const raw = JSON.stringify(result);
  for (const note of ["以上是图片内容。", "Done!", "```"]) {
    assert.deepEqual(parseUploadedImageJson(raw + "\n" + note), result);
    assert.throws(() => parseIntakeModelJson(raw + "\n" + note), unsafe);
  }
  for (const value of [
    raw + raw,
    raw + "[]",
    raw + "null",
    raw + "1",
    raw + "<script>",
    raw + "x".repeat(257),
    raw.slice(0, -1),
    "prefix" + raw,
    '{"draft":1,"draft":2} Done',
    raw + ' "another value"',
  ])
    assert.throws(() => parseUploadedImageJson(value), unsafe);
});
