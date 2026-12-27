// Synthetic source text only. No network, real uploads or model calls.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { denyNetwork } from "../harness/ai-acceptance/deny-network.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "intake-evidence-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./lib/intake/validation.ts"; export * from "./lib/model-output-diagnostics.ts";',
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
const input = (text = "Café evidence supports learning.") => ({
  intakeId: "11111111-1111-4111-8111-111111111111",
  courses: [],
  extractedPages: [
    { page: 1, text },
    { page: 2, text: "Other page only." },
  ],
});
const evidence = (excerpt = "Café evidence supports learning.") => ({
  page: 1,
  excerpt,
});
const question = (prompt = "What supports learning?", source = evidence()) => ({
  prompt,
  sources: [source],
});
const draft = (excerpt) => ({
  schemaVersion: "unnc-stage2-v1",
  classification: {
    courseId: null,
    academicYear: null,
    term: null,
    officialWeek: null,
    title: "Synthetic reading",
    materialType: "reading",
    confidence: "medium",
    evidence: [evidence(excerpt)],
  },
  tasks: [
    {
      draftTaskId: "22222222-2222-4222-8222-222222222222",
      title: "Review",
      kind: "preparation",
      body: "Review the source.",
      deadline: { value: null, basis: "none" },
      evidence: [evidence(excerpt)],
    },
  ],
  warnings: [],
  recallQuestions: [question("What supports learning?", evidence(excerpt))],
});
const unsafe = (error) => error.code === "UNSAFE_OUTPUT";

