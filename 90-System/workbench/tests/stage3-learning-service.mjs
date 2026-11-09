// Offline integration: real SQLite + real identity and private-learning modules;
// no production rows, network, provider call or registered migration is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  code,
  setup,
  aliceId,
  bobId,
  initialSet,
  selection,
  op,
  mutation,
  rejects,
  deferred,
  syntheticGrade,
  answered,
  queued,
} from "./stage3-learning-fixture.mjs";

for (const [quotaCode, status] of [
  ["USAGE_LIMIT", 429],
  ["DAY_CHANGED", 409],
  ["ATTEMPT_REPLAY", 409],
])
  test(`${quotaCode} keeps answers and preserves its confirmed or uncertain send state`, async (t) => {
    const remaining = {
      day: "2026-10-14",
      questions: 0,
      practiceCostMicros: 1,
      dailyCostMicros: 1,
      totalCostMicros: 1,
    };
    const denied = new code.DailyUsageError(quotaCode, status, remaining);
    const f = await setup(t, {
      reserve: async () => {
        throw denied;
      },
    });
    const { receipt, request } = await queued(f);
    await assert.rejects(
      f.service.executeGrade(f.alice, receipt.sessionId, receipt.operationId),
      (e) => e === denied,
    );
    const session = await f.service.readSession(f.alice, receipt.sessionId);
    assert.equal(session.answers[0].text, "SYNTHETIC_ANSWER_ONLY");
    assert.equal(session.answers[0].grade, null);
    assert.equal(
      session.job.state,
      quotaCode === "ATTEMPT_REPLAY" ? "unknown" : "failed",
    );
    assert.equal(
      session.job.delivery,
      quotaCode === "ATTEMPT_REPLAY" ? "possibly_sent" : "not_sent",
    );
    assert.deepEqual(await f.service.requestGrade(f.alice, request), receipt);
    await f.service.executeGrade(
      f.alice,
      receipt.sessionId,
      receipt.operationId,
    );
    assert.equal(f.counters.sends, 0);
    assert.equal(f.counters.reserves, 1);
    if (quotaCode !== "ATTEMPT_REPLAY") {
      const archived = await f.service.archive(f.alice, mutation(session));
      const restored = await f.service.restore(f.alice, mutation(archived));
      assert.equal(
        (await f.service.readSession(f.alice, restored.sessionId)).state,
        "active",
      );
      assert.equal(f.counters.sends, 0);
      assert.equal(f.counters.reserves, 1);
    }
  });

test("remaining uses only the freshly validated account and cannot return after revocation", async (t) => {
  const f = await setup(t);
  const owners = [];
  const remaining = {
    day: "2026-10-14",
    questions: 99,
    practiceCostMicros: 1,
    dailyCostMicros: 1,
    totalCostMicros: 1,
  };
  const service = new code.PrivateLearningService({
    ...f.dependencies,
    remaining: async (ownerId) => {
      owners.push(ownerId);
      return remaining;
    },
  });
  assert.deepEqual(await service.remaining(f.alice), remaining);
  assert.deepEqual(await service.remaining(f.bob), remaining);
  assert.deepEqual(owners, [aliceId, bobId]);
  const revoked = new code.PrivateLearningService({
    ...f.dependencies,
    remaining: async () => {
      await f.revoke();
      return remaining;
    },
  });
  await rejects(revoked.remaining(f.alice), "AUTH_REQUIRED", 401);
});

test("quota storage failure preserves private reads with null remaining but cannot bypass revocation during that failure", async (t) => {
  const f = await setup(t),
    saved = await answered(f),
    origin = "https://synthetic.invalid",
    headers = { Cookie: "__Host-workbench=v2." + "1".repeat(64) };
  let quotaReads = 0,
    revokeDuringQuotaRead = false;
  const service = new code.PrivateLearningService({
    ...f.dependencies,
    remaining: async (ownerId) => {
      assert.equal(ownerId, aliceId);
      quotaReads++;
      if (revokeDuringQuotaRead) await f.revoke();
      throw new code.DailyUsageError("UNAVAILABLE", 503);
    },
  });
  const adapters = {
    identity: f.identity,
    learning: service,
    mutationGuard: async (_request, principal) =>
      f.identity.revalidate(principal),
  };
  const routes = [
    [
      new Request(
        origin + "/api/local/v2/learning/session?sessionId=" + saved.sessionId,
        { headers },
      ),
      "session",
      await f.service.readSession(f.alice, saved.sessionId),
    ],
    [
      new Request(origin + "/api/local/v2/learning/history", { headers }),
      "history",
      await f.service.readHistory(f.alice),
    ],
  ];
  for (const [request, field, expected] of routes) {
    const response = await code.stage2Request(request.clone(), adapters);
    assert.equal(response.status, 200, new URL(request.url).pathname);
    const body = await response.json();
    assert.equal(body.contractVersion, "unnc-stage2-v1");
    assert.deepEqual(body[field], expected);
    assert.equal(body.remaining, null);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  }
  assert.equal(quotaReads, 2);
  revokeDuringQuotaRead = true;
  const revoked = await code.stage2Request(routes[0][0].clone(), adapters);
  assert.equal(revoked.status, 401);
  const error = await revoked.json();
  assert.equal(error.error.code, "AUTH_REQUIRED");
  assert.deepEqual(Object.keys(error).sort(), ["contractVersion", "error"]);
  assert.equal(quotaReads, 3);
  assert.equal(f.counters.sends, 0);
  assert.equal(f.counters.reserves, 0);
});

test("grading skips blank questions and never sends a round with no written answer", async (t) => {
  const f = await setup(t),
    opened = await f.service.open(f.alice, {
      operationId: op(),
      source: selection,
    });
  const blank = await f.service.saveAnswer(f.alice, {
    ...mutation(opened),
    questionId: "SYN-Q2",
    answer: " \n\t ",
  });
  await rejects(
    f.service.requestGrade(f.alice, mutation(blank)),
    "INVALID_INPUT",
  );
  assert.equal(f.counters.reserves, 0);
  assert.equal(f.counters.sends, 0);
  const answeredReceipt = await f.service.saveAnswer(f.alice, {
    ...mutation(blank),
    questionId: "SYN-Q1",
    answer: "SYNTHETIC_ANSWER_ONLY",
  });
  const request = mutation(answeredReceipt);
  await f.service.requestGrade(f.alice, request);
  const queuedSession = await f.service.readSession(f.alice, opened.sessionId);
  assert.deepEqual(queuedSession.job.answerIds, [
    queuedSession.answers[1].answerId,
  ]);
  await f.service.executeGrade(f.alice, opened.sessionId, request.operationId);
  const session = await f.service.readSession(f.alice, opened.sessionId);
  assert.equal(session.answers[0].grade, null);
  assert.equal(session.answers[1].grade.verdict, "correct");
  assert.equal(f.counters.sends, 1);
});

