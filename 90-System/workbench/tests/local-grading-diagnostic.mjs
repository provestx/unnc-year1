import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const app = resolve(import.meta.dirname, "..");
const require = createRequire(join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = mkdtempSync(join(tmpdir(), "grade-diagnostic-"));
const bundle = join(temp, "response.mjs");
await build({
  stdin: {
    contents:
      'export * from "./cloud/model-response.ts"; export {modelOutputDiagnostic} from "./lib/model-output-diagnostics.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: bundle,
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  parseGradeModelJson: parse,
  parseStrictModelJson,
  modelResponseContent,
  modelOutputDiagnostic,
} = await import(pathToFileURL(bundle));
process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
const errorReason = (fn) => {
  try {
    fn();
    return "accepted";
  } catch (e) {
    return modelOutputDiagnostic(e)?.reason ?? "other";
  }
};

test("valid nested JSON and JSON escapes remain intact", () => {
  const v = {
    nested: [
      {
        text: 'quotes " slash \\ latex \\alpha newline\n tab\t emoji 🧪',
        objectAsText: '{"key":[1,2]}',
      },
    ],
    nil: null,
  };
  assert.deepEqual(parse(JSON.stringify(v)), v);
  assert.deepEqual(parse("```json\n" + JSON.stringify(v) + "\n```"), v);
  assert.deepEqual(
    parse('{"a":"\\u4e2d\\/\\b\\f\\n\\r\\t\\\\\\\""}'),
    JSON.parse('{"a":"\\u4e2d\\/\\b\\f\\n\\r\\t\\\\\\\""}'),
  );
});

test("bounded grading wrappers and latex escapes normalize without accepting truncated JSON", () => {
  assert.deepEqual(parse('{"a":"\\alpha"}'), { a: "\\alpha" });
  assert.deepEqual(parse('Result: {"a":1}'), { a: 1 });
  assert.deepEqual(parse('{"a":1} trailing'), { a: 1 });
  for (const [input, reason] of [
    ['{"a":1} {"a":2}', "json_trailing_text"],
    ['{"a":{"b":', "json_unexpected_end"],
    ['```json\n{"a":1}', "json_structure"],
    ["", "json_empty"],
    [" \r\n\t", "json_empty"],
    ['{"a":"\\u12x4"}', "json_invalid_escape"],
    ['{"a":"unterminated', "json_unexpected_end"],
  ])
    assert.equal(
      errorReason(() => parse(input)),
      reason,
    );
});

test("non-grading parsers retain their existing diagnostic category", () => {
  for (const input of ['{"a":"\\alpha"}', '{"a":', '{"a":1} trailing'])
    assert.equal(
      errorReason(() => parseStrictModelJson(input)),
      "json_structure",
    );
});

test("provider stop reaches inner parse; length stops at envelope", () => {
  const response = (finish_reason) => ({
    model: "deepseek-flash",
    choices: [{ finish_reason, message: { content: '{"a":' } }],
  });
  assert.equal(
    errorReason(() =>
      modelResponseContent(response("length"), "deepseek-flash"),
    ),
    "envelope_finish",
  );
  assert.equal(
    errorReason(() =>
      parse(modelResponseContent(response("stop"), "deepseek-flash")),
    ),
    "json_unexpected_end",
  );
});

test("synthetic valid bounded JSON round trips across 2000 varied inputs", () => {
  let seed = 185710;
  const rand = () =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const alphabet = [
    "a",
    "中",
    "🙂",
    '"',
    "\\",
    "\n",
    "\t",
    "{",
    "]",
    ":",
    ",",
    "/",
    "\u0000",
  ];
  for (let n = 0; n < 2000; n++) {
    let s = "";
    for (let k = 0; k < Math.floor(rand() * 60); k++)
      s += alphabet[Math.floor(rand() * alphabet.length)];
    const value = {
      v: [s, { n: Math.floor(rand() * 1e6), b: rand() > 0.5, x: null }],
    };
    assert.deepEqual(parse(JSON.stringify(value)), value);
  }
});
