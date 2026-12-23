// Isolated malformed data in the actual React feedback view; all content is synthetic.
// No provider, production storage, credentials or browser network is used.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-practice-display-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: `
      export { GradingAnswerFeedback, displayOverview } from "./app/learning/GradingReportPage.tsx";
      export { createElement } from "react";
      export { renderToStaticMarkup } from "react-dom/server";
    `,
    resolveDir: app,
    loader: "tsx",
  },
  outfile: path.join(temp, "practice-display.mjs"),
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
const api = await import(
  pathToFileURL(path.join(temp, "practice-display.mjs"))
);
const grade = {
  verdict: "correct",
  feedback: "VALID_FEEDBACK",
  report: { missingPoints: [] },
};
const answer = {
  questionId: "Q1",
  answerId: "A1",
  text: "SAVED_ANSWER",
  grade,
};
const issue = { field: "report", raw: "RAW_ISSUE", truncated: false };
const invalid = {
  ...answer,
  answerId: "A2",
  grade: {
    ...grade,
    formatIssues: [issue],
    report: { missingPoints: ["INVALID_GAP"] },
  },
};
const render = (props) =>
  api.renderToStaticMarkup(api.createElement(api.GradingAnswerFeedback, props));
test("format issues keep original answers and technical evidence without a verdict", () => {
  for (const props of [
    { answer: invalid },
    { answer: invalid, guided: true },
    { answer, failureRaw: { formatRaw: issue.raw } },
  ]) {
    const html = render(props);
    assert.match(html, /SAVED_ANSWER/);
    assert.match(html, /RAW_ISSUE/);
    assert.match(html, /成绩待核对/);
    assert.doesNotMatch(
      html,
      /正确|答对|report-verdict|VALID_FEEDBACK|INVALID_GAP/,
    );
  }
  assert.match(render({ answer }), /正确/);
});
test("mixed results exclude malformed grades without substituting an earlier verdict", () => {
  const overview = api.displayOverview({
    questions: [
      { questionId: "Q1", answers: [answer, invalid] },
      {
        questionId: "Q2",
        answers: [{ ...answer, questionId: "Q2", answerId: "A3" }],
      },
    ],
  });
  assert.equal(overview.graded, 1);
  assert.equal(overview.pending, 1);
  assert.equal(overview.rows[0].answer.answerId, "A2");
  assert.deepEqual(overview.gaps, []);
  assert.equal(invalid.grade.verdict, "correct");
});
