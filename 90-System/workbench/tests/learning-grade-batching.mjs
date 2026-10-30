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

test("user-initiated batches preserve answers, skip dont-know and never resend completed work", async (t) => {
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
  set.questions = Array.from({ length: 6 }, (_, i) => ({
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
      answer: i === 5 ? "" : `synthetic answer ${i}`,
      draft: true,
      ...(i === 5 ? { answerKind: "dont_know" } : {}),
    });
  }
  const first = mutation(current);
  const queued = await f.service.requestGrade(f.alice, first);
  let session = await f.service.readSession(f.alice, queued.sessionId);
  assert.equal(session.job.answerIds.length, 4);
  await f.service.executeGrade(f.alice, queued.sessionId, first.operationId);
  session = await f.service.readSession(f.alice, queued.sessionId);
  assert.equal(session.answers.filter((a) => a.grade).length, 4);
  assert.equal(session.answers.filter((a) => a.kind === "dont_know").length, 1);
  await f.service.executeGrade(f.alice, queued.sessionId, first.operationId);
  assert.equal(sent.length, 1);
  const second = mutation(session);
  await f.service.requestGrade(f.alice, second);
  await f.service.executeGrade(f.alice, queued.sessionId, second.operationId);
  session = await f.service.readSession(f.alice, queued.sessionId);
  assert.equal(session.answers.filter((a) => a.grade).length, 5);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].length, 1);
  assert.ok(!sent[0].includes(sent[1][0]));
  assert.equal(session.answers[5].kind, "dont_know");
});
