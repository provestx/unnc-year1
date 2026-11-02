// Actual router, learning service and task writer with disposable SQLite data.
import test from "node:test";
import assert from "node:assert/strict";
import {
  setup,
  code,
  answered,
  mutation,
  materialId,
  selection,
} from "./stage3-learning-fixture.mjs";

test("a saved active draft can be resumed after opening another explicit round", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const original = await f.service.readSession(f.alice, saved.sessionId);
  const request = {
    operationId: crypto.randomUUID(),
    source: { ...selection, questionIds: ["SYN-Q1"] },
  };
  const next = await f.service.open(f.alice, request);
  assert.notEqual(next.sessionId, saved.sessionId);
  assert.deepEqual(await f.service.open(f.alice, request), next);
  const restored = await f.service.readSession(f.alice, saved.sessionId);
  assert.equal(restored.state, "active");
  assert.deepEqual(restored.answers, original.answers);
});

test("ordinary deadline tasks do not consume review capacity", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const before = await f.service.readSession(f.alice, saved.sessionId);
  await f.service.saveAnswer(f.alice, {
    ...mutation(before),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  const plan = () =>
    f.service.readReviewPlan(f.alice, "2026-10-13", "2026-10-31");
  const expected = await plan();
  assert.equal(expected.reviews.length, 1);
  const due = expected.reviews[0].date;
  const scope = { ownerId: f.alice.accountId, source: "provided" };
  for (let i = 0; i < 12; i++) {
    await code.saveSiteTask(
      { DB: f.DB },
      { tasks: [], courses: [] },
      {
        opId: crypto.randomUUID(),
        kind: "create",
        patch: {
          title: `Synthetic deadline ${i}`,
          type: "作业",
          due,
          courseIds: [],
          optional: false,
          completed: false,
        },
      },
      scope,
    );
  }
  const after = await plan();
  assert.equal(after.reviews[0].date, due);
  assert.equal(after.reviews[0].deferReason, expected.reviews[0].deferReason);
});

test("arranging a review shares date and completion with tasks and recovers its receipt", async (t) => {
  const f = await setup(t),
    saved = await answered(f),
    before = await f.service.readSession(f.alice, saved.sessionId);
  const unknown = await f.service.saveAnswer(f.alice, {
    ...mutation(before),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  const session = await f.service.readSession(f.alice, unknown.sessionId),
    answerId = session.answers.at(-1).answerId;
  const body = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    sessionId: session.sessionId,
    answerId,
    date: "2026-10-16",
  };
  const env = { DB: f.DB },
    data = { tasks: [], courses: [] };
  const scope = (p) => ({ ownerId: p.accountId, source: "provided" });
  const adapters = {
    identity: {
      ...f.identity,
      resolve: async () => f.alice,
      authorize: async (principal, route) =>
        f.identity.revalidate(principal, route.capability),
    },
    learning: f.service,
    mutationGuard: async () => {},
    materialLibrary: async () => [
      {
        materialVersionId: materialId,
        filename: "Synthetic.pdf",
        courseId: null,
      },
    ],
    readReviewTaskReceipt: (p, input) =>
      code.readReviewTaskReceipt(env, scope(p), input),
    saveTask: (p, input, options) =>
      code.saveSiteTask(env, data, input, scope(p), options),
  };
  const send = () =>
    code.stage2Request(
      new Request(
        "https://synthetic.invalid/api/local/v2/learning/arrange-review",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://synthetic.invalid",
          },
          body: JSON.stringify(body),
        },
      ),
      adapters,
    );
  const receiptQuery = new URLSearchParams({
    operationId: body.operationId,
    sessionId: body.sessionId,
    answerId: body.answerId,
    date: body.date,
  });
  const readReceipt = (actor) =>
    code.stage2Request(
      new Request(
        `https://synthetic.invalid/api/local/v2/learning/review-arrangement-receipt?${receiptQuery}`,
      ),
      {
        ...adapters,
        identity: { ...adapters.identity, resolve: async () => actor },
      },
    );
  const absent = await readReceipt(f.alice);
  assert.equal(absent.status, 200);
  assert.deepEqual(await absent.json(), { saved: false });
  const response = await send();
  assert.equal(response.status, 200, await response.clone().text());
  const created = await response.json();
  assert.equal(created.task.due, body.date);
  assert.equal(created.task.reviewLink.answerId, answerId);
  const originalReceipt = await readReceipt(f.alice);
  assert.equal(originalReceipt.status, 200);
  assert.equal((await originalReceipt.json()).operationId, body.operationId);
  const otherReceipt = await readReceipt(f.bob);
  assert.equal(otherReceipt.status, 200);
  assert.deepEqual(await otherReceipt.json(), { saved: false });

  let plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-13",
    "2026-10-31",
  );
  assert.equal(plan.reviews[0].date, body.date);
  assert.equal(plan.reviews[0].taskId, created.task.id);
  assert.equal(plan.reviews[0].scheduled, true);
  const edited = await code.saveSiteTask(
    env,
    data,
    {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: created.task.id,
      baseVersion: created.task.version,
      patch: { due: "2026-10-19" },
    },
    scope(f.alice),
  );
  plan = await f.service.readReviewPlan(f.alice, "2026-10-13", "2026-10-31");
  assert.equal(plan.reviews[0].date, "2026-10-19");
  assert.equal(
    (await f.service.readReviewResult(f.alice, session.sessionId, answerId))
      .date,
    "2026-10-19",
  );
  const overdue = await code.saveSiteTask(
    env,
    data,
    {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: edited.task.id,
      baseVersion: edited.task.version,
      patch: { due: "2026-10-12" },
    },
    scope(f.alice),
  );
  const overduePlan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-13",
    "2026-10-13",
  );
  assert.equal(overduePlan.reviews[0].date, "2026-10-13");
  assert.equal(overduePlan.reviews[0].scheduledDate, "2026-10-12");
  assert.equal(overduePlan.reviews[0].deferReason, "overdue");
  const undated = await code.saveSiteTask(
    env,
    data,
    {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: overdue.task.id,
      baseVersion: overdue.task.version,
      patch: { due: null },
    },
    scope(f.alice),
  );
  assert.equal(
    (await f.service.readReviewPlan(f.alice, "2026-10-13", "2026-10-31"))
      .reviews.length,
    0,
  );
  assert.deepEqual(
    (await f.service.reviewTarget(f.alice, session.sessionId, answerId))
      .questionIds,
    ["SYN-Q1"],
  );
  const completed = await code.saveSiteTask(
    env,
    data,
    {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: edited.task.id,
      baseVersion: undated.task.version,
      patch: { completed: true },
    },
    scope(f.alice),
  );
  assert.equal(
    (await f.service.readReviewPlan(f.alice, "2026-10-13", "2026-10-31"))
      .reviews.length,
    0,
  );
  const replay = await send();
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.equal((await replay.json()).task.completed, true);
  assert.equal(completed.task.completed, true);
  assert.deepEqual(
    await f.service.readReviewAttempt(f.alice, session.sessionId, answerId),
    { sessionId: null },
  );
  // Completing a task suppresses only its original basis, not later evidence.
  const independent = await answered(f);
  const laterSession = await f.service.readSession(
    f.alice,
    independent.sessionId,
  );
  const laterSave = await f.service.saveAnswer(f.alice, {
    ...mutation(laterSession),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  const later = await f.service.readSession(f.alice, laterSave.sessionId);
  const nextPlan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-13",
    "2026-10-31",
  );
  assert.equal(nextPlan.reviews[0].answerId, later.answers.at(-1).answerId);
  assert.equal(nextPlan.reviews[0].scheduled, false);
  const bad = await code.stage2Request(
    new Request(
      "https://synthetic.invalid/api/local/v2/learning/arrange-review",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://synthetic.invalid",
        },
        body: JSON.stringify({ ...body, contractVersion: "bad" }),
      },
    ),
    adapters,
  );
  assert.equal(bad.status, 422);
});
