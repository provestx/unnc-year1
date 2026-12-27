// Offline synthetic integration: real local SQLite, session identity, source
// resolution, CAS repository and budget adapter; no production or model request.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  code,
  setup,
  aliceId,
  initialSet,
  selection,
  op,
  mutation,
  rejects,
  syntheticGrade,
} from "./stage3-learning-fixture.mjs";
const text =
  "Synthetic source: doubling the input doubles the output when the constant is fixed.";
const hash = createHash("sha256").update(text).digest("hex");
const one = { ...selection, questionIds: [initialSet.questions[0].questionId] };
const questionId = one.questionIds[0];
const help = {
  question: "Why must the constant be fixed?",
  excerpt: "when the constant is fixed",
};
const source = () => {
  const set = structuredClone(initialSet);
  set.questions = [set.questions[0]];
  set.questions[0].sources = [{ page: 3, unit: "slide", excerptHash: hash }];
  set.questions[0].sourceText = [{ ...set.questions[0].sources[0], text }];
  return set;
};
function output(request) {
  const result = syntheticGrade(request);
  const item = result.items[0];
  item.nextPrompt = "What needs to stay fixed when the input doubles?";
  if (!request.understanding?.checkPrompt)
    item.understanding = {
      explanation:
        "Synthetic explanation: changing two things prevents this comparison.",
      example:
        "Hypothetical example: at a fixed rate, twice the time yields twice the distance.",
      limitation:
        "Only this supplied synthetic excerpt is confirmed; the example is additional.",
    };
  item.report = {
    missingPoints: [],
    allPoints: ["Must never become independent evidence"],
  };
  return result;
}
async function fixture(t, options = {}) {
  const requests = [];
  const f = await setup(t, {
    ...options,
    send:
      options.send ??
      (async (request) => {
        requests.push(structuredClone(request));
        return {
          output: output(request),
          usage: { inputTokens: 20, outputTokens: 30 },
        };
      }),
  });
  f.source(source(), aliceId);
  return { ...f, requests };
}
const open = (f) =>
  f.service.open(f.alice, {
    operationId: op(),
    mode: "understanding",
    source: one,
    understanding: help,
  });
async function prepare(f) {
  const opened = await open(f);
  return f.service.saveAnswer(f.alice, {
    ...mutation(opened),
    questionId,
    answer: help.question,
  });
}
async function grade(f, saved, failure) {
  const input = mutation(saved);
  const queued = await f.service.requestGrade(f.alice, input);
  const execution = f.service.executeGrade(
    f.alice,
    queued.sessionId,
    input.operationId,
  );
  if (failure) await rejects(execution, failure);
  else await execution;
  return f.service.readSession(f.alice, queued.sessionId);
}
test("explanation and assisted check preserve original evidence without independent reports", async (t) => {
  const f = await fixture(t);
  const explained = await grade(f, await prepare(f));
  assert.equal(explained.mode, "understanding");
  assert.equal(explained.answers[0].text, help.question);
  assert.equal(
    explained.answers[0].grade.verdict,
    "incorrect",
    "a help request is not a passing answer",
  );
  assert.equal(explained.answers[0].grade.report, undefined);
  assert.deepEqual(
    explained.answers[0].grade.sources,
    source().questions[0].sources,
  );
  assert.equal(
    explained.understanding.checkPrompt,
    explained.answers[0].grade.nextPrompt,
  );
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(explained),
    questionId,
    answer: "The constant must stay fixed.",
  });
  const checked = await grade(f, saved);
  assert.equal(checked.answers.length, 2);
  assert.deepEqual(
    checked.answers[0],
    explained.answers[0],
    "explanation is immutable evidence",
  );
  assert.equal(checked.answers[1].grade.verdict, "correct");
  assert.equal(checked.answers[1].grade.report, undefined);
  assert.equal(checked.answers[1].grade.understanding, undefined);
  assert.equal(
    f.requests[1].understanding.checkPrompt,
    explained.understanding.checkPrompt,
  );
  assert.equal(
    f.counters.reserves,
    2,
    "both calls use the existing shared budget adapter",
  );
  assert.equal(f.counters.sendPermissions, 2);
  assert.equal((await f.service.readHistory(f.alice)).length, 0);
  assert.equal(
    (await f.service.readHistory(f.alice, 50, true, true)).length,
    1,
  );
  assert.equal((await f.repository.monitoringSessions(aliceId, 100)).length, 0);
  assert.equal((await f.service.readFollowups(f.alice)).length, 0);
  await rejects(
    f.service.reviewSelection(f.alice, checked.answers[1].answerId),
    "SOURCE_UNAVAILABLE",
    403,
  );
  await rejects(
    f.service.readSession(f.bob, checked.sessionId),
    "NOT_FOUND",
    404,
  );
});

