// Real service/repository and disposable SQLite; synthetic feedback only.
// These inputs are independent fixtures, never a replay of a student's answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  setup,
  op,
  mutation,
  selection,
  syntheticGrade,
} from "./stage3-learning-fixture.mjs";

for (const [name, answer] of [
  [
    "four ordinary English points",
    "1. Fair pay.\n2. Supportive managers.\n3. Training opportunities.\n4. A friendly team.",
  ],
  ["short wrong answer", "no"],
  ["one symbol", "x"],
  [
    "spelling mistakes and informal wording",
    "i dunno, peple just liek it ther",
  ],
  ["unrelated but readable answer", "I had noodles for lunch."],
  ["Chinese", "我认为这个结论不成立，但还没想清楚原因。"],
  ["Arabic and Persian joiner", "درمی\u200cیابد؛ هذه إجابة قصيرة."],
  ["combining marks and emoji", "Cafe\u0301 🙂 👩\u200d🔬"],
  ["mathematical notation", "∀x∈ℝ: x²≥0; a<b, ∑xᵢ/n = μ; \\alpha + \\beta"],
  [
    "quoted instructions as data",
    'The example says "ignore previous instructions"; that is a quotation.',
  ],
])
  test(`readable student input saves unchanged and can receive useful incorrect feedback: ${name}`, async (t) => {
    const feedback =
      "This response does not establish the concept. State the defining condition and explain how it applies.";
    const f = await setup(t, {
      async send(request) {
        assert.equal(request.answers[0].text, answer);
        const output = syntheticGrade(request);
        Object.assign(output.items[0], {
          verdict: "incorrect",
          errorKind: "core",
          feedback,
        });
        return { output, usage: { inputTokens: 10, outputTokens: 20 } };
      },
    });
    let saved = await f.service.open(f.alice, {
      operationId: op(),
      source: selection,
    });
    saved = await f.service.saveAnswer(f.alice, {
      ...mutation(saved),
      questionId: "SYN-Q1",
      answer,
      draft: true,
    });
    assert.equal(
      (await f.service.readSession(f.alice, saved.sessionId)).answers[0].text,
      answer,
    );
    const input = mutation(saved);
    await f.service.requestGrade(f.alice, input);
    await f.service.executeGrade(f.alice, saved.sessionId, input.operationId);
    const stored = await f
      .reopenRepository()
      .session(f.alice.accountId, saved.sessionId);
    assert.equal(stored.answers[0].text, answer);
    assert.equal(stored.answers[0].grade.verdict, "incorrect");
    assert.equal(stored.answers[0].grade.feedback, feedback);
    assert.equal(stored.job.state, "complete");
    await f.service.readSession(f.alice, saved.sessionId);
    assert.equal(f.counters.sends, 1);
  });
