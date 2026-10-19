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
    assert.deepEqual(await f.service.readMastery(f.alice, selection), [
      null,
      null,
    ]);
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
    [
      new Request(origin + "/api/local/v2/learning/mastery", {
        method: "POST",
        headers: {
          ...headers,
          Origin: origin,
          "Content-Type": "application/json",
          "X-Workbench-CSRF": await code.tokenHash("csrf:v2." + "1".repeat(64)),
        },
        body: JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          source: selection,
        }),
      }),
      "mastery",
      await f.service.readMastery(f.alice, selection),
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
  assert.equal(quotaReads, 3);
  revokeDuringQuotaRead = true;
  const revoked = await code.stage2Request(routes[0][0].clone(), adapters);
  assert.equal(revoked.status, 401);
  const error = await revoked.json();
  assert.equal(error.error.code, "AUTH_REQUIRED");
  assert.deepEqual(Object.keys(error).sort(), ["contractVersion", "error"]);
  assert.equal(quotaReads, 4);
  assert.equal(f.counters.sends, 0);
  assert.equal(f.counters.reserves, 0);
});

test("server requires every latest answer to be nonblank before grading; partial rounds never reserve or send", async (t) => {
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
  await rejects(
    f.service.requestGrade(f.alice, mutation(answeredReceipt)),
    "INVALID_INPUT",
  );
  assert.equal(f.counters.reserves, 0);
  assert.equal(f.counters.sends, 0);
  const complete = await f.service.saveAnswer(f.alice, {
    ...mutation(answeredReceipt),
    questionId: "SYN-Q2",
    answer: "Second answer",
  });
  const request = mutation(complete);
  await f.service.requestGrade(f.alice, request);
  const queuedSession = await f.service.readSession(f.alice, opened.sessionId);
  assert.deepEqual(queuedSession.job.answerIds, [
    queuedSession.answers[1].answerId,
    queuedSession.answers[2].answerId,
  ]);
  await f.service.executeGrade(f.alice, opened.sessionId, request.operationId);
  const session = await f.service.readSession(f.alice, opened.sessionId);
  assert.equal(session.answers[0].grade, null);
  assert.equal(session.answers[1].grade.verdict, "correct");
  assert.equal(f.counters.sends, 1);
});