for (const question of ["Why is this fixed?", "为什么需要固定？"]) {
  test(`question punctuation survives understanding grading: ${question}`, async (t) => {
    const f = await fixture(t);
    const questionSource = source();
    questionSource.questions[0].prompt = question;
    f.source(questionSource, aliceId);
    const opened = await f.service.open(f.alice, {
      operationId: op(),
      mode: "understanding",
      source: one,
      understanding: { question, excerpt: help.excerpt },
    });
    const saved = await f.service.saveAnswer(f.alice, {
      ...mutation(opened),
      questionId,
      answer: question,
    });
    const completed = await grade(f, saved);
    assert.equal(completed.answers[0].text, question);
    assert.equal(completed.understanding.question, question);
    assert.ok(completed.answers[0].grade.understanding.explanation);
    assert.equal(f.requests[0].understanding.question, question);
    assert.equal(f.requests[0].source.questions[0].prompt, question);
    assert.equal(f.counters.sends, 1);
  });

  test(`question punctuation survives recall grading: ${question}`, async (t) => {
    const f = await fixture(t, {
      send: async (request) => ({
        output: syntheticGrade(request),
        usage: { inputTokens: 20, outputTokens: 30 },
      }),
    });
    const questionSource = source();
    questionSource.questions[0].prompt = question;
    f.source(questionSource, aliceId);
    const opened = await f.service.open(f.alice, {
      operationId: op(),
      source: one,
    });
    const saved = await f.service.saveAnswer(f.alice, {
      ...mutation(opened),
      questionId,
      answer: "Synthetic answer?",
    });
    const completed = await grade(f, saved);
    assert.equal(completed.source.questions[0].prompt, question);
    assert.equal(completed.answers[0].text, "Synthetic answer?");
    assert.equal(completed.answers[0].grade.verdict, "correct");
    assert.equal(f.counters.sends, 1);
  });
}
test("an admission cannot forge a page, excerpt, check prompt or cross-material selection", async (t) => {
  const f = await fixture(t);
  await rejects(
    f.service.open(f.alice, {
      operationId: op(),
      mode: "understanding",
      source: one,
      understanding: { ...help, excerpt: "text from another document" },
    }),
    "SOURCE_UNAVAILABLE",
  );
  await rejects(
    f.service.open(f.alice, {
      operationId: op(),
      mode: "understanding",
      source: one,
      understanding: { ...help, checkPrompt: "Fake check?" },
    }),
    "INVALID_INPUT",
  );
  await rejects(
    f.service.open(f.alice, {
      operationId: op(),
      mode: "recall",
      source: one,
      understanding: help,
    }),
    "INVALID_INPUT",
  );
  await rejects(
    f.service.open(f.alice, {
      operationId: op(),
      mode: "understanding",
      source: selection,
      understanding: help,
    }),
    "INVALID_INPUT",
  );
  const unavailable = source();
  delete unavailable.questions[0].sourceText;
  f.source(unavailable);
  await rejects(open(f), "SOURCE_UNAVAILABLE");
  assert.equal(f.counters.sends, 0);
});
test("duplicate execution and response recovery never send another paid request", async (t) => {
  const f = await fixture(t);
  const saved = await prepare(f),
    input = mutation(saved);
  const queued = await f.service.requestGrade(f.alice, input);
  await Promise.allSettled([
    f.service.executeGrade(f.alice, queued.sessionId, input.operationId),
    f.service.executeGrade(f.alice, queued.sessionId, input.operationId),
  ]);
  await f.service.executeGrade(f.alice, queued.sessionId, input.operationId);
  await f.service.requestGrade(f.alice, input);
  assert.equal(f.counters.sends, 1);
  assert.equal(f.counters.reserves, 1);
  assert.equal(
    (await f.service.readSession(f.alice, queued.sessionId)).job.state,
    "complete",
  );
});
test("uncertain delivery keeps the request, money reservation and inputs; it cannot resend", async (t) => {
  const f = await fixture(t, {
    send: async () => {
      throw new Error("synthetic transport uncertainty");
    },
  });
  const saved = await prepare(f),
    input = mutation(saved);
  const queued = await f.service.requestGrade(f.alice, input);
  await rejects(
    f.service.executeGrade(f.alice, queued.sessionId, input.operationId),
    "GRADE_UNCERTAIN",
  );
  const current = await f.service.readSession(f.alice, queued.sessionId);
  assert.equal(current.job.state, "unknown");
  assert.equal(current.answers[0].text, help.question);
  assert.deepEqual(current.understanding, help);
  await rejects(
    f.service.requestGrade(f.alice, mutation(current)),
    "GRADE_UNCERTAIN",
  );
  await rejects(
    f.service.saveAnswer(f.alice, {
      ...mutation(current),
      questionId,
      answer: "new answer",
    }),
    "REVISION_CONFLICT",
  );
  await f.service.executeGrade(f.alice, queued.sessionId, input.operationId);
  assert.equal(f.counters.sends, 1);
  assert.equal(f.counters.settlements.at(-1).state, "unknown");
});
test("budget rejection and source revocation retain the question without a model send", async (t) => {
  const f = await fixture(t, {
    reserve: async () => {
      throw new code.LearningError("UNAVAILABLE", 503);
    },
  });
  const saved = await prepare(f);
  const current = await grade(f, saved, "UNAVAILABLE");
  assert.equal(current.answers[0].text, help.question);
  assert.equal(f.counters.sends, 0);
  assert.notEqual(current.job.state, "complete");
  const g = await fixture(t);
  const input = mutation(await prepare(g)),
    queued = await g.service.requestGrade(g.alice, input);
  g.sql
    .prepare("UPDATE fixture_learning_sources SET eligible=0 WHERE owner_id=?")
    .run(aliceId);
  await rejects(
    g.service.executeGrade(g.alice, queued.sessionId, input.operationId),
    "SOURCE_UNAVAILABLE",
  );
  assert.equal(g.counters.sends, 0);
  assert.equal(
    (await g.repository.session(aliceId, queued.sessionId)).answers[0].text,
    help.question,
  );
});
test("one understanding question can carry a response instruction through a saved check", async (t) => {
  for (const prompt of [
    "当输入翻倍时，哪个量必须保持不变？请结合资料用一句话说明。",
    "Which quantity must stay fixed?\nUse the supplied example.",
    "哪一个条件必须固定？（请用自己的话回答）",
    "Which condition stays fixed? Format your answer: one sentence.",
    "哪个量不变？1.5 倍时也请举例。",
    "哪一项是正确答案？A. 输入量 B. 常数 C. 输出量。请说明理由。",
    "答案是什么？请参考示例，用 $y=kx$ 说明。",
    "正确答案是 A 还是 B？请用一句话说明理由。",
    "Which answer is correct? Explain using the example, e.g. $x=2$.",
    "Which quantity stays fixed in $y=kx$? Use $x=1$ and $x=2$ as examples.",
    "哪个条件不变？请按此格式写出答案：选项和一句理由。",
    "What stays fixed?" + " ".repeat(571) + "Use a graph.",
    "  需要保持哪些条件？请参照图中的数字回答。\n",
  ]) {
    const requests = [];
    const f = await fixture(t, {
      send: async (request) => {
        requests.push(structuredClone(request));
        const result = output(request);
        if (!request.understanding.checkPrompt)
          result.items[0].nextPrompt = prompt;
        return { output: result, usage: { inputTokens: 10, outputTokens: 20 } };
      },
    });
    const explained = await grade(f, await prepare(f));
    assert.equal(explained.understanding.checkPrompt, prompt.trim());
    assert.equal(explained.answers[0].grade.nextPrompt, prompt.trim());
    assert.deepEqual(explained.source.questions[0], source().questions[0]);
    const saved = await f.service.saveAnswer(f.alice, {
      ...mutation(explained),
      questionId,
      answer: "The constant must stay fixed.",
    });
    const checked = await grade(f, saved);
    assert.equal(checked.job.state, "complete");
    assert.equal(checked.answers[1].grade.verdict, "correct");
    assert.deepEqual(checked.answers[0], explained.answers[0]);
    assert.equal(requests[1].understanding.checkPrompt, prompt.trim());
    assert.equal(requests.length, 2);
    assert.equal(
      (await f.repository.monitoringSessions(aliceId, 100)).length,
      0,
    );
    assert.equal((await f.service.readFollowups(f.alice)).length, 0);
  }
});

