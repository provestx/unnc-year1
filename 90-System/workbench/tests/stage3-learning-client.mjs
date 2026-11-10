// Client boundaries only: synthetic HTTP responses; no real provider or data.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-learning-client-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./lib/learning/client.ts"; export {readStage2Access,readStage2ModelMode} from "./hooks/use-stage2-access.ts";',
    resolveDir: app,
    sourcefile: "learning-client-boundaries.ts",
  },
  outfile: path.join(temp, "client.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  createLearningClient,
  LearningMutationQueue,
  validatedLearningSession,
  canUsePrivateLearning,
  readStage2Access,
  readStage2ModelMode,
} = await import(pathToFileURL(path.join(temp, "client.mjs")));
const version = "unnc-stage2-v1";
const ids = {
  owner: "11111111-1111-4111-8111-111111111111",
  other: "22222222-2222-4222-8222-222222222222",
  material: "33333333-3333-4333-8333-333333333333",
  set: "44444444-4444-4444-8444-444444444444",
  session: "55555555-5555-4555-8555-555555555555",
  revision: "66666666-6666-4666-8666-666666666666",
  newer: "77777777-7777-4777-8777-777777777777",
  answer: "88888888-8888-4888-8888-888888888888",
  operation: "99999999-9999-4999-8999-999999999999",
};
const time = "2026-10-13T03:00:00.000Z";
const selection = {
  materialVersionId: ids.material,
  setId: ids.set,
  setRevision: "synthetic-v1",
  questionIds: ["SYN-Q1"],
};
const question = {
  questionId: "SYN-Q1",
  prompt: "Explain the synthetic concept.",
  sources: [{ page: 1, excerptHash: "a".repeat(64), unit: "page" }],
};
function session(overrides = {}) {
  return {
    ownerId: ids.owner,
    sessionId: ids.session,
    revision: ids.revision,
    source: {
      selection: structuredClone(selection),
      questions: [structuredClone(question)],
      fingerprint: "b".repeat(64),
    },
    answers: [],
    job: null,
    state: "active",
    createdAt: time,
    updatedAt: time,
    archivedAt: null,
    retentionUntil: null,
    ...overrides,
  };
}
function queuedGradeSession(operationId, overrides = {}) {
  return session({
    answers: [
      {
        answerId: ids.answer,
        questionId: "SYN-Q1",
        text: "SYNTHETIC_SAVED_ANSWER",
        savedAt: time,
        grade: null,
      },
    ],
    ...overrides,
    job: {
      operationId,
      attemptId: ids.other,
      requestHash: "c".repeat(64),
      state: "queued",
      delivery: "not_sent",
      answerIds: [ids.answer],
    },
  });
}
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
const envelope = (value) => ({ contractVersion: version, session: value });
function canonical(value) {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
}
function receipt(body, overrides = {}) {
  const payload = { ...body };
  delete payload.contractVersion;
  return {
    status: "saved",
    operationId: payload.operationId,
    requestHash: createHash("sha256").update(canonical(payload)).digest("hex"),
    sessionId: ids.session,
    revision: ids.revision,
    ...overrides,
  };
}
const client = (fetch, controller = new AbortController()) =>
  createLearningClient({
    accountId: ids.owner,
    csrfToken: "synthetic-csrf",
    signal: controller.signal,
    fetch,
  });
const rejects = (promise, code = "INVALID_RESPONSE") =>
  assert.rejects(promise, (error) => error.code === code);

for (const result of [
  "confirmed",
  "other_operation",
  "possibly_sent",
  "wrong_owner",
  "lost_read",
])
  test(`grade input rejection only unlocks a GET-confirmed unsent matching operation: ${result}`, async () => {
    let submitted,
      posts = 0,
      gets = 0;
    const queue = new LearningMutationQueue(
      client(async (url, init) => {
        if (init?.method === "POST") {
          posts++;
          submitted = JSON.parse(init.body);
          return json(
            {
              contractVersion: version,
              error: {
                code: "INVALID_INPUT",
                retryable: false,
                requestId: ids.operation,
              },
            },
            400,
          );
        }
        gets++;
        if (result === "lost_read" && gets === 1)
          throw Error("Synthetic read lost");
        return json(
          envelope(
            session({
              ownerId: result === "wrong_owner" ? ids.other : ids.owner,
              revision: ids.newer,
              answers: [
                {
                  answerId: ids.answer,
                  questionId: "SYN-Q1",
                  text: "SYNTHETIC_SAVED_ANSWER",
                  savedAt: time,
                  grade: null,
                },
              ],
              job: {
                operationId:
                  result === "other_operation"
                    ? ids.operation
                    : submitted.operationId,
                attemptId: ids.answer,
                requestHash: "c".repeat(64),
                state: result === "possibly_sent" ? "unknown" : "failed",
                delivery:
                  result === "possibly_sent" ? "possibly_sent" : "not_sent",
                answerIds: [ids.answer],
              },
            }),
          ),
        );
      }),
    );
    await assert.rejects(
      queue.perform("grade", {
        sessionId: ids.session,
        expectedRevision: ids.revision,
      }),
      (error) => {
        assert.equal(
          error.code,
          result === "confirmed" ? "GRADE_NOT_SENT" : "INVALID_INPUT",
        );
        if (result === "confirmed")
          assert.equal(error.session.answers[0].text, "SYNTHETIC_SAVED_ANSWER");
        return true;
      },
    );
    assert.equal(posts, 1);
    assert.equal(gets, 1);
    assert.equal(queue.hasPending, result !== "confirmed");
    if (result === "lost_read") {
      await assert.rejects(
        queue.retry(),
        (error) => error.code === "GRADE_NOT_SENT",
      );
      assert.equal(posts, 1, "proof retry never repeats the rejected grade");
      assert.equal(gets, 2);
      assert.equal(queue.hasPending, false);
    }
  });

