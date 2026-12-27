// Pure display derivation and route references; eligibility stays server-side.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { readLocation, locationHref } from "../lib/workbench-state.mjs";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-followup-context-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "lib/learning/followup-context.ts")],
  outfile: path.join(temp, "context.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { followupContext } = await import(
  pathToFileURL(path.join(temp, "context.mjs"))
);
const basis = {
  sessionId: "11111111-1111-4111-8111-111111111111",
  answerId: "22222222-2222-4222-8222-222222222222",
};
const parent = () => ({
  sessionId: basis.sessionId,
  mode: "recall",
  source: {
    selection: {
      materialVersionId: "33333333-3333-4333-8333-333333333333",
      setId: "44444444-4444-4444-8444-444444444444",
      setRevision: "one",
      questionIds: ["Q1", "Q2"],
    },
    questions: [
      { questionId: "Q1", prompt: "Other original question?" },
      { questionId: "Q2", prompt: "Specified original question?" },
    ],
  },
  answers: [
    {
      answerId: basis.answerId,
      questionId: "Q2",
      text: "Specified saved answer",
      grade: {
        verdict: "incorrect",
        feedback: "Specified feedback",
        nextPrompt: "Which specific condition was missing?",
      },
    },
  ],
});
test("context selects the exact immutable answer basis and narrows only its question", () => {
  const context = followupContext(parent(), basis);
  assert.equal(context.question, "Specified original question?");
  assert.equal(context.answer, "Specified saved answer");
  assert.equal(context.feedback, "Specified feedback");
  assert.deepEqual(context.candidate.source.questionIds, ["Q2"]);
  assert.deepEqual(context.candidate.basis, basis);
  assert.deepEqual(parent().source.selection.questionIds, ["Q1", "Q2"]);
});
test("mismatched/unknown/ungraded bases never acquire a replacement candidate", () => {
  for (const patch of [
    { sessionId: "33333333-3333-4333-8333-333333333333" },
    { answerId: "33333333-3333-4333-8333-333333333333" },
    { answerId: "invalid" },
  ])
    assert.equal(followupContext(parent(), { ...basis, ...patch }), null);
  const value = parent();
  value.answers[0].grade = null;
  assert.equal(followupContext(value, basis), null);
  assert.equal(followupContext({ ...parent(), mode: "drill" }, basis), null);
});
test("read-only/correct/unsafe/older feedback stays readable without an available candidate", () => {
  const readonly = parent();
  readonly.readOnly = true;
  const correct = parent();
  correct.answers[0].grade.verdict = "correct";
  const unsafe = parent();
  unsafe.answers[0].grade.nextPrompt = "Hint: copy this answer?";
  const older = parent();
  older.answers.push({
    ...older.answers[0],
    answerId: "33333333-3333-4333-8333-333333333333",
  });
  for (const value of [readonly, correct, unsafe, older]) {
    const context = followupContext(value, basis);
    assert.equal(context.answer, "Specified saved answer");
    assert.equal(context.candidate, null);
  }
});
test("deep links retain only both valid basis UUIDs and never raw answers or feedback", () => {
  const query = `?pbsid=${basis.sessionId}&pbaid=${basis.answerId}&answer=PRIVATE&feedback=PRIVATE`;
  const state = readLocation(query, "/practice/drill");
  assert.equal(
    locationHref(state),
    `/practice/drill?pbsid=${basis.sessionId}&pbaid=${basis.answerId}`,
  );
  for (const url of [
    `?pbsid=${basis.sessionId}`,
    `?pbsid=${basis.sessionId}&pbaid=invalid`,
  ]) {
    const invalid = readLocation(url, "/practice/drill");
    assert.equal(invalid.pbsid, "");
    assert.equal(invalid.pbaid, "");
    assert.equal(invalid.pbinvalid, true);
    assert.equal(locationHref(invalid), "/practice/drill?pbinvalid=true");
  }
  assert.equal(readLocation(query, "/practice/recall").pbsid, "");
});

test("followup shows the original question inline and the saved answer on demand without waiting on list refresh", () => {
  const panel = fs.readFileSync(
    path.join(app, "app/learning/NativeFollowupPanel.tsx"),
    "utf8",
  );
  const service = fs.readFileSync(
    path.join(app, "cloud/learning/service.ts"),
    "utf8",
  );
  assert.match(panel, /正在读取原题…/);
  assert.doesNotMatch(panel, /正在只读读取原题、原答和反馈/);
  assert.match(panel, /showBasisInline && source/);
  assert.match(panel, /展开原答与批改依据/);
  assert.match(panel, /context\.value\.question/);
  assert.match(panel, /context\.value\.feedback/);
  assert.doesNotMatch(panel, /<details open=\{!session\}>/);
  const contextReadEffect = panel.slice(
    panel.indexOf("const value = await readFollowupContext"),
    panel.indexOf("const rememberSession"),
  );
  assert.match(contextReadEffect, /await readFollowupContext/);
  assert.doesNotMatch(contextReadEffect, /await refresh\(/);
  assert.match(panel, /selectedHistoryBasis/);
  assert.match(panel, /pendingOpenSession/);
  assert.match(service, /Followup history is a saved-session index/);
  assert.match(service, /if \(!page\)/);
  const contextRead = service.slice(
    service.indexOf("async readFollowupContext("),
    service.indexOf("async readSession("),
  );
  assert.match(contextRead, /this\.owned\(/);
  assert.match(contextRead, /account\(principal, "own:learning:read"\)/);
  assert.doesNotMatch(contextRead, /this\.\w+\.bind\(/);
  assert.doesNotMatch(
    panel,
    /learningSourceSnapshot:\s*(this\.[\w.]+|\w+\.bind)/,
  );
});

test("canonical invalid-target marker survives refresh without retaining rejected values", () => {
  const state = readLocation(
    "?pbsid=PRIVATE_BAD_VALUE&pbaid=invalid",
    "/practice/drill",
  );
  const href = locationHref(state);
  assert.ok(!href.includes("PRIVATE_BAD_VALUE"));
  assert.equal(href, "/practice/drill?pbinvalid=true");
  assert.equal(
    readLocation("?pbinvalid=true", "/practice/drill").pbinvalid,
    true,
  );
});
