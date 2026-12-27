// Real native identity/router/service/repository/source guards. All uploads,
// model output and storage are disposable synthetic SQLite or local D1 data.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  stage3Fixture,
  ALICE,
  BOB,
} from "./fixtures/stage3-runtime-fixture.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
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
      headers: {
        "X-Learning-Readback": "session",
        "X-Guided-Answer-Contract": "2",
      },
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
  const answerInput = {
    contractVersion: version,
    operationId: crypto.randomUUID(),
    sessionId: envelope.receipt.sessionId,
    expectedRevision: envelope.receipt.revision,
    questionId: source.questions[0].questionId,
    answer: "SYNTHETIC_SOURCE_ONLY",
    draft: true,
  };
  envelope = await json(
    await f.call(owner, "/learning/answer", {
      method: "POST",
      headers: {
        "X-Learning-Readback": "session",
        "X-Guided-Answer-Contract": "2",
      },
      input: answerInput,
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
    answerInput,
    submit,
    read,
  };
}
async function revokeSources(f, owner = ALICE) {
  const at = new Date().toISOString();
  await f.run(
    "UPDATE material_upload_receipts SET revoked_at=?,payload=json_set(payload,'$.revokedAt',?) WHERE owner_id=?",
    at,
    at,
    owner,
  );
}
async function autosave(f, session) {
  return f.call(ALICE, "/learning/answer", {
    method: "POST",
    headers: { "X-Learning-Readback": "session" },
    input: {
      contractVersion: version,
      operationId: crypto.randomUUID(),
      sessionId: session.sessionId,
      expectedRevision: session.revision,
      questionId: session.source.questions[0].questionId,
      answer: "SYNTHETIC_LATE_AUTOSAVE",
      draft: true,
    },
  });
}
async function assertAnswerReplay(f, pending) {
  const reply = await json(
    await f.call(ALICE, "/learning/answer", {
      method: "POST",
      headers: { "X-Learning-Readback": "session" },
      input: pending.answerInput,
    }),
  );
  assert.equal(reply.receipt.operationId, pending.answerInput.operationId);
}
async function savedEvidence(f, sessionId) {
  return {
    session: await f.DB.prepare(
      "SELECT payload FROM private_learning_sessions WHERE session_id=?",
    )
      .bind(sessionId)
      .first(),
    calls: (
      await f.DB.prepare(
        "SELECT payload FROM private_learning_model_calls WHERE session_id=?",
      )
        .bind(sessionId)
        .all()
    ).results,
    budget: await f.DB.prepare(
      "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'",
    ).first(),
  };
}
// Seed additional disposable stored results from the known synthetic response.
// Every copy has its own session, operation, attempt, request hash and receipts;
// no production result or model transport is used to populate this backlog.
async function seedValidatedBacklog(f, template, count) {
  const writes = [];
  for (let i = 0; i < count; i++) {
    const session = structuredClone(template);
    session.sessionId = crypto.randomUUID();
    session.revision = crypto.randomUUID();
    session.job.operationId = crypto.randomUUID();
    session.job.attemptId = crypto.randomUUID();
    session.job.requestHash = await f.api.requestHash({
      sessionId: session.sessionId,
      operationId: session.job.operationId,
      attemptId: session.job.attemptId,
      source: session.source,
      answers: session.answers.map(({ answerId, questionId, text }) => ({
        answerId,
        questionId,
        text,
      })),
    });
    writes.push(
      f.DB.prepare(
        "INSERT INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)",
      ).bind(
        session.ownerId,
        session.sessionId,
        session.revision,
        session.state,
        session.createdAt,
        session.updatedAt,
        JSON.stringify(session),
      ),
    );
    for (const route of ["grade", "grade.validated"]) {
      const evidence = structuredClone(session);
      if (route === "grade") {
        evidence.revision = crypto.randomUUID();
        evidence.job.state = "queued";
        evidence.job.delivery = "not_sent";
        delete evidence.job.validatedGrade;
      }
      writes.push(
        f.DB.prepare(
          "INSERT INTO private_learning_operations VALUES(?,?,?,?,?,?,?,?)",
        ).bind(
          session.ownerId,
          route,
          session.job.operationId,
          session.job.requestHash,
          session.sessionId,
          evidence.revision,
          JSON.stringify({
            status: "saved",
            operationId: session.job.operationId,
            requestHash: session.job.requestHash,
            sessionId: session.sessionId,
            revision: evidence.revision,
          }),
          JSON.stringify({ version: 1, session: evidence }),
        ),
      );
    }
  }
  await f.DB.batch(writes);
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
  test(`${runtime}: two accepted grades reach the provider independently within one bounded sweep`, async (t) => {
    const entered = deferred(),
      release = deferred();
    let calls = 0;
    const f = await ready(t, {
      runtime,
      transport: async (request) => {
        if (++calls === 2) entered.resolve();
        await release.promise;
        return {
          output: grade(request),
          usage: { inputTokens: 10, outputTokens: 20 },
        };
      },
    });
    const second = await answeredGrade(f);
    await json(await f.submit());
    await json(await second.submit());
    const sweep = f.instance.reconcileLearning(false);
    let timer;
    try {
      await Promise.race([
        entered.promise,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("second grade did not start independently")),
            15000,
          );
        }),
      ]);
      assert.equal(calls, 2);
    } finally {
      clearTimeout(timer);
      release.resolve();
      await sweep;
    }
    assert.equal((await json(await f.read())).session.job.state, "complete");
    assert.equal(
      (await json(await second.read())).session.job.state,
      "complete",
    );
    assert.equal(f.sendCount, 2);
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
test("guided background execution claims an explicitly accepted job and saves one result", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {validatedLearningSession} from "./lib/learning/client.ts";',
  });
  const f = await ready(t, {
    api,
    runtime: "D1",
    transport: async (request) => ({
      output: {
        schemaVersion: "unnc-private-grade-v1",
        items: request.answers.map((answer) => ({
          answerId: answer.answerId,
          questionId: answer.questionId,
          verdict: request.guided ? "correct" : "incorrect",
          errorKind: request.guided ? "none" : "core",
          feedback: "SYNTHETIC_FEEDBACK",
          nextPrompt: "Which condition was missing?",
          ...(request.guided ? { keyPoints: ["SYNTHETIC_KEY_POINT"] } : {}),
          sources: request.source.questions[0].sources,
        })),
      },
      usage: { inputTokens: 10, outputTokens: 20 },
    }),
  });
  await json(await f.submit());
  await f.instance.reconcileLearning(false);
  const candidates = (await json(await f.call(ALICE, "/learning/followups")))
    .candidates;
  assert.equal(candidates.length, 1);
  let drill = await json(
    await f.call(ALICE, "/learning/open", {
      method: "POST",
      headers: {
        "X-Learning-Readback": "session",
        "X-Guided-Answer-Contract": "2",
      },
      input: {
        contractVersion: version,
        operationId: crypto.randomUUID(),
        mode: "drill",
        source: candidates[0].source,
        basis: candidates[0].basis,
      },
    }),
  );
  drill = await json(
    await f.call(ALICE, "/learning/answer", {
      method: "POST",
      headers: {
        "X-Learning-Readback": "session",
        "X-Guided-Answer-Contract": "2",
      },
      input: {
        contractVersion: version,
        operationId: crypto.randomUUID(),
        sessionId: drill.receipt.sessionId,
        expectedRevision: drill.receipt.revision,
        questionId: candidates[0].questionId,
        answer: "SYNTHETIC_GUIDED",
        draft: true,
      },
    }),
  );
  const legacyInput = {
    contractVersion: version,
    operationId: crypto.randomUUID(),
    sessionId: drill.receipt.sessionId,
    expectedRevision: drill.receipt.revision,
    questionId: candidates[0].questionId,
    answer: "不会",
    draft: true,
  };
  assert.equal(
    (
      await f.call(ALICE, "/learning/answer", {
        method: "POST",
        input: legacyInput,
      })
    ).status,
    503,
  );
  let verified = (
    await json(
      await f.call(
        ALICE,
        "/learning/session?sessionId=" + drill.receipt.sessionId,
      ),
    )
  ).session;
  assert.deepEqual(verified.answers, []);
  assert.equal(verified.guidedDraft.text, "SYNTHETIC_GUIDED");
  assert.equal(verified.guidedDraft.target.mode, "full");
  drill = await json(
    await f.call(ALICE, "/learning/answer", {
      method: "POST",
      headers: {
        "X-Learning-Readback": "session",
        "X-Guided-Answer-Contract": "2",
      },
      input: {
        ...legacyInput,
        operationId: crypto.randomUUID(),
        answer: "",
        answerKind: "dont_know",
        draft: false,
      },
    }),
  );
  verified = (
    await json(
      await f.call(
        ALICE,
        "/learning/session?sessionId=" + drill.receipt.sessionId,
      ),
    )
  ).session;
  assert.equal(verified.answers.at(-1).condition, "unknown");
  assert.equal(verified.answers.at(-1).kind, "text");
  assert.equal(
    api
      .validatedLearningSession(
        { contractVersion: version, session: verified },
        ALICE,
        verified.sessionId,
      )
      .answers.at(-1).condition,
    "unknown",
  );
  assert.deepEqual(
    verified.answers.map((answer) => answer.text),
    [""],
  );
  assert.equal(verified.guidedDraft.text, "SYNTHETIC_GUIDED");
  assert.equal(verified.guidedDraft.paused, true);
  assert.equal(
    (
      await f.call(ALICE, "/learning/grade", {
        method: "POST",
        headers: {
          "X-Guided-Answer-Contract": "2",
          "X-Learning-Execution": "background",
        },
        input: {
          contractVersion: version,
          operationId: crypto.randomUUID(),
          sessionId: drill.receipt.sessionId,
          expectedRevision: drill.receipt.revision,
        },
      })
    ).status,
    422,
  );
  assert.equal(f.sendCount, 1);
  drill = await json(
    await f.call(ALICE, "/learning/answer", {
      method: "POST",
      headers: {
        "X-Learning-Readback": "session",
        "X-Guided-Answer-Contract": "2",
      },
      input: {
        ...legacyInput,
        operationId: crypto.randomUUID(),
        expectedRevision: drill.receipt.revision,
        answer: "SYNTHETIC_GUIDED",
        draft: true,
      },
    }),
  );
  const input = {
    contractVersion: version,
    operationId: crypto.randomUUID(),
    sessionId: drill.receipt.sessionId,
    expectedRevision: drill.receipt.revision,
  };
  const submit = () =>
    f.call(ALICE, "/learning/grade", {
      method: "POST",
      headers: {
        "X-Learning-Readback": "session",
        "X-Learning-Execution": "background",
        "X-Guided-Answer-Contract": "2",
      },
      input,
    });
  const accepted = await json(await submit());
  assert.equal(accepted.session.job.state, "queued");
  assert.equal(f.sendCount, 1);
  const evidence = await f.DB.prepare(
    "SELECT json_extract(evidence,'$.mastery.followupExecution') AS flag FROM private_learning_operations WHERE route='grade' AND operation_id=?",
  )
    .bind(input.operationId)
    .first();
  assert.equal(evidence.flag, "background-v1");
  const legacyId = crypto.randomUUID();
  const legacy = structuredClone(accepted.session);
  legacy.sessionId = legacyId;
  legacy.job.operationId = crypto.randomUUID();
  await f.DB.prepare(
    "INSERT INTO private_learning_sessions(owner_id,session_id,revision,state,created_at,updated_at,payload) VALUES(?,?,?,?,?,?,?)",
  )
    .bind(
      legacy.ownerId,
      legacyId,
      legacy.revision,
      legacy.state,
      legacy.createdAt,
      legacy.updatedAt,
      JSON.stringify(legacy),
    )
    .run();
  const eligible = await f.instance.reconcileLearning(true);
  assert.ok(
    !eligible.includes(legacyId),
    "an unmarked historical drill stays excluded",
  );
  await Promise.all([
    f.instance.reconcileLearning(false),
    f.instance.reconcileLearning(false),
  ]);
  const completed = (
    await json(
      await f.call(ALICE, "/learning/session?sessionId=" + input.sessionId),
    )
  ).session;
  assert.equal(completed.job.state, "complete");
  assert.equal(completed.guided.state, "passed");
  assert.equal(completed.guidedDraft, undefined);
  assert.deepEqual(
    completed.answers.map((answer) => answer.text),
    ["", "SYNTHETIC_GUIDED"],
  );
  assert.equal(completed.answers.at(-1).condition, "hinted");
  assert.equal(f.sendCount, 2);
  await f.instance.reconcileLearning(false);
  await json(await submit());
  assert.equal(f.sendCount, 2);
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