test("live mode metadata cannot bypass authenticated account ownership or learning capabilities", async () => {
  const principal = {
    contractVersion: version,
    kind: "account",
    accountId: ids.owner,
    dataOwner: ids.owner,
    username: "SYNTHETIC",
    role: "user",
    capabilities: ["own:learning:read", "own:learning:write"],
    grantRevision: "synthetic-grant",
  };
  for (const [header, expected] of [
    ["approved_live", "approved_live"],
    ["synthetic", "synthetic"],
    ["unreviewed_live", "disabled"],
  ]) {
    const response = () =>
      new Response(JSON.stringify(principal), {
        headers: { "X-Stage2-Model-Mode": header },
      });
    const result = await readStage2Access(response(), ids.owner);
    assert.equal(result.mode, expected);
    assert.equal(canUsePrivateLearning(result.principal), true);
    await assert.rejects(readStage2Access(response(), ids.other));
  }
  const withoutCapabilities = await readStage2Access(
    new Response(JSON.stringify({ ...principal, capabilities: [] }), {
      headers: { "X-Stage2-Model-Mode": "approved_live" },
    }),
    ids.owner,
  );
  assert.equal(canUsePrivateLearning(withoutCapabilities.principal), false);
});

test("model status requires the same authenticated owner and grant revision", async () => {
  const access = {
    owner: ids.owner,
    principal: { grantRevision: "revision-1" },
  };
  const response = (body, mode = "approved_live", status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "X-Stage2-Model-Mode": mode },
    });
  const body = {
    contractVersion: version,
    accountId: ids.owner,
    grantRevision: "revision-1",
  };
  assert.equal(
    await readStage2ModelMode(response(body), access),
    "approved_live",
  );
  assert.equal(
    await readStage2ModelMode(
      response({
        ...body,
        largeUploadFormats: { pdf: true, office: true, image: true },
      }),
      access,
    ),
    "approved_live",
  );
  assert.equal(
    await readStage2ModelMode(
      response({
        ...body,
        largeUploadFormats: { pdf: "true", office: true, image: true },
      }),
      access,
    ),
    "disabled",
  );
  for (const bad of [
    response(body, "unreviewed_live"),
    response(body, "approved_live", 503),
  ])
    assert.equal(await readStage2ModelMode(bad, access), "disabled");
  for (const bad of [
    response({ ...body, accountId: ids.other }),
    response({ ...body, grantRevision: "other" }),
  ])
    await assert.rejects(readStage2ModelMode(bad, access));
  for (const status of [401, 403])
    await assert.rejects(
      readStage2ModelMode(response(body, "approved_live", status), access),
    );
});

