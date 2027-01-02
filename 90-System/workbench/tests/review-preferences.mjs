import test from "node:test";
import assert from "node:assert/strict";
import { code, setup, op, selection } from "./stage3-learning-fixture.mjs";

test("review plan overlaps independent reads and rejects a revoked account", async (t) => {
  const f = await setup(t);
  let releasePreferences, taskStarted, evidenceStarted;
  const blocked = new Promise((resolve) => (releasePreferences = resolve));
  const started = new Promise((resolve) => (taskStarted = resolve));
  const evidenceReadStarted = new Promise(
    (resolve) => (evidenceStarted = resolve),
  );
  const preferences = f.repository.readReviewPreferences.bind(f.repository);
  f.repository.readReviewPreferences = async (ownerId) => {
    await blocked;
    return preferences(ownerId);
  };
  const taskRead = f.dependencies.reviewTasks;
  f.dependencies.reviewTasks = async (principal) => {
    taskStarted();
    return taskRead(principal);
  };
  let evidenceDone = false,
    signalState;
  const stateStarted = new Promise((resolve) => {
    signalState = resolve;
  });
  const stateRead = f.repository.reviewAttemptState.bind(f.repository);
  f.repository.reviewAttemptState = async (ownerId) => {
    assert.ok(evidenceDone);
    signalState();
    return stateRead(ownerId);
  };
  const evidence = f.repository.reviewEvidence.bind(f.repository);
  f.repository.reviewEvidence = async (ownerId) => {
    evidenceStarted();
    const data = await evidence(ownerId);
    evidenceDone = true;
    return data;
  };
  const plan = f.service.readReviewPlan(f.alice, "2026-10-13", "2026-10-31");
  try {
    await Promise.race([
      Promise.all([started, evidenceReadStarted, stateStarted]),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("independent reads did not start")),
          1000,
        ).unref(),
      ),
    ]);
    await f.revoke();
  } finally {
    releasePreferences();
  }
  await assert.rejects(plan);
});

test("preferences persist per account and retry uses original receipt without overwriting newer revision", async (t) => {
  const f = await setup(t);
  assert.deepEqual(await f.service.readReviewPreferences(f.alice), {
    revision: null,
    maxItems: 10,
    maxMinutes: 25,
  });
  const input = {
    operationId: op(),
    expectedRevision: null,
    maxItems: 4,
    maxMinutes: 15,
  };
  const first = await f.service.saveReviewPreferences(f.alice, input);
  const next = await f.service.saveReviewPreferences(f.alice, {
    operationId: op(),
    expectedRevision: first.preferences.revision,
    maxItems: 7,
    maxMinutes: 40,
  });
  const retry = await f.service.saveReviewPreferences(f.alice, input);
  assert.equal(retry.receipt.revision, first.receipt.revision);
  assert.equal(retry.receipt.requestHash, first.receipt.requestHash);
  assert.deepEqual(retry.receipt.preferences, first.preferences);
  assert.deepEqual(retry.preferences, next.preferences);
  assert.deepEqual(await f.service.readReviewPreferences(f.bob), {
    revision: null,
    maxItems: 10,
    maxMinutes: 25,
  });
  await assert.rejects(
    f.service.saveReviewPreferences(f.alice, { ...input, maxItems: 5 }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT",
  );
  await assert.rejects(
    f.service.saveReviewPreferences(f.alice, {
      operationId: op(),
      expectedRevision: null,
      maxItems: 3,
      maxMinutes: 10,
    }),
    (e) => e.code === "REVISION_CONFLICT",
  );
  for (const bad of [
    { maxItems: 0, maxMinutes: 10 },
    { maxItems: 51, maxMinutes: 10 },
    { maxItems: 3, maxMinutes: 4 },
    { maxItems: 3, maxMinutes: 121 },
  ])
    await assert.rejects(
      f.service.saveReviewPreferences(f.alice, {
        operationId: op(),
        expectedRevision: null,
        ...bad,
      }),
      (e) => e.code === "INVALID_INPUT",
    );
});

test("concurrent revisions conflict and failed transaction guard leaves no preference or receipt", async (t) => {
  const f = await setup(t);
  const cases = await Promise.allSettled(
    [3, 7].map((maxItems) =>
      f.service.saveReviewPreferences(f.alice, {
        operationId: op(),
        expectedRevision: null,
        maxItems,
        maxMinutes: 15,
      }),
    ),
  );
  assert.equal(cases.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(
    cases.filter(
      (x) => x.status === "rejected" && x.reason.code === "REVISION_CONFLICT",
    ).length,
    1,
  );
  const failing = new code.PrivateLearningService({
    ...f.dependencies,
    commitGuard: {
      checks: async () => [
        { sql: "SELECT json('invalid-guard')", bindings: [] },
      ],
    },
  });
  await assert.rejects(
    failing.saveReviewPreferences(f.bob, {
      operationId: op(),
      expectedRevision: null,
      maxItems: 1,
      maxMinutes: 5,
    }),
    (e) => e.code === "UNAVAILABLE",
  );
  assert.deepEqual(await f.service.readReviewPreferences(f.bob), {
    revision: null,
    maxItems: 10,
    maxMinutes: 25,
  });
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) AS n FROM private_learning_review_preference_ops WHERE owner_id=?",
      )
      .get(f.bob.accountId).n,
    0,
  );
});