test("an answer inside an understanding check is rejected without losing the original question or blocking a fresh attempt", async (t) => {
  const requests = [];
  const f = await fixture(t, {
    send: async (request) => {
      requests.push(structuredClone(request));
      const result = output(request);
      if (requests.length === 1)
        result.items[0].nextPrompt = "哪个量不变？正确答案是常数。";
      return { output: result, usage: { inputTokens: 10, outputTokens: 20 } };
    },
  });
  const failed = await grade(f, await prepare(f), "UNSAFE_OUTPUT");
  assert.equal(failed.job.state, "failed");
  assert.equal(failed.job.delivery, "returned");
  assert.equal(failed.understanding.checkPrompt, undefined);
  assert.equal(failed.answers[0].grade, null);
  assert.equal(failed.answers[0].text, help.question);
  assert.equal(f.counters.settlements.at(-1).state, "reported");
  assert.equal(requests.length, 1);
  const explained = await grade(f, failed);
  assert.equal(explained.sessionId, failed.sessionId);
  assert.equal(explained.answers[0].answerId, failed.answers[0].answerId);
  assert.equal(requests[1].understanding.checkPrompt, undefined);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(explained),
    questionId,
    answer: "The constant must stay fixed.",
  });
  const checked = await grade(f, saved);
  assert.equal(requests.length, 3);
  assert.equal(
    requests[2].understanding.checkPrompt,
    "What needs to stay fixed when the input doubles?",
  );
  assert.equal(checked.answers[1].grade.verdict, "correct");
  assert.equal((await f.service.readFollowups(f.alice)).length, 0);
});

