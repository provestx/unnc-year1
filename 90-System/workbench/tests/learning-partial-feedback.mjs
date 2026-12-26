// Real validator + service/repository/SQLite. Synthetic data and offline model only.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  setup,
  code,
  op,
  selection,
  initialSet,
  mutation,
  syntheticGrade,
  rejects,
} from "./stage3-learning-fixture.mjs";
const makeRequest = () => ({
  source: { questions: structuredClone(initialSet.questions) },
  answers: initialSet.questions.map((q) => ({
    answerId: op(),
    questionId: q.questionId,
    text: "SYNTHETIC_WRITTEN_ANSWER_" + q.questionId,
    savedAt: "2026-10-28T10:00:00.000Z",
    grade: null,
  })),
});
for (const [name, corrupt, reason] of [
  ["empty feedback", (v) => (v.items[0].feedback = ""), "invalid"],
  ["missing item", (v) => v.items.shift(), "missing"],
  [
    "duplicate answer",
    (v) => v.items.push(structuredClone(v.items[0])),
    "duplicate",
  ],
  ["wrong question", (v) => (v.items[0].questionId = "SYN-Q2"), "mismatch"],
  ["foreign answer", (v) => (v.items[0].answerId = op()), "mismatch"],
  [
    "forged source",
    (v) => (v.items[0].sources[0].excerptHash = "a".repeat(64)),
    "invalid",
  ],
  ["bad verdict relation", (v) => (v.items[0].errorKind = "core"), "invalid"],
  ["extra score", (v) => (v.items[0].score = 100), "invalid"],
  [
    "hidden control",
    (v) => (v.items[0].feedback = "Synthetic\u0000control"),
    "invalid",
  ],
])
  test(`recall isolates ${name} without discarding another valid answer`, async () => {
    const request = makeRequest(),
      value = syntheticGrade(request);
    corrupt(value);
    const before = structuredClone(value);
    const grade = await code.strictGradeValidator.validate(value, request);
    assert.equal(grade.items.length, 1);
    assert.equal(grade.items[0].answerId, request.answers[1].answerId);
    assert.deepEqual(
      grade.failures.map(({ answerId, questionId, reason }) => ({
        answerId,
        questionId,
        reason,
      })),
      [{ answerId: request.answers[0].answerId, questionId: "SYN-Q1", reason }],
    );
    if (reason === "invalid") {
      assert.equal(typeof grade.failures[0].formatRaw, "string");
      assert.ok(grade.failures[0].formatRaw.length <= 4000);
    }
    assert.deepEqual(value, before);
    assert.equal(request.answers[0].text, "SYNTHETIC_WRITTEN_ANSWER_SYN-Q1");
    assert.deepEqual(
      await code.strictGradeValidator.validate(grade, request),
      grade,
      "normalized durable grade is idempotent",
    );
  });
test("recall requires the complete exact source references, including unit presence", async () => {
  const request = makeRequest();
  request.source.questions[0].sources.push({
    page: 3,
    excerptHash: "3".repeat(64),
    unit: "page",
  });
  const value = syntheticGrade(request);
  value.items[0].sources.pop();
  const grade = await code.strictGradeValidator.validate(value, request);
  assert.equal(grade.items.length, 1);
  assert.equal(grade.failures[0].reason, "invalid");
});
for (const value of [
  null,
  [],
  { items: [] },
  { schemaVersion: "wrong", items: [] },
  { schemaVersion: "unnc-private-grade-v1", items: "not-array" },
  { schemaVersion: "unnc-private-grade-v1", items: [], unexpected: true },
])
  test(
    "unparseable root never becomes a successful per-question result " +
      JSON.stringify(value),
    async () => {
      const request = makeRequest();
      const grade = await code.strictGradeValidator.validate(value, request);
      assert.deepEqual(grade.items, []);
      assert.deepEqual(
        grade.failures.map(({ answerId, questionId, reason }) => ({
          answerId,
          questionId,
          reason,
        })),
        request.answers.map(({ answerId, questionId }) => ({
          answerId,
          questionId,
          reason: "missing",
        })),
      );
      if (grade.formatUnmatched) {
        assert.equal(typeof grade.formatUnmatched.raw, "string");
        assert.ok(grade.formatUnmatched.raw.length <= 4000);
      }
      assert.deepEqual(
        await code.strictGradeValidator.validate(grade, request),
        grade,
      );
    },
  );