test("own-learning capability requires a UUID account and matching data owner", () => {
  const principal = {
    kind: "account",
    accountId: ids.owner,
    dataOwner: ids.owner,
    username: "SYNTHETIC",
    role: "user",
    capabilities: [
      "own:learning:read",
      "own:learning:write",
      "own:learning:grade",
    ],
    grantRevision: "synthetic-grant",
  };
  assert.equal(canUsePrivateLearning(principal), true);
  for (const changed of [
    { dataOwner: ids.other },
    { accountId: "client-username" },
    { capabilities: [] },
    { kind: "legacy_admin" },
    { kind: "preview" },
  ])
    assert.equal(canUsePrivateLearning({ ...principal, ...changed }), false);
});
test("session rejects another owner, unknown fields and inconsistent source or grade", () => {
  assert.deepEqual(
    validatedLearningSession(envelope(session()), ids.owner, ids.session),
    session(),
  );
  assert.throws(
    () =>
      validatedLearningSession(
        envelope(session({ ownerId: ids.other })),
        ids.owner,
        ids.session,
      ),
    (error) =>
      error.code === "INVALID_RESPONSE" &&
      error.name === "LearningIdentityMismatchError",
  );
  const changed = [
    session({ sessionId: ids.other }),
    session({ unreviewed: true }),
    session({
      source: {
        ...session().source,
        selection: { ...selection, questionIds: ["SYN-Q2"] },
      },
    }),
    session({
      answers: [
        {
          answerId: ids.answer,
          questionId: "SYN-Q1",
          text: "SYNTHETIC_ANSWER",
          savedAt: time,
          grade: {
            answerId: ids.answer,
            questionId: "SYN-Q1",
            verdict: "correct",
            errorKind: "none",
            feedback: "Synthetic feedback",
            nextPrompt: "Try another synthetic example",
            sources: [{ page: 2, excerptHash: "c".repeat(64) }],
          },
        },
      ],
    }),
  ];
  for (const value of changed)
    assert.throws(
      () => validatedLearningSession(envelope(value), ids.owner, ids.session),
      (error) => error.code === "INVALID_RESPONSE",
    );
});
test("learning HTTP requests use same-origin no-store, CSRF and server-shaped hash", async () => {
  const sent = [];
  const api = client(async (url, init) => {
    sent.push({ url, init });
    const body = JSON.parse(init.body);
    return json({ contractVersion: version, receipt: receipt(body) });
  });
  const payload = {
    operationId: ids.operation,
    sessionId: ids.session,
    expectedRevision: ids.revision,
    questionId: "SYN-Q1",
    answer: "SYNTHETIC_ANSWER",
  };
  const result = await api.mutate("answer", payload);
  assert.equal(result.operationId, ids.operation);
  assert.equal(sent[0].url, "/api/local/v2/learning/answer");
  assert.equal(sent[0].init.credentials, "same-origin");
  assert.equal(sent[0].init.cache, "no-store");
  assert.equal(sent[0].init.headers["X-Workbench-CSRF"], "synthetic-csrf");
  assert.deepEqual(JSON.parse(sent[0].init.body), {
    contractVersion: version,
    ...payload,
  });
});
test("lost mutation reply retains exact operation/body and prevents a changed answer", async () => {
  const bodies = [];
  const api = client(async (url, init) => {
    if (url.includes("/session?")) return json(envelope(session()));
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (bodies.length === 1) throw new Error("Synthetic lost response");
    return json({ contractVersion: version, receipt: receipt(body) });
  });
  const queue = new LearningMutationQueue(api);
  const input = {
    sessionId: ids.session,
    expectedRevision: ids.revision,
    questionId: "SYN-Q1",
    answer: "SYNTHETIC_ORIGINAL",
  };
  assert.equal(queue.pendingOperationId, null);
  await assert.rejects(queue.perform("answer", input));
  assert.equal(queue.pendingOperationId, bodies[0].operationId);
  input.answer = "CHANGED_AFTER_LOSS";
  assert.equal(queue.hasPending, true);
  assert.throws(
    () => queue.perform("answer", input),
    (error) => error.code === "PENDING_OPERATION",
  );
  await queue.retry();
  assert.deepEqual(bodies[1], bodies[0]);
  assert.equal(bodies[1].answer, "SYNTHETIC_ORIGINAL");
  assert.equal(queue.hasPending, false);
  assert.equal(queue.pendingOperationId, null);
});
test("remaining quota accepts null across session/history and clears the display; malformed counters stay rejected", async (t) => {
  const remaining = {
    day: "2026-10-14",
    questions: 97,
    practiceCostMicros: 6_000_000,
    dailyCostMicros: 9_000_000,
    totalCostMicros: 99_000_000,
  };
  const seen = [];
  let reported = remaining,
    returned = envelope(session()),
    displayed;
  const api = createLearningClient({
    accountId: ids.owner,
    csrfToken: "synthetic-csrf",
    signal: new AbortController().signal,
    onRemaining: (value) => {
      seen.push(value);
      displayed = value;
    },
    fetch: async () => json({ ...returned, remaining: reported }),
  });
  await api.session(ids.session);
  assert.deepEqual(seen, [remaining]);
  for (const changed of [
    { questions: 101 },
    { questions: -1 },
    { day: "2026-02-30" },
    { dailyCostMicros: 10_000_001 },
    { ownerId: ids.other },
  ]) {
    await t.test(JSON.stringify(changed), async () => {
      reported = { ...remaining, ...changed };
      await rejects(api.session(ids.session));
      assert.deepEqual(seen, [remaining]);
    });
  }
  for (const [read, payload, expected] of [
    [() => api.session(ids.session), envelope(session()), session()],
    [() => api.history(), { contractVersion: version, history: [] }, []],
  ]) {
    reported = remaining;
    returned = envelope(session());
    await api.session(ids.session);
    assert.deepEqual(displayed, remaining);
    reported = null;
    returned = payload;
    assert.deepEqual(await read(), expected);
    assert.equal(displayed, null);
  }
});
test("definite quota denial preserves the original grade operation and saved answer through a later same-operation retry", async () => {
  const saved = session({
    answers: [
      {
        answerId: ids.answer,
        questionId: "SYN-Q1",
        text: "SYNTHETIC_SAVED_ANSWER",
        savedAt: time,
        grade: null,
      },
    ],
  });
  const bodies = [];
  const remaining = {
    day: "2026-10-14",
    questions: 0,
    practiceCostMicros: 0,
    dailyCostMicros: 3_000_000,
    totalCostMicros: 93_000_000,
  };
  const seen = [];
  const api = createLearningClient({
    accountId: ids.owner,
    csrfToken: "synthetic-csrf",
    signal: new AbortController().signal,
    onRemaining: (value) => seen.push(value),
    fetch: async (url, init) => {
      if (url.includes("/session?"))
        return json(
          envelope(
            queuedGradeSession(bodies.at(-1).operationId, {
              answers: saved.answers,
            }),
          ),
        );
      const body = JSON.parse(init.body);
      bodies.push(body);
      return bodies.length === 1
        ? json(
            {
              contractVersion: version,
              remaining,
              error: {
                code: "USAGE_LIMIT",
                retryable: false,
                requestId: ids.operation,
              },
            },
            429,
          )
        : json({ contractVersion: version, receipt: receipt(body) });
    },
  });
  const queue = new LearningMutationQueue(api);
  await rejects(
    queue.perform("grade", {
      sessionId: ids.session,
      expectedRevision: ids.revision,
    }),
    "USAGE_LIMIT",
  );
  assert.equal(queue.hasPending, true);
  assert.deepEqual(seen, [remaining]);
  assert.throws(
    () =>
      queue.perform("answer", {
        sessionId: ids.session,
        expectedRevision: ids.revision,
        questionId: "SYN-Q1",
        answer: "CHANGED_AFTER_DENIAL",
      }),
    (error) => error.code === "PENDING_OPERATION",
  );
  const result = await queue.retry();
  assert.deepEqual(bodies[1], bodies[0]);
  assert.deepEqual(result.session.answers, saved.answers);
  assert.equal(queue.hasPending, false);
});
test("unbound receipts never advance queue and later retries reuse the original operation", async () => {
  const bodies = [];
  let wrong = true;
  const api = client(async (url, init) => {
    if (url.includes("/session?")) return json(envelope(session()));
    const body = JSON.parse(init.body);
    bodies.push(body);
    return json({
      contractVersion: version,
      receipt: receipt(body, wrong ? { requestHash: "0".repeat(64) } : {}),
    });
  });
  const queue = new LearningMutationQueue(api);
  await rejects(
    queue.perform("archive", {
      sessionId: ids.session,
      expectedRevision: ids.revision,
    }),
  );
  assert.equal(queue.hasPending, true);
  wrong = false;
  await queue.retry();
  assert.equal(bodies[1].operationId, bodies[0].operationId);
});
test("a receipt is followed by owned current readback, accepting an advanced grade revision", async () => {
  const urls = [];
  let submitted;
  const api = client(async (url, init) => {
    urls.push(url);
    if (url.includes("/session?"))
      return json(
        envelope(
          queuedGradeSession(submitted.operationId, { revision: ids.newer }),
        ),
      );
    submitted = JSON.parse(init.body);
    return json({
      contractVersion: version,
      receipt: receipt(submitted),
    });
  });
  const queue = new LearningMutationQueue(api);
  const result = await queue.perform("grade", {
    sessionId: ids.session,
    expectedRevision: ids.revision,
  });
  assert.equal(result.receipt.revision, ids.revision);
  assert.equal(result.session.revision, ids.newer);
  assert.equal(urls.length, 2);
  assert.ok(urls[1].includes("/session?"));
});
test("a different grade operation in readback does not confirm the pending request", async () => {
  const queue = new LearningMutationQueue(
    client(async (url, init) => {
      if (url.includes("/session?"))
        return json(envelope(queuedGradeSession(ids.operation)));
      const body = JSON.parse(init.body);
      assert.notEqual(body.operationId, ids.operation);
      return json({ contractVersion: version, receipt: receipt(body) });
    }),
  );
  await rejects(
    queue.perform("grade", {
      sessionId: ids.session,
      expectedRevision: ids.revision,
    }),
  );
  assert.equal(queue.hasPending, true);
});

