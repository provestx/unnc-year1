import { test } from "node:test";
import assert from "node:assert/strict";
import {
  setup,
  op,
  selection,
  initialSet,
  mutation,
  syntheticGrade,
} from "./stage3-learning-fixture.mjs";

test("one user action grades the full round, skips dont-know and does not resend completed work", async (t) => {
  const sent = [];
  const f = await setup(t, {
    async send(request) {
      sent.push(request.answers.map((answer) => answer.answerId));
      return {
        output: syntheticGrade(request),
        usage: { inputTokens: 10, outputTokens: 20 },
      };
    },
  });
  const set = structuredClone(initialSet);
  set.questions = Array.from({ length: 20 }, (_, i) => ({
    ...structuredClone(initialSet.questions[0]),
    questionId: `SYN-BATCH-${i + 1}`,
    prompt: `Synthetic question ${i + 1}?`,
  }));
  f.source(set);
  let current = await f.service.open(f.alice, {
    operationId: op(),
    source: {
      ...selection,
      questionIds: set.questions.map((q) => q.questionId),
    },
  });
  for (let i = 0; i < set.questions.length; i++) {
    current = await f.service.saveAnswer(f.alice, {
      ...mutation(current),
      questionId: set.questions[i].questionId,
      answer:
        i === 19
          ? ""
          : i === 0
            ? "synthetic formula \\alpha + x"
            : `synthetic answer ${i}`,
      draft: true,
      ...(i === 19 ? { answerKind: "dont_know" } : {}),
    });
  }
  const first = mutation(current);
  const queued = await f.service.requestGrade(f.alice, first);
  let session = await f.service.readSession(f.alice, queued.sessionId);
  assert.equal(session.job.answerIds.length, 19);
  await f.service.executeGrade(f.alice, queued.sessionId, first.operationId);
  session = await f.service.readSession(f.alice, queued.sessionId);
  assert.equal(session.answers.filter((a) => a.grade).length, 19);
  assert.equal(session.answers.filter((a) => a.kind === "dont_know").length, 1);
  await f.service.executeGrade(f.alice, queued.sessionId, first.operationId);
  assert.equal(sent.length, 1);
  await assert.rejects(f.service.requestGrade(f.alice, mutation(session)), {
    code: "INVALID_INPUT",
  });
  assert.equal(sent[0].length, 19);
  assert.equal(sent.length, 1);
  assert.equal(session.answers[19].kind, "dont_know");
});