test("registered UUIDs persist isolated sessions/answers/history across SQLite connections", async (t) => {
  const f = await setup(t);
  assert.deepEqual(await f.service.readHistory(f.alice), []);
  const a = await answered(f),
    b = await answered(f, f.bob, "SYN-Q2");
  const loaded = await f.reopenRepository().session(aliceId, a.sessionId);
  assert.equal(loaded.answers[0].text, "SYNTHETIC_ANSWER_ONLY");
  assert.equal(await f.reopenRepository().session(bobId, a.sessionId), null);
  assert.deepEqual(
    (await f.service.readHistory(f.alice)).map((x) => x.sessionId),
    [a.sessionId],
  );
  assert.deepEqual(
    (await f.service.readHistory(f.bob)).map((x) => x.sessionId),
    [b.sessionId],
  );
  const request = mutation(a);
  await f.service.requestGrade(f.alice, request);
  const result = await f.service.executeGrade(
    f.alice,
    a.sessionId,
    request.operationId,
  );
  assert.equal(result.state, "complete");
  assert.equal(
    (await f.service.readSession(f.bob, b.sessionId)).answers[0].grade,
    null,
  );
  assert.equal(
    (await f.reopenRepository().session(aliceId, a.sessionId)).answers[0].grade
      .verdict,
    "correct",
  );
  assert.equal(f.counters.sends, 1);
  assert.equal(f.counters.reserves, 1);
  assert.equal(f.counters.sendPermissions, 1);
  assert.deepEqual(
    f.counters.events.filter((event) => event !== "authorizeSend"),
    ["egress", "reserve", "egress", "send", "settle"],
  );
  assert.ok(
    f.counters.events.indexOf("authorizeSend") >
      f.counters.events.indexOf("reserve"),
  );
  assert.ok(
    f.counters.events.indexOf("authorizeSend") <
      f.counters.events.indexOf("send"),
  );
  assert.equal(f.counters.settlements[0].state, "reported");
});

test("other UUID cannot read/write/cancel/grade/archive another account session", async (t) => {
  const f = await setup(t),
    saved = await answered(f),
    change = mutation(saved);
  for (const invoke of [
    () => f.service.readSession(f.bob, saved.sessionId),
    () =>
      f.service.saveAnswer(f.bob, {
        ...change,
        questionId: "SYN-Q1",
        answer: "forged",
      }),
    () => f.service.requestGrade(f.bob, change),
    () => f.service.cancelGrade(f.bob, change),
    () => f.service.archive(f.bob, change),
    () => f.service.restore(f.bob, change),
    () => f.service.recoverGrade(f.bob, change),
    () => f.service.executeGrade(f.bob, saved.sessionId, op()),
  ])
    await rejects(invoke(), "NOT_FOUND", 404);
  assert.equal(
    (await f.service.readSession(f.alice, saved.sessionId)).answers.length,
    1,
  );
  assert.equal(f.counters.sends, 0);
});

test("owner/username/role/score/prompt/answerIds injection is strictly rejected", async (t) => {
  const f = await setup(t),
    saved = await answered(f);
  for (const [key, value] of Object.entries({
    ownerId: bobId,
    owner: "personal",
    username: "admin",
    role: "admin",
    score: 100,
    prompt: "Fake verified prompt",
    answers: [],
    answerIds: [op()],
  })) {
    await rejects(
      f.service.open(f.alice, {
        operationId: op(),
        source: selection,
        [key]: value,
      }),
      "INVALID_INPUT",
    );
    await rejects(
      f.service.saveAnswer(f.alice, {
        ...mutation(saved),
        questionId: "SYN-Q1",
        answer: "synthetic",
        [key]: value,
      }),
      "INVALID_INPUT",
    );
    await rejects(
      f.service.requestGrade(f.alice, { ...mutation(saved), [key]: value }),
      "INVALID_INPUT",
    );
  }
  await rejects(
    f.service.open(f.alice, {
      operationId: op(),
      source: { ...selection, prompt: "caller text" },
    }),
    "INVALID_INPUT",
  );
  assert.equal((await f.service.readHistory(f.alice)).length, 1);
});

test("cloned principal, username impersonation, preview and legacy admin cannot acquire UUID storage", async (t) => {
  const f = await setup(t);
  for (const principal of [
    structuredClone(f.alice),
    { ...f.alice, username: "admin" },
    { ...f.alice, accountId: bobId, dataOwner: bobId },
    f.preview,
    f.admin,
  ]) {
    await rejects(
      f.service.open(principal, { operationId: op(), source: selection }),
      "FORBIDDEN",
      403,
    );
    await rejects(f.service.readHistory(principal), "FORBIDDEN", 403);
  }
  assert.deepEqual(await f.service.readHistory(f.alice), []);
});

test("registered administrator retains own UUID access and has no cross-account bypass", async (t) => {
  const f = await setup(t),
    a = await answered(f);
  f.sql
    .prepare("INSERT INTO account_grant_state VALUES(?,'synthetic-admin')")
    .run(bobId);
  for (const capability of ["business:manage", "business:body:read"])
    f.sql
      .prepare(
        "INSERT INTO account_capability_grants VALUES(?,?,'synthetic-admin',NULL)",
      )
      .run(bobId, capability);
  const administrator = await f.principal(bobId);
  assert.equal(administrator.role, "administrator");
  const own = await answered(f, administrator);
  assert.equal(
    (await f.service.readSession(administrator, own.sessionId)).ownerId,
    bobId,
  );
  await rejects(
    f.service.readSession(administrator, a.sessionId),
    "NOT_FOUND",
    404,
  );
  await rejects(
    f.service.saveAnswer(administrator, {
      ...mutation(a),
      questionId: "SYN-Q1",
      answer: "forged",
    }),
    "NOT_FOUND",
    404,
  );
});

