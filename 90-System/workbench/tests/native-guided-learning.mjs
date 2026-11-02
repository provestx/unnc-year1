// Offline integration only: real SQLite, identity, repository and service;
// synthetic material, budget and model ports never contact a provider.
import { test } from "node:test";
import assert from "node:assert/strict";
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

const questionId = "SYN-Q1";
const followupPrompt = "Which condition was missing?";
const keyPoints = [
  "State the synthetic condition and explain its consequence.",
];
const oneQuestion = { ...selection, questionIds: [questionId] };
const clone = (value) => structuredClone(value);

function outputFor(
  request,
  { omitPoints = false, nextPrompt = followupPrompt } = {},
) {
  const output = syntheticGrade(request);
  for (const item of output.items) {
    const answer = request.answers.find((a) => a.answerId === item.answerId);
    const minor = !request.guided && answer.text.includes("MINOR_ERROR");
    const correct = request.guided
      ? answer.text === "COMPLETE_GUIDED_ANSWER" || answer.text === "不会"
      : !minor && !answer.text.includes("CORE_ERROR");
    // Deliberately mislabel "不会": the server must still require correction.
    item.verdict = minor ? "partial" : correct ? "correct" : "incorrect";
    item.errorKind = minor ? "minor" : correct ? "none" : "core";
    item.feedback = correct
      ? "The current synthetic question is correct."
      : "The synthetic condition is missing.";
    item.nextPrompt = nextPrompt;
    if (request.guided && !omitPoints) item.keyPoints = clone(keyPoints);
  }
  return output;
}

async function fixture(t, options = {}) {
  const requests = [];
  const f = await setup(t, {
    async send(request, signal) {
      requests.push(clone(request));
      if (request.guided && options.sendGuided)
        return options.sendGuided(request, signal);
      return {
        output: outputFor(request, options),
        usage: { inputTokens: 10, outputTokens: 20 },
      };
    },
  });
  return { ...f, requests };
}

async function gradeSaved(f, saved, principal = f.alice) {
  const request = mutation(saved);
  const queued = await f.service.requestGrade(principal, request);
  const completed = await f.service.executeGrade(
    principal,
    queued.sessionId,
    request.operationId,
  );
  assert.equal(completed.state, "complete");
  const session = await f.service.readSession(principal, queued.sessionId);
  return { request, queued, completed, session };
}

async function formalBasis(
  f,
  { bothQuestions = false, expectCandidate = true } = {},
) {
  const opened = await f.service.open(f.alice, {
    operationId: op(),
    mode: "recall",
    source: bothQuestions ? selection : oneQuestion,
  });
  let saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened),
    questionId,
    answer: "INDEPENDENT_CORE_ERROR",
  });
  if (bothQuestions)
    saved = await f.service.saveAnswer(f.alice, {
      ...mutation(saved),
      questionId: "SYN-Q2",
      answer: "INDEPENDENT_CORRECT_ANSWER",
    });
  const graded = await gradeSaved(f, saved);
  const [candidate] = await f.service.readFollowups(f.alice);
  if (expectCandidate)
    assert.ok(candidate, "a formal core error supplies a guided candidate");
  return { ...graded, candidate };
}

function masteryRows(f) {
  return f.sql
    .prepare(
      "SELECT owner_id,mastery_key,revision,session_id,payload FROM private_learning_mastery ORDER BY owner_id,mastery_key",
    )
    .all()
    .map((row) => ({ ...row }));
}

async function openGuided(f, candidate) {
  const request = {
    operationId: op(),
    mode: "drill",
    source: clone(candidate.source),
    basis: clone(candidate.basis),
  };
  const receipt = await f.service.open(f.alice, request);
  const session = await f.service.readSession(f.alice, receipt.sessionId);
  assert.equal(session.mode, "drill");
  assert.deepEqual(session.guided, {
    basis: candidate.basis,
    questionId,
    prompt: candidate.prompt,
    state: "answering",
  });
  return { request, receipt, session };
}