test("another owner during readback retains the confirmed operation without rendering it", async () => {
  const bodies = [];
  const api = client(async (url, init) => {
    if (url.includes("/session?"))
      return json(envelope(session({ ownerId: ids.other })));
    const body = JSON.parse(init.body);
    bodies.push(body);
    return json({ contractVersion: version, receipt: receipt(body) });
  });
  const queue = new LearningMutationQueue(api);
  await rejects(queue.perform("open", { source: selection }));
  assert.equal(queue.hasPending, true);
  await rejects(queue.retry());
  assert.equal(bodies.length, 1);
});
test("a confirmed open conflict releases the rejected operation for history recovery", async () => {
  const queue = new LearningMutationQueue(
    client(async () =>
      json(
        {
          contractVersion: version,
          error: {
            code: "REVISION_CONFLICT",
            retryable: false,
            requestId: ids.operation,
          },
        },
        409,
      ),
    ),
  );
  await rejects(
    queue.perform("open", { source: selection }),
    "REVISION_CONFLICT",
  );
  assert.equal(queue.hasPending, false);
});
test("an open conflict envelope can name the existing session without extra disclosure", async () => {
  const api = client(async () =>
    json(
      {
        contractVersion: version,
        error: {
          code: "REVISION_CONFLICT",
          retryable: false,
          requestId: ids.operation,
          reason: "active-followup",
          conflictSessionId: ids.session,
        },
      },
      409,
    ),
  );
  await api
    .mutate("open", {
      operationId: ids.operation,
      source: selection,
    })
    .then(
      () => {
        throw new Error("expected conflict");
      },
      (error) => {
        assert.equal(error.code, "REVISION_CONFLICT");
        assert.equal(error.status, 409);
        assert.equal(error.reason, "active-followup");
        assert.equal(error.conflictSessionId, ids.session);
      },
    );
});
test("initial questions bind exact version", async () => {
  const set = {
    ...selection,
    revision: selection.setRevision,
    provenance: "existing_verified",
    questions: [question],
  };
  delete set.setRevision;
  delete set.questionIds;
  assert.deepEqual(
    await client(async () => json(set)).initial(ids.material),
    set,
  );
  await rejects(
    client(async () => json({ ...set, materialVersionId: ids.other })).initial(
      ids.material,
    ),
  );
});
test("aborted identity scope rejects a delayed response even if its adapter ignores abort", async () => {
  const controller = new AbortController();
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  const api = client(async () => {
    await waiting;
    return json(envelope(session()));
  }, controller);
  const request = api.session(ids.session);
  controller.abort();
  release();
  await rejects(request, "ABORTED");
});
test("bounded response rejects a streamed oversize JSON and malformed content type", async () => {
  await rejects(
    client(async () =>
      json({ padding: "x".repeat(1024 * 1024 + 1) }),
    ).history(),
  );
  await rejects(
    client(
      async () =>
        new Response("{}", { headers: { "content-type": "text/html" } }),
    ).history(),
  );
});
test("session stream keeps its finite bound while HTTP errors keep the smaller bound", async () => {
  for (const [status, limit] of [
    [200, 32 * 1024 * 1024],
    [503, 1024 * 1024],
  ]) {
    let cancelled = false;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(limit + 1).fill(32));
      },
      cancel() {
        cancelled = true;
      },
    });
    await rejects(
      client(
        async () =>
          new Response(stream, {
            status,
            headers: { "content-type": "application/json" },
          }),
      ).session(ids.session),
    );
    assert.equal(cancelled, true);
  }
});