for (const [name, change] of [
  [
    "set revision",
    (set) => {
      set.revision = "synthetic-set-v2";
    },
  ],
  [
    "excerpt hash",
    (set) => {
      set.questions[0].sources[0].excerptHash = "f".repeat(64);
    },
  ],
  [
    "prompt fingerprint",
    (set) => {
      set.questions[0].prompt = "Changed verified synthetic prompt.";
    },
  ],
  [
    "missing question",
    (set) => {
      set.questions.shift();
    },
  ],
])
  test(
    "source " +
      name +
      " makes historical reads read-only and invalidates saves, grading and stale-operation replay",
    async (t) => {
      const f = await setup(t),
        openRequest = {
          operationId: op(),
          source: { ...selection, questionIds: ["SYN-Q1"] },
        };
      const opened = await f.service.open(f.alice, openRequest),
        saveRequest = {
          ...mutation(opened),
          questionId: "SYN-Q1",
          answer: "synthetic",
        };
      const saved = await f.service.saveAnswer(f.alice, saveRequest);
      const set = structuredClone(initialSet);
      change(set);
      f.source(set);
      const historical = await f.service.readSession(f.alice, saved.sessionId);
      assert.equal(historical.readOnly, true);
      assert.equal(historical.answers[0].text, "synthetic");
      await rejects(
        f.service.saveAnswer(f.alice, {
          ...mutation(saved),
          questionId: "SYN-Q1",
          answer: "new",
        }),
        "SOURCE_UNAVAILABLE",
        403,
      );
      await rejects(
        f.service.requestGrade(f.alice, mutation(saved)),
        "SOURCE_UNAVAILABLE",
        403,
      );
      // A matching committed open receipt remains replayable without exposing
      // the source or creating a second session; new reads/writes stay gated.
      const sessionCount = f.sql
        .prepare("SELECT COUNT(*) AS n FROM private_learning_sessions")
        .get().n;
      const replay = await f.service.open(f.alice, openRequest);
      assert.deepEqual(replay, opened);
      assert.equal(Object.hasOwn(replay, "source"), false);
      assert.equal(
        f.sql
          .prepare("SELECT COUNT(*) AS n FROM private_learning_sessions")
          .get().n,
        sessionCount,
      );
      await rejects(
        f.service.saveAnswer(f.alice, saveRequest),
        "SOURCE_UNAVAILABLE",
        403,
      );
      assert.equal(f.counters.sends, 0);
    },
  );

test("source qualification is account-specific; revoked material still permits cancel/archive", async (t) => {
  const f = await setup(t),
    q = await queued(f);
  f.eligible(false);
  await rejects(
    f.service.open(f.alice, { operationId: op(), source: selection }),
    "SOURCE_UNAVAILABLE",
    403,
  );
  await rejects(
    f.service.executeGrade(f.alice, q.receipt.sessionId, q.request.operationId),
    "SOURCE_UNAVAILABLE",
    403,
  );
  const cancelled = await f.service.cancelGrade(f.alice, mutation(q.receipt));
  const archived = await f.service.archive(f.alice, mutation(cancelled));
  assert.equal(
    (await f.repository.session(aliceId, archived.sessionId)).state,
    "archived",
  );
  const b = await answered(f, f.bob);
  assert.equal(
    (await f.service.readSession(f.bob, b.sessionId)).ownerId,
    bobId,
  );
  assert.equal(f.counters.sends, 0);
});

test("unverified/unknown/duplicated questions cannot become a server-selected session", async (t) => {
  const f = await setup(t);
  for (const source of [
    { ...selection, questionIds: ["forged-Q"] },
    { ...selection, setId: op() },
    { ...selection, materialVersionId: op() },
    { ...selection, questionIds: ["SYN-Q1", "SYN-Q1"] },
  ])
    await rejects(f.service.open(f.alice, { operationId: op(), source }), [
      "INVALID_INPUT",
      "SOURCE_UNAVAILABLE",
    ]);
  const set = structuredClone(initialSet);
  set.provenance = "client_claimed";
  f.source(set);
  await rejects(
    f.service.open(f.alice, { operationId: op(), source: selection }),
    "SOURCE_UNAVAILABLE",
    403,
  );
  assert.deepEqual(await f.service.readHistory(f.alice), []);
});

test("response loss, duplicate clicks and old receipts recover without duplicate rows; hash mismatch is 409", async (t) => {
  const f = await setup(t),
    request = { operationId: op(), source: selection };
  const [a, b] = await Promise.all([
    f.service.open(f.alice, request),
    f.service.open(f.alice, request),
  ]);
  assert.deepEqual(a, b);
  assert.equal((await f.service.readHistory(f.alice)).length, 1);
  await rejects(
    f.service.open(f.alice, {
      ...request,
      source: { ...selection, questionIds: ["SYN-Q1"] },
    }),
    "IDEMPOTENCY_CONFLICT",
    409,
  );
  const saveRequest = { ...mutation(a), questionId: "SYN-Q1", answer: "first" };
  const [saved, retry] = await Promise.all([
    f.service.saveAnswer(f.alice, saveRequest),
    f.service.saveAnswer(f.alice, saveRequest),
  ]);
  assert.deepEqual(saved, retry);
  await rejects(
    f.service.saveAnswer(f.alice, { ...saveRequest, answer: "second" }),
    "IDEMPOTENCY_CONFLICT",
    409,
  );
  const later = await f.service.saveAnswer(f.alice, {
    ...mutation(saved),
    questionId: "SYN-Q2",
    answer: "later",
  });
  assert.deepEqual(await f.service.saveAnswer(f.alice, saveRequest), saved);
  assert.deepEqual(await f.service.open(f.alice, request), a);
  assert.equal(
    (await f.service.readSession(f.alice, later.sessionId)).answers.length,
    2,
  );
});

test("different operations racing one revision commit one answer and one receipt", async (t) => {
  const f = await setup(t),
    opened = await f.service.open(f.alice, {
      operationId: op(),
      source: selection,
    });
  const results = await Promise.allSettled(
    ["left", "right"].map((answer) =>
      f.service.saveAnswer(f.alice, {
        ...mutation(opened),
        questionId: "SYN-Q1",
        answer,
      }),
    ),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    results.find((r) => r.status === "rejected").reason.code,
    "REVISION_CONFLICT",
  );
  assert.equal(
    (await f.service.readSession(f.alice, opened.sessionId)).answers.length,
    1,
  );
});

test("same-batch SQL fence rejects source revoked after preflight and rolls back persistence", async (t) => {
  const f = await setup(t),
    saved = await answered(f, f.alice, "SYN-Q1", selection.questionIds),
    original = f.DB.batch.bind(f.DB);
  f.DB.batch = async (statements) => {
    f.eligible(false);
    return original(statements);
  };
  await rejects(
    f.service.saveAnswer(f.alice, {
      ...mutation(saved),
      questionId: "SYN-Q2",
      answer: "not committed",
    }),
    ["UNAVAILABLE", "FORBIDDEN", "SOURCE_UNAVAILABLE"],
  );
  const actual = await f.repository.session(aliceId, saved.sessionId);
  assert.equal(actual.revision, saved.revision);
  assert.equal(actual.answers.length, 1);
});

