// DTO/cache/status consistency for real domain shapes, no user/provider calls.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const app = path.resolve(import.meta.dirname, ".."),
  require = createRequire(app + "/package.json"),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "response-projection-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({
  stdin: {
    resolveDir: app,
    contents:
      'export * from "./lib/learning/client";export * from "./lib/learning/report";export * from "./lib/learning/report-progress";export * from "./lib/learning/progress";export * from "./lib/learning/history-status";export * from "./lib/learning/evidence";export * from "./lib/learning/continuation";export * from "./lib/learning/completion";',
  },
  outfile: temp + "/bundle.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  validatedLearningSession,
  gradingReport,
  cachedGradingReport,
  reportOverview,
  reportAnswer,
  reportProgress,
  learningProgress,
  learningAnswerCounts,
  learningEvidence,
  learningHistoryStatus,
  learningContinuation,
  nextSavedQuestion,
  allQuestionsAnswered,
} = await import(pathToFileURL(temp + "/bundle.mjs"));
const owner = randomUUID(),
  sid = randomUUID(),
  mid = randomUUID(),
  date = "2026-10-28T10:00:00.000Z",
  sources = [{ page: 1, excerptHash: "a".repeat(64) }],
  questions = [1, 2, 3, 4].map((n) => ({
    questionId: "Q" + n,
    prompt: "Synthetic " + n,
    sources,
  }));
function sample() {
  const answer = (n, text, kind = "text") => ({
    answerId: randomUUID(),
    questionId: "Q" + n,
    text,
    kind,
    savedAt: date,
    grade: null,
  });
  const answers = [
    answer(1, "First actual answer"),
    answer(2, "Written answer with invalid feedback"),
    answer(3, "", "dont_know"),
  ];
  const grade = {
    answerId: answers[0].answerId,
    questionId: "Q1",
    verdict: "correct",
    errorKind: "none",
    feedback: "Valid source-grounded feedback",
    nextPrompt: "What is the condition?",
    sources,
  };
  answers[0].grade = grade;
  return {
    ownerId: owner,
    sessionId: sid,
    revision: randomUUID(),
    mode: "recall",
    source: {
      selection: {
        materialVersionId: mid,
        setId: randomUUID(),
        setRevision: "one",
        questionIds: questions.map((q) => q.questionId),
      },
      questions,
      fingerprint: "b".repeat(64),
    },
    answers,
    job: {
      operationId: randomUUID(),
      attemptId: randomUUID(),
      requestHash: "c".repeat(64),
      state: "complete",
      delivery: "returned",
      answerIds: answers.slice(0, 2).map((a) => a.answerId),
      validatedGrade: {
        schemaVersion: "unnc-private-grade-v1",
        items: [grade],
        failures: [
          {
            answerId: answers[1].answerId,
            questionId: "Q2",
            reason: "invalid",
          },
        ],
      },
    },
    state: "active",
    createdAt: date,
    updatedAt: date,
    archivedAt: null,
    retentionUntil: null,
  };
}
const validate = (s) =>
  validatedLearningSession(
    { contractVersion: "unnc-stage2-v1", session: s },
    owner,
    sid,
  );