test("review-plan uses saved limit for both time and item capacities", async (t) => {
  const f = await setup(t);
  await f.service.saveReviewPreferences(f.alice, {
    operationId: op(),
    expectedRevision: null,
    maxItems: 3,
    maxMinutes: 5,
  });
  const rows = Array.from({ length: 5 }, (_, i) => ({
    order: i + 1,
    route: "save",
    sessionId: op(),
    selection: { ...selection, questionIds: ["Q" + i] },
    fingerprint: "1".repeat(64),
    questionId: "Q" + i,
    answerId: op(),
    day: "2026-10-01",
    anchorDay: "2026-10-01",
    result: "dont_know",
    condition: "unknown",
  }));
  f.repository.reviewEvidence = async () => rows;
  f.service.source = async (_principal, sel) => ({
    selection: sel,
    fingerprint: "1".repeat(64),
    questions: [
      {
        questionId: sel.questionIds[0],
        prompt: "Question " + sel.questionIds[0],
      },
    ],
  });
  const plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-13",
    "2026-10-31",
  );
  assert.equal(plan.preferences.maxItems, 3);
  assert.equal(plan.preferences.maxMinutes, 5);
  assert.equal(plan.reviews.filter((x) => x.date === "2026-10-13").length, 2);
  assert.equal(plan.reviews.filter((x) => x.date === "2026-10-14").length, 2);
  assert.equal(plan.reviews.filter((x) => x.date === "2026-10-15").length, 1);
  for (const item of plan.reviews) {
    const waiting = item.date > "2026-10-13";
    assert.equal(item.scheduled, false);
    assert.equal(item.deferred, waiting);
    assert.equal(item.deferReason, waiting ? "capacity" : null);
  }
});

test("review-plan interleaves sources, keeps one row per question, and isolates owners", async (t) => {
  const f = await setup(t);
  const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const rows = [
    {
      order: 1,
      route: "save",
      sessionId: op(),
      selection: { ...selection, questionIds: ["QA1"] },
      fingerprint: "1".repeat(64),
      questionId: "QA1",
      answerId: op(),
      day: "2026-10-01",
      anchorDay: "2026-10-01",
      result: "dont_know",
      condition: "unknown",
    },
    {
      order: 2,
      route: "save",
      sessionId: op(),
      selection: { ...selection, questionIds: ["QA2"] },
      fingerprint: "1".repeat(64),
      questionId: "QA2",
      answerId: op(),
      day: "2026-10-01",
      anchorDay: "2026-10-01",
      result: "dont_know",
      condition: "unknown",
    },
    {
      order: 3,
      route: "save",
      sessionId: op(),
      selection: {
        ...selection,
        materialVersionId: other,
        questionIds: ["QB1"],
      },
      fingerprint: "1".repeat(64),
      questionId: "QB1",
      answerId: op(),
      day: "2026-10-01",
      anchorDay: "2026-10-01",
      result: "dont_know",
      condition: "unknown",
    },
  ];
  f.repository.reviewEvidence = async (ownerId) =>
    ownerId === f.alice.accountId ? rows : [];
  f.service.source = async (_principal, sel) => ({
    selection: sel,
    fingerprint: "1".repeat(64),
    questions: [
      {
        questionId: sel.questionIds[0],
        prompt: "Question " + sel.questionIds[0],
      },
    ],
  });
  const plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-13",
    "2026-10-31",
  );
  assert.deepEqual(
    plan.reviews.map((item) => item.questionId),
    ["QA1", "QB1", "QA2"],
  );
  assert.equal(new Set(plan.reviews.map((item) => item.id)).size, 3);
  assert.deepEqual(
    (await f.service.readReviewPlan(f.bob, "2026-10-13", "2026-10-31")).reviews,
    [],
  );
});