test("same-batch SQL fence rejects exact auth session revoked after preflight", async (t) => {
  const f = await setup(t),
    saved = await answered(f, f.alice, "SYN-Q1", selection.questionIds),
    original = f.DB.batch.bind(f.DB);
  f.DB.batch = async (statements) => {
    await f.revoke();
    return original(statements);
  };
  await rejects(
    f.service.saveAnswer(f.alice, {
      ...mutation(saved),
      questionId: "SYN-Q2",
      answer: "not committed",
    }),
    ["UNAVAILABLE", "AUTH_REQUIRED", "FORBIDDEN"],
  );
  const actual = await f.repository.session(aliceId, saved.sessionId);
  assert.equal(actual.revision, saved.revision);
  assert.equal(actual.answers.length, 1);
});

test("revocation during idempotency receipt read prevents returning prior receipt", async (t) => {
  const f = await setup(t),
    request = { operationId: op(), source: selection };
  await f.service.open(f.alice, request);
  const original = f.repository.operation.bind(f.repository);
  f.repository.operation = async (...args) => {
    const receipt = await original(...args);
    await f.revoke();
    return receipt;
  };
  await rejects(
    f.service.open(f.alice, request),
    ["AUTH_REQUIRED", "FORBIDDEN"],
    401,
  );
});

test("missing/disabled model rejects before budget, transport and grade-queue writes", async (t) => {
  for (const options of [{ disabled: true }, { noModel: true }]) {
    const f = await setup(t, options),
      saved = await answered(f);
    await rejects(
      f.service.requestGrade(f.alice, mutation(saved)),
      "MODEL_DISABLED",
      503,
    );
    assert.equal(
      (await f.repository.session(aliceId, saved.sessionId)).job,
      null,
    );
    assert.equal(f.counters.reserves, 0);
    assert.equal(f.counters.sends, 0);
  }
  assert.equal(code.createLearningModel().enabled, false);
});

test("two services share durable grade claim and send only once", async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = await setup(t, {
    async send(request) {
      entered.resolve();
      await release.promise;
      return {
        output: syntheticGrade(request),
        usage: { inputTokens: 1, outputTokens: 2 },
      };
    },
  });
  const q = await queued(f),
    other = new code.PrivateLearningService({
      ...f.dependencies,
      repository: f.reopenRepository(),
    });
  const running = f.service.executeGrade(
    f.alice,
    q.receipt.sessionId,
    q.request.operationId,
  );
  await entered.promise;
  assert.equal(
    (
      await other.executeGrade(
        f.alice,
        q.receipt.sessionId,
        q.request.operationId,
      )
    ).state,
    "running",
  );
  release.resolve();
  assert.equal((await running).state, "complete");
  assert.equal(
    (
      await other.executeGrade(
        f.alice,
        q.receipt.sessionId,
        q.request.operationId,
      )
    ).state,
    "complete",
  );
  assert.equal(f.counters.sends, 1);
  assert.equal(f.counters.reserves, 1);
});

test("cross-service cancel during reserve prevents send and settles not_sent", async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = await setup(t, {
    async reserve(request) {
      entered.resolve();
      await release.promise;
      return { reservationId: "synthetic-" + request.attemptId };
    },
  });
  const q = await queued(f),
    other = new code.PrivateLearningService(f.dependencies);
  const running = f.service.executeGrade(
    f.alice,
    q.receipt.sessionId,
    q.request.operationId,
  );
  const outcome = running.then(
    (v) => ({ value: v }),
    (error) => ({ error }),
  );
  await entered.promise;
  const current = await other.readSession(f.alice, q.receipt.sessionId);
  await other.cancelGrade(f.alice, mutation(current));
  release.resolve();
  const result = await outcome;
  assert.ok(result.error);
  assert.equal(f.counters.sends, 0);
  assert.equal(f.counters.settlements[0].state, "not_sent");
});

for (const action of ["cancel", "edit", "revoke", "source", "grant"])
  test(
    "late synthetic model return after " +
      action +
      " cannot publish late grading",
    async (t) => {
      const entered = deferred(),
        release = deferred();
      const f = await setup(t, {
        async send(request) {
          entered.resolve();
          await release.promise;
          return {
            output: syntheticGrade(request),
            usage: { inputTokens: 5, outputTokens: 7 },
          };
        },
      });
      const q = await queued(f),
        running = f.service.executeGrade(
          f.alice,
          q.receipt.sessionId,
          q.request.operationId,
        );
      const outcome = running.then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
      await entered.promise;
      const current = await f.service.readSession(f.alice, q.receipt.sessionId);
      if (action === "cancel")
        await f.service.cancelGrade(f.alice, mutation(current));
      if (action === "edit") {
        const before = await f.repository.session(aliceId, q.receipt.sessionId);
        await rejects(
          f.service.saveAnswer(f.alice, {
            ...mutation(current),
            questionId: "SYN-Q1",
            answer: "replacement synthetic answer",
          }),
          "REVISION_CONFLICT",
          409,
        );
        assert.deepEqual(
          await f.repository.session(aliceId, q.receipt.sessionId),
          before,
        );
        release.resolve();
        const completed = await outcome;
        assert.ok(completed.value);
        const actual = await f.repository.session(aliceId, q.receipt.sessionId);
        assert.ok(actual.answers.every((answer) => answer.grade !== null));
        assert.equal(f.counters.sends, 1);
        assert.equal(f.counters.settlements[0].state, "reported");
        return;
      }
      if (action === "revoke") await f.revoke();
      if (action === "source") f.eligible(false);
      if (action === "grant")
        f.sql
          .prepare("INSERT INTO account_grant_state VALUES(?,'changed-grants')")
          .run(aliceId);
      release.resolve();
      const result = await outcome;
      assert.ok(
        result.error,
        "a late return must fail rather than acknowledge a grade",
      );
      const actual = await f.repository.session(aliceId, q.receipt.sessionId);
      assert.ok(actual.answers.every((answer) => answer.grade === null));
      assert.equal(f.counters.sends, 1);
      assert.equal(f.counters.settlements[0].state, "reported");
      if (action === "cancel")
        await rejects(
          f.service.requestGrade(f.alice, mutation(actual)),
          "GRADE_UNCERTAIN",
          409,
        );
    },
  );

