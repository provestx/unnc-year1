// Real native identity/router/service/repository/source guards. All uploads,
// model output and storage are disposable synthetic SQLite or local D1 data.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  stage3Fixture,
  ALICE,
  BOB,
} from "./fixtures/stage3-runtime-fixture.mjs";
const version = "unnc-stage2-v1";
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};
async function json(response) {
  const value = await response.json();
  assert.equal(response.status, 200, JSON.stringify(value));
  return value;
}
async function ready(t, options = {}) {
  const f = await stage3Fixture(t, { runtime: "SQLite", ...options });
  return answeredGrade(f);
}
async function answeredGrade(f, owner = ALICE) {
  const uploaded = await f.upload(owner);
  const confirmed = await json(
    await f.call(owner, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(uploaded),
    }),
  );
  const source = await json(
    await f.call(
      owner,
      "/materials/initial-questions?materialVersionId=" +
        confirmed.materialVersionId,
    ),
  );
  let envelope = await json(
    await f.call(owner, "/learning/open", {
      method: "POST",
      headers: { "X-Learning-Readback": "session" },
      input: {
        contractVersion: version,
        operationId: crypto.randomUUID(),
        source: {
          materialVersionId: source.materialVersionId,
          setId: source.setId,
          setRevision: source.revision,
          questionIds: source.questions.map((q) => q.questionId),
        },
      },
    }),
  );
  envelope = await json(
    await f.call(owner, "/learning/answer", {
      method: "POST",
      headers: { "X-Learning-Readback": "session" },
      input: {
        contractVersion: version,
        operationId: crypto.randomUUID(),
        sessionId: envelope.receipt.sessionId,
        expectedRevision: envelope.receipt.revision,
        questionId: source.questions[0].questionId,
        answer: "SYNTHETIC_SOURCE_ONLY",
        draft: true,
      },
    }),
  );
  const input = {
    contractVersion: version,
    operationId: crypto.randomUUID(),
    sessionId: envelope.receipt.sessionId,
    expectedRevision: envelope.receipt.revision,
  };
  const submit = (actor = owner, extra = {}) =>
    f.call(actor, "/learning/grade", {
      method: "POST",
      headers: {
        "X-Learning-Readback": "session",
        "X-Learning-Execution": "background",
      },
      input: { ...input, ...extra },
    });
  const read = () =>
    f.call(owner, "/learning/session?sessionId=" + input.sessionId);
  return {
    ...f,
    get sendCount() {
      return f.sendCount;
    },
    input,
    submit,
    read,
  };
}
const grade = (request) => ({
  schemaVersion: "unnc-private-grade-v1",
  items: request.answers.map((a) => ({
    answerId: a.answerId,
    questionId: a.questionId,
    verdict: "correct",
    errorKind: "none",
    feedback: "SYNTHETIC_SAVED_FEEDBACK",
    report: { missingPoints: [], allPoints: ["SYNTHETIC_FULL_POINT"] },
    nextPrompt: "How can this be applied?",
    sources: request.source.questions.find((q) => q.questionId === a.questionId)
      .sources,
  })),
});
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: accepted receipt precedes AI; durable recovery sends once across concurrent wakeups, reads and replay`, async (t) => {
    const entered = deferred(),
      release = deferred();
    const f = await ready(t, {
      runtime,
      egress: async (request) => {
        const identity = f.api.createIdentityPort(f.env);
        const actor = await identity.revalidate(
          request.actor,
          "own:learning:grade",
        );
        await identity.revalidate(actor, "own:learning:read");
        assert.ok((await identity.transactionChecks(actor)).length > 0);
        await assert.rejects(
          identity.revalidate({ ...actor }, "own:learning:grade"),
          (e) => e.code === "FORBIDDEN",
        );
      },
      transport: async (request) => {
        entered.resolve();
        await release.promise;
        return {
          output: grade(request),
          usage: { inputTokens: 10, outputTokens: 20 },
        };
      },
    });
    let wakes = 0;
    f.env.ROUTINE_FIRE = {
      idFromName(name) {
        assert.equal(name, "learning-grade-wakeup-v1");
        return name;
      },
      get() {
        return {
          async scheduleLearningGrades() {
            wakes++;
          },
        };
      },
    };
    const accepted = await json(await f.submit());
    assert.equal(accepted.receipt.operationId, f.input.operationId);
    assert.equal(accepted.session.job.state, "queued");
    assert.equal(
      f.sendCount,
      0,
      "HTTP acceptance must not run or await the model",
    );
    assert.equal(wakes, 1);
    await json(await f.read());
    await json(await f.read());
    assert.equal(f.sendCount, 0, "report reads must never start AI");
    const work = f.instance.reconcileLearning(false);
    await entered.promise;
    assert.equal((await json(await f.read())).session.job.state, "running");
    await f.instance.reconcileLearning(false);
    assert.equal(f.sendCount, 1);
    release.resolve();
    await work;
    const complete = (await json(await f.read())).session;
    assert.equal(complete.job.state, "complete");
    assert.equal(complete.answers[0].text, "SYNTHETIC_SOURCE_ONLY");
    assert.equal(
      complete.answers[0].grade.feedback,
      "SYNTHETIC_SAVED_FEEDBACK",
    );
    await f.instance.reconcileLearning(false);
    assert.equal(
      (await json(await f.submit())).receipt.operationId,
      f.input.operationId,
    );
    assert.equal(f.sendCount, 1);
  });
test("lost alarm notification retains durable acceptance and minute-style recovery; no client retry is needed", async (t) => {
  const f = await ready(t);
  f.env.ROUTINE_FIRE = {
    idFromName: (name) => name,
    get: () => ({
      async scheduleLearningGrades() {
        throw Error("synthetic lost wakeup");
      },
    }),
  };
  await json(await f.submit());
  assert.equal(f.sendCount, 0);
  await f.instance.reconcileLearning(false);
  assert.equal((await json(await f.read())).session.job.state, "complete");
  assert.equal(f.sendCount, 1);
});
test("background execution fails closed on revoked grants, foreign submission and forged request fields", async (t) => {
  const f = await ready(t);
  assert.equal((await f.submit(BOB)).status, 404);
  assert.equal(
    (await f.submit(ALICE, { authorizationRevision: "forged" })).status,
    422,
  );
  await json(await f.submit());
  await f.run(
    "INSERT INTO account_grant_state VALUES(?,'changed') ON CONFLICT(user_id) DO UPDATE SET revision='changed'",
    ALICE,
  );
  await f.instance.reconcileLearning(false);
  assert.equal(f.sendCount, 0);
});
test("invalid returned feedback is a recorded failure, not success or automatically retried AI", async (t) => {
  const f = await ready(t, {
    transport: async () => ({
      output: { schemaVersion: "invalid" },
      usage: { inputTokens: 10, outputTokens: 20 },
    }),
  });
  await json(await f.submit());
  await f.instance.reconcileLearning(false);
  const failed = (await json(await f.read())).session;
  assert.equal(failed.job.state, "failed");
  assert.equal(failed.job.delivery, "returned");
  assert.equal(failed.job.failureCode, "UNSAFE_OUTPUT");
  assert.equal(failed.answers[0].grade, null);
  await f.instance.reconcileLearning(false);
  await json(await f.read());
  assert.equal(f.sendCount, 1);
});
test("source rejection before the send claim records an unsent failure without model execution", async (t) => {
  const f = await ready(t);
  await json(await f.submit());
  const at = new Date().toISOString();
  await f.run(
    "UPDATE material_upload_receipts SET revoked_at=?,payload=json_set(payload,'$.revokedAt',?) WHERE owner_id=?",
    at,
    at,
    ALICE,
  );
  await f.instance.reconcileLearning(false);
  const row = await f.DB.prepare(
    "SELECT payload FROM private_learning_sessions WHERE session_id=?",
  )
    .bind(f.input.sessionId)
    .first();
  const saved = JSON.parse(row.payload);
  assert.equal(saved.job.state, "failed");
  assert.equal(saved.job.delivery, "not_sent");
  assert.equal(saved.job.failureCode, "SOURCE_UNAVAILABLE");
  assert.equal(f.sendCount, 0);
  await f.instance.reconcileLearning(false);
  assert.equal(f.sendCount, 0);
});
test("uncertain delivery stays fenced and is never restarted by report reads or reconciliation", async (t) => {
  const f = await ready(t, {
    transport: async () => {
      throw Error("synthetic uncertain transport");
    },
  });
  await json(await f.submit());
  await f.instance.reconcileLearning(false);
  const session = (await json(await f.read())).session;
  assert.equal(session.job.state, "unknown");
  assert.equal(session.job.delivery, "possibly_sent");
  await f.instance.reconcileLearning(false);
  await json(await f.read());
  assert.equal(f.sendCount, 1);
});

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: two oldest grades with revoked authorization do not starve a later authorized owner`, async (t) => {
    const f = await ready(t, { runtime });
    await json(await f.submit());
    const second = await answeredGrade(f);
    await json(await second.submit());
    const later = await answeredGrade(f, BOB);
    await json(await later.submit());
    assert.deepEqual(await f.instance.reconcileLearning(true), [
      f.input.sessionId,
      second.input.sessionId,
    ]);
    const pendingRows = async () =>
      (
        await f.DB.prepare(
          "SELECT payload FROM private_learning_sessions WHERE owner_id=? ORDER BY session_id",
        )
          .bind(ALICE)
          .all()
      ).results;
    const prior = await pendingRows();
    await f.run(
      "INSERT INTO account_grant_state VALUES(?,'revoked-after-acceptance') ON CONFLICT(user_id) DO UPDATE SET revision=excluded.revision",
      ALICE,
    );
    assert.deepEqual(await f.instance.reconcileLearning(true), [
      later.input.sessionId,
    ]);
    await f.instance.reconcileLearning(false);
    assert.equal(
      (await json(await later.read())).session.job.state,
      "complete",
    );
    assert.equal(f.sendCount, 1);
    assert.deepEqual(
      await pendingRows(),
      prior,
      "revoked acceptance and original answers remain unchanged",
    );
    await f.instance.reconcileLearning(false);
    assert.equal(f.sendCount, 1);
  });

  test(`${runtime}: interrupted completion recovers the persisted validated result without another model call or charge`, async (t) => {
    const f = await ready(t, { runtime });
    await json(await f.submit());
    await f.run(
      "CREATE TRIGGER synthetic_interrupt_completion BEFORE INSERT ON private_learning_operations WHEN NEW.route='grade.complete' BEGIN SELECT RAISE(ABORT,'synthetic completion interruption'); END",
    );
    await f.instance.reconcileLearning(false);
    const interrupted = (await json(await f.read())).session;
    assert.equal(interrupted.job.state, "validated");
    assert.equal(interrupted.job.delivery, "returned");
    assert.ok(interrupted.job.validatedGrade);
    assert.equal(interrupted.answers[0].grade, null);
    assert.equal(f.sendCount, 1);
    const ledgerRows = async () =>
      (
        await f.DB.prepare(
          "SELECT payload FROM private_learning_model_calls WHERE session_id=?",
        )
          .bind(f.input.sessionId)
          .all()
      ).results;
    const ledgerBefore = await ledgerRows();
    assert.equal(ledgerBefore.length, 1);
    const budgetRow = () =>
      f.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'",
      ).first();
    const budgetBefore = await budgetRow();
    assert.ok(budgetBefore);
    await f.run("DROP TRIGGER synthetic_interrupt_completion");
    await f.instance.reconcileLearning(false);
    const recovered = (await json(await f.read())).session;
    assert.equal(recovered.job.state, "complete");
    assert.ok(recovered.answers[0].grade);
    assert.equal(f.sendCount, 1);
    assert.deepEqual(await ledgerRows(), ledgerBefore);
    assert.deepEqual(await budgetRow(), budgetBefore);
  });
}