test("one invalid item remains written/ungraded, valid sibling and distinct choices survive every projection", () => {
  const s = validate(sample()),
    report = gradingReport(s);
  assert.ok(cachedGradingReport({ [sid]: report }, owner, sid));
  assert.equal(reportProgress(report).phase, "partial");
  assert.equal(learningProgress(s).phase, "partial");
  assert.equal(learningHistoryStatus(s), "partial");
  const overview = reportOverview(report);
  assert.equal(overview.graded, 1);
  assert.equal(
    overview.rows[1].answer.text,
    "Written answer with invalid feedback",
  );
  assert.equal(overview.rows[1].answer.grade, null);
  assert.equal(overview.rows[2].answer.kind, "dont_know");
  assert.equal(overview.rows[3].answer, undefined);
});
test("format issues, a valid sibling, a choice and a blank agree across report and history", () => {
  const s = sample();
  const second = s.answers[1];
  second.grade = {
    ...s.answers[0].grade,
    answerId: second.answerId,
    questionId: second.questionId,
    formatIssues: [{ field: "other", raw: "SYNTHETIC", truncated: false }],
  };
  s.job.validatedGrade.items.push(second.grade);
  delete s.job.validatedGrade.failures;
  const validated = validate(s);
  const overview = reportOverview(gradingReport(validated));
  assert.deepEqual(learningAnswerCounts(validated), {
    answeredQuestions: 2,
    gradedQuestions: 1,
    incorrectQuestions: 0,
    dontKnowQuestions: 1,
    totalQuestions: 4,
    hasFeedback: false,
  });
  assert.equal(overview.graded, 1);
  assert.equal(learningHistoryStatus(validated), "partial");
  assert.equal(learningProgress(validated).phase, "partial");
  const invalid = learningEvidence([validated]).find(
    (e) => e.answerId === second.answerId,
  );
  assert.equal(invalid.state, "unknown");
  assert.equal(invalid.verdict, null);
  assert.equal(invalid.feedback, null);
  assert.equal(overview.rows[1].answer.answerId, second.answerId);
  assert.equal(overview.rows[1].answer.text, second.text);
  assert.deepEqual(overview.gaps, []);
});
test("all invalid processing never becomes all feedback complete and keeps every original answer", () => {
  const s = sample();
  s.answers[0].grade = null;
  s.job.validatedGrade.items = [];
  s.job.validatedGrade.failures = s.answers.slice(0, 2).map((a) => ({
    answerId: a.answerId,
    questionId: a.questionId,
    reason: "invalid",
  }));
  validate(s);
  const report = gradingReport(s);
  assert.equal(reportOverview(report).graded, 0);
  assert.equal(reportProgress(report).phase, "partial");
  assert.match(reportProgress(report).title, /暂无有效/);
  assert.equal(learningHistoryStatus(s), "failed");
  assert.equal(s.answers[1].text, "Written answer with invalid feedback");
});
test("all dont know is saved choice, not an answered/correct exercise or an AI completion", () => {
  const s = sample();
  s.job = null;
  s.answers = questions.map((q) => ({
    answerId: randomUUID(),
    questionId: q.questionId,
    text: "",
    kind: "dont_know",
    savedAt: date,
    grade: null,
  }));
  validate(s);
  const report = gradingReport(s);
  assert.equal(allQuestionsAnswered(s), false);
  assert.equal(nextSavedQuestion(s), -1);
  assert.equal(learningHistoryStatus(s), "not_known");
  assert.equal(learningContinuation(s).actionLabel, "查看本轮结果");
  assert.equal(reportOverview(report).graded, 0);
  assert.equal(reportProgress(report).phase, "incomplete");
  assert.ok(cachedGradingReport({ [sid]: report }, owner, sid));
});
test("a prior failed feedback does not relabel later dont-know choices as current grading failures", () => {
  const s = sample();
  const oldItems = structuredClone(s.job.validatedGrade);
  s.answers.push(
    ...questions.map((q) => ({
      answerId: randomUUID(),
      questionId: q.questionId,
      text: "",
      kind: "dont_know",
      savedAt: date,
      grade: null,
    })),
  );
  validate(s);
  assert.equal(learningHistoryStatus(s), "not_known");
  assert.deepEqual(s.job.validatedGrade, oldItems);
  assert.equal(s.answers[1].text, "Written answer with invalid feedback");
});
test("blank text is readable without feedback and cannot be accepted as a graded or failed-written answer", () => {
  const s = sample();
  s.answers[0].text = "";
  assert.throws(() => validate(s));
  assert.equal(
    cachedGradingReport({ [sid]: gradingReport(s) }, owner, sid),
    null,
  );
  const failed = sample();
  failed.answers[1].text = "";
  assert.throws(() => validate(failed));
  assert.equal(
    cachedGradingReport({ [sid]: gradingReport(failed) }, owner, sid),
    null,
  );
  const blank = sample();
  blank.job = null;
  blank.answers = [{ ...blank.answers[1], text: "", grade: null }];
  validate(blank);
  assert.ok(cachedGradingReport({ [sid]: gradingReport(blank) }, owner, sid));
});
for (const fault of [
  "duplicate",
  "foreign",
  "wrong-question",
  "uncovered",
  "dont-know-grade",
])
  test("partial DTO rejects " + fault, () => {
    const s = sample();
    if (fault === "duplicate")
      s.job.validatedGrade.failures[0].answerId = s.answers[0].answerId;
    if (fault === "foreign")
      s.job.validatedGrade.failures[0].answerId = randomUUID();
    if (fault === "wrong-question")
      s.job.validatedGrade.failures[0].questionId = "Q1";
    if (fault === "uncovered") delete s.job.validatedGrade.failures;
    if (fault === "dont-know-grade") {
      s.answers[0].kind = "dont_know";
      s.answers[0].text = "";
    }
    assert.throws(() => validate(s));
  });
test("explicit retry targeting only an unresolved question does not erase a valid sibling feedback", () => {
  const s = sample(),
    original = s.answers[0].grade;
  const retryGrade = {
    ...original,
    answerId: s.answers[1].answerId,
    questionId: "Q2",
    feedback: "Second verified feedback",
  };
  s.answers[1].grade = retryGrade;
  s.job.answerIds = [s.answers[1].answerId];
  s.job.validatedGrade = {
    schemaVersion: "unnc-private-grade-v1",
    items: [retryGrade],
  };
  validate(s);
  const report = gradingReport(s);
  assert.equal(
    reportAnswer(report, report.questions[0]).grade.feedback,
    original.feedback,
  );
  assert.equal(reportOverview(report).graded, 2);
  assert.equal(reportProgress(report).phase, "partial");
});