test("review-plan omits unavailable sources even when evidence still exists", async (t) => {
  const f = await setup(t);
  const gone = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  f.repository.reviewEvidence = async () => [
    {
      order: 1,
      route: "save",
      sessionId: op(),
      selection: {
        ...selection,
        materialVersionId: gone,
        questionIds: ["GONE"],
      },
      fingerprint: "1".repeat(64),
      questionId: "GONE",
      answerId: op(),
      day: "2026-10-01",
      anchorDay: "2026-10-01",
      result: "dont_know",
      condition: "unknown",
    },
    {
      order: 2,
      route: "save",
      sessionId: op(),
      selection: { ...selection, questionIds: ["KEEP"] },
      fingerprint: "1".repeat(64),
      questionId: "KEEP",
      answerId: op(),
      day: "2026-10-01",
      anchorDay: "2026-10-01",
      result: "dont_know",
      condition: "unknown",
    },
  ];
  f.service.source = async (_principal, sel) => {
    if (sel.materialVersionId === gone) {
      const error = new code.LearningError("SOURCE_UNAVAILABLE", 403);
      throw error;
    }
    return {
      selection: sel,
      fingerprint: "1".repeat(64),
      questions: [{ questionId: "KEEP", prompt: "Keep" }],
    };
  };
  const plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-13",
    "2026-10-31",
  );
  assert.deepEqual(
    plan.reviews.map((item) => item.questionId),
    ["KEEP"],
  );
});

test("preference route enforces origin, authentication and input schema", async (t) => {
  const f = await setup(t),
    origin = "https://synthetic.invalid";
  const adapters = {
    identity: {
      ...f.identity,
      resolve: (request) => f.principal(f.alice.accountId, request),
    },
    learning: f.service,
    mutationGuard: async (_req, principal) => f.identity.revalidate(principal),
  };
  const headers = {
    Cookie: "__Host-workbench=v2." + "1".repeat(64),
    Origin: origin,
    "Content-Type": "application/json",
    "X-Workbench-CSRF": await code.tokenHash("csrf:v2." + "1".repeat(64)),
  };
  const payload = {
    contractVersion: "unnc-stage2-v1",
    operationId: op(),
    expectedRevision: null,
    maxItems: 2,
    maxMinutes: 5,
  };
  const save = await code.stage2Request(
    new Request(origin + "/api/local/v2/learning/review-preferences", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    }),
    adapters,
  );
  assert.equal(save.status, 200, JSON.stringify(await save.clone().json()));
  const data = await save.json();
  assert.equal(data.receipt.status, "saved");
  const read = await code.stage2Request(
    new Request(origin + "/api/local/v2/learning/review-preferences", {
      headers,
    }),
    adapters,
  );
  assert.deepEqual((await read.json()).preferences, data.preferences);
  const blocked = await code.stage2Request(
    new Request(origin + "/api/local/v2/learning/review-preferences", {
      method: "POST",
      headers: { ...headers, Origin: "https://bad.invalid" },
      body: JSON.stringify(payload),
    }),
    adapters,
  );
  assert.equal(blocked.status, 403);
});

test("false authority checks abort atomically; revocation during batch blocks writes and replay", async (t) => {
  const f = await setup(t);
  const falsy = new code.PrivateLearningService({
    ...f.dependencies,
    commitGuard: { checks: async () => [{ sql: "SELECT 0", bindings: [] }] },
  });
  await assert.rejects(
    falsy.saveReviewPreferences(f.alice, {
      operationId: op(),
      expectedRevision: null,
      maxItems: 4,
      maxMinutes: 10,
    }),
    (e) => e.code === "UNAVAILABLE",
  );
  assert.equal(
    f.sql
      .prepare("SELECT count(*) AS n FROM private_learning_review_preferences")
      .get().n,
    0,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) AS n FROM private_learning_review_preference_ops",
      )
      .get().n,
    0,
  );
  const input = {
    operationId: op(),
    expectedRevision: null,
    maxItems: 3,
    maxMinutes: 10,
  };
  const actualBatch = f.DB.batch;
  f.DB.batch = async (statements) => {
    await f.revoke();
    return actualBatch(statements);
  };
  await assert.rejects(
    f.service.saveReviewPreferences(f.alice, input),
    (e) => e.code === "AUTH_REQUIRED",
  );
  assert.equal(
    f.sql
      .prepare("SELECT count(*) AS n FROM private_learning_review_preferences")
      .get().n,
    0,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) AS n FROM private_learning_review_preference_ops",
      )
      .get().n,
    0,
  );
});