test("invented citations and malformed explanation are rejected after usage settlement", async (t) => {
  for (const mutate of [
    (r) => {
      r.items[0].sources[0].page = 999;
    },
    (r) => {
      delete r.items[0].understanding;
    },
    ...[
      "First? Second?",
      "哪个条件不变？再试一次?",
      "请考虑原文中的条件。",
      "  ？ 请结合原文回答。",
      "Which quantity? Answer: the constant.",
      "Which quantity? The answer is the constant.",
      "Which quantity? Explain briefly. **Correct answer:** B.",
      "Which quantity? A. Input B. Constant. Solution: B.",
      "参考答案：常数。哪个量不变？",
      "哪个量不变（答案为常数）？",
      "哪个量不变？请先思考，答案：常数。",
      "哪个量不变？A. 输入量 B. 常数（正确答案）",
      "哪个量不变？【答\u200b案】常数。",
      "哪个量不变？\n提示：留意常数。",
      "哪个量不变？1.给出数值。2.说明理由。",
      "第一项是什么？（2）写出另一种方法。",
      "1、写出变量。2、哪个量固定？",
      "哪个量不变？\n1. 写下数值。\n2. 再举一个例子。",
      "Which quantity?\u202eUse a graph.",
      "x".repeat(599) + "?a",
    ].map((prompt) => (r) => {
      r.items[0].nextPrompt = prompt;
    }),
  ]) {
    const f = await fixture(t, {
      send: async (request) => {
        const result = output(request);
        mutate(result);
        return { output: result, usage: { inputTokens: 10, outputTokens: 20 } };
      },
    });
    const current = await grade(f, await prepare(f), "UNSAFE_OUTPUT");
    assert.equal(current.answers[0].grade, null);
    assert.equal(current.job.failureCode, "UNSAFE_OUTPUT");
    assert.equal(f.counters.settlements.at(-1).state, "reported");
  }
});