test("guided candidates require an owned graded error and current non-mastered state", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.service.readFollowups(f.alice), []);
  const pending = await f.service.open(f.alice, {
    operationId: op(),
    source: oneQuestion,
  });
  await f.service.saveAnswer(f.alice, {
    ...mutation(pending),
    questionId,
    answer: "UNGRADED_CORE_ERROR",
  });
  assert.deepEqual(await f.service.readFollowups(f.alice), []);

  const { session, candidate } = await formalBasis(f, { bothQuestions: true });
  const candidates = await f.service.readFollowups(f.alice);
  assert.equal(candidates.length, 1, "the correct second answer is excluded");
  assert.equal(candidate.questionId, questionId);
  assert.equal(candidate.prompt, followupPrompt);
  assert.equal(candidate.feedback, session.answers[0].grade.feedback);
  assert.deepEqual(candidate.source, oneQuestion);
  assert.deepEqual(candidate.basis, {
    sessionId: session.sessionId,
    answerId: session.answers[0].answerId,
  });
  assert.deepEqual(await f.service.readFollowups(f.bob), []);

  const later = await f.service.open(f.alice, {
    operationId: op(),
    source: oneQuestion,
  });
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(later),
    questionId,
    answer: "INDEPENDENT_CORRECT_ANSWER",
  });
  await gradeSaved(f, saved);
  assert.deepEqual(
    await f.service.readFollowups(f.alice),
    [],
    "a historical error cannot override the current independent mastery",
  );
  await rejects(
    f.service.open(f.alice, {
      operationId: op(),
      mode: "drill",
      source: candidate.source,
      basis: candidate.basis,
    }),
    ["SOURCE_UNAVAILABLE", "INVALID_INPUT", "REVISION_CONFLICT"],
  );
});

test("a formal partial answer with a minor gap also supplies a non-mastered candidate", async (t) => {
  const f = await fixture(t);
  const opened = await f.service.open(f.alice, {
    operationId: op(),
    source: oneQuestion,
  });
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened),
    questionId,
    answer: "INDEPENDENT_MINOR_ERROR",
  });
  const { session } = await gradeSaved(f, saved);
  assert.equal(session.answers[0].grade.verdict, "partial");
  const candidates = await f.service.readFollowups(f.alice);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].questionId, questionId);
  assert.equal(candidates[0].prompt, followupPrompt);
  assert.deepEqual(candidates[0].basis, {
    sessionId: session.sessionId,
    answerId: session.answers[0].answerId,
  });
});

test("the real followups router returns only the cookie owner's candidates with private caching and rejects extra query fields", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const origin = "https://synthetic.invalid";
  const adapters = {
    identity: f.identity,
    learning: f.service,
    mutationGuard: async (_request, principal) =>
      f.identity.revalidate(principal),
  };
  for (const [cookieDigit, expected] of [
    ["1", [candidate]],
    ["2", []],
  ]) {
    const response = await code.stage2Request(
      new Request(origin + "/api/local/v2/learning/followups", {
        headers: { Cookie: "__Host-workbench=v2." + cookieDigit.repeat(64) },
      }),
      adapters,
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    const body = await response.json();
    assert.equal(body.contractVersion, "unnc-stage2-v1");
    assert.deepEqual(body.candidates, expected);
  }
  const extra = await code.stage2Request(
    new Request(
      origin + "/api/local/v2/learning/followups?ownerId=" + aliceId,
      { headers: { Cookie: "__Host-workbench=v2." + "2".repeat(64) } },
    ),
    adapters,
  );
  assert.equal(extra.status, 422);
  assert.equal(extra.headers.get("Cache-Control"), "private, no-store");
  const rejected = await extra.json();
  assert.equal(rejected.error.code, "INVALID_INPUT");
  assert.equal(rejected.candidates, undefined);
  assert.equal(f.counters.sends, 1, "candidate reads never generate questions");
});