test("acceptance does not await a stalled alarm RPC; leaving and renewing the browser session cannot cancel durable grading", async (t) => {
  const alarm = deferred(),
    entered = deferred(),
    release = deferred();
  const f = await ready(t, {
    transport: async (request) => {
      entered.resolve();
      await release.promise;
      return {
        output: grade(request),
        usage: { inputTokens: 10, outputTokens: 20 },
      };
    },
  });
  f.env.ROUTINE_FIRE = {
    idFromName: (name) => name,
    get: () => ({ scheduleLearningGrades: () => alarm.promise }),
  };
  const work = [];
  const controller = new AbortController();
  const submitted = new Request(
    await f.request(ALICE, "/learning/grade", {
      method: "POST",
      headers: {
        "X-Learning-Readback": "session",
        "X-Learning-Execution": "background",
      },
      input: f.input,
    }),
    { signal: controller.signal },
  );
  let response;
  try {
    response = await Promise.race([
      f.instance.request(submitted, (promise) => work.push(promise)),
      new Promise((_, reject) => {
        const timer = setTimeout(
          () => reject(Error("ACCEPTANCE_WAITED_FOR_ALARM")),
          1000,
        );
        timer.unref();
      }),
    ]);
  } finally {
    alarm.resolve();
  }
  const accepted = await json(response);
  assert.equal(accepted.session.job.state, "queued");
  assert.equal(work.length, 1);
  controller.abort(); // Browser has left; the durable outbox does not hold its signal.
  await Promise.all(work);
  const expiredToken = await f.api.tokenHash(f.tokens.get(ALICE));
  await f.run(
    "UPDATE auth_sessions SET expires_at=0 WHERE token_hash=?",
    expiredToken,
  );
  const grading = f.instance.reconcileLearning(false);
  await entered.promise;
  assert.equal(f.sendCount, 1);
  assert.equal(
    (await f.read()).status,
    401,
    "old browser session really expired",
  );
  release.resolve();
  await grading;
  const token = "v2." + "9".repeat(64);
  await f.run(
    "INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)",
    await f.api.tokenHash(token),
    ALICE,
    Date.now(),
    Date.now(),
    Date.now() + 3600000,
  );
  f.tokens.set(ALICE, token);
  for (let reload = 0; reload < 3; reload++) {
    const session = (await json(await f.read())).session;
    assert.equal(session.sessionId, accepted.receipt.sessionId);
    assert.equal(session.job.state, "complete");
    assert.equal(session.answers[0].grade.feedback, "SYNTHETIC_SAVED_FEEDBACK");
  }
  await f.instance.reconcileLearning(false);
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
test("invalid returned feedback is retained without a grade or another AI request", async (t) => {
  const f = await ready(t, {
    transport: async () => ({
      output: { schemaVersion: "invalid" },
      usage: { inputTokens: 10, outputTokens: 20 },
    }),
  });
  await json(await f.submit());
  await f.instance.reconcileLearning(false);
  const result = (await json(await f.read())).session;
  assert.equal(result.job.state, "complete");
  assert.equal(result.answers[0].grade, null);
  const row = await f.DB.prepare(
    "SELECT payload FROM private_learning_sessions WHERE session_id=?",
  )
    .bind(f.input.sessionId)
    .first();
  const saved = JSON.parse(row.payload);
  assert.equal(saved.job.validatedGrade.items.length, 0);
  assert.equal(saved.job.validatedGrade.failures.length, 1);
  assert.equal(saved.job.validatedGrade.failures[0].reason, "missing");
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
  test(`${runtime}: late autosave cannot cancel a running grade or discard its billable result`, async (t) => {
    const entered = deferred(),
      release = deferred();
    const f = await ready(t, {
      runtime,
      transport: async (request) => {
        entered.resolve();
        await release.promise;
        return {
          output: grade(request),
          usage: { inputTokens: 10, outputTokens: 20 },
        };
      },
    });
    await json(await f.submit());
    const work = f.instance.reconcileLearning(false);
    let response, before, after;
    try {
      await entered.promise;
      const running = (await json(await f.read())).session;
      assert.equal(running.job.state, "running");
      before = await savedEvidence(f, f.input.sessionId);
      await assertAnswerReplay(f, f);
      response = await autosave(f, running);
      const explicit = await f.call(ALICE, "/learning/answer", {
        method: "POST",
        input: {
          ...f.answerInput,
          operationId: crypto.randomUUID(),
          expectedRevision: running.revision,
          answer: "SYNTHETIC_EXPLICIT_CHANGE",
          draft: false,
        },
      });
      assert.equal(explicit.status, 409);
      after = await savedEvidence(f, f.input.sessionId);
    } finally {
      release.resolve();
      await work;
    }
    const saved = (await json(await f.read())).session;
    const evidence = await savedEvidence(f, f.input.sessionId);
    t.diagnostic(
      JSON.stringify({
        runtime,
        autosaveStatus: response.status,
        finalJobState: saved.job.state,
        sends: f.sendCount,
        billing: JSON.parse(evidence.calls[0].payload).result.billing,
      }),
    );
    assert.equal(response.status, 409);
    assert.deepEqual(
      after,
      before,
      "autosave must not alter a claimed job or its finances",
    );
    assert.equal(saved.job.state, "complete");
    assert.equal(saved.answers[0].text, "SYNTHETIC_SOURCE_ONLY");
    assert.ok(saved.answers[0].grade);
    assert.equal(f.sendCount, 1);
    assert.equal(evidence.calls.length, 1);
  });

  test(`${runtime}: autosave preserves queued, validated and unknown jobs; explicit edits cannot remove the unknown send fence`, async (t) => {
    let uncertain = false;
    const f = await ready(t, {
      runtime,
      transport: async (request) => {
        if (uncertain) throw new Error("synthetic uncertain delivery");
        return {
          output: grade(request),
          usage: { inputTokens: 10, outputTokens: 20 },
        };
      },
    });
    const blocked = async (pending, state) => {
      const session = (await json(await pending.read())).session;
      assert.equal(session.job.state, state);
      const before = await savedEvidence(f, pending.input.sessionId);
      await assertAnswerReplay(f, pending);
      const response = await autosave(f, session);
      assert.equal(response.status, 409);
      assert.deepEqual(await savedEvidence(f, pending.input.sessionId), before);
      return session;
    };
    await json(await f.submit());
    await blocked(f, "queued");
    await f.instance.reconcileLearning(false);
    assert.equal((await json(await f.read())).session.job.state, "complete");
    const validated = await answeredGrade(f);
    await json(await validated.submit());
    await f.run(
      "CREATE TRIGGER synthetic_interrupt_completion BEFORE INSERT ON private_learning_operations WHEN NEW.route='grade.complete' BEGIN SELECT RAISE(ABORT,'synthetic completion interruption'); END",
    );
    await f.instance.reconcileLearning(false);
    await f.run("DROP TRIGGER synthetic_interrupt_completion");
    const readyToApply = await blocked(validated, "validated");
    const beforeCancel = await savedEvidence(f, readyToApply.sessionId);
    const cancel = await f.call(ALICE, "/learning/cancel", {
      method: "POST",
      input: {
        contractVersion: version,
        operationId: crypto.randomUUID(),
        sessionId: readyToApply.sessionId,
        expectedRevision: readyToApply.revision,
      },
    });
    assert.equal(cancel.status, 409);
    assert.equal((await cancel.json()).error.code, "REVISION_CONFLICT");
    assert.deepEqual(
      await savedEvidence(f, readyToApply.sessionId),
      beforeCancel,
    );
    await f.instance.reconcileLearning(false);
    assert.equal(
      (await json(await validated.read())).session.job.state,
      "complete",
    );
    const unknown = await answeredGrade(f);
    await json(await unknown.submit());
    uncertain = true;
    await f.instance.reconcileLearning(false);
    const original = await blocked(unknown, "unknown");
    assert.equal(original.job.delivery, "possibly_sent");
    const finances = await savedEvidence(f, unknown.input.sessionId);
    await json(
      await f.call(ALICE, "/learning/answer", {
        method: "POST",
        input: {
          contractVersion: version,
          operationId: crypto.randomUUID(),
          sessionId: original.sessionId,
          expectedRevision: original.revision,
          questionId: original.source.questions[0].questionId,
          answer: "SYNTHETIC_EXPLICIT_EDIT",
        },
      }),
    );
    const edited = (await json(await unknown.read())).session;
    assert.deepEqual(edited.job, original.job);
    assert.deepEqual(
      edited.answers.slice(0, original.answers.length),
      original.answers,
    );
    const retry = await unknown.submit(ALICE, {
      operationId: crypto.randomUUID(),
      expectedRevision: edited.revision,
    });
    assert.equal(retry.status, 409);
    assert.equal((await retry.json()).error.code, "GRADE_UNCERTAIN");
    await f.instance.reconcileLearning(false);
    const after = await savedEvidence(f, unknown.input.sessionId);
    assert.deepEqual(after.calls, finances.calls);
    assert.deepEqual(after.budget, finances.budget);
    assert.equal(f.sendCount, 3);
  });

  test(`${runtime}: a large source-revoked validated backlog permits two new attempts, concurrent wakeups and later result recovery without another charge`, async (t) => {
    let hold = false,
      enteredCount = 0;
    const entered = deferred(),
      release = deferred();
    const f = await ready(t, {
      runtime,
      transport: async (request) => {
        if (hold) {
          if (++enteredCount === 2) entered.resolve();
          await release.promise;
        }
        return {
          output: grade(request),
          usage: { inputTokens: 10, outputTokens: 20 },
        };
      },
    });
    await json(await f.submit());
    await f.run(
      "CREATE TRIGGER synthetic_interrupt_completion BEFORE INSERT ON private_learning_operations WHEN NEW.route='grade.complete' BEGIN SELECT RAISE(ABORT,'synthetic completion interruption'); END",
    );
    await f.instance.reconcileLearning(false);
    const validated = (await json(await f.read())).session;
    assert.equal(validated.job.state, "validated");
    await f.run("DROP TRIGGER synthetic_interrupt_completion");
    await seedValidatedBacklog(f, validated, 32);
    const receipts = (
      await f.DB.prepare(
        "SELECT receipt_id,payload FROM material_upload_receipts WHERE owner_id=?",
      )
        .bind(ALICE)
        .all()
    ).results;
    await revokeSources(f);
    const oldResults = async () =>
      (
        await f.DB.prepare(
          "SELECT payload FROM private_learning_sessions WHERE owner_id=? ORDER BY session_id",
        )
          .bind(ALICE)
          .all()
      ).results;
    const oldFinancials = async () => ({
      calls: (
        await f.DB.prepare(
          "SELECT payload FROM private_learning_model_calls WHERE owner_id=?",
        )
          .bind(ALICE)
          .all()
      ).results,
      reservations: JSON.parse(
        (
          await f.DB.prepare(
            "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'",
          ).first()
        ).payload,
      ).reservations.filter((row) => row.ownerId === ALICE),
    });
    const resultsBefore = await oldResults(),
      financialsBefore = await oldFinancials();
    assert.equal(resultsBefore.length, 33);
    const later = [];
    for (let n = 0; n < 3; n++) {
      const pending = await answeredGrade(f, BOB);
      await json(await pending.submit());
      later.push(pending);
    }
    const sweepStarted = performance.now();
    const first = await f.instance.reconcileLearning(false);
    t.diagnostic(
      JSON.stringify({
        runtime,
        blockedValidated: 33,
        sweepMs: Math.round(performance.now() - sweepStarted),
      }),
    );
    assert.equal(first.length, 2, "one sweep still has only two work slots");
    assert.equal(f.sendCount, 3, "one existing result and two new sends");
    assert.equal(
      (await json(await later[2].read())).session.job.state,
      "queued",
    );
    assert.deepEqual(await oldResults(), resultsBefore);
    assert.deepEqual(await oldFinancials(), financialsBefore);
    const fourth = await answeredGrade(f, BOB);
    await json(await fourth.submit());
    later.push(fourth);
    hold = true;
    const concurrent = Promise.all([
      f.instance.reconcileLearning(false),
      f.instance.reconcileLearning(false),
    ]);
    await entered.promise;
    assert.equal(enteredCount, 2);
    assert.equal(f.sendCount, 5);
    release.resolve();
    const completed = await concurrent;
    assert.ok(completed.every((sweep) => sweep.length <= 2));
    for (const pending of later)
      assert.equal(
        (await json(await pending.read())).session.job.state,
        "complete",
      );
    assert.deepEqual(await oldResults(), resultsBefore);
    assert.deepEqual(await oldFinancials(), financialsBefore);
    await f.instance.reconcileLearning(false);
    assert.equal(f.sendCount, 5);
    for (const receipt of receipts)
      await f.run(
        "UPDATE material_upload_receipts SET revoked_at=NULL,payload=? WHERE receipt_id=?",
        receipt.payload,
        receipt.receipt_id,
      );
    assert.equal((await f.instance.reconcileLearning(false)).length, 2);
    assert.equal(
      f.sendCount,
      5,
      "restored results are applied without resending",
    );
    assert.deepEqual(await oldFinancials(), financialsBefore);
  });

  test(`${runtime}: queued source failures still consume the two work slots`, async (t) => {
    const f = await ready(t, { runtime }),
      pending = [f, await answeredGrade(f), await answeredGrade(f)];
    for (const item of pending) await json(await item.submit());
    await revokeSources(f);
    const states = async () =>
      (
        await f.DB.prepare(
          "SELECT json_extract(payload,'$.job.state') state FROM private_learning_sessions ORDER BY updated_at,session_id",
        ).all()
      ).results
        .map((row) => row.state)
        .sort();
    await f.instance.reconcileLearning(false);
    assert.deepEqual(await states(), ["failed", "failed", "queued"]);
    assert.equal(f.sendCount, 0);
    await f.instance.reconcileLearning(false);
    assert.deepEqual(await states(), ["failed", "failed", "failed"]);
    assert.equal(f.sendCount, 0);
  });

  test(`${runtime}: a sweep does not chase a grade accepted after its fixed endpoint`, async (t) => {
    let late, addLate;
    const f = await ready(t, {
      runtime,
      transport: async (request) => {
        const add = addLate;
        addLate = null;
        await add?.();
        return {
          output: grade(request),
          usage: { inputTokens: 10, outputTokens: 20 },
        };
      },
    });
    await json(await f.submit());
    addLate = async () => {
      late = await answeredGrade(f, BOB);
      await json(await late.submit());
    };
    assert.equal((await f.instance.reconcileLearning(false)).length, 1);
    assert.equal(f.sendCount, 1);
    assert.equal((await json(await late.read())).session.job.state, "queued");
    await f.instance.reconcileLearning(false);
    assert.equal(f.sendCount, 2);
    assert.equal((await json(await late.read())).session.job.state, "complete");
  });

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

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: failed validated jobs cannot monopolize every later sweep`, async (t) => {
    const f = await ready(t, { runtime });
    await json(await f.submit());
    await f.run(
      "CREATE TRIGGER synthetic_interrupt_completion BEFORE INSERT ON private_learning_operations WHEN NEW.route='grade.complete' BEGIN SELECT RAISE(ABORT,'synthetic interruption'); END",
    );
    await f.instance.reconcileLearning(false);
    const first = (await json(await f.read())).session;
    assert.equal(first.job.state, "validated");
    await f.run("DROP TRIGGER synthetic_interrupt_completion");
    await seedValidatedBacklog(f, first, 1);
    const blocked = (
      await f.DB.prepare(
        "SELECT session_id FROM private_learning_sessions WHERE owner_id=? AND json_extract(payload,'$.job.state')='validated' ORDER BY updated_at,session_id",
      )
        .bind(ALICE)
        .all()
    ).results.map((row) => row.session_id);
    assert.equal(blocked.length, 2);
    await f.run(
      `CREATE TRIGGER synthetic_block_two BEFORE INSERT ON private_learning_operations WHEN NEW.route='grade.complete' AND NEW.session_id IN ('${blocked[0]}','${blocked[1]}') BEGIN SELECT RAISE(ABORT,'synthetic persistent failure'); END`,
    );
    const later = await answeredGrade(f, BOB);
    await json(await later.submit());
    // Start this scenario at the beginning of the ordered queue regardless of
    // the cursor written while constructing the validated fixture.
    await f.run(
      "UPDATE workbench_snapshot SET payload='{}' WHERE id='learning-grade-sweep-cursor:v1'",
    );
    const sentBefore = f.sendCount;
    await f.instance.reconcileLearning(false);
    assert.equal((await json(await later.read())).session.job.state, "queued");
    await Promise.all([
      f.instance.reconcileLearning(false),
      f.instance.reconcileLearning(false),
    ]);
    assert.equal(
      (await json(await later.read())).session.job.state,
      "complete",
    );
    assert.equal(f.sendCount, sentBefore + 1);
    for (const id of blocked) {
      const row = await f.DB.prepare(
        "SELECT payload FROM private_learning_sessions WHERE owner_id=? AND session_id=?",
      )
        .bind(ALICE, id)
        .first();
      assert.equal(JSON.parse(row.payload).job.state, "validated");
    }
  });

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: only confirmed supplements include prior text, with one immutable version per accepted grade`, async (t) => {
    const calls = [];
    const f = await ready(t, {
      runtime,
      transport: async (request) => {
        calls.push(request);
        const answer = request.answers[0];
        const verdict = !request.guided
          ? "incorrect"
          : request.guided.priorAnswers
            ? "correct"
            : "partial";
        return {
          output: {
            schemaVersion: "unnc-private-grade-v1",
            items: [
              {
                answerId: answer.answerId,
                questionId: answer.questionId,
                verdict,
                errorKind:
                  verdict === "correct"
                    ? "none"
                    : verdict === "partial"
                      ? "minor"
                      : "core",
                feedback: "SYNTHETIC_FEEDBACK",
                nextPrompt: "Where does it happen and what is used?",
                ...(request.guided
                  ? { keyPoints: ["location", "purpose"] }
                  : {}),
                ...(verdict === "partial"
                  ? {
                      guidedPoints: {
                        passed: ["location"],
                        missing: ["purpose"],
                      },
                    }
                  : {}),
                sources: request.source.questions[0].sources,
              },
            ],
          },
          usage: { inputTokens: 10, outputTokens: 20 },
        };
      },
    });
    await json(await f.submit());
    await f.instance.reconcileLearning(false);
    const original = (await json(await f.read())).session;
    const roundPath =
      "/learning/followups?round=1&materialVersionId=" +
      original.source.selection.materialVersionId +
      "&sourceSessionId=" +
      original.sessionId;
    const round = await json(await f.call(ALICE, roundPath));
    assert.equal(round.candidates.length, 1);
    assert.deepEqual(round.passedAnswerIds, []);
    const { source, basis, questionId } = round.candidates[0];
    assert.equal((await f.call(BOB, roundPath)).status, 404);
    assert.equal(
      (
        await f.call(
          ALICE,
          roundPath.replace(source.materialVersionId, crypto.randomUUID()),
        )
      ).status,
      404,
    );
    const post = (route, input, actor = ALICE) =>
      f.call(actor, "/learning/" + route, {
        method: "POST",
        headers: {
          "X-Learning-Readback": "session",
          "X-Guided-Answer-Contract": "2",
          ...(route === "grade"
            ? { "X-Learning-Execution": "background" }
            : {}),
        },
        input: { contractVersion: version, ...input },
      });
    let drill = (
      await json(
        await post("open", {
          mode: "drill",
          basis,
          source,
          operationId: crypto.randomUUID(),
        }),
      )
    ).session;
    const read = async () =>
      (
        await json(
          await f.call(ALICE, "/learning/session?sessionId=" + drill.sessionId),
        )
      ).session;
    const mutation = () => ({
      operationId: crypto.randomUUID(),
      sessionId: drill.sessionId,
      expectedRevision: drill.revision,
    });
    const save = async (answer, guidedSubmission) => {
      const input = {
        ...mutation(),
        questionId,
        answer,
        draft: true,
        guidedSubmission,
      };
      drill = (await json(await post("answer", input))).session;
      assert.equal(drill.guidedDraft.text, answer);
      assert.deepEqual(drill.guidedDraft.target, guidedSubmission);
      assert.equal(
        (await json(await post("answer", input))).receipt.revision,
        drill.revision,
      );
    };
    const check = async (confirmedBaseAnswerId) => {
      const input = {
        ...mutation(),
        ...(confirmedBaseAnswerId ? { confirmedBaseAnswerId } : {}),
      };
      const accepted = await json(await post("grade", input));
      assert.equal(accepted.session.job.state, "queued");
      assert.equal(accepted.session.answers.length, drill.answers.length + 1);
      assert.equal(accepted.session.guidedDraft, undefined);
      assert.equal(
        (await json(await post("grade", input))).receipt.revision,
        accepted.receipt.revision,
      );
      assert.equal(
        (await post("grade", { ...input, operationId: crypto.randomUUID() }))
          .status,
        409,
      );
      await f.instance.reconcileLearning(false);
      drill = await read();
      assert.equal(drill.job.state, "complete");
      assert.equal(drill.answers.at(-1).condition, "hinted");
      assert.deepEqual(drill.job.answerIds, [drill.answers.at(-1).answerId]);
    };
    const full = { mode: "full" };
    await save("unfinished", full);
    const stale = mutation();
    await save("first place", full);
    assert.equal((await post("grade", stale)).status, 409);
    assert.equal((await post("grade", mutation(), BOB)).status, 404);
    assert.equal((await read()).answers.length, 0);
    assert.equal(calls.length, 1);
    await check();
    const first = drill.answers[0];
    assert.deepEqual(first.grade.guidedPoints, {
      passed: ["location"],
      missing: ["purpose"],
    });
    assert.equal(calls.at(-1).guided.priorAnswers, undefined);
    const invalid = {
      ...mutation(),
      questionId,
      answer: "wrong base",
      draft: true,
      guidedSubmission: { mode: "supplement", baseAnswerId: basis.answerId },
    };
    assert.equal((await post("answer", invalid)).status, 422);
    await save("revised place", full);
    assert.deepEqual(drill.answers, [first]);
    await check();
    assert.equal(
      calls.at(-1).guided.priorAnswers,
      undefined,
      "full rewrite resets earlier contributions",
    );
    const baseAnswerId = drill.answers.at(-1).answerId;
    await save("only purpose", { mode: "supplement", baseAnswerId });
    assert.equal((await post("grade", mutation())).status, 422);
    assert.equal(
      (
        await post("grade", {
          ...mutation(),
          confirmedBaseAnswerId: first.answerId,
        })
      ).status,
      422,
    );
    assert.equal(calls.length, 3);
    assert.equal((await read()).answers.length, 2);
    await check(baseAnswerId);
    assert.equal(calls.length, 4);
    assert.equal(calls.at(-1).answers.length, 1);
    assert.deepEqual(calls.at(-1).guided.priorAnswers, ["revised place"]);
    assert.equal(calls.at(-1).answers[0].text, "only purpose");
    assert.equal(drill.guided.state, "passed");
    assert.deepEqual(
      drill.answers.map((a) => a.text),
      ["first place", "revised place", "only purpose"],
    );
    assert.deepEqual(drill.answers[0], first);
    assert.equal((await post("grade", mutation())).status, 409);
    const done = await json(await f.call(ALICE, roundPath));
    const reportPath =
      "/learning/grade-report?sessionId=" +
      drill.sessionId +
      "&operationId=" +
      drill.job.operationId;
    const historical = (await json(await f.call(ALICE, reportPath))).session;
    assert.deepEqual(
      historical.answers.map((a) => a.text),
      ["revised place", "only purpose"],
    );
    assert.equal(historical.guidedDraft, undefined);
    assert.equal((await f.call(BOB, reportPath)).status, 404);
    assert.deepEqual(done.passedAnswerIds, [basis.answerId]);
    assert.deepEqual(done.completedAnswerIds, [basis.answerId]);
    assert.deepEqual(done.candidates, []);
    assert.deepEqual(
      (await json(await f.read())).session.answers,
      original.answers,
    );
    assert.equal(f.sendCount, 4);
  });