test("same receipt replay cannot bypass session revocation or a failed transaction fence", async (t) => {
  const f = await setup(t);
  const input = {
    operationId: op(),
    expectedRevision: null,
    maxItems: 4,
    maxMinutes: 10,
  };
  await f.service.saveReviewPreferences(f.alice, input);
  const falsy = new code.PrivateLearningService({
    ...f.dependencies,
    commitGuard: { checks: async () => [{ sql: "SELECT 0", bindings: [] }] },
  });
  await assert.rejects(
    falsy.saveReviewPreferences(f.alice, input),
    (e) => e.code === "UNAVAILABLE",
  );
  await f.revoke();
  await assert.rejects(
    f.service.saveReviewPreferences(f.alice, input),
    (e) => e.code === "AUTH_REQUIRED",
  );
});

test("same operation committed between receipt and state read replays confirmed receipt", async (t) => {
  const f = await setup(t);
  const input = {
    operationId: op(),
    expectedRevision: null,
    maxItems: 4,
    maxMinutes: 10,
  };
  const prepare = f.DB.prepare;
  let triggered = false;
  f.DB.prepare = (sql) => {
    const statement = prepare(sql);
    if (
      !sql.startsWith(
        "SELECT revision,max_items,max_minutes FROM private_learning_review_preferences",
      )
    )
      return statement;
    return new Proxy(statement, {
      get(target, key) {
        if (key === "bind")
          return (...bindings) => {
            const bound = target.bind(...bindings);
            return new Proxy(bound, {
              get(inner, part) {
                if (part === "first")
                  return async (...args) => {
                    if (!triggered) {
                      triggered = true;
                      await f.service.saveReviewPreferences(f.alice, input);
                    }
                    return inner.first(...args);
                  };
                return Reflect.get(inner, part);
              },
            });
          };
        return Reflect.get(target, key);
      },
    });
  };
  const result = await f.service.saveReviewPreferences(f.alice, input);
  assert.equal(result.receipt.operationId, input.operationId);
  assert.equal(result.receipt.preferences.maxItems, 4);
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) AS n FROM private_learning_review_preference_ops",
      )
      .get().n,
    1,
  );
});

test("grant revision changed before batch rejects write and leaves no receipt", async (t) => {
  const f = await setup(t);
  const actualBatch = f.DB.batch;
  f.DB.batch = async (statements) => {
    f.sql
      .prepare(
        "INSERT INTO account_grant_state(user_id,revision) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET revision=excluded.revision",
      )
      .run(f.alice.accountId, "changed");
    return actualBatch(statements);
  };
  await assert.rejects(
    f.service.saveReviewPreferences(f.alice, {
      operationId: op(),
      expectedRevision: null,
      maxItems: 3,
      maxMinutes: 10,
    }),
    (e) => e.code === "FORBIDDEN",
  );
  assert.equal(
    f.sql
      .prepare("SELECT count(*) AS n FROM private_learning_review_preferences")
      .get().n,
    0,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) AS n FROM private_learning_review_preference_ops",
      )
      .get().n,
    0,
  );
});