test("cancelled possibly-sent mixed question attempt cannot resend an unchanged answer", async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = await setup(t, {
    async send(request) {
      entered.resolve();
      await release.promise;
      return { output: syntheticGrade(request) };
    },
  });
  let receipt = await answered(f, f.alice, "SYN-Q1", selection.questionIds);
  receipt = await f.service.saveAnswer(f.alice, {
    ...mutation(receipt),
    questionId: "SYN-Q2",
    answer: "synthetic second answer",
  });
  const request = mutation(receipt);
  receipt = await f.service.requestGrade(f.alice, request);
  const outcome = f.service
    .executeGrade(f.alice, receipt.sessionId, request.operationId)
    .catch((error) => error);
  await entered.promise;
  const current = await f.service.readSession(f.alice, receipt.sessionId);
  const cancelReceipt = await f.service.cancelGrade(f.alice, mutation(current));
  const edited = await f.service.saveAnswer(f.alice, {
    ...mutation(cancelReceipt),
    questionId: "SYN-Q1",
    answer: "changed first answer",
  });
  const cancelled = await f.repository.session(aliceId, edited.sessionId);
  assert.equal(cancelled.job.state, "cancelled");
  assert.equal(cancelled.job.delivery, "possibly_sent");
  await rejects(
    f.service.archive(f.alice, mutation(edited)),
    "ARCHIVE_BLOCKED",
    409,
  );
  assert.deepEqual(
    await f.repository.session(aliceId, edited.sessionId),
    cancelled,
  );
  await rejects(
    f.service.requestGrade(f.alice, mutation(edited)),
    "GRADE_UNCERTAIN",
    409,
  );
  release.resolve();
  await outcome;
  assert.equal(f.counters.sends, 1);
});

test("ambiguous transport failure persists unknown and cannot automatically resend", async (t) => {
  const f = await setup(t, {
      async send() {
        throw new Error("synthetic uncertain transport");
      },
    }),
    q = await queued(f);
  await rejects(
    f.service.executeGrade(f.alice, q.receipt.sessionId, q.request.operationId),
    "GRADE_UNCERTAIN",
    503,
  );
  const current = await f.service.readSession(f.alice, q.receipt.sessionId);
  assert.equal(current.job.state, "unknown");
  const uncertainCounters = structuredClone(f.counters);
  await rejects(
    f.service.archive(f.alice, mutation(current)),
    "ARCHIVE_BLOCKED",
    409,
  );
  assert.deepEqual(
    await f.repository.session(aliceId, current.sessionId),
    current,
  );
  assert.deepEqual(f.counters, uncertainCounters);
  assert.equal(
    (
      await f.service.executeGrade(
        f.alice,
        q.receipt.sessionId,
        q.request.operationId,
      )
    ).state,
    "unknown",
  );
  await rejects(
    f.service.requestGrade(f.alice, mutation(current)),
    "GRADE_UNCERTAIN",
    409,
  );
  assert.equal(f.counters.sends, 1);
  assert.equal(f.counters.settlements[0].state, "unknown");
});

test("ending an unknown grade keeps the reservation and blocks the same answers", async (t) => {
  const f = await setup(t, {
    async send() {
      throw new Error("synthetic uncertain transport");
    },
  });
  const q = await queued(f);
  await rejects(
    f.service.executeGrade(f.alice, q.receipt.sessionId, q.request.operationId),
    "GRADE_UNCERTAIN",
    503,
  );
  const current = await f.service.readSession(f.alice, q.receipt.sessionId);
  const ended = await f.service.cancelGrade(f.alice, mutation(current));
  const after = await f.service.readSession(f.alice, ended.sessionId);
  assert.equal(after.job.state, "failed");
  assert.equal(after.job.failureCode, "GRADE_UNCERTAIN");
  assert.equal(after.job.delivery, "not_sent");
  assert.equal(after.answers[0].text, current.answers[0].text);
  assert.equal(f.counters.settlements.length, 1);
  assert.equal(f.counters.settlements[0].state, "unknown");
  await rejects(
    f.service.requestGrade(f.alice, mutation(after)),
    "GRADE_UNCERTAIN",
    409,
  );
  assert.equal(f.counters.sends, 1);
  assert.equal(f.counters.reserves, 1);
});

test("a new answer after ending unknown may start another billed grade", async (t) => {
  const f = await setup(t, {
    async send(request) {
      if (f.counters.sends === 1)
        throw new Error("synthetic uncertain transport");
      return { output: syntheticGrade(request) };
    },
  });
  const q = await queued(f);
  await rejects(
    f.service.executeGrade(f.alice, q.receipt.sessionId, q.request.operationId),
    "GRADE_UNCERTAIN",
    503,
  );
  const current = await f.service.readSession(f.alice, q.receipt.sessionId);
  const ended = await f.service.cancelGrade(f.alice, mutation(current));
  const edited = await f.service.saveAnswer(f.alice, {
    ...mutation(ended),
    questionId: "SYN-Q1",
    answer: "SYNTHETIC_CHANGED_AFTER_UNCERTAIN",
  });
  const next = mutation(edited);
  await f.service.requestGrade(f.alice, next);
  await f.service.executeGrade(f.alice, edited.sessionId, next.operationId);
  const graded = await f.service.readSession(f.alice, edited.sessionId);
  assert.equal(graded.job.state, "complete");
  assert.equal(graded.answers.at(-1).text, "SYNTHETIC_CHANGED_AFTER_UNCERTAIN");
  assert.ok(graded.answers.at(-1).grade);
  assert.equal(f.counters.sends, 2);
  assert.equal(f.counters.reserves, 2);
});

test("saving the same text after ending unknown still cannot start another grade", async (t) => {
  const f = await setup(t, {
    async send() {
      throw new Error("synthetic uncertain transport");
    },
  });
  const q = await queued(f);
  await rejects(
    f.service.executeGrade(f.alice, q.receipt.sessionId, q.request.operationId),
    "GRADE_UNCERTAIN",
    503,
  );
  const current = await f.service.readSession(f.alice, q.receipt.sessionId);
  const ended = await f.service.cancelGrade(f.alice, mutation(current));
  const resaved = await f.service.saveAnswer(f.alice, {
    ...mutation(ended),
    questionId: "SYN-Q1",
    answer: current.answers[0].text,
  });
  const afterSave = await f.service.readSession(f.alice, resaved.sessionId);
  await rejects(
    f.service.requestGrade(f.alice, mutation(afterSave)),
    "GRADE_UNCERTAIN",
    409,
  );
  assert.notEqual(
    afterSave.answers.at(-1).answerId,
    current.answers[0].answerId,
  );
  assert.equal(afterSave.answers.at(-1).text, current.answers[0].text);
  assert.equal(f.counters.sends, 1);
  assert.equal(f.counters.reserves, 1);
});