test("unusable historical nextPrompt values stay recorded without candidates or invented small questions", async (t) => {
  const rejectedPrompts = [
    initialSet.questions[0].prompt,
    "1. Which condition was missing?",
    "Which condition was missing? Why does it matter?",
    "Hint: use the synthetic condition. Which condition was missing?",
    "Which condition was missing?\nExplain its consequence.",
    "Which condition was missing.",
    "x".repeat(600) + "?",
  ];
  for (const nextPrompt of rejectedPrompts) {
    const f = await fixture(t, { nextPrompt });
    const { session } = await formalBasis(f, { expectCandidate: false });
    assert.equal(session.answers[0].grade.nextPrompt, nextPrompt);
    assert.deepEqual(await f.service.readFollowups(f.alice), [], nextPrompt);
    await rejects(
      f.service.open(f.alice, {
        operationId: op(),
        mode: "drill",
        source: oneQuestion,
        basis: {
          sessionId: session.sessionId,
          answerId: session.answers[0].answerId,
        },
      }),
      ["SOURCE_UNAVAILABLE", "INVALID_INPUT"],
    );
    assert.equal(f.counters.sends, 1, nextPrompt);
    assert.equal((await f.service.readHistory(f.alice)).length, 1);
  }
});

for (const nextPrompt of [
  "你的答案中哪个假设尚未成立？",
  "对于下式：\nx² ≥ 0，为什么它对实数成立？",
  "单价为 1.5 时，为什么不能忽略边际变化？",
])
  test(`normal teaching wording stays eligible through stored feedback and guided open: ${nextPrompt}`, async (t) => {
    const f = await fixture(t, { nextPrompt });
    const { session, candidate } = await formalBasis(f);
    assert.equal(session.answers[0].grade.nextPrompt, nextPrompt);
    assert.equal(candidate.prompt, nextPrompt);
    const guided = await openGuided(f, candidate);
    assert.equal(guided.session.guided.prompt, nextPrompt);
    assert.equal(
      f.counters.sends,
      1,
      "candidate discovery/open never calls the model",
    );
  });

test("another account, forged answer, mismatched question and caller prompt cannot supply guided basis", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const request = {
    operationId: op(),
    mode: "drill",
    source: candidate.source,
    basis: candidate.basis,
  };
  await rejects(f.service.open(f.bob, request), [
    "NOT_FOUND",
    "FORBIDDEN",
    "SOURCE_UNAVAILABLE",
  ]);
  await rejects(
    f.service.open(f.alice, {
      ...request,
      operationId: op(),
      basis: { ...candidate.basis, answerId: op() },
    }),
    ["NOT_FOUND", "SOURCE_UNAVAILABLE", "INVALID_INPUT"],
  );
  await rejects(
    f.service.open(f.alice, {
      ...request,
      operationId: op(),
      source: { ...selection, questionIds: ["SYN-Q2"] },
    }),
    ["SOURCE_UNAVAILABLE", "INVALID_INPUT", "NOT_FOUND"],
  );
  await rejects(
    f.service.open(f.alice, {
      ...request,
      operationId: op(),
      prompt: "Caller-supplied answer-revealing prompt.",
    }),
    "INVALID_INPUT",
  );
  assert.deepEqual(await f.service.readHistory(f.bob), []);
  assert.equal(f.counters.sends, 1, "rejected opens never enter the model");
});

