import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  setup,
  answered,
  queued,
  mutation,
  selection,
  initialSet,
  rejects,
  syntheticGrade,
} from "./stage3-learning-fixture.mjs";
const reviewId = (accountId, basis) => {
  const digest = createHash("sha256")
    .update(
      `unnc-review-open-v1:${accountId}:${basis.sessionId}:${basis.answerId}`,
    )
    .digest("hex");
  const variant = ((parseInt(digest[16], 16) & 3) | 8).toString(16);
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-${variant}${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
};

test("review plan omits a metadata-only source that cannot be opened, and open does not create a session", async (t) => {
  const f = await setup(t);
  const text = await answered(f);
  const state = await f.service.readSession(f.alice, text.sessionId);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(state),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  const session = await f.service.readSession(f.alice, saved.sessionId);
  const answerId = session.answers.at(-1).answerId;
  const before = f.sql
    .prepare(
      "SELECT count(*) AS n FROM private_learning_sessions WHERE owner_id=?",
    )
    .get(f.alice.accountId).n;
  const live = f.dependencies.materials;
  live.learningSourceMetadata = async (principal, id) => ({
    availability: await live.availability(principal, id),
    initialQuestions: await live.initialQuestions(principal, id),
    understandingQuestions: null,
    title: "Synthetic",
    qualificationRevision: null,
  });
  live.learningSourceSnapshot = async () => null;
  const plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-13",
    "2026-10-31",
  );
  assert.deepEqual(
    plan.reviews.map((item) => item.answerId),
    [],
  );
  await rejects(
    f.service.reviewTarget(f.alice, session.sessionId, answerId),
    "SOURCE_UNAVAILABLE",
  );
  await rejects(
    f.service.open(f.alice, {
      operationId: reviewId(f.alice.accountId, {
        sessionId: session.sessionId,
        answerId,
      }),
      source: { ...selection, questionIds: ["SYN-Q1"] },
      mode: "recall",
      reviewBasis: { sessionId: session.sessionId, answerId },
    }),
    "SOURCE_UNAVAILABLE",
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) AS n FROM private_learning_sessions WHERE owner_id=?",
      )
      .get(f.alice.accountId).n,
    before,
  );
});