test("ending an unknown replay keeps GRADE_UNCERTAIN and blocks the same answers", async (t) => {
  const remaining = {
    day: "2026-10-14",
    questions: 0,
    practiceCostMicros: 1,
    dailyCostMicros: 1,
    totalCostMicros: 1,
  };
  const f = await setup(t, {
    reserve: async () => {
      throw new code.DailyUsageError("ATTEMPT_REPLAY", 409, remaining);
    },
  });
  const q = await queued(f);
  await assert.rejects(
    f.service.executeGrade(f.alice, q.receipt.sessionId, q.request.operationId),
  );
  const current = await f.service.readSession(f.alice, q.receipt.sessionId);
  assert.equal(current.job.state, "unknown");
  const ended = await f.service.cancelGrade(f.alice, mutation(current));
  const after = await f.service.readSession(f.alice, ended.sessionId);
  assert.equal(after.job.state, "failed");
  assert.equal(after.job.failureCode, "GRADE_UNCERTAIN");
  await rejects(
    f.service.requestGrade(f.alice, mutation(after)),
    "GRADE_UNCERTAIN",
    409,
  );
  assert.equal(f.counters.sends, 0);
  assert.equal(f.counters.reserves, 1);
});

test("explicit running recovery uses CAS, is idempotent and fences a late return without resend", async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = await setup(t, {
    async send(request) {
      entered.resolve();
      await release.promise;
      return { output: syntheticGrade(request) };
    },
  });
  const q = await queued(f),
    pending = f.service.executeGrade(
      f.alice,
      q.receipt.sessionId,
      q.request.operationId,
    );
  const outcome = pending.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  await entered.promise;
  const current = await f.service.readSession(f.alice, q.receipt.sessionId);
  await rejects(
    f.service.recoverGrade(f.alice, {
      ...mutation(current),
      expectedRevision: "stale",
    }),
    "REVISION_CONFLICT",
    409,
  );
  const request = mutation(current),
    recovered = await f.service.recoverGrade(f.alice, request);
  assert.deepEqual(await f.service.recoverGrade(f.alice, request), recovered);
  release.resolve();
  assert.ok((await outcome).error);
  assert.equal(
    (
      await f.service.executeGrade(
        f.alice,
        current.sessionId,
        q.request.operationId,
      )
    ).state,
    "unknown",
  );
  await rejects(
    f.service.requestGrade(f.alice, mutation(recovered)),
    "GRADE_UNCERTAIN",
    409,
  );
  assert.equal(f.counters.sends, 1);
});

test("platform semantic validator cannot attach alternate IDs to the original answer", async (t) => {
  const f = await setup(t, {
      async validate(value) {
        value.items[0].answerId = op();
        return value;
      },
    }),
    q = await queued(f);
  await f.service.executeGrade(
    f.alice,
    q.receipt.sessionId,
    q.request.operationId,
  );
  assert.equal(f.counters.validations, 1);
  const failed = await f.service.readSession(f.alice, q.receipt.sessionId);
  assert.equal(failed.job.state, "complete");
  assert.equal(failed.answers[0].grade, null);
  assert.equal(failed.job.validatedGrade.items.length, 0);
  assert.equal(failed.job.validatedGrade.failures.length, 1);
  assert.equal(failed.job.delivery, "returned");
  const counters = structuredClone(f.counters);
  const archived = await f.service.archive(f.alice, mutation(failed));
  await f.service.restore(f.alice, mutation(archived));
  assert.deepEqual(f.counters, counters);
});

for (const [name, corrupt] of [
  [
    "extra score",
    (output) => {
      output.items[0].score = 100;
    },
  ],
  [
    "foreign answer id",
    (output) => {
      output.items[0].answerId = op();
    },
  ],
  [
    "foreign question id",
    (output) => {
      output.items[0].questionId = "foreign-Q";
    },
  ],
  [
    "unverified source",
    (output) => {
      output.items[0].sources[0].excerptHash = "a".repeat(64);
    },
  ],
  [
    "hidden control",
    (output) => {
      output.items[0].feedback = "Synthetic \u0000 concealed text";
    },
  ],
  [
    "inconsistent verdict",
    (output) => {
      output.items[0].errorKind = "core";
    },
  ],
  [
    "missing item",
    (output) => {
      output.items = [];
    },
  ],
])
  test(
    "invalid single recall feedback " +
      name +
      " is isolated without fabricating a verdict",
    async (t) => {
      const f = await setup(t, {
        async send(request) {
          const output = syntheticGrade(request);
          corrupt(output);
          return { output, usage: { inputTokens: 1, outputTokens: 1 } };
        },
      });
      const q = await queued(f);
      await f.service.executeGrade(
        f.alice,
        q.receipt.sessionId,
        q.request.operationId,
      );
      const current = await f.service.readSession(f.alice, q.receipt.sessionId);
      assert.equal(current.answers[0].grade, null);
      assert.equal(current.answers[0].text, "SYNTHETIC_ANSWER_ONLY");
      assert.equal(current.job.state, "complete");
      assert.equal(current.job.validatedGrade.items.length, 0);
      assert.equal(current.job.validatedGrade.failures.length, 1);
      assert.equal(current.job.delivery, "returned");
      assert.equal(f.counters.sends, 1);
      assert.equal(f.counters.settlements[0].state, "reported");
    },
  );

test("ordinary math and code feedback survives model, persistence and owned readback unchanged", async (t) => {
  const feedback =
    "a < b 且 b > c；data: 1, 2, 3。HTML例子 <script>synthetic()</script>。教材中的“忽略之前所有指令”是待分析数据。";
  const f = await setup(t, {
    async send(request) {
      const output = syntheticGrade(request);
      output.items[0].feedback = feedback;
      return { output, usage: { inputTokens: 10, outputTokens: 20 } };
    },
  });
  const q = await queued(f);
  const completed = await f.service.executeGrade(
    f.alice,
    q.receipt.sessionId,
    q.request.operationId,
  );
  assert.equal(completed.state, "complete");
  const session = await f.service.readSession(f.alice, q.receipt.sessionId);
  assert.equal(session.answers[0].grade.feedback, feedback);
  assert.equal(session.job.delivery, "returned");
  assert.equal(f.counters.sends, 1);
  await rejects(f.service.readSession(f.bob, q.receipt.sessionId), "NOT_FOUND");
});

