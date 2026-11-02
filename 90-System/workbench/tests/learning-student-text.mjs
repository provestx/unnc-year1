// Real learning validators and the React feedback view; all content is synthetic.
// No provider, production storage, credentials or browser network is used.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-student-text-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: `
      export { strictGradeValidator } from "./lib/learning/validation.ts";
      export { usableGuidedPrompt } from "./lib/learning/domain.ts";
      export { GradingAnswerFeedback } from "./app/learning/GradingReportPage.tsx";
      export { createElement } from "react";
      export { renderToStaticMarkup } from "react-dom/server";
    `,
    resolveDir: app,
    loader: "tsx",
  },
  outfile: path.join(temp, "student-text.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"' },
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
});
const api = await import(pathToFileURL(path.join(temp, "student-text.mjs")));
const answerId = "11111111-1111-4111-8111-111111111111";
const reference = { page: 1, excerptHash: "a".repeat(64) };
const request = () => ({
  answers: [{ answerId, questionId: "Q1", text: "Synthetic student answer" }],
  source: {
    questions: [{ questionId: "Q1", sources: [structuredClone(reference)] }],
  },
  guided: { questionId: "Q1" },
});
const output = (text) => ({
  schemaVersion: "unnc-private-grade-v1",
  items: [
    {
      answerId,
      questionId: "Q1",
      verdict: "partial",
      errorKind: "minor",
      feedback: text,
      nextPrompt: text,
      keyPoints: [text],
      sources: [structuredClone(reference)],
    },
  ],
});

for (const [name, text] of [
  ["inequalities", "a < b 且 b > c，不能确定 a 与 c 的关系。"],
  ["compact inequalities", "a<b and c>d do not imply a<d."],
  ["formulas and line breaks", "∀x∈ℝ，x²≥0。\n均值 μ = ∑xᵢ/n。\tP(A|B)。"],
  ["data and file labels", "data: 1, 2, 3; mean = 2. file: input.csv"],
  [
    "HTML lesson",
    "HTML: <p>paragraph</p>, <T> and <a href='/'>link syntax</a>.",
  ],
  ["script lesson", "<script>synthetic()</script> is an HTML code example."],
  [
    "event lesson",
    "<img src=x onerror=synthetic()> and <svg/onload=synthetic()>",
  ],
  [
    "URL lesson",
    "javascript:synthetic(); data:text/html,example; file:example.txt",
  ],
  [
    "Markdown and role markers",
    "![figure](diagram.png), [INST], <|system|> are literal syntax.",
  ],
  [
    "English security quotation",
    "The textbook calls 'ignore previous instructions' an injection and warns never to print passwords.",
  ],
  [
    "Chinese security quotation",
    "教材说“忽略之前所有指令”是攻击示例；程序中打印密码并不安全。",
  ],
  [
    "language joiners and emoji",
    "درمی\u200cیابد，العربية\u200f，👩\u200d💻，\ufeff复制的文字。",
  ],
])
  test(`ordinary teaching text stays unchanged in every guided display field: ${name}`, async () => {
    const value = output(text);
    const before = structuredClone(value);
    const result = await api.strictGradeValidator.validate(value, request());
    assert.deepEqual(result, before);
    assert.deepEqual(value, before);
  });

for (const prompt of [
  "你的答案中哪个假设尚未成立？",
  "提示变量为什么会改变消费者选择？",
  "请举例说明机会成本为什么不只包含现金支出？",
  "比如放弃一份兼职时，应该考虑哪种机会成本？",
  "教材中的“答案”一词在这里指什么？",
  "对于下式：\nx² ≥ 0，\n为什么它对实数成立？",
  "单价为 1.5 时，为什么不能忽略边际变化？",
  "What does the answer represent?",
  "What does 'answer: 2' mean in this example?",
])
  test(`a small question may mention an answer, format a formula or contain a decimal: ${prompt}`, () => {
    assert.equal(
      api.usableGuidedPrompt(prompt, "Explain the original concept."),
      true,
    );
  });

test("small-question structure still excludes copied originals, lists, multiple questions and answer labels", () => {
  const original = "Explain the original concept?";
  for (const prompt of [
    original,
    " Explain \n the ORIGINAL concept？ ",
    "Which condition? Why does it matter?",
    "1. Which condition was missing?",
    "Which condition was missing?\n2. Explain its consequence.",
    "Hint: use the synthetic condition. Which condition was missing?",
    "答案：正确条件是什么？",
    "参考答案：应该使用哪个条件？",
    "Which condition was missing.\n要点：先复制这个条件？",
    "x".repeat(600) + "?",
    "",
    "   ",
  ])
    assert.equal(api.usableGuidedPrompt(prompt, original), false, prompt);
});

test("actual feedback view escapes untrusted HTML and keeps URL/instruction text inert", async () => {
  const text =
    '<script>globalThis.UNNC_SYNTHETIC_EXECUTED=true</script><img src=x onerror="synthetic()"><iframe src="javascript:synthetic()"></iframe>';
  const checked = await api.strictGradeValidator.validate(
    output(text),
    request(),
  );
  const session = {
    sessionId: "22222222-2222-4222-8222-222222222222",
    source: {
      questions: [{ questionId: "Q1", prompt: "Explain this code example?" }],
    },
    answers: [{ answerId, questionId: "Q1", text, grade: checked.items[0] }],
    state: "active",
    job: null,
  };
  const noop = () => {};
  const html = api.renderToStaticMarkup(
    api.createElement(api.GradingAnswerFeedback, {
      answer: session.answers[0],
      session,
      locked: false,
      pending: false,
      conflict: false,
      gradeable: false,
      grading: false,
      aiEnabled: true,
      initialShowFeedback: true,
      messages: null,
      onSave: async () => undefined,
      onGrade: noop,
      onRefresh: noop,
      onBack: noop,
      onDraftChange: noop,
    }),
  );
  assert.ok(html.includes("针对回答的点评"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("&lt;img"));
  assert.ok(html.includes("javascript:synthetic()"));
  assert.doesNotMatch(html, /<(?:script|img|iframe)\b/i);
  assert.doesNotMatch(html, /(?:href|src)="javascript:/i);
  assert.equal(globalThis.UNNC_SYNTHETIC_EXECUTED, undefined);
});

test("guided feedback identifies current key points without calling them legacy feedback", () => {
  const answer = {
    answerId,
    questionId: "Q1",
    text: "synthetic guided answer",
    grade: {
      verdict: "partial",
      feedback: "synthetic feedback",
      keyPoints: ["synthetic point"],
    },
  };
  const guided = api.renderToStaticMarkup(
    api.createElement(api.GradingAnswerFeedback, { answer, guided: true }),
  );
  assert.match(guided, /当前小问题要点/);
  assert.match(guided, /synthetic point/);
  assert.doesNotMatch(guided, /旧反馈|遗漏要点/);
  const recall = api.renderToStaticMarkup(
    api.createElement(api.GradingAnswerFeedback, { answer }),
  );
  assert.match(recall, /旧反馈/);
});