test("native local D1 atomically enforces guard, CAS and idempotent retry", async (t) => {
  const { Miniflare, NoOpLog } = await import("miniflare");
  const { createTestSchema } = await import("./fixtures/test-schema.mjs");
  const mf = new Miniflare({
    modules: true,
    script: 'export default {fetch(){return new Response("local")}}',
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: crypto.randomUUID() },
    d1Persist: false,
    outboundService() {
      throw Error("External IO forbidden");
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await db.batch(createTestSchema().statements.map((sql) => db.prepare(sql)));
  const owner = crypto.randomUUID();
  await db
    .prepare(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,?,?,'user',?)",
    )
    .bind(owner, "synthetic", "synthetic", Date.now())
    .run();
  const repository = new code.D1LearningRepository(db);
  const blocked = {
    operationId: op(),
    expectedRevision: null,
    maxItems: 3,
    maxMinutes: 10,
  };
  await assert.rejects(
    repository.writeReviewPreferences(
      owner,
      blocked,
      "a".repeat(64),
      [{ sql: "SELECT 0", bindings: [] }],
      new Date().toISOString(),
    ),
    (e) => e.code === "UNAVAILABLE",
  );
  assert.deepEqual(await repository.readReviewPreferences(owner), {
    revision: null,
    maxItems: 10,
    maxMinutes: 25,
  });
  const one = {
    operationId: op(),
    expectedRevision: null,
    maxItems: 3,
    maxMinutes: 10,
  };
  const two = {
    operationId: op(),
    expectedRevision: null,
    maxItems: 5,
    maxMinutes: 15,
  };
  const attempts = await Promise.allSettled([
    repository.writeReviewPreferences(
      owner,
      one,
      "1".repeat(64),
      [{ sql: "SELECT 1", bindings: [] }],
      new Date().toISOString(),
    ),
    repository.writeReviewPreferences(
      owner,
      two,
      "2".repeat(64),
      [{ sql: "SELECT 1", bindings: [] }],
      new Date().toISOString(),
    ),
  ]);
  assert.equal(attempts.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(
    attempts.filter(
      (x) => x.status === "rejected" && x.reason.code === "REVISION_CONFLICT",
    ).length,
    1,
  );
  const winner = attempts[0].status === "fulfilled" ? one : two,
    hash = attempts[0].status === "fulfilled" ? "1".repeat(64) : "2".repeat(64);
  const replay = await repository.writeReviewPreferences(
    owner,
    winner,
    hash,
    [{ sql: "SELECT 1", bindings: [] }],
    new Date().toISOString(),
  );
  assert.equal(replay.operationId, winner.operationId);
  await assert.rejects(
    repository.writeReviewPreferences(
      owner,
      winner,
      hash,
      [{ sql: "SELECT 0", bindings: [] }],
      new Date().toISOString(),
    ),
    (e) => e.code === "UNAVAILABLE",
  );
});

test("a slow material cannot block the first review check for other materials", async (t) => {
  const f = await setup(t);
  await f.service.saveReviewPreferences(f.alice, {
    operationId: op(),
    expectedRevision: null,
    maxItems: 5,
    maxMinutes: 15,
  });
  const versions = ["1", "2", "3", "4", "5"].map(
    (c) => c.repeat(8) + "-1111-4111-8111-" + c.repeat(12),
  );
  const ids = [...Array(6).fill(versions[0]), ...versions.slice(1)];
  const rows = ids.map((version, i) => ({
    order: i + 1,
    route: "save",
    sessionId: op(),
    selection: {
      ...selection,
      materialVersionId: version,
      questionIds: ["Q" + i],
    },
    fingerprint: "1".repeat(64),
    questionId: "Q" + i,
    answerId: op(),
    day: "2026-10-01",
    anchorDay: "2026-10-01",
    result: "dont_know",
    condition: "unknown",
  }));
  f.repository.reviewEvidence = async () => rows;
  let release, allStarted;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  const four = new Promise((resolve) => {
    allStarted = resolve;
  });
  const calls = [];
  let active = 0,
    peak = 0;
  f.service.source = async (_principal, sel) => {
    calls.push(sel.materialVersionId);
    peak = Math.max(peak, ++active);
    if (calls.length === 4) allStarted();
    await hold;
    active--;
    return {
      selection: sel,
      fingerprint: "1".repeat(64),
      questions: [
        {
          questionId: sel.questionIds[0],
          prompt: "Question " + sel.questionIds[0],
        },
      ],
    };
  };
  const plan = f.service.readReviewPlan(f.alice, "2026-10-13", "2026-10-31");
  let initial;
  try {
    await Promise.race([
      four,
      new Promise((_, reject) =>
        setTimeout(() => reject(Error("workers blocked")), 3000).unref(),
      ),
    ]);
    initial = calls.slice();
  } finally {
    release();
  }
  const result = await plan;
  assert.equal(new Set(initial).size, 4);
  assert.equal(peak, 4);
  assert.deepEqual(
    result.reviews.map((r) => [r.questionId, r.date]),
    [0, 6, 7, 8, 9, 1, 2, 3, 4, 5].map((n, index) => [
      "Q" + n,
      index < 5 ? "2026-10-13" : "2026-10-14",
    ]),
  );
});