test("guided incorrect and don't-know answers require correction; passed feedback preserves every answer and all mastery rows", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const before = clone(masteryRows(f));
  const opened = await openGuided(f, candidate);
  assert.deepEqual(
    await f.service.open(f.alice, opened.request),
    opened.receipt,
  );
  let current = opened.session;
  const originalAnswers = [
    "INCOMPLETE_GUIDED_ANSWER",
    "不会",
    "COMPLETE_GUIDED_ANSWER",
  ];
  for (const [index, answer] of originalAnswers.entries()) {
    const saveRequest = { ...mutation(current), questionId, answer };
    const saved = await f.service.saveAnswer(f.alice, saveRequest);
    assert.deepEqual(await f.service.saveAnswer(f.alice, saveRequest), saved);
    const graded = await gradeSaved(f, saved);
    current = graded.session;
    const latest = current.answers.at(-1);
    assert.equal(latest.text, answer);
    assert.deepEqual(latest.grade.keyPoints, keyPoints);
    assert.ok(latest.grade.feedback);
    assert.equal(
      current.guided.state,
      index < 2 ? "needs_correction" : "passed",
    );
    assert.equal(latest.grade.verdict, index < 2 ? "incorrect" : "correct");
    const sent = f.requests.at(-1);
    assert.equal(
      sent.answers.length,
      1,
      "only the current saved answer is checked",
    );
    assert.deepEqual(sent.guided.basis, candidate.basis);
    assert.equal(sent.guided.prompt, followupPrompt);
    const sends = f.counters.sends;
    assert.deepEqual(
      await f.service.requestGrade(f.alice, graded.request),
      graded.queued,
    );
    const replay = await f.service.executeGrade(
      f.alice,
      current.sessionId,
      graded.request.operationId,
    );
    assert.equal(replay.state, "complete");
    assert.equal(
      f.counters.sends,
      sends,
      "receipt and completion replays never send again",
    );
    assert.deepEqual(masteryRows(f), before);
    f.advance(1);
  }
  assert.deepEqual(
    current.answers.map((a) => a.text),
    originalAnswers,
  );
  assert.equal(new Set(current.answers.map((a) => a.answerId)).size, 3);
  assert.deepEqual(
    (await f.reopenRepository().session(aliceId, current.sessionId)).answers,
    current.answers,
    "original and corrective answers survive a fresh SQLite connection",
  );
  await rejects(
    f.service.saveAnswer(f.alice, {
      ...mutation(current),
      questionId,
      answer: "MUST_NOT_APPEND_AFTER_PASS",
    }),
    ["REVISION_CONFLICT", "INVALID_INPUT"],
  );
  assert.equal(
    (await f.service.readSession(f.alice, current.sessionId)).answers.length,
    3,
  );
  assert.deepEqual(masteryRows(f), before);
  assert.equal(f.counters.sends, 4);
});

test("guided draft updates replace only ungraded, unclaimed answers", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const opened = await openGuided(f, candidate);
  let saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened.receipt),
    questionId,
    answer: "FIRST_DRAFT",
    draft: true,
  });
  saved = await f.service.saveAnswer(f.alice, {
    ...mutation(saved),
    questionId,
    answer: "SECOND_DRAFT",
    draft: true,
  });
  let session = await f.service.readSession(f.alice, saved.sessionId);
  assert.equal(session.answers.length, 1);
  assert.equal(session.answers[0].text, "SECOND_DRAFT");
  session = (await gradeSaved(f, saved)).session;
  const gradedId = session.answers[0].answerId;
  saved = await f.service.saveAnswer(f.alice, {
    ...mutation(session),
    questionId,
    answer: "CORRECTION_DRAFT",
    draft: true,
  });
  session = await f.service.readSession(f.alice, saved.sessionId);
  assert.equal(session.answers.length, 2);
  assert.equal(session.answers[0].answerId, gradedId);
  assert.ok(session.answers[0].grade);
});

test("a guided result without current key points cannot unlock passed state", async (t) => {
  const f = await fixture(t, { omitPoints: true });
  const { candidate } = await formalBasis(f);
  const before = clone(masteryRows(f));
  const opened = await openGuided(f, candidate);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened.receipt),
    questionId,
    answer: "COMPLETE_GUIDED_ANSWER",
  });
  const request = mutation(saved);
  await f.service.requestGrade(f.alice, request);
  await rejects(
    f.service.executeGrade(f.alice, saved.sessionId, request.operationId),
    "UNSAFE_OUTPUT",
  );
  const session = await f.service.readSession(f.alice, saved.sessionId);
  assert.notEqual(session.guided.state, "passed");
  assert.equal(session.answers[0].grade, null);
  assert.equal(session.answers[0].text, "COMPLETE_GUIDED_ANSWER");
  assert.deepEqual(masteryRows(f), before);
});