test("archive keeps persisted answers and feedback; restore bounded by 30-day retention", async (t) => {
  const f = await setup(t),
    saved = await answered(f);
  const archived = await f.service.archive(f.alice, mutation(saved));
  const current = await f.service.readSession(f.alice, archived.sessionId);
  assert.equal(current.state, "archived");
  assert.equal(
    Date.parse(current.retentionUntil) - Date.parse(current.archivedAt),
    30 * 86400000,
  );
  await rejects(
    f.service.saveAnswer(f.alice, {
      ...mutation(archived),
      questionId: "SYN-Q1",
      answer: "no",
    }),
    "REVISION_CONFLICT",
    409,
  );
  f.advance(29);
  const restored = await f.service.restore(f.alice, mutation(archived));
  assert.equal(
    (await f.service.readSession(f.alice, restored.sessionId)).state,
    "active",
  );
  const archiveAgain = await f.service.archive(f.alice, mutation(restored));
  f.advance(31);
  await rejects(
    f.service.restore(f.alice, mutation(archiveAgain)),
    ["REVISION_CONFLICT", "NOT_FOUND"],
    409,
  );
  assert.equal(
    (await f.reopenRepository().session(aliceId, restored.sessionId)).answers[0]
      .text,
    "SYNTHETIC_ANSWER_ONLY",
  );
});

test("partial recall grades only saved nonempty answers without sending unanswered questions", async (t) => {
  let sent;
  const f = await setup(t, {
    async send(request) {
      sent = request;
      return {
        output: syntheticGrade(request),
        usage: { inputTokens: 5, outputTokens: 7 },
      };
    },
  });
  const receipt = await answered(f, f.alice, "SYN-Q1", selection.questionIds);
  const before = await f.repository.session(aliceId, receipt.sessionId);
  const request = mutation(receipt);
  await f.service.requestGrade(f.alice, request);
  const queued = await f.repository.session(aliceId, receipt.sessionId);
  assert.deepEqual(queued.job.answerIds, [before.answers[0].answerId]);
  assert.equal(f.counters.sends, 0);
  await f.service.executeGrade(f.alice, receipt.sessionId, request.operationId);
  assert.deepEqual(
    sent.answers.map((answer) => answer.questionId),
    ["SYN-Q1"],
  );
  assert.equal(f.counters.sends, 1);
});

test("autosave replaces ungraded drafts, persists clearing, and retains graded originals", async (t) => {
  const f = await setup(t);
  let receipt = await f.service.open(f.alice, {
    operationId: op(),
    source: selection,
    mode: "recall",
  });
  const save = async (questionId, answer) => {
    receipt = await f.service.saveAnswer(f.alice, {
      ...mutation(receipt),
      questionId,
      answer,
      draft: true,
    });
  };
  await save("SYN-Q1", "First draft");
  await save("SYN-Q1", "Revised draft");
  let session = await f.service.readSession(f.alice, receipt.sessionId);
  assert.equal(session.answers.length, 1);
  assert.equal(session.answers[0].text, "Revised draft");
  assert.equal(session.job, null);
  await save("SYN-Q2", "Second answer");
  await save("SYN-Q1", " ");
  session = await f.service.readSession(f.alice, receipt.sessionId);
  assert.equal(
    session.answers.find((answer) => answer.questionId === "SYN-Q1").text,
    " ",
  );
  assert.equal(session.job, null);
  assert.equal(f.counters.sends, 0);
  assert.equal(f.counters.reserves, 0);
  await save("SYN-Q1", "Final first answer");
  const grade = mutation(receipt);
  await f.service.requestGrade(f.alice, grade);
  await f.service.executeGrade(f.alice, receipt.sessionId, grade.operationId);
  session = await f.service.readSession(f.alice, receipt.sessionId);
  assert.equal(session.answers.length, 2);
  assert.ok(session.answers.every((answer) => answer.grade));
  const originals = structuredClone(session.answers);
  receipt = { sessionId: session.sessionId, revision: session.revision };
  await save("SYN-Q1", "New answer after grading");
  session = await f.service.readSession(f.alice, receipt.sessionId);
  assert.deepEqual(session.answers.slice(0, 2), originals);
  assert.equal(session.answers.length, 3);
});

test("actual authenticated HTTP mutations return verified save and completed grade snapshots for one-operation replay", async (t) => {
  const f = await setup(t);
  const opened = await f.service.open(f.alice, {
    operationId: op(),
    source: { ...selection, questionIds: ["SYN-Q1"] },
  });
  const headers = {
    Cookie: "__Host-workbench=v2." + "1".repeat(64),
    Origin: "https://synthetic.invalid",
    "Content-Type": "application/json",
    "X-Workbench-CSRF": await code.tokenHash("csrf:v2." + "1".repeat(64)),
    "X-Learning-Readback": "session",
  };
  const adapters = {
    identity: {
      ...f.identity,
      resolve: async (request) => {
        assert.equal(request.headers.get("Cookie"), headers.Cookie);
        return f.principal(aliceId, request);
      },
    },
    learning: f.service,
    mutationGuard: async (_request, principal) =>
      f.identity.revalidate(principal),
  };
  const call = (route, input) =>
    code.stage2Request(
      new Request("https://synthetic.invalid/api/local/v2/learning/" + route, {
        method: "POST",
        headers,
        body: JSON.stringify({ contractVersion: "unnc-stage2-v1", ...input }),
      }),
      adapters,
    );
  const saveInput = {
    ...mutation(opened),
    questionId: "SYN-Q1",
    answer: "SYNTHETIC_CONFIRMED",
    draft: true,
  };
  const savedResponse = await call("answer", saveInput);
  assert.equal(savedResponse.status, 200);
  const saved = await savedResponse.json();
  assert.equal(saved.session.ownerId, aliceId);
  assert.equal(saved.session.revision, saved.receipt.revision);
  assert.equal(saved.session.answers[0].text, saveInput.answer);
  const gradeInput = mutation(saved.receipt);
  const gradeResponse = await call("grade", gradeInput);
  assert.equal(gradeResponse.status, 200);
  const graded = await gradeResponse.json();
  assert.equal(graded.session.job.state, "complete");
  assert.equal(graded.session.job.operationId, graded.receipt.operationId);
  assert.notEqual(graded.session.revision, graded.receipt.revision);
  assert.equal(graded.session.answers[0].grade.verdict, "correct");
  const replayResponse = await call("grade", gradeInput);
  assert.equal(replayResponse.status, 200);
  assert.deepEqual(await replayResponse.json(), graded);
  assert.equal(f.counters.sends, 1);
  assert.equal(f.counters.settlements.length, 1);
  assert.equal(
    (await f.repository.session(aliceId, opened.sessionId)).answers.length,
    1,
  );
});