test("assisted records cannot crowd independent history out of its bounded list", async (t) => {
  const f = await fixture(t);
  const independent = await f.service.open(f.alice, {
    operationId: op(),
    mode: "recall",
    source: one,
  });
  f.advance(1);
  const assisted = await open(f);
  const practiceRows = await f.service.readHistory(f.alice, 1, false);
  const assistedRows = await f.service.readHistory(f.alice, 1, true, true);
  assert.equal(practiceRows[0].sessionId, independent.sessionId);
  assert.equal(assistedRows[0].sessionId, assisted.sessionId);
  assert.equal(assistedRows[0].summary.understandingQuestion, help.question);
  assert.equal(practiceRows[0].summary?.understandingQuestion, undefined);
  assert.equal((await f.service.readHistory(f.bob, 50, true, true)).length, 0);
  assert.equal(
    (await f.repository.historySummaries(aliceId, 1, "practice"))[0].entry
      .sessionId,
    independent.sessionId,
  );
  assert.equal(f.counters.sends, 0);
});

test("cross-line selections tolerate whitespace but reject different source text", async (t) => {
  const f = await fixture(t);
  const set = source();
  set.questions[0].sourceText[0].text =
    "Synthetic source: doubling\r\n  the input\t doubles the output.";
  const revisedHash = createHash("sha256")
    .update(set.questions[0].sourceText[0].text)
    .digest("hex");
  set.questions[0].sources[0].excerptHash = revisedHash;
  set.questions[0].sourceText[0].excerptHash = revisedHash;
  f.source(set, aliceId);
  const admitted = await f.service.open(f.alice, {
    operationId: op(),
    mode: "understanding",
    source: one,
    understanding: { question: "Why?", excerpt: "doubling the input doubles" },
  });
  assert.equal(
    (await f.service.readSession(f.alice, admitted.sessionId)).understanding
      .excerpt,
    "doubling the input doubles",
  );
  await rejects(
    f.service.open(f.alice, {
      operationId: op(),
      mode: "understanding",
      source: one,
      understanding: { question: "Why?", excerpt: "doubling the output" },
    }),
    "SOURCE_UNAVAILABLE",
  );
});

test("a follow-up opens a new explanation and is never graded as a check answer", async (t) => {
  const f = await fixture(t);
  const first = await grade(f, await prepare(f));
  const followup = "Why does that condition matter?";
  const next = await f.service.open(f.alice, {
    operationId: op(),
    mode: "understanding",
    source: one,
    understanding: { question: followup, excerpt: help.excerpt },
  });
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(next),
    questionId,
    answer: followup,
  });
  const explained = await grade(f, saved);
  assert.notEqual(explained.sessionId, first.sessionId);
  assert.equal(f.requests[1].understanding.checkPrompt, undefined);
  assert.equal(explained.answers[0].text, followup);
  assert.ok(explained.answers[0].grade.understanding);
  assert.equal(
    (await f.service.readSession(f.alice, first.sessionId)).answers.length,
    1,
  );
});