test("trusted embedded save confirms the exact answer without another session GET", async () => {
  const urls = [];
  const queue = new LearningMutationQueue(
    client(async (url, init) => {
      urls.push(url);
      const body = JSON.parse(init.body);
      return json({
        contractVersion: version,
        receipt: receipt(body),
        session: session({
          answers: [
            {
              answerId: ids.answer,
              questionId: body.questionId,
              text: body.answer,
              savedAt: time,
              grade: null,
            },
          ],
        }),
      });
    }),
  );
  const result = await queue.perform("answer", {
    sessionId: ids.session,
    expectedRevision: ids.newer,
    questionId: "SYN-Q1",
    answer: "CONFIRMED_DRAFT",
    draft: true,
  });
  assert.equal(result.session.answers[0].text, "CONFIRMED_DRAFT");
  assert.deepEqual(urls, ["/api/local/v2/learning/answer"]);
  assert.equal(queue.hasPending, false);
});

test("embedded grade accepts the current matching job including UNKNOWN without a second POST or GET", async () => {
  for (const state of ["complete", "unknown"]) {
    const bodies = [];
    const queue = new LearningMutationQueue(
      client(async (_url, init) => {
        const body = JSON.parse(init.body);
        bodies.push(body);
        return json({
          contractVersion: version,
          receipt: receipt(body),
          session: session({
            revision: ids.newer,
            answers: [
              {
                answerId: ids.answer,
                questionId: "SYN-Q1",
                text: "SAVED",
                savedAt: time,
                grade: null,
              },
            ],
            job: {
              operationId: body.operationId,
              attemptId: ids.operation,
              requestHash: "a".repeat(64),
              state,
              answerIds: [ids.answer],
              delivery: state === "unknown" ? "possibly_sent" : "returned",
            },
          }),
        });
      }),
    );
    const result = await queue.perform("grade", {
      sessionId: ids.session,
      expectedRevision: ids.revision,
    });
    assert.equal(result.session.job.state, state);
    assert.equal(bodies.length, 1);
    assert.equal(queue.hasPending, false);
  }
});

test("embedded response rejects another owner, session, source, revision, stale answer and unbound grade job", async () => {
  const answer = {
    answerId: ids.answer,
    questionId: "SYN-Q1",
    text: "SAVED",
    savedAt: time,
    grade: null,
  };
  for (const [route, overrides] of [
    ["answer", { ownerId: ids.other }],
    ["answer", { sessionId: ids.other }],
    ["answer", { revision: ids.newer }],
    ["answer", { answers: [{ ...answer, text: "STALE" }] }],
    [
      "open",
      {
        source: {
          ...session().source,
          selection: { ...selection, setRevision: "wrong-source" },
        },
      },
    ],
    [
      "grade",
      {
        revision: ids.newer,
        job: {
          operationId: ids.other,
          attemptId: ids.operation,
          requestHash: "a".repeat(64),
          state: "unknown",
          answerIds: [ids.answer],
        },
      },
    ],
  ]) {
    const queue = new LearningMutationQueue(
      client(async (_url, init) => {
        const body = JSON.parse(init.body);
        return json({
          contractVersion: version,
          receipt: receipt(body),
          session: session({ answers: [answer], ...overrides }),
        });
      }),
    );
    await rejects(
      queue.perform(
        route,
        route === "open"
          ? { source: selection }
          : {
              sessionId: ids.session,
              expectedRevision: ids.revision,
              ...(route === "answer"
                ? { questionId: "SYN-Q1", answer: "SAVED" }
                : {}),
            },
      ),
    );
    assert.equal(queue.hasPending, true);
  }
});

test("confirmed legacy receipt followed by lost readback retries only GET", async () => {
  let posts = 0,
    gets = 0;
  const queue = new LearningMutationQueue(
    client(async (url, init) => {
      if (url.includes("/session?")) {
        if (++gets === 1) throw new Error("SYNTHETIC_LOST_GET");
        return json(envelope(session()));
      }
      posts++;
      return json({
        contractVersion: version,
        receipt: receipt(JSON.parse(init.body)),
      });
    }),
  );
  await assert.rejects(
    queue.perform("archive", {
      sessionId: ids.session,
      expectedRevision: ids.revision,
    }),
  );
  assert.equal(queue.hasPending, true);
  await queue.retry();
  assert.equal(posts, 1);
  assert.equal(gets, 2);
  assert.equal(queue.hasPending, false);
});