test("registered UUIDs persist isolated sessions/answers/history/mastery across SQLite connections", async (t) => {
  const f = await setup(t);
  assert.deepEqual(await f.service.readHistory(f.alice), []);
  assert.deepEqual(await f.service.readMastery(f.alice, selection), [
    null,
    null,
  ]);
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
  const mastery = await f.service.readMastery(f.alice, selection);
  assert.equal(mastery[0].ownerId, aliceId);
  assert.equal(mastery[0].mastery, "掌握");
  assert.equal(mastery[0].streak, 1);
  assert.equal(mastery[0].errors, 0);
  assert.equal(mastery[1], null);
  assert.deepEqual(await f.service.readMastery(f.bob, selection), [null, null]);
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
  await rejects(
    f.service.readMastery(f.alice, { ...selection, ownerId: bobId }),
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
      " invalidates reads, saves, grading and stale-operation replay",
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
      await rejects(
        f.service.readSession(f.alice, saved.sessionId),
        "SOURCE_UNAVAILABLE",
        403,
      );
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
      await rejects(
        f.service.open(f.alice, openRequest),
        "SOURCE_UNAVAILABLE",
        403,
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
    f.service.readMastery(f.alice, selection),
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
  assert.deepEqual(await other.readMastery(f.alice, selection), [null, null]);
});

for (const action of ["cancel", "edit", "revoke", "source", "grant"])
  test(
    "late synthetic model return after " +
      action +
      " cannot grade answers or update mastery",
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
      if (action === "edit")
        await f.service.saveAnswer(f.alice, {
          ...mutation(current),
          questionId: "SYN-Q1",
          answer: "replacement synthetic answer",
        });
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
      assert.equal(
        await f.repository.mastery(
          aliceId,
          selection.materialVersionId + ":" + selection.setId + ":SYN-Q1",
        ),
        null,
      );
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
  const edited = await f.service.saveAnswer(f.alice, {
    ...mutation(current),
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

test("validated grade survives real mastery CAS conflict and applies once without resending", async (t) => {
  const f = await setup(t),
    first = await queued(f),
    second = await queued(f);
  const entered = deferred(),
    release = deferred(),
    original = f.repository.masteryBatch.bind(f.repository);
  let hold = true;
  f.repository.masteryBatch = async (...args) => {
    const value = await original(...args);
    if (hold && args[1].length) {
      hold = false;
      entered.resolve();
      await release.promise;
    }
    return value;
  };
  const pending = f.service.executeGrade(
    f.alice,
    first.receipt.sessionId,
    first.request.operationId,
  );
  const outcome = pending.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  await entered.promise;
  assert.equal(
    (
      await f.service.executeGrade(
        f.alice,
        second.receipt.sessionId,
        second.request.operationId,
      )
    ).state,
    "complete",
  );
  release.resolve();
  assert.equal((await outcome).error.code, "REVISION_CONFLICT");
  f.repository.masteryBatch = original;
  const persisted = await f
    .reopenRepository()
    .session(aliceId, first.receipt.sessionId);
  assert.equal(persisted.job.state, "validated");
  assert.ok(persisted.job.validatedGrade);
  assert.equal(persisted.answers[0].grade, null);
  const validatedCounters = structuredClone(f.counters);
  await rejects(
    f.service.archive(f.alice, mutation(persisted)),
    "ARCHIVE_BLOCKED",
    409,
  );
  assert.deepEqual(
    await f.reopenRepository().session(aliceId, persisted.sessionId),
    persisted,
  );
  assert.deepEqual(f.counters, validatedCounters);
  const other = new code.PrivateLearningService({
    ...f.dependencies,
    repository: f.reopenRepository(),
  });
  assert.equal(
    (
      await other.applyValidatedGrade(
        f.alice,
        first.receipt.sessionId,
        first.request.operationId,
      )
    ).state,
    "complete",
  );
  assert.equal(
    (
      await other.executeGrade(
        f.alice,
        first.receipt.sessionId,
        first.request.operationId,
      )
    ).state,
    "complete",
  );
  assert.equal((await other.readMastery(f.alice, selection))[0].streak, 2);
  assert.equal(f.counters.sends, 2);
  assert.equal(f.counters.reserves, 2);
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
  assert.deepEqual(await f.service.readMastery(f.alice, selection), [
    null,
    null,
  ]);
  assert.equal(f.counters.sends, 1);
});

test("platform semantic validator cannot inject IDs after the strict adapter validation", async (t) => {
  const f = await setup(t, {
      async validate(value) {
        value.items[0].answerId = op();
        return value;
      },
    }),
    q = await queued(f);
  await rejects(
    f.service.executeGrade(f.alice, q.receipt.sessionId, q.request.operationId),
    "UNSAFE_OUTPUT",
  );
  assert.deepEqual(await f.service.readMastery(f.alice, selection), [
    null,
    null,
  ]);
  assert.equal(f.counters.validations, 1);
  const failed = await f.service.readSession(f.alice, q.receipt.sessionId);
  assert.equal(failed.job.state, "failed");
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
    "unsafe structured grade " +
      name +
      " is rejected without answer/mastery writes",
    async (t) => {
      const f = await setup(t, {
        async send(request) {
          const output = syntheticGrade(request);
          corrupt(output);
          return { output, usage: { inputTokens: 1, outputTokens: 1 } };
        },
      });
      const q = await queued(f);
      await rejects(
        f.service.executeGrade(
          f.alice,
          q.receipt.sessionId,
          q.request.operationId,
        ),
        "UNSAFE_OUTPUT",
      );
      const current = await f.service.readSession(f.alice, q.receipt.sessionId);
      assert.equal(current.answers[0].grade, null);
      assert.equal(current.job.delivery, "returned");
      assert.deepEqual(await f.service.readMastery(f.alice, selection), [
        null,
        null,
      ]);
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

test("archive keeps persisted body and mastery; restore bounded by 30-day retention", async (t) => {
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

test("autosave replaces ungraded drafts, persists clearing, and retains graded originals", async (t) => {
  const f = await setup(t);
  let receipt = await f.service.open(f.alice, {
    operationId: op(),
    source: selection,
    mode: "mastery",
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
  await rejects(
    f.service.requestGrade(f.alice, mutation(receipt)),
    "INVALID_INPUT",
  );
  await save("SYN-Q2", "Second answer");
  await save("SYN-Q1", " ");
  await rejects(
    f.service.requestGrade(f.alice, mutation(receipt)),
    "INVALID_INPUT",
  );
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

test("completing a multi-question grade batches scheduling and receipt readback without point mastery reads", async (t) => {
  const f = await setup(t);
  const first = await answered(f, f.alice, "SYN-Q1", selection.questionIds);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(first),
    questionId: "SYN-Q2",
    answer: "SYNTHETIC_SECOND_ANSWER",
  });
  const request = mutation(saved);
  await f.service.requestGrade(f.alice, request);
  const batch = f.repository.masteryBatch.bind(f.repository);
  const sizes = [];
  f.repository.masteryBatch = async (ownerId, keys) => {
    if (keys.length) sizes.push(keys.length);
    return batch(ownerId, keys);
  };
  f.repository.mastery = async () => {
    throw new Error("POINT_MASTERY_READ_NOT_EXPECTED");
  };
  const result = await f.service.executeGrade(
    f.alice,
    saved.sessionId,
    request.operationId,
  );
  assert.equal(result.state, "complete");
  assert.deepEqual(sizes, [2, 2]);
  const mastery = await f.service.readMastery(f.alice, selection);
  assert.deepEqual(
    mastery.map((value) => value.mastery),
    ["掌握", "掌握"],
  );
  assert.equal(f.counters.sends, 1);
  assert.equal(f.counters.settlements.length, 1);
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
  assert.equal((await f.service.readMastery(f.alice, selection))[0].streak, 1);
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
