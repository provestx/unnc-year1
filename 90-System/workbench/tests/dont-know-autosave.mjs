// Exercise the real answer scheduler with explicit response choices; no browser/provider.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, ".."),
  require = createRequire(app + "/package.json"),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "dontknow-save-"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({
  entryPoints: [path.join(app, "lib/learning/autosave.ts")],
  outfile: temp + "/autosave.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
});
const { nextAnswerSave } = await import(pathToFileURL(temp + "/autosave.mjs"));
const sample = (answer) => ({
  source: { questions: [{ questionId: "Q1" }] },
  answers: answer
    ? [{ answerId: "A1", questionId: "Q1", grade: null, ...answer }]
    : [],
});
test("changing saved text to do-not-know is a real dirty response even when the editor text is retained", () => {
  const next = nextAnswerSave(
    sample({ text: "Original input" }),
    { Q1: "Original input" },
    new Map([["Q1", 0]]),
    300,
    { Q1: "dont_know" },
  );
  assert.deepEqual(next, { questionId: "Q1", delay: 0 });
});
test("a confirmed do-not-know choice does not autosave hidden retained text", () => {
  assert.equal(
    nextAnswerSave(
      sample({ text: "", kind: "dont_know" }),
      { Q1: "Original input" },
      new Map([["Q1", 0]]),
      300,
      { Q1: "dont_know" },
    ),
    undefined,
  );
});
test("returning to text from do-not-know schedules the original input and preserves legacy scheduling", () => {
  assert.deepEqual(
    nextAnswerSave(
      sample({ text: "", kind: "dont_know" }),
      { Q1: "Original input" },
      new Map([["Q1", 0]]),
      300,
      { Q1: "text" },
    ),
    { questionId: "Q1", delay: 0 },
  );
  assert.deepEqual(
    nextAnswerSave(
      sample({ text: "Old input" }),
      { Q1: "New input" },
      new Map([["Q1", 100]]),
      200,
    ),
    { questionId: "Q1", delay: 150 },
  );
});
test("a late confirmed text snapshot cannot settle a newer do-not-know choice", () => {
  const session = sample({ text: "Intermediate input", kind: "text" });
  assert.deepEqual(
    nextAnswerSave(
      session,
      { Q1: "Retained local input" },
      new Map([["Q1", -Infinity]]),
      300,
      { Q1: "dont_know" },
    ),
    { questionId: "Q1", delay: 0 },
  );
  session.answers[0] = { ...session.answers[0], text: "", kind: "dont_know" };
  assert.equal(
    nextAnswerSave(
      session,
      { Q1: "Retained local input" },
      new Map([["Q1", -Infinity]]),
      300,
      { Q1: "dont_know" },
    ),
    undefined,
  );
});
