// Real SQLite service/repository/auth; all source material and answers synthetic.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  setup,
  code,
  answered,
  mutation,
  initialSet,
  selection,
} from "./stage3-learning-fixture.mjs";

test("session read checks authority before and after source without duplicate middle checks", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  let checks = 0;
  const service = new code.PrivateLearningService({
    ...f.dependencies,
    identity: {
      ...f.identity,
      async revalidate(...args) {
        checks++;
        return f.identity.revalidate(...args);
      },
    },
  });
  const result = await service.readSession(f.alice, saved.sessionId);
  assert.equal(result.sessionId, saved.sessionId);
  assert.equal(checks, 3);
  const revokedDuringSource = new code.PrivateLearningService({
    ...f.dependencies,
    materials: {
      ...f.dependencies.materials,
      async availability(...args) {
        const result = await f.dependencies.materials.availability(...args);
        await f.revoke();
        return result;
      },
    },
  });
  await assert.rejects(
    revokedDuringSource.readSession(f.alice, saved.sessionId),
    {
      code: "AUTH_REQUIRED",
    },
  );
});

test("owner can soft-delete source-unavailable history with conflict and replay protection", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  f.eligible(false);
  const before = await f.service.readSession(f.alice, saved.sessionId);
  assert.equal(before.readOnly, true);
  const request = mutation(before);
  await assert.rejects(f.service.archive(f.bob, request), {
    code: "NOT_FOUND",
  });
  await assert.rejects(
    f.service.archive(f.alice, {
      ...request,
      expectedRevision: crypto.randomUUID(),
    }),
    { code: "REVISION_CONFLICT" },
  );
  const receipt = await f.service.archive(f.alice, request);
  assert.deepEqual(await f.service.archive(f.alice, request), receipt);
  const after = await f.service.readSession(f.alice, saved.sessionId);
  assert.equal(after.state, "archived");
  assert.deepEqual(after.answers, before.answers);
  assert.deepEqual(after.source, before.source);
  await assert.rejects(f.service.restore(f.alice, mutation(after)), {
    code: "SOURCE_UNAVAILABLE",
  });
});

for (const change of ["questions_changed", "withdrawn", "source_unknown"]) {
  test(`saved original answers and feedback remain read-only when ${change}`, async (t) => {
    const f = await setup(t);
    const saved = await answered(f);
    const request = mutation(saved);
    await f.service.requestGrade(f.alice, request);
    await f.service.executeGrade(f.alice, saved.sessionId, request.operationId);
    const graded = await f.service.readSession(f.alice, saved.sessionId);
    await f.service.saveAnswer(f.alice, {
      ...mutation(graded),
      questionId: "SYN-Q1",
      answer: "Updated answer awaiting user-requested grading",
    });
    const before = await f.service.readSession(f.alice, saved.sessionId);
    assert.ok(before.answers[0].grade);
    let service = f.service;
    if (change === "questions_changed") {
      const changed = structuredClone(initialSet);
      changed.questions[0].prompt = "Changed current source prompt";
      f.source(changed);
    } else if (change === "withdrawn") f.eligible(false);
    else
      service = new code.PrivateLearningService({
        ...f.dependencies,
        materials: {
          ...f.dependencies.materials,
          availability: async () => {
            throw new code.LearningError("UNAVAILABLE", 503);
          },
        },
      });
    const after = await service.readSession(f.alice, saved.sessionId);
    assert.equal(after.readOnly, true);
    assert.deepEqual(after.answers, before.answers);
    assert.deepEqual(after.source, before.source);
    assert.deepEqual(after.job, before.job);
    assert.equal(after.revision, before.revision);
    await assert.rejects(
      service.saveAnswer(f.alice, {
        ...mutation(after),
        questionId: "SYN-Q1",
        answer: "must not save after source changed",
      }),
      (e) => ["SOURCE_UNAVAILABLE", "UNAVAILABLE"].includes(e.code),
    );
    if (change === "source_unknown") {
      // The existing D1 commit guard may still accept a queue entry when the
      // stored source remains valid; execution must freshly resolve it before
      // any send, so a transient read failure cannot result in paid work.
      const queued = mutation(after);
      await service.requestGrade(f.alice, queued);
      await assert.rejects(
        service.executeGrade(f.alice, after.sessionId, queued.operationId),
        { code: "UNAVAILABLE" },
      );
    } else {
      await assert.rejects(
        service.requestGrade(f.alice, mutation(after)),
        (e) => ["SOURCE_UNAVAILABLE", "UNAVAILABLE"].includes(e.code),
      );
    }
    assert.equal(
      f.counters.sends,
      1,
      "read-only history must not resend grading",
    );
    await assert.rejects(service.readSession(f.bob, saved.sessionId), {
      code: "NOT_FOUND",
    });
    await f.revoke();
    await assert.rejects(service.readSession(f.alice, saved.sessionId), {
      code: "AUTH_REQUIRED",
    });
  });
}

test("history title survives current question-set changes; unknown metadata never implies a damaged record", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const changed = structuredClone(initialSet);
  changed.revision = "new-current-question-set";
  f.source(changed);
  const materials = {
    ...f.dependencies.materials,
    learningSourceMetadata: async (principal, id) => ({
      title: "Persisted owner material name",
      availability: await f.dependencies.materials.availability(principal, id),
      initialQuestions: changed,
      qualificationRevision: null,
    }),
  };
  const service = new code.PrivateLearningService({
    ...f.dependencies,
    materials,
  });
  const history = await service.readHistory(f.alice, 50, true);
  assert.equal(history[0].sessionId, saved.sessionId);
  assert.equal(
    history[0].summary.materialTitle,
    "Persisted owner material name",
  );
  assert.equal(history[0].summary.sourceAvailable, false);
  assert.equal(history[0].summary.readOnly, true);
  materials.learningSourceMetadata = async () => {
    throw new code.LearningError("UNAVAILABLE", 503);
  };
  const unknown = await service.readHistory(f.alice, 50, true);
  assert.equal(unknown[0].summary.materialTitle, null);
  assert.equal(unknown[0].summary.sourceAvailable, false);
  assert.equal(unknown[0].summary.readOnly, true);
  assert.deepEqual(await service.readHistory(f.bob, 50, true), []);
});

test("history still rejects corrupted saved source and revoked read capability", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const stored = await f.repository.session(f.alice.accountId, saved.sessionId);
  const service = new code.PrivateLearningService({
    ...f.dependencies,
    repository: {
      ...f.repository,
      session: async () => ({
        ...stored,
        source: { ...stored.source, fingerprint: "a".repeat(64) },
      }),
    },
  });
  await assert.rejects(service.readSession(f.alice, saved.sessionId), {
    code: "SOURCE_UNAVAILABLE",
  });
  const noRead = { ...f.alice, capabilities: [] };
  await assert.rejects(f.service.readSession(noRead, saved.sessionId), {
    code: "FORBIDDEN",
  });
  await assert.rejects(f.service.readHistory(noRead, 50, true), {
    code: "FORBIDDEN",
  });
  assert.equal(f.counters.sends, 0);
});

test("currently matching source still permits continuation without a new session", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const current = await f.service.readSession(f.alice, saved.sessionId);
  assert.notEqual(current.readOnly, true);
  const receipt = await f.service.saveAnswer(f.alice, {
    ...mutation(current),
    questionId: selection.questionIds[0],
    answer: "Updated synthetic original answer",
  });
  assert.equal(receipt.sessionId, saved.sessionId);
  assert.equal((await f.service.readHistory(f.alice)).length, 1);
  assert.equal(f.counters.sends, 0);
});