test("history opts into safe summaries, accepts legacy lists, and rejects extra bodies or inconsistent counts", async () => {
  const entry = {
    sessionId: ids.session,
    revision: ids.revision,
    state: "active",
    createdAt: time,
    updatedAt: time,
  };
  const summary = {
    materialVersionId: ids.material,
    materialTitle: "Persisted title",
    answeredQuestions: 1,
    totalQuestions: 2,
    hasFeedback: false,
    sourceAvailable: true,
    readOnly: false,
  };
  let requested;
  const api = client(async (_url, init) => {
    requested = init;
    return json({ contractVersion: version, history: [{ ...entry, summary }] });
  });
  assert.deepEqual(await api.history(), [{ ...entry, summary }]);
  assert.equal(requested.headers["X-Learning-History"], "summary");
  const withStatus = { ...summary, status: "awaiting_answers" };
  assert.deepEqual(
    await client(async () =>
      json({
        contractVersion: version,
        history: [{ ...entry, summary: withStatus }],
      }),
    ).history(),
    [{ ...entry, summary: withStatus }],
  );
  assert.deepEqual(
    await client(async () =>
      json({ contractVersion: version, history: [entry] }),
    ).history(),
    [entry],
  );
  const readOnlyHistory = {
    ...summary,
    sourceAvailable: false,
    readOnly: true,
  };
  assert.deepEqual(
    await client(async () =>
      json({
        contractVersion: version,
        history: [{ ...entry, summary: readOnlyHistory }],
      }),
    ).history(),
    [{ ...entry, summary: readOnlyHistory }],
    "a real persisted name may remain available for a read-only historical source",
  );
  for (const bad of [
    { answeredQuestions: 3 },
    { totalQuestions: 0 },
    { hasFeedback: true },
    { answers: ["private body"] },
    { sourceAvailable: false },
    { materialVersionId: "foreign-version" },
    { status: "invented_complete" },
    { status: "graded" },
    { status: "needs_correction" },
  ])
    await rejects(
      client(async () =>
        json({
          contractVersion: version,
          history: [{ ...entry, summary: { ...summary, ...bad } }],
        }),
      ).history(),
    );
});

for (const scenario of [
  "server-rejection",
  "network-lookalike",
  "wrong-status",
  "retryable",
  "other-route",
])
  test(`archive refusal only unlocks a definite authenticated rejection: ${scenario}`, async () => {
    const bodies = [];
    const queue = new LearningMutationQueue(
      client(async (_url, init) => {
        bodies.push(JSON.parse(init.body));
        if (scenario === "network-lookalike")
          throw Object.assign(new Error("synthetic transport loss"), {
            code: "ARCHIVE_BLOCKED",
            status: 409,
            retryable: false,
          });
        return json(
          {
            contractVersion: version,
            error: {
              code: "ARCHIVE_BLOCKED",
              retryable: scenario === "retryable",
              requestId: ids.operation,
            },
          },
          scenario === "wrong-status" ? 503 : 409,
        );
      }),
    );
    await assert.rejects(
      queue.perform(scenario === "other-route" ? "restore" : "archive", {
        sessionId: ids.session,
        expectedRevision: ids.revision,
      }),
    );
    assert.equal(queue.hasPending, scenario !== "server-rejection");
    if (queue.hasPending) {
      await assert.rejects(queue.retry());
      assert.deepEqual(bodies[1], bodies[0]);
    } else await rejects(queue.retry(), "PENDING_OPERATION");
  });

for (const route of ["archive", "cancel"])
  test(`${route} revision races recover only by owned GET, retaining the rejected operation until readback`, async () => {
    let posts = 0,
      gets = 0;
    const queue = new LearningMutationQueue(
      client(async (url) => {
        if (url.includes("/session?")) {
          if (++gets === 1) throw Error("synthetic lost readback");
          return json(envelope(session({ revision: ids.newer })));
        }
        posts++;
        return json(
          {
            contractVersion: version,
            error: {
              code: "REVISION_CONFLICT",
              retryable: false,
              requestId: ids.operation,
            },
          },
          409,
        );
      }),
    );
    await rejects(
      queue.perform(route, {
        sessionId: ids.session,
        expectedRevision: ids.revision,
      }),
      "REVISION_CONFLICT",
    );
    assert.equal(queue.hasConflict, true);
    assert.equal(queue.hasPending, true);
    await rejects(queue.retry(), "CONFLICT_REQUIRES_REFRESH");
    await assert.rejects(queue.recoverConflict());
    assert.equal(queue.hasPending, true);
    assert.equal((await queue.recoverConflict()).revision, ids.newer);
    assert.equal(queue.hasPending, false);
    assert.equal(posts, 1);
    assert.equal(gets, 2);
  });

test("original grading report rejects wrong owner, operation or writable snapshots", async () => {
  const answer = {
    answerId: ids.answer,
    questionId: "SYN-Q1",
    text: "synthetic",
    savedAt: time,
    grade: {
      answerId: ids.answer,
      questionId: "SYN-Q1",
      verdict: "correct",
      errorKind: "none",
      feedback: "synthetic",
      nextPrompt: "synthetic",
      sources: question.sources,
    },
  };
  const original = session({
    readOnly: true,
    answers: [answer],
    job: {
      operationId: ids.operation,
      attemptId: ids.newer,
      requestHash: "c".repeat(64),
      state: "complete",
      delivery: "returned",
      answerIds: [ids.answer],
    },
  });
  assert.deepEqual(
    await client(async () => json(envelope(original))).originalGrade(
      ids.session,
      ids.operation,
    ),
    original,
  );
  for (const value of [
    { ...original, ownerId: ids.other },
    { ...original, readOnly: false },
    { ...original, job: { ...original.job, operationId: ids.newer } },
  ])
    await rejects(
      client(async () => json(envelope(value))).originalGrade(
        ids.session,
        ids.operation,
      ),
    );
  assert.equal(
    await client(async () =>
      json({ contractVersion: version, session: null }),
    ).originalGrade(ids.session, ids.operation),
    null,
  );
});

