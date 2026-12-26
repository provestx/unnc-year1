import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  setup,
  queued,
  answered,
  mutation,
  syntheticGrade,
  code,
} from "./stage3-learning-fixture.mjs";
async function legacyFixture(t, forge = false, choice = 0) {
  const f = await setup(t, {
    send: async (request) => {
      const output = syntheticGrade(request);
      output.items[0].verdict = "partial";
      output.items[0].errorKind = "minor";
      output.items[0].report = {
        missingPoints: ["Synthetic missing point"],
        allPoints: ["Synthetic key point"],
        review: {
          options: [
            {
              afterDays: 1,
              localTime: "19:00",
              durationMinutes: 8,
              reason: "Review tomorrow.",
            },
            {
              afterDays: 3,
              localTime: "10:00",
              durationMinutes: 10,
              reason: "Review again.",
            },
          ],
        },
      };
      return { output, usage: { inputTokens: 10, outputTokens: 20 } };
    },
  });
  const { receipt } = await queued(f);
  await f.service.executeGrade(f.alice, receipt.sessionId, receipt.operationId);
  const session = await f.service.readSession(f.alice, receipt.sessionId);
  const answer = session.answers[0];
  const material = {
    materialVersionId: session.source.selection.materialVersionId,
    filename: "Synthetic.pdf",
    displayName: "Synthetic.pdf",
    courseId: null,
  };
  const library = [material];
  f.dependencies.reviewMaterialLibrary = async () => library;
  const original = await f.service.reviewTaskInput(
    f.alice,
    { sessionId: session.sessionId, answerId: answer.answerId, choice },
    library,
  );
  const taskInput = forge
    ? {
        ...original.taskInput,
        patch: { ...original.taskInput.patch, title: "Other task" },
      }
    : original.taskInput;
  const data = { tasks: [], courses: [] },
    scope = { ownerId: f.alice.accountId, source: "provided" };
  const task = await code.saveSiteTask({ DB: f.DB }, data, taskInput, scope);
  return { f, session, answer, library, task, data, scope };
}
const plan = async (f) =>
  (await f.service.readReviewPlan(f.alice, "2026-10-13", "2026-10-31")).reviews;