test("parseable empty output records missing feedback for every target and no verdicts", async () => {
  const request = makeRequest(),
    grade = await code.strictGradeValidator.validate(
      { schemaVersion: "unnc-private-grade-v1", items: [] },
      request,
    );
  assert.equal(grade.items.length, 0);
  assert.equal(grade.failures.length, 2);
  assert.ok(grade.failures.every((v) => v.reason === "missing"));
});
test("guided invalid feedback remains strict rather than becoming partial recall", async () => {
  const request = makeRequest();
  request.answers = request.answers.slice(0, 1);
  request.guided = {
    questionId: "SYN-Q1",
    prompt: "Which synthetic condition?",
    basis: { sessionId: op(), answerId: op() },
    state: "answering",
  };
  const value = syntheticGrade(request);
  value.items[0].keyPoints = ["Synthetic grounded point"];
  assert.equal(
    (await code.strictGradeValidator.validate(value, request)).items.length,
    1,
  );
  value.items[0].sources[0].page = 99;
  await rejects(
    code.strictGradeValidator.validate(value, request),
    "UNSAFE_OUTPUT",
  );
});
async function open(f) {
  return f.service.open(f.alice, { operationId: op(), source: selection });
}
async function save(f, current, questionId, answer, answerKind) {
  return f.service.saveAnswer(f.alice, {
    ...mutation(current),
    questionId,
    answer,
    draft: true,
    ...(answerKind ? { answerKind } : {}),
  });
}
test("SQLite keeps valid feedback and original bad-target answer through partial completion and readback", async (t) => {
  const f = await setup(t, {
    async send(request) {
      const output = syntheticGrade(request);
      output.items[0].feedback = "";
      return { output, usage: { inputTokens: 10, outputTokens: 20 } };
    },
  });
  let current = await open(f);
  current = await save(f, current, "SYN-Q1", "ORIGINAL_WRITTEN_ONE");
  current = await save(f, current, "SYN-Q2", "ORIGINAL_WRITTEN_TWO");
  const input = mutation(current),
    receipt = await f.service.requestGrade(f.alice, input);
  await f.service.executeGrade(f.alice, receipt.sessionId, input.operationId);
  const persisted = await f.service.readSession(f.alice, receipt.sessionId);
  assert.equal(persisted.job.state, "complete");
  assert.equal(persisted.answers[0].text, "ORIGINAL_WRITTEN_ONE");
  assert.equal(persisted.answers[0].grade, null);
  assert.ok(persisted.answers[1].grade);
  assert.equal(persisted.job.validatedGrade.failures.length, 1);
  assert.equal(f.counters.sends, 1);
  const reopened = f.reopenRepository();
  assert.deepEqual(
    await reopened.session(persisted.ownerId, persisted.sessionId),
    await f.repository.session(persisted.ownerId, persisted.sessionId),
  );
  const snapshots = await reopened.historySummaries(
    persisted.ownerId,
    100,
    "practice",
  );
  assert.equal(snapshots[0].answeredQuestions, 2);
  assert.equal(snapshots[0].gradedQuestions, 1);
  assert.equal(snapshots[0].dontKnowQuestions, 0);
  await f.service.applyValidatedGrade(
    f.alice,
    receipt.sessionId,
    input.operationId,
  );
  assert.equal(f.counters.sends, 1, "read/recovery never resends model");
});
test("SQLite distinguishes dont_know from text, switches choices and restores the original operation", async (t) => {
  const f = await setup(t);
  let current = await open(f);
  const input = {
    ...mutation(current),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  };
  current = await f.service.saveAnswer(f.alice, input);
  assert.deepEqual(await f.service.saveAnswer(f.alice, input), current);
  let persisted = await f.service.readSession(f.alice, current.sessionId);
  assert.equal(persisted.answers.length, 1);
  assert.equal(persisted.answers[0].kind, "dont_know");
  assert.equal(persisted.answers[0].text, "");
  assert.equal(persisted.answers[0].grade, null);
  const evidence = persisted.answers[0];
  current = await save(f, current, "SYN-Q1", "ACTUAL_NEW_ANSWER", "text");
  persisted = await f.service.readSession(f.alice, current.sessionId);
  // The first explicit choice can already be linked to a scheduled review.
  // Only the new unsubmitted text is a replaceable draft.
  assert.equal(persisted.answers.length, 2);
  assert.deepEqual(persisted.answers[0], evidence);
  assert.equal(persisted.answers.at(-1).kind, "text");
  assert.equal(persisted.answers.at(-1).text, "ACTUAL_NEW_ANSWER");
  current = await save(f, current, "SYN-Q1", "", "dont_know");
  persisted = await f.service.readSession(f.alice, current.sessionId);
  assert.equal(persisted.answers.length, 2);
  assert.deepEqual(persisted.answers[0], evidence);
  assert.notEqual(persisted.answers.at(-1).answerId, evidence.answerId);
  assert.equal(persisted.answers.at(-1).kind, "dont_know");
  assert.equal(persisted.answers.at(-1).text, "");
  const [summary] = await f.repository.historySummaries(persisted.ownerId, 50);
  assert.equal(summary.dontKnowQuestions, 1);
  assert.equal(summary.answeredQuestions, 0);
  assert.equal(f.counters.sends, 0);
});
test("all dont_know or empty responses never create a billable job or fake answered counts", async (t) => {
  const f = await setup(t);
  let current = await open(f);
  current = await save(f, current, "SYN-Q1", "", "dont_know");
  current = await save(f, current, "SYN-Q2", "", "dont_know");
  await rejects(
    f.service.requestGrade(f.alice, mutation(current)),
    "INVALID_INPUT",
  );
  let persisted = await f.service.readSession(f.alice, current.sessionId);
  assert.equal(persisted.job, null);
  assert.equal(f.counters.sends, 0);
  assert.equal(f.counters.reserves, 0);
  let snapshots = await f.repository.historySummaries(
    persisted.ownerId,
    100,
    "practice",
  );
  assert.equal(snapshots[0].answeredQuestions, 0);
  assert.equal(snapshots[0].dontKnowQuestions, 2);
  assert.equal(snapshots[0].gradedQuestions, 0);
  current = await save(f, current, "SYN-Q1", "", "text");
  current = await save(f, current, "SYN-Q2", "", "text");
  await rejects(
    f.service.requestGrade(f.alice, mutation(current)),
    "INVALID_INPUT",
  );
  persisted = await f.service.readSession(f.alice, current.sessionId);
  assert.equal(persisted.job, null);
  assert.equal(f.counters.reserves, 0);
});
test("mixed text and dont_know grades only the real written answer; an untouched empty question does not block it", async (t) => {
  let sent = [];
  const f = await setup(t, {
    async send(request) {
      sent.push(structuredClone(request.answers));
      return {
        output: syntheticGrade(request),
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  });
  let current = await open(f);
  current = await save(f, current, "SYN-Q1", "ONE_WRITTEN_ANSWER", "text");
  current = await save(f, current, "SYN-Q2", "", "dont_know");
  const input = mutation(current),
    receipt = await f.service.requestGrade(f.alice, input);
  await f.service.executeGrade(f.alice, receipt.sessionId, input.operationId);
  let persisted = await f.service.readSession(f.alice, current.sessionId);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].length, 1);
  assert.equal(sent[0][0].questionId, "SYN-Q1");
  assert.equal(persisted.answers[1].kind, "dont_know");
  assert.equal(persisted.answers[1].grade, null);
  current = await open(f);
  current = await save(f, current, "SYN-Q1", "ONLY_WRITTEN_ANSWER");
  const next = mutation(current),
    other = await f.service.requestGrade(f.alice, next);
  await f.service.executeGrade(f.alice, other.sessionId, next.operationId);
  persisted = await f.service.readSession(f.alice, other.sessionId);
  assert.equal(persisted.answers.length, 1);
  assert.ok(persisted.answers[0].grade);
  assert.equal(sent.length, 2);
});

