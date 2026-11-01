// Offline synthetic ports/transports only. No fetch, credentials or provider calls.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-stage3-learning-model-"),
);
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/learning/model.ts")],
  outfile: path.join(temp, "model.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const model = await import(pathToFileURL(path.join(temp, "model.mjs")));
const id = (n) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
const reservationId = "synthetic-platform-reservation";
const sourceReference = { page: 1, excerptHash: "a".repeat(64), unit: "page" };
const clone = (value) => structuredClone(value);
const codeIs = (code) => (error) => {
  assert.equal(error.name, "LearningError");
  assert.equal(error.code, code);
  assert.equal(error.message, code);
  return true;
};
const outcomeIs = (outcome) => (error) => {
  codeIs(outcome === "not_sent" ? "UNAVAILABLE" : "GRADE_UNCERTAIN")(error);
  assert.equal(error.outcome, outcome);
  return true;
};
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
async function requestFixture() {
  const request = {
    actor: {
      kind: "account",
      accountId: id(1),
      dataOwner: id(1),
      username: "Synthetic_User",
      role: "user",
      capabilities: [],
      grantRevision: "synthetic-grant-1",
    },
    sessionId: id(2),
    operationId: id(3),
    attemptId: id(4),
    requestHash: "",
    source: {
      selection: {
        materialVersionId: id(5),
        setId: id(6),
        setRevision: "set-1",
        questionIds: ["Q1", "Q2"],
      },
      questions: [
        {
          questionId: "Q1",
          prompt: "Explain synthetic concept one.",
          sources: [clone(sourceReference)],
        },
        {
          questionId: "Q2",
          prompt: "Explain synthetic concept two.",
          sources: [{ ...sourceReference, page: 2 }],
        },
      ],
      fingerprint: "b".repeat(64),
    },
    answers: [
      {
        answerId: id(7),
        questionId: "Q1",
        text: "Synthetic answer one.",
        savedAt: "2026-10-12T20:00:00Z",
        grade: null,
      },
      {
        answerId: id(8),
        questionId: "Q2",
        text: "Synthetic answer two.",
        savedAt: "2026-10-12T20:01:00Z",
        grade: null,
      },
    ],
  };
  request.requestHash = await model.learningModelHash(request);
  return request;
}
function gradeFixture(request) {
  return {
    schemaVersion: "unnc-private-grade-v1",
    items: request.answers.map((answer) => ({
      answerId: answer.answerId,
      questionId: answer.questionId,
      verdict: "correct",
      errorKind: "none",
      feedback: "Synthetic valid feedback.",
      nextPrompt: "Apply the synthetic concept.",
      sources: clone(
        request.source.questions.find((q) => q.questionId === answer.questionId)
          .sources,
      ),
    })),
  };
}
async function harness(overrides = {}) {
  const request = await requestFixture();
  const grade = gradeFixture(request);
  const calls = {
    events: [],
    reserve: [],
    authorizeSend: [],
    settle: [],
    egress: [],
    send: [],
    validate: [],
    execution: 0,
  };
  const options = {
    mode: "synthetic",
    stage: "acceptance",
    maxContextCharacters: 8000,
    maxOutputTokens: 512,
    budget: {
      async reserve(value) {
        calls.events.push("reserve");
        calls.reserve.push(clone(value));
        return overrides.reserve ? overrides.reserve(value) : { reservationId };
      },
      async authorizeSend(value, request) {
        calls.events.push("authorizeSend");
        calls.authorizeSend.push({
          reservationId: value,
          request: clone(request),
        });
        if (overrides.authorizeSend)
          await overrides.authorizeSend(value, request);
      },
      async settle(value, outcome) {
        calls.events.push("settle");
        calls.settle.push({ reservationId: value, ...clone(outcome) });
        if (overrides.settle) await overrides.settle(value, outcome);
      },
    },
    egress: {
      async authorize(value) {
        calls.events.push("egress");
        calls.egress.push(clone(value));
        if (overrides.authorize)
          await overrides.authorize(value, calls.egress.length);
      },
    },
    transport: {
      async send(value, signal) {
        calls.events.push("send");
        calls.send.push(clone(value));
        return overrides.send
          ? overrides.send(value, signal)
          : {
              output: clone(grade),
              usage: { inputTokens: 80, outputTokens: 32 },
            };
      },
    },
    validator: {
      async validate(value, context) {
        calls.events.push("validate");
        calls.validate.push(clone(value));
        return overrides.validate
          ? overrides.validate(value, context)
          : clone(value);
      },
    },
    ...overrides.options,
  };
  const authorizeExecution = async () => {
    calls.events.push("execution");
    calls.execution += 1;
    if (overrides.execution) await overrides.execution(calls.execution);
  };
  return {
    request,
    grade,
    calls,
    options,
    authorizeExecution,
    run(signal) {
      return model
        .createLearningModel(options)
        .grade(request, signal, authorizeExecution);
    },
  };
}
function assertNoSend(h) {
  assert.equal(h.calls.send.length, 0);
  assert.equal(h.calls.validate.length, 0);
}
function assertSettlement(h, state, usage) {
  assert.deepEqual(h.calls.settle, [
    { reservationId, state, ...(usage ? { usage } : {}) },
  ]);
}

test("default/disabled adapters and live or invalid configuration fail closed", async () => {
  assert.equal(model.createLearningModel().enabled, false);
  assert.equal(model.createLearningModel({ mode: "disabled" }).enabled, false);
  assert.equal(model.createLearningModel(), model.disabledLearningModel);
  await assert.rejects(
    model.createLearningModel().grade(await requestFixture()),
    codeIs("MODEL_DISABLED"),
  );
  const h = await harness();
  for (const change of [
    { mode: "approved_live" },
    { mode: "live" },
    { mode: "client-selected" },
    { stage: "client-selected" },
    { maxContextCharacters: 0 },
    { maxContextCharacters: Infinity },
    { maxOutputTokens: 1.5 },
    { maxOutputTokens: -1 },
  ])
    assert.throws(
      () => model.createLearningModel({ ...h.options, ...change }),
      codeIs("MODEL_DISABLED"),
    );
  assert.deepEqual(h.calls.events, []);
});

test("execution revalidation is required even with injected budget and egress ports", async () => {
  const h = await harness();
  await assert.rejects(
    model.createLearningModel(h.options).grade(h.request),
    outcomeIs("not_sent"),
  );
  assert.deepEqual(h.calls.events, []);
});

test("trusted platform metadata and caps are reserved; transport receives only hashed learning payload", async () => {
  for (const stage of ["normal", "acceptance"]) {
    const h = await harness({ options: { stage } });
    assert.deepEqual(await h.run(), h.grade);
    assert.deepEqual(h.calls.reserve, [
      {
        actor: h.request.actor,
        purpose: "private_learning_grade",
        resource: { kind: "learning_session", id: h.request.sessionId },
        operationId: h.request.operationId,
        attemptId: h.request.attemptId,
        requestHash: h.request.requestHash,
        sourceFingerprint: h.request.source.fingerprint,
        contextCharacters: JSON.stringify(h.calls.send[0]).length,
        maxOutputTokens: 512,
        stage,
      },
    ]);
    assert.deepEqual(h.calls.send, [model.modelPayload(h.request)]);
    assert.deepEqual(h.calls.authorizeSend, [
      { reservationId, request: h.calls.reserve[0] },
    ]);
    assert.deepEqual(Object.keys(h.calls.send[0]).sort(), [
      "answers",
      "attemptId",
      "operationId",
      "sessionId",
      "source",
    ]);
    assert.equal("actor" in h.calls.send[0], false);
    assert.equal("requestHash" in h.calls.send[0], false);
    assert.deepEqual(Object.keys(h.calls.send[0].answers[0]).sort(), [
      "answerId",
      "questionId",
      "text",
    ]);
    assert.deepEqual(
      h.calls.events.filter((event) => event !== "authorizeSend"),
      [
        "execution",
        "egress",
        "reserve",
        "egress",
        "execution",
        "send",
        "settle",
        "validate",
      ],
    );
    const sendGate = h.calls.events.indexOf("authorizeSend");
    assert.ok(sendGate > h.calls.events.indexOf("reserve"));
    assert.ok(sendGate < h.calls.events.lastIndexOf("execution"));
    assert.ok(sendGate < h.calls.events.indexOf("send"));
    assertSettlement(h, "reported", { inputTokens: 80, outputTokens: 32 });
  }
});

test("hash mismatch and excess context fail before permissions, reservation or transport", async () => {
  for (const change of [
    (h) => {
      h.request.requestHash = "f".repeat(64);
    },
    (h) => {
      h.request.answers[0].text = "Different payload after hashing.";
    },
    (h) => {
      h.options.maxContextCharacters = 10;
    },
  ]) {
    const h = await harness();
    change(h);
    await assert.rejects(h.run(), outcomeIs("not_sent"));
    assert.deepEqual(h.calls.events, []);
  }
  const request = await requestFixture();
  const originalHash = request.requestHash;
  request.actor.username = "Different_Synthetic_Display";
  request.answers[0].savedAt = "2026-10-11T00:00:00Z";
  request.answers[0].grade = gradeFixture(request).items[0];
  assert.equal(await model.learningModelHash(request), originalHash);
});

test("initial execution/egress refusal and budget denial never send or settle", async () => {
  for (const port of ["execution", "authorize", "reserve"]) {
    const h = await harness({
      [port]: async () => {
        throw new Error("Synthetic denied");
      },
    });
    await assert.rejects(h.run());
    assertNoSend(h);
    assert.equal(h.calls.settle.length, 0);
    assert.equal(h.calls.reserve.length, port === "reserve" ? 1 : 0);
  }
});

test("platform send permission denial after reservation prevents transport and settles not_sent", async () => {
  const h = await harness({
    authorizeSend: async () => {
      throw new Error("Synthetic shared-pool send permission denied");
    },
  });
  await assert.rejects(h.run(), outcomeIs("not_sent"));
  assertNoSend(h);
  assert.equal(h.calls.reserve.length, 1);
  assert.deepEqual(h.calls.authorizeSend, [
    { reservationId, request: h.calls.reserve[0] },
  ]);
  assertSettlement(h, "not_sent");
});

test("synthetic budget date rollover requires new send permission without guessing fees", async () => {
  const entered = deferred();
  const release = deferred();
  let currentBudgetDate = "2026-10-13";
  let reservedBudgetDate;
  const h = await harness({
    reserve: async () => {
      reservedBudgetDate = currentBudgetDate;
      entered.resolve();
      await release.promise;
      return { reservationId };
    },
    authorizeSend: async () => {
      assert.equal(reservedBudgetDate, "2026-10-13");
      assert.equal(currentBudgetDate, "2026-10-14");
      throw new Error(
        "Synthetic shared-pool send permission expired across midnight",
      );
    },
  });
  const pending = h.run();
  await entered.promise;
  currentBudgetDate = "2026-10-14";
  release.resolve();
  await assert.rejects(pending, outcomeIs("not_sent"));
  assertNoSend(h);
  assert.deepEqual(h.calls.authorizeSend, [
    { reservationId, request: h.calls.reserve[0] },
  ]);
  assertSettlement(h, "not_sent");
  assert.equal("usage" in h.calls.settle[0], false);
  assert.equal("cost" in h.calls.settle[0], false);
});

test("cancellation while send permission awaits is rechecked before transport", async () => {
  const entered = deferred();
  const release = deferred();
  const h = await harness({
    authorizeSend: async () => {
      entered.resolve();
      await release.promise;
    },
  });
  const controller = new AbortController();
  const pending = h.run(controller.signal);
  await entered.promise;
  controller.abort();
  release.resolve();
  await assert.rejects(pending, outcomeIs("not_sent"));
  assertNoSend(h);
  assertSettlement(h, "not_sent");
  assert.equal(h.calls.execution, 2);
});

test("aborted signal before reservation never sends or charges", async () => {
  const h = await harness();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(h.run(controller.signal), outcomeIs("not_sent"));
  assertNoSend(h);
  assert.equal(h.calls.reserve.length, 0);
  assert.equal(h.calls.settle.length, 0);
});

test("cancellation while reservation awaits prevents send and settles not_sent", async () => {
  const entered = deferred();
  const release = deferred();
  const h = await harness({
    reserve: async () => {
      entered.resolve();
      await release.promise;
      return { reservationId };
    },
  });
  const controller = new AbortController();
  const pending = h.run(controller.signal);
  await entered.promise;
  controller.abort();
  release.resolve();
  await assert.rejects(pending, outcomeIs("not_sent"));
  assertNoSend(h);
  assertSettlement(h, "not_sent");
  assert.equal(h.calls.execution, 2);
});

test("durable execution cancellation after reserve is checked before transport", async () => {
  const entered = deferred();
  const release = deferred();
  let cancelled = false;
  const h = await harness({
    reserve: async () => {
      entered.resolve();
      await release.promise;
      return { reservationId };
    },
    execution: async () => {
      if (cancelled) throw new Error("Synthetic durable job cancelled");
    },
  });
  const pending = h.run();
  await entered.promise;
  cancelled = true;
  release.resolve();
  await assert.rejects(pending, outcomeIs("not_sent"));
  assertNoSend(h);
  assertSettlement(h, "not_sent");
  assert.equal(h.calls.execution, 2);
});

test("explicit egress is revalidated after reserve; revoked permission prevents send", async () => {
  const h = await harness({
    authorize: async (_request, attempt) => {
      if (attempt === 2) throw new Error("Synthetic eligibility revoked");
    },
  });
  await assert.rejects(h.run(), outcomeIs("not_sent"));
  assertNoSend(h);
  assert.equal(h.calls.egress.length, 2);
  assertSettlement(h, "not_sent");
});

test("typed transport not_sent permits that settlement; generic transport failure stays unknown", async () => {
  for (const [error, state] of [
    [new model.LearningNotSentError(), "not_sent"],
    [new Error("Synthetic private transport details"), "unknown"],
  ]) {
    const h = await harness({
      send: async () => {
        throw error;
      },
    });
    await assert.rejects(h.run(), outcomeIs(state));
    assert.equal(h.calls.send.length, 1);
    assert.equal(h.calls.validate.length, 0);
    assertSettlement(h, state);
  }
});

test("missing usage keeps the platform reservation unknown while allowing valid structured grade", async () => {
  const h = await harness({
    send: async () => ({ output: gradeFixture(await requestFixture()) }),
  });
  assert.deepEqual(await h.run(), h.grade);
  assertSettlement(h, "unknown");
  assert.equal(h.calls.send.length, 1);
});

test("zero measured usage is reported rather than classified as missing", async () => {
  const h = await harness({
    send: async () => ({
      output: gradeFixture(await requestFixture()),
      usage: { inputTokens: 0, outputTokens: 0 },
    }),
  });
  assert.deepEqual(await h.run(), h.grade);
  assertSettlement(h, "reported", { inputTokens: 0, outputTokens: 0 });
});

test("invalid usage and exceeded output caps reject without refund or validator invocation", async (t) => {
  for (const [name, usage] of [
    ["negative input", { inputTokens: -1, outputTokens: 1 }],
    ["fractional output", { inputTokens: 1, outputTokens: 1.5 }],
    ["infinite input", { inputTokens: Infinity, outputTokens: 1 }],
    ["string input", { inputTokens: "80", outputTokens: 1 }],
    ["missing input", { outputTokens: 1 }],
    ["exceeded cap", { inputTokens: 1, outputTokens: 513 }],
    ["null metadata", null],
    ["string metadata", "invalid"],
    ["array metadata", []],
  ])
    await t.test(name, async () => {
      const h = await harness({
        send: async () => ({
          output: gradeFixture(await requestFixture()),
          usage,
        }),
      });
      await assert.rejects(h.run(), outcomeIs("unknown"));
      assertSettlement(h, "unknown");
      assert.equal(h.calls.validate.length, 0);
      assert.equal(h.calls.send.length, 1);
    });
});

const unsafeChanges = [
  [
    "unknown schema",
    (g) => {
      g.schemaVersion = "unnc-untrusted-v2";
    },
  ],
  [
    "extra owner authority",
    (g) => {
      g.ownerId = id(99);
    },
  ],
  [
    "extra nested authority",
    (g) => {
      g.items[0].role = "administrator";
    },
  ],
  [
    "unknown answer",
    (g) => {
      g.items[0].answerId = id(99);
    },
  ],
  [
    "wrong question pairing",
    (g) => {
      g.items[0].questionId = "Q2";
    },
  ],
  [
    "unknown question",
    (g) => {
      g.items[0].questionId = "Q99";
    },
  ],
  [
    "duplicate answer",
    (g) => {
      g.items[1] = clone(g.items[0]);
    },
  ],
  [
    "omitted answer",
    (g) => {
      g.items.pop();
    },
  ],
  [
    "extra answer",
    (g) => {
      g.items.push(clone(g.items[0]));
    },
  ],
  [
    "foreign source page",
    (g) => {
      g.items[0].sources[0].page = 99;
    },
  ],
  [
    "foreign source hash",
    (g) => {
      g.items[0].sources[0].excerptHash = "f".repeat(64);
    },
  ],
  [
    "foreign source unit",
    (g) => {
      g.items[0].sources[0].unit = "image";
    },
  ],
  [
    "missing provenance",
    (g) => {
      g.items[0].sources = [];
    },
  ],
  [
    "inconsistent verdict",
    (g) => {
      g.items[0].errorKind = "core";
    },
  ],
  [
    "oversized feedback",
    (g) => {
      g.items[0].feedback = "x".repeat(2001);
    },
  ],
  [
    "oversized next prompt",
    (g) => {
      g.items[0].nextPrompt = "x".repeat(4001);
    },
  ],
  [
    "hidden control",
    (g) => {
      g.items[0].feedback = "Synthetic \u0000 concealed text";
    },
  ],
  [
    "bidi override",
    (g) => {
      g.items[0].feedback = "Synthetic \u202e concealed text";
    },
  ],
];

// Root-envelope errors reject the response. An independently invalid recall
// item is represented only as a failure for its original answer; no untrusted
// ID, content, or provenance may be returned as accepted feedback.
function assertIsolated(result, h, name) {
  const expected =
    name === "duplicate answer"
      ? [
          [0, "duplicate"],
          [1, "missing"],
        ]
      : name === "omitted answer"
        ? [[1, "missing"]]
        : [
            [
              0,
              name === "extra answer"
                ? "duplicate"
                : [
                      "unknown answer",
                      "wrong question pairing",
                      "unknown question",
                      "mutated binding",
                    ].includes(name)
                  ? "mismatch"
                  : "invalid",
            ],
          ];
  assert.deepEqual(
    result.failures,
    expected.map(([i, reason]) => ({
      answerId: h.request.answers[i].answerId,
      questionId: h.request.answers[i].questionId,
      reason,
    })),
  );
  assert.deepEqual(
    result.items,
    h.grade.items.filter((_, i) => !expected.some(([failed]) => failed === i)),
  );
}

test("strict shape rejects malformed envelopes and isolates invalid feedback before platform validation", async (t) => {
  for (const [name, change] of unsafeChanges)
    await t.test(name, async () => {
      const request = await requestFixture();
      const output = gradeFixture(request);
      change(output);
      const h = await harness({
        send: async () => ({
          output,
          usage: { inputTokens: 80, outputTokens: 32 },
        }),
      });
      if (["unknown schema", "extra owner authority"].includes(name)) {
        await assert.rejects(h.run(), codeIs("UNSAFE_OUTPUT"));
        assert.equal(h.calls.validate.length, 0);
      } else {
        const result = await h.run();
        assertIsolated(result, h, name);
        assert.equal(h.calls.validate.length, 1);
        assert.deepEqual(h.calls.validate[0], result);
      }
      assert.equal(h.calls.send.length, 1);
      assertSettlement(h, "reported", { inputTokens: 80, outputTokens: 32 });
    });
});

test("platform validator cannot introduce authority, alternate IDs or changed provenance", async (t) => {
  for (const [name, change] of unsafeChanges)
    await t.test(name, async () => {
      const h = await harness({
        validate: async (output) => {
          change(output);
          return output;
        },
      });
      if (["unknown schema", "extra owner authority"].includes(name))
        await assert.rejects(h.run(), codeIs("UNSAFE_OUTPUT"));
      else assertIsolated(await h.run(), h, name);
      assert.equal(h.calls.validate.length, 1);
      assert.deepEqual(h.calls.validate[0], h.grade);
      assertSettlement(h, "reported", { inputTokens: 80, outputTokens: 32 });
    });
});

test("an unrelated extra answer never enters accepted feedback", async () => {
  const h = await harness({
    validate: async (output) => {
      output.items.push({
        ...clone(output.items[0]),
        answerId: id(99),
        questionId: "UNKNOWN",
      });
      return output;
    },
  });
  assert.deepEqual(await h.run(), h.grade);
  assert.equal(h.calls.validate.length, 1);
  assertSettlement(h, "reported", { inputTokens: 80, outputTokens: 32 });
});

test("missing usage plus unsafe output or validator rejection keeps outcome unknown", async () => {
  for (const kind of ["output", "validator"]) {
    const request = await requestFixture();
    const output = gradeFixture(request);
    if (kind === "output") output.schemaVersion = "unnc-untrusted-v2";
    const h = await harness({
      send: async () => ({ output }),
      ...(kind === "validator"
        ? {
            validate: async () => {
              throw Object.assign(new Error("Synthetic unsafe output"), {
                code: "UNSAFE_OUTPUT",
              });
            },
          }
        : {}),
    });
    await assert.rejects(h.run(), (error) => {
      codeIs("UNSAFE_OUTPUT")(error);
      assert.equal(error.outcome, "unknown");
      return true;
    });
    assertSettlement(h, "unknown");
    assert.equal(h.calls.send.length, 1);
  }
});

test("transport payload mutation cannot change the caller or accepted answer/source identity", async () => {
  const h = await harness({
    send: async (payload) => {
      payload.answers[0].answerId = id(99);
      payload.source.questions[0].sources[0].page = 99;
      return {
        output: gradeFixture(payload),
        usage: { inputTokens: 80, outputTokens: 32 },
      };
    },
  });
  const before = clone(h.request);
  assertIsolated(await h.run(), h, "mutated binding");
  assert.deepEqual(h.request, before);
  assert.equal(h.calls.validate.length, 1);
});

test("validator context mutation cannot redefine the trusted answer or provenance for final revalidation", async () => {
  const h = await harness({
    validate: async (output, context) => {
      context.answers[0].answerId = id(99);
      context.source.questions[0].sources[0].page = 99;
      output.items[0].answerId = id(99);
      output.items[0].sources[0].page = 99;
      return output;
    },
  });
  const before = clone(h.request);
  assertIsolated(await h.run(), h, "mutated binding");
  assert.deepEqual(h.request, before);
  assert.equal(h.calls.validate.length, 1);
  assertSettlement(h, "reported", { inputTokens: 80, outputTokens: 32 });
});

test("malformed transport response retains unknown settlement and cannot reach the validator", async (t) => {
  for (const [name, response] of [
    ["absent", undefined],
    ["null", null],
    ["array", []],
    ["primitive", "synthetic"],
  ])
    await t.test(name, async () => {
      const h = await harness({ send: async () => response });
      await assert.rejects(h.run(), outcomeIs("unknown"));
      assertSettlement(h, "unknown");
      assert.equal(h.calls.send.length, 1);
      assert.equal(h.calls.validate.length, 0);
    });
});

test("every settlement failure is conservative unknown, including known not_sent and invalid usage", async (t) => {
  for (const [name, send] of [
    [
      "typed not_sent",
      async () => {
        throw new model.LearningNotSentError();
      },
    ],
    [
      "generic transport throw",
      async () => {
        throw new Error("Synthetic transport failure");
      },
    ],
    [
      "reported usage",
      async () => ({
        output: gradeFixture(await requestFixture()),
        usage: { inputTokens: 80, outputTokens: 32 },
      }),
    ],
    [
      "missing usage",
      async () => ({ output: gradeFixture(await requestFixture()) }),
    ],
    [
      "invalid usage",
      async () => ({
        output: gradeFixture(await requestFixture()),
        usage: { inputTokens: -1, outputTokens: 32 },
      }),
    ],
  ])
    await t.test(name, async () => {
      const h = await harness({
        send,
        settle: async () => {
          throw new Error("Synthetic private settlement failure");
        },
      });
      await assert.rejects(h.run(), outcomeIs("unknown"));
      assert.equal(h.calls.settle.length, 1);
      assert.equal(h.calls.send.length, 1);
      assert.equal(h.calls.validate.length, 0);
    });
});

test("absent reservation receipt stays unknown and never sends", async () => {
  for (const receipt of [null, undefined, {}, { reservationId: "" }]) {
    const h = await harness({ reserve: async () => receipt });
    await assert.rejects(h.run(), outcomeIs("unknown"));
    assertNoSend(h);
    assert.equal(h.calls.settle.length, 0);
  }
});