test("ambiguous guided delivery persists unknown across service restart and never sends on replay", async (t) => {
  const f = await fixture(t, {
    async sendGuided() {
      throw new Error("Synthetic ambiguous guided delivery.");
    },
  });
  const { candidate } = await formalBasis(f);
  const before = clone(masteryRows(f));
  const opened = await openGuided(f, candidate);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened.receipt),
    questionId,
    answer: "SAVED_BEFORE_UNCERTAIN_SEND",
  });
  const request = mutation(saved);
  const queued = await f.service.requestGrade(f.alice, request);
  await rejects(
    f.service.executeGrade(f.alice, saved.sessionId, request.operationId),
    "GRADE_UNCERTAIN",
    503,
  );
  const current = await f.service.readSession(f.alice, saved.sessionId);
  assert.equal(current.job.state, "unknown");
  assert.equal(current.job.delivery, "possibly_sent");
  assert.equal(current.answers[0].text, "SAVED_BEFORE_UNCERTAIN_SEND");
  assert.equal(current.answers[0].grade, null);
  assert.notEqual(current.guided.state, "passed");

  const restarted = new code.PrivateLearningService({
    ...f.dependencies,
    repository: f.reopenRepository(),
  });
  assert.deepEqual(await restarted.requestGrade(f.alice, request), queued);
  assert.equal(
    (
      await restarted.executeGrade(
        f.alice,
        saved.sessionId,
        request.operationId,
      )
    ).state,
    "unknown",
  );
  await rejects(
    restarted.requestGrade(f.alice, mutation(current)),
    "GRADE_UNCERTAIN",
    409,
  );
  assert.equal(
    f.counters.sends,
    2,
    "one independent send and one uncertain guided send",
  );
  assert.equal(f.counters.reserves, 2);
  assert.equal(f.counters.settlements.at(-1).state, "unknown");
  assert.deepEqual(masteryRows(f), before);
});

test("daily activity counts saved guided practice separately and deduplicates edits", async (t) => {
  const f = await fixture(t);
  const basis = await formalBasis(f);
  const { candidate } = basis;
  const opened = await openGuided(f, candidate);
  let saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened.session),
    questionId,
    answer: "INCOMPLETE_GUIDED_ANSWER",
  });
  let day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.deepEqual(day, {
    answered: 1,
    dontKnow: 0,
    pending: 0,
    guidedAnswered: 1,
    guidedPending: 1,
    sources: [
      {
        materialVersionId: selection.materialVersionId,
        sessionId: opened.session.sessionId,
        answered: 0,
        dontKnow: 0,
        pending: 0,
        guidedAnswered: 1,
        guidedPending: 1,
      },
      {
        materialVersionId: selection.materialVersionId,
        sessionId: basis.session.sessionId,
        answered: 1,
        dontKnow: 0,
        pending: 0,
        guidedAnswered: 0,
        guidedPending: 0,
      },
    ],
  });
  const first = await gradeSaved(f, saved);
  day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.equal(day.guidedPending, 0);
  saved = await f.service.saveAnswer(f.alice, {
    ...mutation(first.session),
    questionId,
    answer: "COMPLETE_GUIDED_ANSWER",
  });
  day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.equal(day.guidedAnswered, 1);
  assert.equal(day.guidedPending, 1);
  const graded = await gradeSaved(f, saved);
  day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.equal(day.guidedAnswered, 1);
  assert.equal(day.guidedPending, 0);
  let hinted = await f.service.open(f.alice, {
    operationId: op(),
    source: oneQuestion,
    mode: "recall",
  });
  await f.service.saveAnswer(f.alice, {
    ...mutation(hinted),
    questionId,
    answer: "used hint",
    condition: "hinted",
  });
  day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.equal(day.answered, 1);
  assert.equal(day.guidedAnswered, 2);
  assert.equal(day.guidedPending, 1);
  await f.service.archive(f.alice, mutation(graded.session));
  day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.equal(day.guidedAnswered, 1);
  assert.equal(day.guidedPending, 1);
});

test("dont-know after feedback remains counted when assistance condition is hinted", async (t) => {
  const f = await fixture(t);
  const { session } = await formalBasis(f);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(session),
    questionId,
    answer: "",
    answerKind: "dont_know",
    condition: "hinted",
  });
  const latest = await f.service.readSession(f.alice, saved.sessionId);
  assert.equal(latest.answers.at(-1).condition, "hinted");
  const day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.equal(day.dontKnow, 1);
  assert.equal(day.answered, 0);
  assert.equal(day.guidedAnswered, 0);
});