test("withdrawn source recovers only an exact owned operation receipt", async () => {
  for (const valid of [true, false]) {
    let submitted,
      posts = 0,
      receiptReads = 0;
    const queue = new LearningMutationQueue(
      client(async (url, init) => {
        if (init?.method === "POST") {
          posts++;
          submitted = JSON.parse(init.body);
          return json(
            {
              contractVersion: version,
              error: {
                code: "SOURCE_UNAVAILABLE",
                retryable: false,
                requestId: ids.operation,
              },
            },
            403,
          );
        }
        if (url.includes("/operation-receipt?")) {
          receiptReads++;
          return json({
            contractVersion: version,
            remaining: null,
            receipt: receipt(
              submitted,
              valid ? {} : { requestHash: "f".repeat(64) },
            ),
          });
        }
        return json(envelope(session({ readOnly: true })));
      }),
    );
    const attempt = queue.perform("answer", {
      sessionId: ids.session,
      expectedRevision: ids.revision,
      questionId: "SYN-Q1",
      answer: "synthetic",
    });
    if (valid) {
      assert.equal((await attempt).session.readOnly, true);
      assert.equal(queue.hasPending, false);
    } else {
      await rejects(attempt);
      assert.equal(queue.hasPending, true);
    }
    assert.equal(posts, 1);
    assert.equal(receiptReads, 1);
  }
});

test("a proven answer limit permits owned readback without resubmitting; ordinary input errors stay pending", async () => {
  for (const proven of [true, false]) {
    let posts = 0,
      gets = 0;
    const queue = new LearningMutationQueue(
      client(async (_url, init) => {
        if (init?.method === "POST") {
          posts++;
          return new Response(
            JSON.stringify({
              contractVersion: version,
              error: {
                code: "INVALID_INPUT",
                retryable: false,
                requestId: ids.operation,
              },
            }),
            {
              status: 422,
              headers: {
                "content-type": "application/json",
                ...(proven ? { "X-Learning-Answer-Limit": "1" } : {}),
              },
            },
          );
        }
        gets++;
        return json(envelope(session()));
      }),
    );
    await rejects(
      queue.perform("answer", {
        sessionId: ids.session,
        expectedRevision: ids.revision,
        questionId: "SYN-Q1",
        answer: "synthetic",
      }),
      proven ? "ANSWER_LIMIT" : "INVALID_INPUT",
    );
    assert.equal(queue.hasConflict, proven);
    assert.equal(queue.hasPending, true);
    if (proven) {
      await queue.recoverConflict();
      assert.equal(queue.hasPending, false);
      assert.equal(gets, 1);
    }
    assert.equal(posts, 1);
  }
});

test("background grade acceptance notifies navigation before readback; a lost GET retries only GET and never navigates twice", async () => {
  let accepted = 0,
    posts = 0,
    gets = 0,
    submitted;
  const queue = new LearningMutationQueue(
    client(async (url, init) => {
      if (init?.method === "POST") {
        posts++;
        submitted = JSON.parse(init.body);
        assert.equal(init.headers["X-Learning-Execution"], "background");
        return json({ contractVersion: version, receipt: receipt(submitted) });
      }
      gets++;
      assert.equal(
        accepted,
        1,
        "navigation must be notified before waiting on GET",
      );
      if (gets === 1) throw Error("synthetic lost readback");
      return json(envelope(queuedGradeSession(submitted.operationId)));
    }),
  );
  await assert.rejects(
    queue.perform(
      "grade",
      { sessionId: ids.session, expectedRevision: ids.revision },
      {
        backgroundGrade: true,
        onAccepted: (value) => {
          assert.equal(value.sessionId, ids.session);
          accepted++;
        },
      },
    ),
  );
  assert.equal(accepted, 1);
  await queue.retry();
  assert.equal(posts, 1);
  assert.equal(gets, 2);
  assert.equal(accepted, 1);
});
test("malformed or rejected grade receipts never trigger report navigation", async () => {
  for (const rejected of [false, true]) {
    let accepted = 0;
    const queue = new LearningMutationQueue(
      client(async (_url, init) => {
        if (rejected)
          return json(
            {
              contractVersion: version,
              error: {
                code: "MODEL_DISABLED",
                retryable: false,
                requestId: ids.operation,
              },
            },
            503,
          );
        const body = JSON.parse(init.body);
        return json({
          contractVersion: version,
          receipt: { ...receipt(body), requestHash: "0".repeat(64) },
        });
      }),
    );
    await assert.rejects(
      queue.perform(
        "grade",
        { sessionId: ids.session, expectedRevision: ids.revision },
        { backgroundGrade: true, onAccepted: () => accepted++ },
      ),
    );
    assert.equal(accepted, 0);
  }
});
test("a rejected background submission revision is recovered only by owned GET, not repeated POST", async () => {
  let posts = 0,
    gets = 0,
    accepted = 0;
  const queue = new LearningMutationQueue(
    client(async (_url, init) => {
      if (init?.method === "POST") {
        posts++;
        return json(
          {
            contractVersion: version,
            error: {
              code: "REVISION_CONFLICT",
              retryable: false,
              requestId: ids.operation,
            },
          },
          409,
        );
      }
      gets++;
      return json(envelope(session({ revision: ids.newer })));
    }),
  );
  await assert.rejects(
    queue.perform(
      "grade",
      { sessionId: ids.session, expectedRevision: ids.revision },
      { backgroundGrade: true, onAccepted: () => accepted++ },
    ),
  );
  assert.equal(queue.hasConflict, true);
  await assert.rejects(queue.retry());
  assert.equal((await queue.recoverConflict()).revision, ids.newer);
  assert.equal(queue.hasPending, false);
  assert.equal(posts, 1);
  assert.equal(gets, 1);
  assert.equal(accepted, 0);
});