test("explanations allow longer derivations and an omitted example", async (t) => {
  const f = await fixture(t, {
    send: async (request) => {
      const result = output(request);
      result.items[0].understanding.explanation = "x".repeat(1800);
      delete result.items[0].understanding.example;
      return { output: result, usage: { inputTokens: 10, outputTokens: 20 } };
    },
  });
  const result = await grade(f, await prepare(f));
  assert.equal(result.answers[0].grade.understanding.explanation.length, 1800);
  assert.equal(result.answers[0].grade.understanding.example, undefined);
});

test("multiple assisted answers remain available in order with their feedback", async (t) => {
  const f = await fixture(t);
  const first = await grade(f, await prepare(f));
  const oneAnswer = await f.service.saveAnswer(f.alice, {
    ...mutation(first),
    questionId,
    answer: "First attempt",
  });
  const checked = await grade(f, oneAnswer);
  const twoAnswer = await f.service.saveAnswer(f.alice, {
    ...mutation(checked),
    questionId,
    answer: "Second attempt",
  });
  const final = await grade(f, twoAnswer);
  assert.deepEqual(
    final.answers.slice(1).map((a) => a.text),
    ["First attempt", "Second attempt"],
  );
  assert.ok(final.answers.slice(1).every((a) => a.grade?.feedback));
});

test("understanding binds the selected page and excerpt before any reservation, and a replay is one open", async (t) => {
  const f = await fixture(t);
  const initial = source();
  const texts = [
    "A first page about one topic.",
    "A fourth page about another topic.",
  ];
  const q = initial.questions[0];
  q.sources = texts.map((text, i) => ({
    page: i ? 4 : 1,
    unit: "page",
    excerptHash: createHash("sha256").update(text).digest("hex"),
  }));
  q.sourceText = q.sources.map((s, i) => ({ ...s, text: texts[i] }));
  f.source(initial, aliceId);
  const request = {
    operationId: op(),
    mode: "understanding",
    source: one,
    understanding: {
      question: "What is on page 4?",
      citationPage: 4,
      excerpt: texts[1],
    },
  };
  for (const patch of [
    { citationPage: 3 },
    { excerpt: texts[0] },
    { citationPage: 1 },
  ]) {
    await rejects(
      f.service.open(f.alice, {
        ...request,
        understanding: { ...request.understanding, ...patch },
      }),
      "SOURCE_UNAVAILABLE",
    );
  }
  const first = await f.service.open(f.alice, request);
  assert.equal(
    (await f.service.open(f.alice, request)).sessionId,
    first.sessionId,
  );
  const record = await f.service.readSession(f.alice, first.sessionId);
  assert.equal(record.understanding.citationPage, 4);
  assert.equal(f.counters.reserves, 0);
  assert.equal(f.counters.sends, 0);
  assert.deepEqual(await f.service.readHistory(f.bob, 50, true, true), []);
});

test("missing evidence saves the explanation, never creates a different check or accepts an answer", async (t) => {
  const f = await fixture(t, {
    send: async (request) => {
      const result = output(request);
      result.items[0].understanding.support = "missing";
      result.items[0].understanding.limitation =
        "The requested diagram is absent.";
      result.items[0].nextPrompt = "What is an unrelated fact?";
      return { output: result, usage: { inputTokens: 15, outputTokens: 12 } };
    },
  });
  const record = await grade(f, await prepare(f));
  assert.equal(record.job.state, "complete");
  assert.equal(record.understanding.checkPrompt, undefined);
  assert.equal(record.answers[0].grade.nextPrompt, "NEEDS_SOURCE");
  for (const answer of ["a product", help.question]) {
    await rejects(
      f.service.saveAnswer(f.alice, {
        ...mutation(record),
        questionId,
        answer,
      }),
      "REVISION_CONFLICT",
    );
  }
  assert.equal(f.counters.sends, 1);
  assert.equal(f.counters.reserves, 1);
});