test("followup pages continue past 100 unavailable records and open the later owned candidate", async (t) => {
  const f = await fixture(t);
  const { session, candidate } = await formalBasis(f);
  const insert = f.sql.prepare(
    "INSERT INTO private_learning_sessions(owner_id,session_id,revision,state,created_at,updated_at,payload) VALUES(?,?,?,?,?,?,?)",
  );
  for (let i = 0; i < 100; i++) {
    const unavailable = clone(session);
    unavailable.sessionId = op();
    unavailable.revision = op();
    unavailable.updatedAt = "2026-10-14T00:00:00.000Z";
    unavailable.source.selection.setId = op();
    insert.run(
      unavailable.ownerId,
      unavailable.sessionId,
      unavailable.revision,
      unavailable.state,
      unavailable.createdAt,
      unavailable.updatedAt,
      JSON.stringify(unavailable),
    );
  }
  const first = await f.repository.followupCandidates(f.alice.accountId);
  assert.equal(first.length, 20);
  assert.ok(
    first.every((entry) => entry.session.sessionId !== session.sessionId),
  );
  const pageOne = await f.service.readFollowupsPage(f.alice);
  assert.equal(pageOne.candidates.length, 0);
  assert.ok(pageOne.nextCursor);
  const pageTwo = await f.service.readFollowupsPage(
    f.alice,
    pageOne.nextCursor,
  );
  assert.deepEqual(
    pageTwo.candidates.map((item) => item.basis),
    [candidate.basis],
  );
  assert.equal(pageTwo.nextCursor, null);
  const params = new URLSearchParams({
    page: "1",
    afterUpdatedAt: pageOne.nextCursor.updatedAt,
    afterSessionId: pageOne.nextCursor.sessionId,
    afterAnswerId: pageOne.nextCursor.answerId,
  });
  const response = await code.stage2Request(
    new Request(
      "https://synthetic.invalid/api/local/v2/learning/followups?" + params,
      { headers: { Cookie: "__Host-workbench=v2." + "1".repeat(64) } },
    ),
    {
      identity: f.identity,
      learning: f.service,
      mutationGuard: async (_request, principal) =>
        f.identity.revalidate(principal),
    },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(
    (await response.json()).candidates.map((item) => item.basis),
    [candidate.basis],
  );
  await openGuided(f, pageTwo.candidates[0]);
  assert.deepEqual(await f.service.readFollowups(f.bob), []);
});

test("followup page cursor resumes at the last examined item when the result limit is reached mid-page", async (t) => {
  const f = await fixture(t);
  const { session } = await formalBasis(f);
  const rows = Array.from({ length: 40 }, (_, i) => {
    const copy = clone(session);
    copy.sessionId = op();
    copy.updatedAt = "2026-10-14T00:00:00.000Z";
    const answer = copy.answers[0];
    answer.answerId = op();
    answer.grade.answerId = answer.answerId;
    if (i < 10) answer.grade.nextPrompt = "Not a question";
    return { session: copy, answerId: answer.answerId };
  });
  f.repository.followupCandidates = async (_owner, options) => {
    const start = options?.after
      ? rows.findIndex(
          (row) =>
            row.session.sessionId === options.after.sessionId &&
            row.answerId === options.after.answerId,
        ) + 1
      : 0;
    return rows.slice(start, start + 20);
  };
  const first = await f.service.readFollowupsPage(f.alice);
  assert.equal(first.candidates.length, 20);
  assert.equal(first.nextCursor.sessionId, rows[29].session.sessionId);
  const second = await f.service.readFollowupsPage(f.alice, first.nextCursor);
  assert.equal(second.candidates.length, 10);
  assert.equal(second.nextCursor, null);
  assert.equal(
    new Set(
      [...first.candidates, ...second.candidates].map(
        (entry) => entry.basis.sessionId,
      ),
    ).size,
    30,
  );
});