test("pending grade confirmation times out read-only and can later confirm the same operation", async (t) => {
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", () => originalTimeout(10));
  let operationId,
    posts = 0,
    reads = 0;
  const queue = new LearningMutationQueue(
    client(async (_url, init) => {
      if (init.method === "POST") {
        posts++;
        operationId = JSON.parse(init.body).operationId;
        throw new Error("synthetic lost response");
      }
      reads++;
      if (reads === 1)
        return new Promise((_resolve, reject) => {
          const keepAlive = setTimeout(
            () => reject(new Error("read was not aborted")),
            200,
          );
          init.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(keepAlive);
              reject(new Error("synthetic read timeout"));
            },
            { once: true },
          );
        });
      return json(
        envelope(
          session({
            answers: [
              {
                answerId: ids.answer,
                questionId: "SYN-Q1",
                text: "SAVED",
                savedAt: time,
                grade: null,
              },
            ],
            job: {
              operationId,
              attemptId: ids.operation,
              requestHash: "a".repeat(64),
              state: "unknown",
              delivery: "possibly_sent",
              answerIds: [ids.answer],
            },
          }),
        ),
      );
    }),
  );
  await assert.rejects(
    queue.perform(
      "grade",
      { sessionId: ids.session, expectedRevision: ids.revision },
      { backgroundGrade: true },
    ),
  );
  await assert.rejects(queue.confirmPendingGrade());
  assert.equal(queue.hasPending, true);
  assert.equal(
    (await queue.confirmPendingGrade()).job.operationId,
    operationId,
  );
  assert.equal(queue.hasPending, false);
  assert.equal(posts, 1);
  assert.equal(reads, 2);
});

test("an aborted grade keeps its operation and does not send a second POST", async () => {
  const controller = new AbortController();
  let posts = 0;
  const client = createLearningClient({
    accountId: ids.owner,
    csrfToken: "synthetic-csrf",
    signal: controller.signal,
    fetch: async (_url, options) => {
      if (options?.method === "POST") {
        posts++;
        controller.abort();
        throw new DOMException("The operation was aborted.", "AbortError");
      }
      throw new Error("unexpected read");
    },
  });
  const queue = new LearningMutationQueue(client);
  await assert.rejects(
    queue.perform(
      "grade",
      { sessionId: ids.session, expectedRevision: ids.revision },
      { backgroundGrade: true, operationId: ids.operation },
    ),
  );
  assert.equal(posts, 1);
  assert.equal(queue.hasPending, true);
  assert.equal(queue.pendingOperationId, ids.operation);
  try {
    queue.perform(
      "grade",
      { sessionId: ids.session, expectedRevision: ids.revision },
      { backgroundGrade: true },
    );
    assert.fail("second grade was sent");
  } catch (error) {
    assert.equal(error.code, "PENDING_OPERATION");
  }
  assert.equal(posts, 1);
  const revived = new LearningMutationQueue(client);
  revived.adoptPending(queue.exportPending());
  assert.equal(revived.pendingOperationId, ids.operation);
  assert.equal(queue.releasePending(), true);
  assert.equal(queue.hasPending, false);
});
test("followup context GET is a bounded display read without remaining or session payload", async () => {
  const seen = [];
  const context = {
    basis: { sessionId: ids.session, answerId: ids.answer },
    question: "Specified original question?",
    answer: "Specified saved answer",
    feedback: "Specified feedback",
    prompt: "Which specific condition was missing?",
    candidate: null,
  };
  const api = createLearningClient({
    accountId: ids.owner,
    csrfToken: "synthetic-csrf",
    signal: new AbortController().signal,
    onRemaining: (value) => seen.push(value),
    fetch: async (url) => {
      assert.equal(
        url,
        "/api/local/v2/learning/followup-context?sessionId=" +
          ids.session +
          "&answerId=" +
          ids.answer,
      );
      return json({ contractVersion: version, context });
    },
  });
  assert.deepEqual(
    await api.readFollowupContext(ids.session, ids.answer),
    context,
  );
  assert.deepEqual(seen, []);
});
test("followup context GET abort stays a display failure without remaining", async () => {
  const seen = [];
  const controller = new AbortController();
  const api = createLearningClient({
    accountId: ids.owner,
    csrfToken: "synthetic-csrf",
    signal: controller.signal,
    onRemaining: (value) => seen.push(value),
    fetch: async (_url, init) => {
      controller.abort();
      await new Promise((_, reject) => {
        init.signal.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
        if (init.signal.aborted)
          reject(new DOMException("Aborted", "AbortError"));
      });
      return json({ contractVersion: version, remaining: null, context: null });
    },
  });
  await assert.rejects(
    () => api.readFollowupContext(ids.session, ids.answer),
    (error) => error.code === "ABORTED",
  );
  assert.deepEqual(seen, []);
});