test("the quantitative inference check follows the current question, not the product or wrapper language", async (t) => {
  const f = await fixture(t, {
    send: async (request) => {
      const result = output(request);
      result.items[0].understanding = {
        explanation: "原文只说使用这两种输入，不能确定数量。",
        limitation: "缺少数量关系。",
        support: "boundary",
      };
      result.items[0].nextPrompt = "最终产物是什么？";
      return { output: result, usage: { inputTokens: 15, outputTokens: 12 } };
    },
  });
  const original = await grade(f, await prepare(f));
  const follow = "那它们分别用了多少？";
  const prior = original.answers[0].grade.understanding.explanation;
  const question =
    "针对上次讲解继续追问（长度" +
    follow.length +
    "）：" +
    follow +
    "\n对话记录（共1轮，仅供上下文）：\n【第1轮】问（长度" +
    help.question.length +
    "）：" +
    help.question +
    "\n答（长度" +
    prior.length +
    "）：" +
    prior;
  const request = {
    operationId: op(),
    mode: "understanding",
    source: one,
    understanding: { ...help, question, parentSessionId: original.sessionId },
  };
  await rejects(
    f.service.open(f.alice, {
      ...request,
      understanding: {
        ...request.understanding,
        question: question.replace("两种", "六种"),
      },
    }),
    "SOURCE_UNAVAILABLE",
  );
  const opened = await f.service.open(f.alice, request);
  const record = await grade(
    f,
    await f.service.saveAnswer(f.alice, {
      ...mutation(opened),
      questionId,
      answer: question,
    }),
  );
  assert.equal(record.understanding.threadId, original.sessionId);
  assert.match(record.understanding.checkPrompt, /数量.*依据/);
  assert.doesNotMatch(record.understanding.checkPrompt, /产物/);
  const history = await f.service.readHistory(f.alice, 50, true, true);
  assert.equal(history.length, 2);
  assert.ok(
    history.every(
      (row) => row.summary.understandingHistory.threadId === original.sessionId,
    ),
  );
  assert.equal(f.counters.sends, 2);
});

test("checks keep the current contrast, language and missing relationship even if the proposed prompt drifts", async (t) => {
  const f = await fixture(t);
  const original = await grade(f, await prepare(f));
  const request = f.requests[0];
  for (const [question, explanation, prompt, expected] of [
    [
      "是使用还是制造两种输入？",
      "原文写的是使用。",
      "最终产物是什么？",
      /两种理解.*哪个词/,
    ],
    [
      "Does the process use or make these inputs?",
      "It uses these inputs.",
      "What is made?",
      /two interpretations.*wording/,
    ],
    [
      "How many of each are used?",
      "The passage does not say how many. We cannot infer the amounts.",
      "What is produced? What is missing?",
      /amounts.*evidence/,
    ],
    [
      "那它们分别用了多少？",
      "没有给出数量，无法推算。",
      "最终产物是什么？用了多少？",
      /数量.*依据/,
    ],
    [
      "How many items are listed?",
      "Two items are listed.",
      "How many items are listed?",
      /^How many items are listed\?$/,
    ],
  ]) {
    const input = { ...request, understanding: { ...help, question } };
    const result = output(input);
    result.items[0].understanding = {
      explanation,
      limitation: "Only this excerpt is confirmed.",
      support: "direct",
    };
    result.items[0].nextPrompt = prompt;
    const checked = await code.strictGradeValidator.validate(result, input);
    assert.match(checked.items[0].nextPrompt, expected);
    assert.equal(checked.items[0].nextPrompt.match(/[？?]/gu).length, 1);
  }
  const withdrawn = source();
  withdrawn.revision = "withdrawn-version";
  f.source(withdrawn, aliceId);
  const history = await f.service.readHistory(f.alice, 50, true, true);
  assert.equal(history[0].sessionId, original.sessionId);
  assert.equal(history[0].summary.sourceAvailable, false);
  assert.equal(history[0].summary.understandingHistory.topic, "");
});