async function dashboardReview(x) {
  const board = await x.f.service.readMasteryDashboard(x.f.alice, x.library);
  return board.materials[0].cells.find((cell) => cell.key === "review");
}
test("legacy options share one snapshot but recheck source before verification", async (t) => {
  const x = await legacyFixture(t, false, 1);
  const readSession = x.f.service.readSession.bind(x.f.service);
  let calls = 0,
    withdraw = false;
  x.f.service.readSession = async (...args) => {
    calls++;
    if (withdraw && calls === 2) x.f.eligible(false);
    return readSession(...args);
  };
  assert.equal((await plan(x.f))[0].legacyStatus, "verified");
  assert.equal(calls, 2);
  calls = 0;
  withdraw = true;
  assert.equal((await plan(x.f))[0].legacyStatus, "uncertain");
  assert.equal(calls, 2);
});
test("legacy recommendation requires exact immutable receipt and verified source, preserves later task edits", async (t) => {
  const x = await legacyFixture(t);
  let rows = await plan(x.f);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].legacyStatus, "verified");
  assert.equal(rows[0].scheduled, true);
  assert.equal(rows[0].taskId, x.task.task.id);
  assert.equal(rows[0].scheduledDate, "2026-10-14");
  const edit = await code.saveSiteTask(
    { DB: x.f.DB },
    x.data,
    {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: x.task.task.pageId,
      baseVersion: x.task.task.version,
      patch: { due: "2026-10-20" },
    },
    x.scope,
  );
  rows = await plan(x.f);
  assert.equal(rows[0].scheduledDate, "2026-10-20");
  assert.equal((await dashboardReview(x)).nextDate, "2026-10-20");
  await assert.rejects(
    x.f.service.prepareReviewTask(
      x.f.alice,
      {
        operationId: crypto.randomUUID(),
        sessionId: x.session.sessionId,
        answerId: x.answer.answerId,
        date: "2026-10-16",
      },
      x.library,
    ),
    (e) => e.code === "REVISION_CONFLICT",
  );
  assert.equal(
    await x.f.repository.legacyReviewReceiptHash(
      x.f.bob.accountId,
      x.answer.answerId,
    ),
    null,
  );
  x.f.eligible(false);
  assert.equal((await plan(x.f)).length, 0);
  assert.equal(edit.task.due, "2026-10-20");
});
test("same-id different task is explicitly uncertain, cannot start or create duplicate", async (t) => {
  const x = await legacyFixture(t, true),
    rows = await plan(x.f);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].legacyStatus, "uncertain");
  assert.equal((await dashboardReview(x)).nextDate, null);
  assert.equal(rows[0].scheduled, false);
  assert.equal(rows[0].legacyTaskId, x.task.task.id);
  await assert.rejects(
    x.f.service.reviewTarget(x.f.alice, x.session.sessionId, x.answer.answerId),
    (e) => e.code === "REVISION_CONFLICT",
  );
  await assert.rejects(
    x.f.service.prepareReviewTask(
      x.f.alice,
      {
        operationId: crypto.randomUUID(),
        sessionId: x.session.sessionId,
        answerId: x.answer.answerId,
        date: "2026-10-16",
      },
      x.library,
    ),
    (e) => e.code === "REVISION_CONFLICT",
  );
  const report = await x.f.service.readReviewResults(
    x.f.alice,
    x.session.sessionId,
  );
  assert.equal(
    report.results.find((item) => item.answerId === x.answer.answerId)
      .legacyStatus,
    "uncertain",
  );
});
test("verified earlier-cycle task blocks new arrangement until it is settled", async (t) => {
  const x = await legacyFixture(t);
  const newText = await answered(x.f);
  const session = await x.f.service.readSession(x.f.alice, newText.sessionId);
  const saved = await x.f.service.saveAnswer(x.f.alice, {
    ...mutation(session),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  const current = await x.f.service.readSession(x.f.alice, saved.sessionId);
  const answer = current.answers.at(-1);
  const rows = await plan(x.f);
  assert.equal(rows[0].legacyStatus, "previous");
  assert.equal(rows[0].legacyTaskId, x.task.task.id);
  assert.equal(rows[0].answerId, answer.answerId);
  await assert.rejects(
    x.f.service.reviewTarget(x.f.alice, current.sessionId, answer.answerId),
    (e) => e.code === "REVISION_CONFLICT",
  );
  await code.saveSiteTask(
    { DB: x.f.DB },
    x.data,
    {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: x.task.task.pageId,
      baseVersion: x.task.task.version,
      patch: { completed: true },
    },
    x.scope,
  );
  const after = await plan(x.f);
  assert.equal(after[0].legacyStatus, undefined);
  assert.equal(after[0].scheduled, false);
});

function reviewId(accountId, basis) {
  const d = createHash("sha256")
    .update(
      `unnc-review-open-v1:${accountId}:${basis.sessionId}:${basis.answerId}`,
    )
    .digest("hex");
  return `${d.slice(0, 8)}-${d.slice(8, 12)}-4${d.slice(13, 16)}-${((parseInt(d[16], 16) & 3) | 8).toString(16)}${d.slice(17, 20)}-${d.slice(20, 32)}`;
}
async function startLegacy(x) {
  const basis = { sessionId: x.session.sessionId, answerId: x.answer.answerId };
  const source = await x.f.service.reviewTarget(
    x.f.alice,
    basis.sessionId,
    basis.answerId,
  );
  const opened = await x.f.service.open(x.f.alice, {
    operationId: reviewId(x.f.alice.accountId, basis),
    source,
    mode: "recall",
    reviewBasis: basis,
  });
  return x.f.service.readSession(x.f.alice, opened.sessionId);
}
test("verified legacy task completes atomically with new attempt while its original receipt stays intact", async (t) => {
  const x = await legacyFixture(t);
  const receiptId = `site-task-op:${x.f.alice.accountId}:${x.answer.answerId}`;
  const original = x.f.sql
    .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
    .get(receiptId).payload;
  const review = await startLegacy(x);
  assert.equal(review.reviewLegacyTask.taskId, x.task.task.id);
  const input = {
    ...mutation(review),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  };
  const saved = await x.f.service.saveAnswer(x.f.alice, input);
  const state = JSON.parse(
    x.f.sql
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .get(`site-tasks:${x.f.alice.accountId}`).payload,
  );
  assert.equal(
    state.tasks.find((task) => task.id === x.task.task.id).completed,
    true,
  );
  assert.equal(
    x.f.sql
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .get(receiptId).payload,
    original,
  );
  assert.deepEqual(await x.f.service.saveAnswer(x.f.alice, input), saved);
  const next = await plan(x.f);
  assert.equal((await dashboardReview(x)).nextDate, null);
  assert.equal(next[0].legacyStatus, undefined);
  assert.notEqual(next[0].answerId, x.answer.answerId);
});
test("legacy receipt change between opening and save rejects the whole attempted completion", async (t) => {
  const x = await legacyFixture(t);
  const review = await startLegacy(x);
  const id = `site-task-op:${x.f.alice.accountId}:${x.answer.answerId}`;
  const old = JSON.parse(
    x.f.sql.prepare("SELECT payload FROM workbench_snapshot WHERE id=?").get(id)
      .payload,
  );
  old.task.title = "altered while keeping requestHash";
  x.f.sql
    .prepare("UPDATE workbench_snapshot SET payload=? WHERE id=?")
    .run(JSON.stringify(old), id);
  const input = {
    ...mutation(review),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  };
  await assert.rejects(x.f.service.saveAnswer(x.f.alice, input));
  const state = JSON.parse(
    x.f.sql
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .get(`site-tasks:${x.f.alice.accountId}`).payload,
  );
  assert.equal(state.tasks[0].completed, false);
  assert.equal(
    (await x.f.service.readSession(x.f.alice, review.sessionId)).answers.length,
    0,
  );
});

test("legacy receipt same-hash mutation during completion fails the exact-payload transaction fence", async (t) => {
  const x = await legacyFixture(t);
  const review = await startLegacy(x);
  const id = `site-task-op:${x.f.alice.accountId}:${x.answer.answerId}`;
  const guard = x.f.dependencies.commitGuard,
    original = guard.checks.bind(guard);
  let inject = true;
  guard.checks = async (...args) => {
    if (inject) {
      inject = false;
      const row = JSON.parse(
        x.f.sql
          .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .get(id).payload,
      );
      row.task.title = "tampered after completion preparation";
      x.f.sql
        .prepare("UPDATE workbench_snapshot SET payload=? WHERE id=?")
        .run(JSON.stringify(row), id);
    }
    return original(...args);
  };
  const input = {
    ...mutation(review),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  };
  await assert.rejects(x.f.service.saveAnswer(x.f.alice, input));
  const state = JSON.parse(
    x.f.sql
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .get(`site-tasks:${x.f.alice.accountId}`).payload,
  );
  assert.equal(state.tasks[0].completed, false);
  assert.equal(
    (await x.f.service.readSession(x.f.alice, review.sessionId)).answers.length,
    0,
  );
});
for (const field of ["completed", "archived"])
  test(`verified legacy same-basis ${field} does not regenerate suggestion`, async (t) => {
    const x = await legacyFixture(t);
    await code.saveSiteTask(
      { DB: x.f.DB },
      x.data,
      {
        opId: crypto.randomUUID(),
        kind: "update",
        pageId: x.task.task.pageId,
        baseVersion: x.task.task.version,
        patch: { [field]: true },
      },
      x.scope,
    );
    assert.equal((await plan(x.f)).length, 0);
    await assert.rejects(
      x.f.service.reviewTarget(
        x.f.alice,
        x.session.sessionId,
        x.answer.answerId,
      ),
      (e) => e.code === "REVISION_CONFLICT",
    );
  });

test("restoring either a verified legacy or newer review respects its active counterpart", async (t) => {
  const x = await legacyFixture(t),
    { f, scope, data, library } = x;
  const state = () =>
    JSON.parse(
      f.sql
        .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
        .get("site-tasks:" + f.alice.accountId).payload,
    ).tasks;
  const edit = async (patch) =>
    code.saveSiteTask(
      { DB: f.DB },
      data,
      {
        opId: crypto.randomUUID(),
        kind: "update",
        pageId: x.task.task.id,
        baseVersion: state()[0].version,
        patch,
      },
      scope,
      {
        conflictingLegacyReview: (...args) =>
          f.service.conflictingLegacyReview(f.alice, ...args),
      },
    );
  assert.equal((await plan(f))[0].legacyStatus, "verified");
  const next = await answered(f);
  await f.service.saveAnswer(f.alice, {
    ...mutation(next),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  assert.equal((await plan(f))[0].legacyStatus, "previous");
  await edit({ archived: true });
  const entry = (await plan(f))[0];
  assert.equal(entry.scheduled, false);
  const accepted = await f.service.prepareReviewTask(
    f.alice,
    {
      operationId: crypto.randomUUID(),
      sessionId: entry.sessionId,
      answerId: entry.answerId,
      date: "2026-10-22",
    },
    library,
  );
  await code.saveSiteTask(
    { DB: f.DB },
    data,
    accepted.taskInput,
    scope,
    accepted.options,
  );
  await assert.rejects(edit({ archived: false }), /已有未完成/);
  library[0].displayName = "Renamed file.pdf";
  await assert.rejects(edit({ archived: false }), /已有未完成/);
  f.eligible(false);
  f.dependencies.reviewMaterialLibrary = async () => [];
  await assert.rejects(edit({ archived: false }), /已有未完成/);
  f.eligible(true);
  library[0].displayName = "Synthetic.pdf";
  f.dependencies.reviewMaterialLibrary = async () => library;
  assert.equal(state().filter((e) => !e.completed && !e.archived).length, 1);
  assert.equal((await plan(f))[0].scheduledDate, "2026-10-22");
  const current = state().find((t) => t.reviewLink);
  const newer = await code.saveSiteTask(
    { DB: f.DB },
    data,
    {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: current.id,
      baseVersion: current.version,
      patch: { archived: true },
    },
    scope,
  );
  await edit({ archived: false });
  await assert.rejects(
    code.saveSiteTask(
      { DB: f.DB },
      data,
      {
        opId: crypto.randomUUID(),
        kind: "update",
        pageId: current.id,
        baseVersion: newer.task.version,
        patch: { archived: false },
      },
      scope,
      {
        conflictingLegacyReview: (...args) =>
          f.service.conflictingLegacyReview(f.alice, ...args),
      },
    ),
    /已有未完成/,
  );
  assert.equal(state().filter((e) => !e.completed && !e.archived).length, 1);
  assert.equal(
    await f.service.conflictingLegacyReview(
      f.bob,
      [x.task.task.id],
      [current.reviewLink],
    ),
    false,
  );
});
test("a same-id unrelated task cannot be treated as a legacy commitment on restore", async (t) => {
  const x = await legacyFixture(t, true);
  const { selection } = x.session.source;
  assert.equal(
    await x.f.service.conflictingLegacyReview(
      x.f.alice,
      [x.task.task.id],
      [{ ...selection, questionId: x.answer.questionId }],
    ),
    false,
  );
});

test("archiving the original practice cannot make its open legacy obligation disappear on creation", async (t) => {
  const { f, session, library } = await legacyFixture(t);
  const next = await answered(f);
  await f.service.saveAnswer(f.alice, {
    ...mutation(next),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  await f.service.archive(f.alice, mutation(session));
  const [entry] = await plan(f);
  assert.equal(entry.legacyStatus, "previous");
  await assert.rejects(
    f.service.prepareReviewTask(
      f.alice,
      {
        operationId: crypto.randomUUID(),
        sessionId: entry.sessionId,
        answerId: entry.answerId,
        date: "2026-10-22",
      },
      library,
    ),
    (e) => e.code === "REVISION_CONFLICT",
  );
});

test("two pre-upgrade receipts still conflict after archiving the source practice", async (t) => {
  const { f, task, session, data, scope, library } = await legacyFixture(t);
  const edit = (baseVersion, archived) =>
    code.saveSiteTask(
      { DB: f.DB },
      data,
      {
        opId: crypto.randomUUID(),
        kind: "update",
        pageId: task.task.id,
        baseVersion,
        patch: { archived },
      },
      scope,
      {
        conflictingLegacyReview: (...args) =>
          f.service.conflictingLegacyReview(f.alice, ...args),
      },
    );
  const closed = await edit(task.task.version, true);
  await f.service.archive(f.alice, mutation(session));
  const { receipt } = await queued(f);
  await f.service.executeGrade(f.alice, receipt.sessionId, receipt.operationId);
  const second = await f.service.readSession(f.alice, receipt.sessionId);
  const { taskInput } = await f.service.reviewTaskInput(
    f.alice,
    {
      sessionId: second.sessionId,
      answerId: second.answers[0].answerId,
      choice: 1,
    },
    library,
  );
  await code.saveSiteTask({ DB: f.DB }, data, taskInput, scope);
  await assert.rejects(edit(closed.task.version, false), /已有未完成/);
});