test("ordinary exact evidence is unchanged", async () => {
  const raw = draft();
  assert.deepEqual(await api.draftValidator.validate(raw, input()), raw);
});
test("OCR and citations preserve spaced comparisons without allowing actual tags", async () => {
  for (const value of [
    "Source File: Week 1.pdf\nFor x < p > 1, compare prices.",
    "Source File: Opportunity cost.docx. If 0 < input < 10 then p > 0.",
    "Data file: 机会成本（第二讲）.pdf，见附表。",
    "File: “Opportunity cost.docx”.",
    "x < p > 1",
    "比较 $x < p > 1$ 和 y < a > 0",
  ]) {
    assert.equal(api.checkedOcrSource(value), value);
    const source = draft(value);
    assert.deepEqual(
      await api.draftValidator.validate(source, input(value)),
      source,
    );
  }
  for (const value of [
    "x <p> 1",
    "<p>text</p>",
    "x < p > 1 <script>unsafe</script>",
    "x < p > 1 <p onclick='x()'>",
    "x < p > 1 javascript:alert(1)",
    "x < p > 1 </p>",
    "0 < input < 10. <input name=evil>",
    "0 <input < 10 onfocus=alert(1)>",
    "Source File: cost.docx. file:///private",
    "Data file: ../private.pdf",
    "File: cost.pdf/secret",
  ]) {
    assert.throws(() => api.checkedOcrSource(value), unsafe);
    await assert.rejects(
      api.draftValidator.validate(draft(value), input(value)),
      unsafe,
    );
  }
});
test("whitespace and canonical Unicode restore the actual same-page substring in every evidence field", async () => {
  for (const [source, quote] of [
    [
      "Café\r\n evidence\t supports\u00a0learning.",
      "Cafe\u0301 evidence supports learning.",
    ],
    [
      "Cafe\u0301 evidence supports learning.",
      "Café evidence supports learning.",
    ],
    [
      "한글 evidence supports learning.",
      "\u1112\u1161\u11ab글 evidence supports learning.",
    ],
    [
      "The ‘learner’s’ method is “active”.",
      `The 'learner's' method is "active".`,
    ],
    ["The ﬁnal oﬀice uses a ﬂow.", "The final office uses a flow."],
    [
      "The micro\u00adeconomics example is useful.",
      "The microeconomics example is useful.",
    ],
  ]) {
    const raw = draft(quote);
    const before = structuredClone(raw);
    const validated = await api.draftValidator.validate(raw, input(source));
    assert.equal(validated.classification.evidence[0].excerpt, source);
    assert.equal(validated.tasks[0].evidence[0].excerpt, source);
    assert.equal(validated.recallQuestions[0].sources[0].excerpt, source);
    assert.deepEqual(raw, before);
    // Stored evidence must pass the existing downstream literal-substring guard.
    assert.ok(
      input(source).extractedPages[0].text.includes(
        validated.recallQuestions[0].sources[0].excerpt,
      ),
    );
    const strict = await api.validateRecallQuestionsDraft(
      {
        schemaVersion: raw.schemaVersion,
        recallQuestions: raw.recallQuestions,
      },
      input(source),
    );
    assert.equal(strict.recallQuestions[0].sources[0].excerpt, source);
  }
});
test("no fuzzy matching, general compatibility folding, word joining or cross-page borrowing", async () => {
  for (const [source, quote, page = 1] of [
    ["Café evidence supports learning.", "Cafe evidence supports learning."],
    ["Café evidence supports learning.", "Café evidence prevents learning."],
    ["Café evidence supports learning.", "café evidence supports learning."],
    ["Café evidence supports learning.", "Café evidence supports learning!"],
    ["Café evi-\ndence supports learning.", "Café evidence supports learning."],
    ["Café evi\ndence supports learning.", "Café evidence supports learning."],
    ["Café evidence supports learning.", "Caféevidence supports learning."],
    ["x² = 4", "x2 = 4"],
    ["x − 4", "x - 4"],
    ["oﬀice", "ofice"],
    ["ﬃ", "fi"],
    ["a\u0323\u0301", "ạ"],
    ["first fragment", "first fragment Other page only."],
    ["Café evidence supports learning.", "Other page only."],
    ["Café evidence supports learning.", "Café evidence supports learning.", 2],
  ]) {
    const raw = draft(quote);
    raw.classification.evidence[0].page = page;
    await assert.rejects(
      api.draftValidator.validate(raw, input(source)),
      unsafe,
    );
  }
});
test("bad optional questions are isolated while reliable questions and material survive", async () => {
  for (const bad of [
    question("Bad quotation?", evidence("Invented quotation")),
    question("Wrong existing page?", { ...evidence(), page: 2 }),
    question("Missing page?", { ...evidence(), page: 3 }),
    question("Wrong unit?", { ...evidence(), unit: "slide" }),
    question("Blank quotation?", evidence(" ")),
    question(" "),
  ]) {
    const raw = draft();
    raw.recallQuestions.unshift(bad);
    const before = structuredClone(raw);
    const result = await api.draftValidator.validate(raw, input());
    assert.deepEqual(result.classification, raw.classification);
    assert.deepEqual(result.tasks, raw.tasks);
    assert.deepEqual(result.recallQuestions, [question()]);
    assert.match(result.warnings.at(-1), /1 道题.*未保留/);
    assert.deepEqual(raw, before);
    await assert.rejects(
      api.validateRecallQuestionsDraft(
        { schemaVersion: raw.schemaVersion, recallQuestions: [bad] },
        input(),
      ),
      unsafe,
    );
  }
});
test("all invalid optional evidence leaves a reviewable material draft with no questions", async () => {
  const raw = draft();
  raw.recallQuestions = [question("Bad?", evidence("Invented quotation"))];
  const result = await api.draftValidator.validate(raw, input());
  assert.equal(result.recallQuestions, undefined);
  assert.ok(result.classification);
  assert.match(result.warnings.at(-1), /未保留/);
  assert.deepEqual(await api.draftValidator.validate(result, input()), result);
});
test("optional excerpt bounds discard only the affected question", async () => {
  const raw = draft();
  raw.recallQuestions.push(question("Too long?", evidence("x".repeat(501))));
  const result = await api.draftValidator.validate(raw, input());
  assert.deepEqual(result.recallQuestions, [question()]);
  assert.match(result.warnings.at(-1), /未保留/);
});
test("full warning slots do not turn optional question rejection into material failure", async () => {
  for (const warning of ["Preserved note", "x".repeat(500)]) {
    const raw = draft();
    raw.warnings = Array(20).fill(warning);
    raw.recallQuestions[0].sources[0].excerpt = "Invented quotation";
    const result = await api.draftValidator.validate(raw, input());
    assert.equal(result.warnings.length, 20);
    assert.ok(result.warnings.every((item) => item.length <= 500));
    assert.match(result.warnings.join("\n"), /未保留/);
    if (warning.length === 500) {
      assert.deepEqual(result.warnings.slice(0, 19), raw.warnings.slice(0, 19));
      assert.match(result.warnings[19], /另有1条识别提示未展示/);
    } else assert.ok(result.warnings.every((item) => item.includes(warning)));
    assert.equal(result.recallQuestions, undefined);
  }
});
test("invalid classification evidence is rejected and invalid optional tasks are isolated", async () => {
  for (const [field, expected] of [
    ["classification", "classification.evidence.[].excerpt"],
  ]) {
    const raw = draft();
    const item = field === "tasks" ? raw.tasks[0] : raw.classification;
    item.evidence[0].excerpt = "PRIVATE_FALSE_QUOTATION";
    raw.recallQuestions.push(question("Bad?", evidence("Invented quotation")));
    await assert.rejects(api.draftValidator.validate(raw, input()), (error) => {
      assert.ok(unsafe(error));
      assert.deepEqual(api.modelOutputDiagnostic(error), {
        reason: "evidence_excerpt",
        schemaPath: expected,
        schemaIssue: "other",
      });
      assert.ok(
        !JSON.stringify(api.modelOutputDiagnostic(error)).includes("PRIVATE"),
      );
      return true;
    });
  }
  const taskDraft = draft();
  taskDraft.tasks[0].evidence[0].excerpt = "PRIVATE_FALSE_QUOTATION";
  const taskResult = await api.draftValidator.validate(taskDraft, input());
  assert.deepEqual(taskResult.tasks, []);
  await assert.rejects(
    api.validateRecallQuestionsDraft(
      {
        schemaVersion: "unnc-stage2-v1",
        recallQuestions: [question("Bad?", evidence("Invented quotation"))],
      },
      input(),
    ),
    (error) => {
      assert.deepEqual(api.modelOutputDiagnostic(error), {
        reason: "business_question",
      });
      return unsafe(error);
    },
  );
});
test("exact source restoration cannot bypass output bounds or text guards", async () => {
  for (const source of [
    "Café" + " ".repeat(510) + "evidence supports learning.",
    "Café\f evidence supports learning.",
  ]) {
    await assert.rejects(
      api.draftValidator.validate(draft(), input(source)),
      unsafe,
    );
  }
  const raw = draft();
  raw.recallQuestions[0].prompt = "<script>unsafe()</script>";
  await assert.rejects(api.draftValidator.validate(raw, input()), unsafe);
});