test("SQLite persists an all-invalid parseable result with zero grades and never silently retries it", async (t) => {
  const f = await setup(t, {
    async send(request) {
      const output = syntheticGrade(request);
      output.items.forEach((item) => (item.feedback = ""));
      return { output, usage: { inputTokens: 1, outputTokens: 1 } };
    },
  });
  let current = await open(f);
  current = await save(f, current, "SYN-Q1", "ORIGINAL_ONE");
  current = await save(f, current, "SYN-Q2", "ORIGINAL_TWO");
  const input = mutation(current),
    receipt = await f.service.requestGrade(f.alice, input);
  await f.service.executeGrade(f.alice, receipt.sessionId, input.operationId);
  const persisted = await f.service.readSession(f.alice, receipt.sessionId);
  assert.equal(persisted.job.state, "complete");
  assert.equal(persisted.job.validatedGrade.items.length, 0);
  assert.equal(persisted.job.validatedGrade.failures.length, 2);
  assert.deepEqual(
    persisted.answers.map((answer) => answer.text),
    ["ORIGINAL_ONE", "ORIGINAL_TWO"],
  );
  assert.ok(persisted.answers.every((answer) => answer.grade === null));
  const snapshot = (
    await f.repository.historySummaries(persisted.ownerId, 100, "practice")
  )[0];
  assert.equal(snapshot.gradedQuestions, 0);
  assert.equal(snapshot.answeredQuestions, 2);
  await f.service.applyValidatedGrade(
    f.alice,
    receipt.sessionId,
    input.operationId,
  );
  assert.equal(f.counters.sends, 1);
  assert.equal(f.counters.reserves, 1);
  assert.equal(f.counters.settlements[0].state, "reported");
});
