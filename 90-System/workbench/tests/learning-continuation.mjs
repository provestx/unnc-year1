import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { readLocation, locationHref } from "../lib/workbench-state.mjs";
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-continuation-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({
  entryPoints: [
    path.resolve(import.meta.dirname, "../lib/learning/continuation.ts"),
  ],
  outfile: path.join(temp, "continuation.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { learningContinuation, nextSavedQuestion } = await import(
  pathToFileURL(path.join(temp, "continuation.mjs"))
);
const questions = Array.from({ length: 8 }, (_, n) => ({
  questionId: `Q${n + 1}`,
}));
const answer = (n, text = `Saved ${n}`, grade = null) => ({
  answerId: randomUUID(),
  questionId: `Q${n}`,
  text,
  grade,
});
const session = (extra = {}) => ({
  source: { questions },
  answers: [answer(1), answer(2), answer(3)],
  job: null,
  state: "active",
  ...extra,
});

test("resume position uses latest saved nonblank answers, including holes and cleared answers", () => {
  assert.equal(learningContinuation(session()).position, "第 4/8 题");
  assert.equal(learningContinuation(session()).detail, "已确认保存 3/8 题");
  const holes = session({ answers: [answer(1), answer(3), answer(8)] });
  assert.equal(nextSavedQuestion(holes), 1);
  assert.equal(learningContinuation(holes).position, "第 2/8 题");
  assert.equal(
    nextSavedQuestion(session({ answers: [answer(1), answer(1, " \n ")] })),
    0,
  );
  assert.equal(
    learningContinuation(session({ answers: [] })).position,
    "第 1/8 题",
  );
});
test("a saved don't-know choice counts as saved while unanswered questions remain resumable", () => {
  const choice = { ...answer(1, ""), kind: "dont_know" };
  const partial = session({ answers: [choice] });
  const next = learningContinuation(partial);
  assert.equal(next.detail, "已确认保存 1/8 题 · 不会 1 题");
  assert.equal(next.position, "第 2/8 题");
  assert.equal(next.action, "resume");
  assert.equal(next.actionLabel, "继续作答");
  const complete = session({
    answers: questions.map((_, index) => ({
      ...answer(index + 1, ""),
      kind: "dont_know",
    })),
  });
  assert.equal(learningContinuation(complete).action, "report");
  assert.equal(learningContinuation(complete).actionLabel, "查看本轮结果");
});
test("valid partial grades resume at a blank, while failed feedback is reviewed first", () => {
  const graded = answer(1, "Saved", { verdict: "correct" });
  const unknown = { ...answer(3, ""), kind: "dont_know" };
  const partial = session({
    source: { questions: questions.slice(0, 3) },
    job: { state: "complete", delivery: "returned" },
    answers: [graded, unknown],
  });
  const next = learningContinuation(partial);
  assert.equal(next.status, "partial");
  assert.equal(next.action, "resume");
  assert.equal(next.position, "第 2/3 题");
  assert.equal(next.actionLabel, "继续作答");
  const second = answer(2);
  partial.answers.push(second);
  assert.equal(learningContinuation(partial).action, "resume");
  partial.job.validatedGrade = { failures: [second] };
  assert.equal(learningContinuation(partial).action, "report");
  delete partial.job.validatedGrade;
  second.grade = { verdict: "correct", formatIssues: ["invalid"] };
  assert.equal(learningContinuation(partial).action, "report");
  second.grade = { verdict: "correct" };
  const settled = learningContinuation(partial);
  assert.equal(settled.action, "report");
  assert.equal(settled.actionLabel, "查看本轮结果");
  assert.equal(settled.position, null);
  assert.equal(
    learningContinuation({ ...partial, readOnly: true }).action,
    "history",
  );
});

test("unsubmitted, pending, uncertain, completed and superseded feedback have distinct next actions", () => {
  const full = session({ answers: questions.map((_, i) => answer(i + 1)) });
  assert.equal(learningContinuation(full).label, "待提交批改");
  assert.equal(learningContinuation(full).position, null);
  assert.equal(learningContinuation(full).action, "resume");
  for (const state of ["queued", "running", "validated", "unknown"]) {
    const next = learningContinuation({ ...full, job: { state } });
    assert.equal(next.action, "report", state);
    assert.equal(next.position, null, state);
    assert.equal(next.actionLabel, "查看本轮批改状态", state);
  }
  const complete = {
    ...full,
    answers: questions.map((_, i) =>
      answer(i + 1, `Saved ${i + 1}`, { verdict: "correct" }),
    ),
    job: { state: "complete", delivery: "returned" },
  };
  assert.equal(learningContinuation(complete).actionLabel, "查看批改报告");
  assert.equal(learningContinuation(complete).position, null);
  assert.equal(
    learningContinuation({
      ...complete,
      answers: [...complete.answers, answer(1)],
    }).action,
    "resume",
  );
  assert.equal(
    learningContinuation({ ...complete, job: { state: "running" } })
      .actionLabel,
    "查看本轮批改状态",
  );
  assert.equal(
    learningContinuation({ ...complete, guided: { state: "needs_correction" } })
      .label,
    "已批改 · 待补答",
  );
  const correction = learningContinuation({
    ...complete,
    guided: { state: "needs_correction" },
  });
  assert.equal(correction.action, "resume");
  assert.equal(correction.actionLabel, "继续补答");
  assert.equal(
    learningContinuation({
      ...complete,
      guided: { state: "needs_correction" },
      readOnly: true,
    }).action,
    "history",
  );
  assert.equal(
    learningContinuation({ ...full, readOnly: true }).action,
    "history",
  );
  assert.equal(
    learningContinuation({ ...full, state: "archived" }).action,
    "history",
  );
});
test("context links retain only validated opaque material/upload IDs and survive reload", () => {
  const mid = randomUUID(),
    intake = randomUUID(),
    psid = randomUUID();
  for (const href of [
    `/courses?mid=${mid}`,
    `/practice/recall?psid=${psid}&mid=${mid}`,
    `/processing?intake=${intake}`,
  ]) {
    const url = new URL(href, "http://localhost");
    assert.equal(locationHref(readLocation(url.search, url.pathname)), href);
  }
  assert.equal(
    locationHref(readLocation("?mid=../private&answer=secret", "/courses")),
    "/courses",
  );
  assert.equal(
    locationHref(readLocation("?intake=bad&token=secret", "/processing")),
    "/processing",
  );
});