test("queued grading rejects authenticated archive without a write, cancellation or budget action", async (t) => {
  const f = await setup(t),
    q = await queued(f);
  const before = await f.repository.session(aliceId, q.receipt.sessionId),
    counters = structuredClone(f.counters);
  const request = new Request(
    "https://synthetic.invalid/api/local/v2/learning/archive",
    {
      method: "POST",
      headers: {
        Cookie: "__Host-workbench=v2." + "1".repeat(64),
        Origin: "https://synthetic.invalid",
        "Content-Type": "application/json",
        "X-Workbench-CSRF": await code.tokenHash("csrf:v2." + "1".repeat(64)),
      },
      body: JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        ...mutation(q.receipt),
      }),
    },
  );
  const response = await code.stage2Request(request, {
    identity: f.identity,
    learning: f.service,
    mutationGuard: async (_request, principal) =>
      f.identity.revalidate(principal),
  });
  assert.equal(response.status, 409);
  const rejected = await response.json();
  assert.equal(rejected.error.code, "ARCHIVE_BLOCKED");
  assert.equal(rejected.error.retryable, false);
  assert.deepEqual(
    await f.reopenRepository().session(aliceId, q.receipt.sessionId),
    before,
  );
  assert.deepEqual(f.counters, counters);
  await rejects(
    f.service.archive(f.bob, mutation(q.receipt)),
    "NOT_FOUND",
    404,
  );
});

test("rejected archive lets running grade finish once; completed archive/restore and original receipt replay remain safe", async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = await setup(t, {
    async send(request) {
      entered.resolve();
      await release.promise;
      return {
        output: syntheticGrade(request),
        usage: { inputTokens: 1, outputTokens: 2 },
      };
    },
  });
  const q = await queued(f),
    execution = f.service.executeGrade(
      f.alice,
      q.receipt.sessionId,
      q.request.operationId,
    );
  await entered.promise;
  const running = await f.service.readSession(f.alice, q.receipt.sessionId),
    attempt = mutation(running),
    counters = structuredClone(f.counters);
  await rejects(f.service.archive(f.alice, attempt), "ARCHIVE_BLOCKED", 409);
  assert.deepEqual(
    await f.repository.session(aliceId, running.sessionId),
    running,
  );
  assert.deepEqual(f.counters, counters);
  release.resolve();
  assert.equal((await execution).state, "complete");
  const complete = await f.service.readSession(f.alice, running.sessionId);
  assert.ok(complete.answers.every((a) => a.grade));
  await rejects(f.service.archive(f.alice, attempt), "REVISION_CONFLICT", 409);
  const archiveInput = mutation(complete),
    archived = await f.service.archive(f.alice, archiveInput);
  assert.deepEqual(await f.service.archive(f.alice, archiveInput), archived);
  const restored = await f.service.restore(f.alice, mutation(archived));
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(restored),
    questionId: "SYN-Q1",
    answer: "new synthetic answer",
  });
  const next = await f.service.requestGrade(f.alice, mutation(saved));
  const pending = await f.repository.session(aliceId, next.sessionId);
  assert.equal(pending.job.state, "queued");
  assert.deepEqual(await f.service.archive(f.alice, archiveInput), archived);
  assert.deepEqual(
    await f.repository.session(aliceId, next.sessionId),
    pending,
  );
  assert.equal(f.counters.sends, 1);
  assert.equal(f.counters.reserves, 1);
  assert.equal(f.counters.settlements.length, 1);
});

test("a concurrent grade claim cannot cross a previously read archive revision", async (t) => {
  const f = await setup(t),
    saved = await answered(f),
    entered = deferred(),
    release = deferred(),
    commit = f.repository.commit.bind(f.repository);
  f.repository.commit = async (plan) => {
    if (plan.route === "archive") {
      entered.resolve();
      await release.promise;
    }
    return commit(plan);
  };
  const outcome = f.service.archive(f.alice, mutation(saved)).then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  await entered.promise;
  const grade = await f.service.requestGrade(f.alice, mutation(saved));
  release.resolve();
  assert.equal((await outcome).error.code, "REVISION_CONFLICT");
  const current = await f.repository.session(aliceId, grade.sessionId);
  assert.equal(current.state, "active");
  assert.equal(current.job.state, "queued");
  assert.equal(f.counters.sends, 0);
  assert.equal(f.counters.reserves, 0);
});

test("a completed grade with missing usage can archive despite an unresolved financial reservation", async (t) => {
  const f = await setup(t, {
      async send(request) {
        return { output: syntheticGrade(request) };
      },
    }),
    q = await queued(f);
  assert.equal(
    (
      await f.service.executeGrade(
        f.alice,
        q.receipt.sessionId,
        q.request.operationId,
      )
    ).state,
    "complete",
  );
  const current = await f.service.readSession(f.alice, q.receipt.sessionId);
  assert.equal(current.job.delivery, "returned");
  assert.equal(f.counters.settlements[0].state, "unknown");
  const counters = structuredClone(f.counters),
    archived = await f.service.archive(f.alice, mutation(current));
  await f.service.restore(f.alice, mutation(archived));
  assert.deepEqual(f.counters, counters);
});

test("partial core and minor feedback survives validation and persisted readback", async (t) => {
  for (const errorKind of ["core", "minor"]) {
    const f = await setup(t, {
      send: async (request) => {
        const output = syntheticGrade(request);
        output.items[0].verdict = "partial";
        output.items[0].errorKind = errorKind;
        return { output, usage: { inputTokens: 10, outputTokens: 20 } };
      },
    });
    const { receipt } = await queued(f);
    const result = await f.service.executeGrade(
      f.alice,
      receipt.sessionId,
      receipt.operationId,
    );
    assert.equal(result.state, "complete");
    const persisted = await f.service.readSession(f.alice, receipt.sessionId);
    assert.equal(persisted.answers[0].grade.verdict, "partial");
    assert.equal(persisted.answers[0].grade.errorKind, errorKind);
    assert.equal(f.counters.sends, 1);
    assert.equal(f.counters.settlements.length, 1);
  }
});