test("review plan loads a verified snapshot once per material version, not once per question", async (t) => {
  const f = await setup(t);
  const first = await answered(f, f.alice, "SYN-Q1", ["SYN-Q1"]);
  const second = await answered(f, f.alice, "SYN-Q2", ["SYN-Q2"]);
  const s1 = await f.service.readSession(f.alice, first.sessionId);
  const s2 = await f.service.readSession(f.alice, second.sessionId);
  await f.service.saveAnswer(f.alice, {
    ...mutation(s1),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  await f.service.saveAnswer(f.alice, {
    ...mutation(s2),
    questionId: "SYN-Q2",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  const live = f.dependencies.materials;
  let snapshotReads = 0;
  live.learningSourceSnapshot = async (principal, id) => {
    snapshotReads += 1;
    return {
      availability: await live.availability(principal, id),
      initialQuestions: await live.initialQuestions(principal, id),
      understandingQuestions: null,
      title: "Synthetic",
      qualificationRevision: null,
    };
  };
  const plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-13",
    "2026-10-31",
  );
  assert.equal(plan.reviews.length, 2);
  assert.deepEqual(
    [...new Set(plan.reviews.map((item) => item.questionId))].sort(),
    ["SYN-Q1", "SYN-Q2"],
  );
  assert.equal(snapshotReads, 1);
});

test("reviewTarget only verifies the focused question group", async (t) => {
  const f = await setup(t);
  const first = await answered(f, f.alice, "SYN-Q1", ["SYN-Q1"]);
  const second = await answered(f, f.alice, "SYN-Q2", ["SYN-Q2"]);
  const s1 = await f.service.readSession(f.alice, first.sessionId);
  const s2 = await f.service.readSession(f.alice, second.sessionId);
  await f.service.saveAnswer(f.alice, {
    ...mutation(s1),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  await f.service.saveAnswer(f.alice, {
    ...mutation(s2),
    questionId: "SYN-Q2",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  const live = f.dependencies.materials;
  const seen = [];
  live.learningSourceSnapshot = async (principal, id) => {
    seen.push(id);
    if (seen.length > 2)
      throw new Error("reviewTarget loaded another group's source");
    return {
      availability: await live.availability(principal, id),
      initialQuestions: await live.initialQuestions(principal, id),
      understandingQuestions: null,
      title: "Synthetic",
      qualificationRevision: null,
    };
  };
  const session = await f.service.readSession(f.alice, first.sessionId);
  const answerId = session.answers.at(-1).answerId;
  seen.length = 0;
  assert.deepEqual(
    await f.service.reviewTarget(f.alice, session.sessionId, answerId),
    { ...selection, questionIds: ["SYN-Q1"] },
  );
  assert.ok(seen.length >= 1 && seen.length <= 2);
});

test("review plan and reviewTarget still open when metadata and snapshot both verify", async (t) => {
  const f = await setup(t);
  const text = await answered(f);
  const state = await f.service.readSession(f.alice, text.sessionId);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(state),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  const session = await f.service.readSession(f.alice, saved.sessionId);
  const answerId = session.answers.at(-1).answerId;
  const live = f.dependencies.materials;
  const snapshot = async (principal, id) => ({
    availability: await live.availability(principal, id),
    initialQuestions: await live.initialQuestions(principal, id),
    understandingQuestions: null,
    title: "Synthetic",
    qualificationRevision: null,
  });
  live.learningSourceMetadata = snapshot;
  live.learningSourceSnapshot = snapshot;
  const plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-13",
    "2026-10-31",
  );
  assert.equal(plan.reviews.length, 1);
  assert.equal(plan.reviews[0].answerId, answerId);
  const source = await f.service.reviewTarget(
    f.alice,
    session.sessionId,
    answerId,
  );
  const operationId = reviewId(f.alice.accountId, {
    sessionId: session.sessionId,
    answerId,
  });
  const receipt = await f.service.open(f.alice, {
    operationId,
    source,
    mode: "recall",
    reviewBasis: { sessionId: session.sessionId, answerId },
  });
  const opened = await f.service.readSession(f.alice, receipt.sessionId);
  assert.equal(opened.readOnly, undefined);
  assert.deepEqual(opened.source.selection.questionIds, ["SYN-Q1"]);
  assert.deepEqual(
    await f.service.open(f.alice, {
      operationId,
      source,
      mode: "recall",
      reviewBasis: { sessionId: session.sessionId, answerId },
    }),
    receipt,
  );
  assert.equal(
    (await f.service.readReviewAttempt(f.alice, session.sessionId, answerId))
      .sessionId,
    receipt.sessionId,
  );
  const afterOpen = await f.service.readReviewPlan(
    f.alice,
    "2026-10-13",
    "2026-10-31",
  );
  assert.equal(afterOpen.reviews[0].answerId, answerId);
  assert.equal(afterOpen.reviews[0].attemptOpen, true);
});

test("review target resolves one owned question, including explicit don't-know", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const ungraded = await f.service.readSession(f.alice, saved.sessionId);
  await rejects(
    f.service.reviewTarget(
      f.alice,
      saved.sessionId,
      ungraded.answers[0].answerId,
    ),
    "SOURCE_UNAVAILABLE",
  );
  const receipt = await f.service.saveAnswer(f.alice, {
    ...mutation(ungraded),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  const session = await f.service.readSession(f.alice, receipt.sessionId);
  const answerId = session.answers.at(-1).answerId;
  assert.deepEqual(
    await f.service.reviewTarget(f.alice, session.sessionId, answerId),
    { ...selection, questionIds: ["SYN-Q1"] },
  );
  await rejects(
    f.service.reviewTarget(f.bob, session.sessionId, answerId),
    "NOT_FOUND",
  );
  f.source({ ...initialSet, revision: "changed" });
  await rejects(
    f.service.reviewTarget(f.alice, session.sessionId, answerId),
    "SOURCE_UNAVAILABLE",
  );
});

test("review target accepts a completed grade and denies withdrawn source", async (t) => {
  const f = await setup(t, {
    send: async (request) => {
      const output = syntheticGrade(request);
      output.items[0].verdict = "partial";
      output.items[0].errorKind = "minor";
      return { output, usage: { inputTokens: 10, outputTokens: 20 } };
    },
  });
  const { receipt } = await queued(f);
  await f.service.executeGrade(f.alice, receipt.sessionId, receipt.operationId);
  const session = await f.service.readSession(f.alice, receipt.sessionId);
  const answerId = session.answers[0].answerId;
  assert.deepEqual(
    await f.service.reviewTarget(f.alice, session.sessionId, answerId),
    { ...selection, questionIds: ["SYN-Q1"] },
  );
  f.eligible(false);
  await rejects(
    f.service.reviewTarget(f.alice, session.sessionId, answerId),
    "SOURCE_UNAVAILABLE",
  );
});

test("review target rejects a superseded basis when a newer review result exists", async (t) => {
  const f = await setup(t);
  const saveUnknown = async () => {
    const previous = await answered(f);
    const session = await f.service.readSession(f.alice, previous.sessionId);
    const receipt = await f.service.saveAnswer(f.alice, {
      ...mutation(session),
      questionId: "SYN-Q1",
      answer: "",
      answerKind: "dont_know",
      draft: true,
    });
    return f.service.readSession(f.alice, receipt.sessionId);
  };
  const first = await saveUnknown();
  const a = first.answers.at(-1).answerId;
  await f.service.reviewTarget(f.alice, first.sessionId, a);
  const second = await saveUnknown();
  await rejects(
    f.service.reviewTarget(f.alice, first.sessionId, a),
    "REVISION_CONFLICT",
  );
  await f.service.reviewTarget(
    f.alice,
    second.sessionId,
    second.answers.at(-1).answerId,
  );
});

test("learner condition is committed with the answer, survives grading and a retry, and known assistance is sticky", async (t) => {
  const f = await setup(t);
  const opened = await f.service.open(f.alice, {
    operationId: crypto.randomUUID(),
    source: { ...selection, questionIds: ["SYN-Q1"] },
  });
  const input = {
    ...mutation(opened),
    questionId: "SYN-Q1",
    answer: "synthetic independent answer",
    condition: "independent",
    draft: true,
  };
  const first = await f.service.saveAnswer(f.alice, input);
  assert.deepEqual(await f.service.saveAnswer(f.alice, input), first);
  const saved = await f.service.readSession(f.alice, first.sessionId);
  assert.equal(saved.answers.at(-1).condition, "independent");
  const grade = await f.service.requestGrade(f.alice, mutation(first));
  await f.service.executeGrade(f.alice, grade.sessionId, grade.operationId);
  const graded = await f.service.readSession(f.alice, grade.sessionId);
  assert.equal(graded.answers.at(-1).condition, "independent");
  const edited = await f.service.saveAnswer(f.alice, {
    ...mutation(graded),
    questionId: "SYN-Q1",
    answer: "synthetic next answer",
    condition: "independent",
    draft: true,
  });
  const after = await f.service.readSession(f.alice, edited.sessionId);
  assert.equal(
    after.answers.at(-1).condition,
    "hinted",
    "prior same-session feedback prevents an independent declaration",
  );
  const operations = f.sql
    .prepare(
      "SELECT evidence FROM private_learning_operations WHERE owner_id=? AND route IN ('save','grade.complete') AND session_id=? ORDER BY rowid",
    )
    .all(f.alice.accountId, first.sessionId);
  assert.ok(
    operations.some((row) =>
      JSON.parse(row.evidence).session.answers.some(
        (answer) => answer.condition === "independent" && answer.grade,
      ),
    ),
  );
});

test("review open rejects an intervening committed answer in the same D1 batch", async (t) => {
  const f = await setup(t);
  const firstText = await answered(f);
  const firstState = await f.service.readSession(f.alice, firstText.sessionId);
  const firstSave = await f.service.saveAnswer(f.alice, {
    ...mutation(firstState),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  const first = await f.service.readSession(f.alice, firstSave.sessionId);
  const basis = {
    sessionId: first.sessionId,
    answerId: first.answers.at(-1).answerId,
  };
  const source = await f.service.reviewTarget(
    f.alice,
    basis.sessionId,
    basis.answerId,
  );
  const otherReceipt = await answered(f);
  const other = await f.service.readSession(f.alice, otherReceipt.sessionId);
  const guard = f.dependencies.commitGuard;
  const original = guard.checks.bind(guard);
  let inject = true;
  guard.checks = async (...args) => {
    if (inject) {
      inject = false;
      await f.service.saveAnswer(f.alice, {
        ...mutation(other),
        questionId: "SYN-Q1",
        answer: "",
        answerKind: "dont_know",
        draft: true,
      });
    }
    return original(...args);
  };
  const open = {
    operationId: reviewId(f.alice.accountId, basis),
    source,
    mode: "recall",
    reviewBasis: basis,
  };
  await rejects(f.service.open(f.alice, open), "REVISION_CONFLICT");
  const attempts = f.sql
    .prepare(
      "SELECT COUNT(*) AS n FROM private_learning_operations WHERE owner_id=? AND route='open' AND operation_id=?",
    )
    .get(f.alice.accountId, open.operationId).n;
  assert.equal(attempts, 0);
  await rejects(f.service.open(f.alice, open), "REVISION_CONFLICT");
});

test("a previously committed review open replays its original receipt after the plan changes", async (t) => {
  const f = await setup(t);
  const text = await answered(f);
  const state = await f.service.readSession(f.alice, text.sessionId);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(state),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  const first = await f.service.readSession(f.alice, saved.sessionId);
  const basis = {
    sessionId: first.sessionId,
    answerId: first.answers.at(-1).answerId,
  };
  const source = await f.service.reviewTarget(
    f.alice,
    basis.sessionId,
    basis.answerId,
  );
  const input = {
    operationId: reviewId(f.alice.accountId, basis),
    source,
    mode: "recall",
    reviewBasis: basis,
  };
  const receipt = await f.service.open(f.alice, input);
  const secondText = await answered(f);
  const second = await f.service.readSession(f.alice, secondText.sessionId);
  await f.service.saveAnswer(f.alice, {
    ...mutation(second),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  assert.deepEqual(await f.service.open(f.alice, input), receipt);
});

test("review open rejects a concurrent change to load preferences in the same transaction", async (t) => {
  const f = await setup(t);
  const text = await answered(f);
  const state = await f.service.readSession(f.alice, text.sessionId);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(state),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  const session = await f.service.readSession(f.alice, saved.sessionId);
  const basis = {
    sessionId: session.sessionId,
    answerId: session.answers.at(-1).answerId,
  };
  const source = await f.service.reviewTarget(
    f.alice,
    basis.sessionId,
    basis.answerId,
  );
  const guard = f.dependencies.commitGuard;
  const original = guard.checks.bind(guard);
  let inject = true;
  guard.checks = async (...args) => {
    if (inject) {
      inject = false;
      await f.service.saveReviewPreferences(f.alice, {
        operationId: crypto.randomUUID(),
        expectedRevision: null,
        maxItems: 5,
        maxMinutes: 10,
      });
    }
    return original(...args);
  };
  const input = {
    operationId: reviewId(f.alice.accountId, basis),
    source,
    mode: "recall",
    reviewBasis: basis,
  };
  await rejects(f.service.open(f.alice, input), "REVISION_CONFLICT");
  assert.equal(
    f.sql
      .prepare(
        "SELECT COUNT(*) AS n FROM private_learning_operations WHERE owner_id=? AND route='open' AND operation_id=?",
      )
      .get(f.alice.accountId, input.operationId).n,
    0,
  );
});

test("blank saved input is not described as feedback pending", async (t) => {
  const f = await setup(t),
    opened = await f.service.open(f.alice, {
      operationId: crypto.randomUUID(),
      source: { ...selection, questionIds: ["SYN-Q1"] },
    });
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened),
    questionId: "SYN-Q1",
    answer: " ",
    draft: true,
  });
  const session = await f.service.readSession(f.alice, saved.sessionId),
    answer = session.answers.at(-1);
  assert.equal(
    (
      await f.service.readReviewResult(
        f.alice,
        session.sessionId,
        answer.answerId,
      )
    ).state,
    "no_plan",
  );
});

test("archived review sessions suppress only their own cycle until restored", async (t) => {
  const f = await setup(t);
  const saveUnknown = async (actor, previous) => {
    const session = await f.service.readSession(actor, previous.sessionId);
    const saved = await f.service.saveAnswer(actor, {
      ...mutation(session),
      questionId: "SYN-Q1",
      answer: "",
      answerKind: "dont_know",
      draft: true,
    });
    const current = await f.service.readSession(actor, saved.sessionId);
    return {
      sessionId: current.sessionId,
      answerId: current.answers.at(-1).answerId,
    };
  };
  const basis = await saveUnknown(f.alice, await answered(f));
  const bobBasis = await saveUnknown(f.bob, await answered(f, f.bob));
  const plan = (actor) =>
    f.service.readReviewPlan(actor, "2026-10-13", "2026-10-31");
  const original = (await plan(f.alice)).reviews;
  assert.equal(original.length, 1);
  assert.equal(original[0].answerId, basis.answerId);
  const open = {
    operationId: reviewId(f.alice.accountId, basis),
    source: await f.service.reviewTarget(
      f.alice,
      basis.sessionId,
      basis.answerId,
    ),
    mode: "recall",
    reviewBasis: basis,
  };
  const opened = await f.service.open(f.alice, open);
  assert.equal((await plan(f.alice)).reviews[0].attemptOpen, true);
  assert.notEqual((await plan(f.bob)).reviews[0].attemptOpen, true);
  const archived = await f.service.archive(f.alice, mutation(opened));
  assert.equal((await plan(f.alice)).reviews.length, 0);
  await rejects(
    f.service.reviewTarget(f.alice, basis.sessionId, basis.answerId),
    "REVISION_CONFLICT",
  );
  assert.equal((await plan(f.bob)).reviews[0].answerId, bobBasis.answerId);
  assert.notEqual((await plan(f.bob)).reviews[0].attemptOpen, true);
  const restored = await f.service.restore(f.alice, mutation(archived));
  assert.deepEqual((await plan(f.alice)).reviews, [
    { ...original[0], attemptOpen: true },
  ]);
  assert.equal(
    (await f.service.open(f.alice, open)).sessionId,
    opened.sessionId,
  );
  await f.service.archive(f.alice, mutation(restored));
  const repeated = await saveUnknown(
    f.alice,
    await f.service.readSession(f.alice, basis.sessionId),
  );
  assert.equal(repeated.answerId, basis.answerId);
  assert.equal((await plan(f.alice)).reviews.length, 0);
  // Only a genuinely new attempt can produce a new cycle.
  const newer = await saveUnknown(f.alice, await answered(f));
  const next = (await plan(f.alice)).reviews;
  assert.equal(next.length, 1);
  assert.equal(next[0].answerId, newer.answerId);
});
