// Disposable native D1 and explicit synthetic model only; outbound denied.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Miniflare, NoOpLog } from "miniflare";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { modelReviewFixture } from "./fixtures/stage8-model-review-fixture.mjs";

async function fixture(t, now = "2026-10-16T12:00:00.000Z") {
  // Legacy tests have no auth/session clock. Freeze their server Date so normal
  // quota regressions remain normal-quota tests during the authorized window.
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
  let databaseTime = now;
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/model-egress.ts"; export * from "./cloud/grader.ts"; export * from "./cloud/intake/daily-usage.ts"; export * from "./cloud/intake/quota-window.ts"; export * from "./cloud/production-model-ports.ts"; export * from "./cloud/model-request-proof.ts";',
  });
  let outbound = 0;
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "stage4-legacy-daily-synthetic" },
    d1Persist: false,
    outboundService: () => {
      outbound++;
      throw Error("OUTBOUND_DISABLED");
    },
  });
  t.after(async () => {
    await mf.dispose();
    assert.equal(outbound, 0);
  });
  const nativeDB = await mf.getD1Database("DB");
  const DB = new Proxy(nativeDB, {
    get(target, key) {
      if (key === "prepare")
        return (sql) =>
          target.prepare(
            sql.replaceAll("unixepoch('now')", `unixepoch('${databaseTime}')`),
          );
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  for (const file of [
    "cloud/schema.sql",
    "cloud/migrations/0012-ai-daily-usage.sql",
  ])
    for (const sql of fs
      .readFileSync(new URL("../" + file, import.meta.url), "utf8")
      .replace(/^--.*$/gm, "")
      .split(";")
      .filter((s) => s.trim()))
      await DB.prepare(sql).run();
  await DB.prepare("INSERT INTO workbench_snapshot VALUES(?,?)")
    .bind(
      "stage2-budget:platform-ai-budget",
      JSON.stringify({
        schemaVersion: "platform-ai-budget-v2",
        policyHash: "a".repeat(64),
        revision: 0,
        reservations: [],
      }),
    )
    .run();
  const env = { DB, GRADER_API_KEY: "SYNTHETIC_ONLY" };
  let calls = 0,
    missing = false,
    failure = false;
  api.bindSyntheticModelCompletion(env, async () => {
    calls++;
    if (failure) throw Error("Synthetic lost provider acknowledgment");
    return Response.json({
      model: "deepseek-flash",
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              verdict: "正确",
              core_error: false,
              substantive: false,
              gaps: "",
              misconceptions: "",
              key_points: ["Synthetic key"],
              knowledge_point: "Synthetic",
              basis: "Synthetic revision",
              uncertain: "",
              next_stem: "Synthetic next?",
              next_questions: [],
            }),
          },
        },
      ],
      ...(missing
        ? {}
        : {
            usage: {
              prompt_tokens: 100,
              completion_tokens: 64,
              total_tokens: 164,
            },
          }),
    });
  });
  const usage = new api.D1DailyUsage(DB);
  const round = (
    principal,
    operationId,
    answers = ["Synthetic answer"],
    options = {},
  ) =>
    api.legacyModelRound(
      env,
      principal,
      operationId,
      { route: "synthetic-legacy", session: "fixed" },
      options.expectedCalls ?? answers.length,
      options.revalidate ?? (async () => {}),
      async (scoped) => {
        const grade = async (answer, n) => {
          await options.revision?.(n);
          return api.gradeItem(
            scoped,
            {
              id: "SYN-W01-RQ" + n,
              course: "SYN",
              week: "Week01",
              question: "Synthetic?",
              answer,
              state: "answered",
            },
            undefined,
            "Synthetic",
            "Synthetic source",
            "2026-10-14",
          );
        };
        const result = await Promise.all(answers.map(grade));
        if (options.extra) await grade("Late extra", answers.length);
        if (options.dropAck) throw Error("Synthetic browser response lost");
        return result;
      },
      options.questions ?? answers.length,
    );
  return {
    api,
    DB,
    env,
    usage,
    round,
    calls: () => calls,
    time(value) {
      databaseTime = value;
      t.mock.timers.setTime(Date.parse(value));
    },
    missing: () => {
      missing = true;
    },
    failure: () => {
      failure = true;
    },
  };
}

test("native D1: deterministic dont-know counts questions with zero money and exact replay protection", async (t) => {
  const f = await fixture(t),
    id = crypto.randomUUID();
  const result = await f.round("legacy:admin", id, ["不会", "不会"], {
    expectedCalls: 0,
  });
  assert.deepEqual(
    result.map((item) => item.verdict),
    ["错误", "错误"],
  );
  assert.equal(f.calls(), 0);
  const row = await f.DB.prepare(
    "SELECT * FROM ai_daily_usage WHERE attempt_id=?",
  )
    .bind(id)
    .first();
  assert.equal(row.state, "settled");
  assert.equal(row.questions, 2);
  assert.equal(row.reserved_cost_micros, 0);
  assert.equal(row.charged_cost_micros, 0);
  assert.equal(row.sent_at, null);
  assert.match(row.result_hash, /^[a-f0-9]{64}$/);
  assert.equal((await f.usage.remaining("legacy:admin")).questions, 98);
  await assert.rejects(
    f.round("legacy:admin", id, ["不会", "不会"], { expectedCalls: 0 }),
    (error) => error.code === "ATTEMPT_REPLAY",
  );
  await assert.rejects(
    f.round("legacy:admin", id, ["不会"], { expectedCalls: 0 }),
    (error) => error.code === "IDEMPOTENCY_CONFLICT",
  );
  assert.deepEqual(
    await f.DB.prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
      .bind(id)
      .first(),
    row,
  );
  assert.equal(f.calls(), 0);
  const concurrentId = crypto.randomUUID();
  const concurrent = await Promise.allSettled(
    [1, 2].map(() =>
      f.round("legacy:admin", concurrentId, ["不会"], { expectedCalls: 0 }),
    ),
  );
  assert.equal(
    concurrent.filter((item) => item.status === "fulfilled").length,
    1,
  );
  assert.equal(
    concurrent.find((item) => item.status === "rejected").reason.code,
    "ATTEMPT_REPLAY",
  );
  assert.equal((await f.usage.remaining("legacy:admin")).questions, 97);
});

test("native D1: mixed deterministic and model answers charge one send and retain both questions", async (t) => {
  const f = await fixture(t),
    id = crypto.randomUUID();
  const result = await f.round(
    "legacy:admin",
    id,
    ["不会", "Synthetic answer"],
    { expectedCalls: 1 },
  );
  assert.deepEqual(
    result.map((item) => item.verdict),
    ["错误", "正确"],
  );
  assert.equal(f.calls(), 1);
  const row = await f.DB.prepare(
    "SELECT * FROM ai_daily_usage WHERE attempt_id=?",
  )
    .bind(id)
    .first();
  assert.equal(row.questions, 2);
  assert.equal(row.state, "settled");
  assert.equal(row.charged_cost_micros, 712);
});

test("native D1: zero-call question admission stays atomic at one hundred and cannot change unknown holds", async (t) => {
  const f = await fixture(t);
  f.missing();
  const unknownId = crypto.randomUUID();
  await f.round("legacy:admin", unknownId);
  const unknown = await f.DB.prepare(
    "SELECT * FROM ai_daily_usage WHERE attempt_id=?",
  )
    .bind(unknownId)
    .first();
  assert.equal(unknown.state, "unknown");
  const before = await f.usage.remaining("legacy:admin");
  await f.round("legacy:admin", crypto.randomUUID(), Array(98).fill("不会"), {
    expectedCalls: 0,
  });
  const result = await Promise.allSettled(
    [1, 2].map(() =>
      f.round("legacy:admin", crypto.randomUUID(), ["不会"], {
        expectedCalls: 0,
      }),
    ),
  );
  assert.equal(result.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal(
    result.find((item) => item.status === "rejected").reason.code,
    "USAGE_LIMIT",
  );
  const after = await f.usage.remaining("legacy:admin");
  assert.equal(after.questions, 0);
  assert.equal(after.dailyCostMicros, before.dailyCostMicros);
  assert.equal(after.monthlyCostMicros, before.monthlyCostMicros);
  assert.deepEqual(
    await f.DB.prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
      .bind(unknownId)
      .first(),
    unknown,
  );
  assert.equal(f.calls(), 1);
});

test("native D1: existing admin and preview grading preserve verdicts, charge actual aggregate usage, and store no preview body", async (t) => {
  const f = await fixture(t);
  for (const principal of ["legacy:admin", "legacy:preview"]) {
    const id = crypto.randomUUID();
    const results = await f.round(
      principal,
      id,
      ["Synthetic A", "Synthetic B"],
      {
        revision: async (n) => {
          if (n === 1) await new Promise((r) => setTimeout(r, 20));
        },
      },
    );
    assert.deepEqual(
      results.map((r) => r.verdict),
      ["正确", "正确"],
    );
    const row = await f.DB.prepare(
      "SELECT * FROM ai_daily_usage WHERE attempt_id=?",
    )
      .bind(id)
      .first();
    assert.equal(row.principal_key, principal);
    assert.equal(row.questions, 2);
    assert.equal(row.state, "settled");
    assert.equal(row.charged_cost_micros, 1424);
    assert.ok(!JSON.stringify(row).includes("Synthetic"));
  }
  assert.equal(f.calls(), 4);
  for (const table of ["cloud_sessions", "cloud_reviews", "recall_followups"])
    assert.equal(
      (await f.DB.prepare(`SELECT count(*) n FROM ${table}`).first()).n,
      0,
    );
});

test("native D1: collector excess and deadline shortfall reject before reservation; late excess retains the sent round", async (t) => {
  const f = await fixture(t),
    timeout = AbortSignal.timeout;
  for (const expectedCalls of [0, 1, 3]) {
    const id = crypto.randomUUID();
    if (expectedCalls === 3)
      t.mock.method(AbortSignal, "timeout", (ms) => {
        assert.equal(ms, 150000);
        return timeout(20); // Exercise the existing request deadline, never a new collector timer.
      });
    try {
      await assert.rejects(
        f.round("legacy:preview", id, ["A", "B"], { expectedCalls }),
        { code: "INVALID_INPUT" },
      );
    } finally {
      t.mock.restoreAll();
    }
    assert.equal(f.calls(), 0);
    assert.equal(
      await f.DB.prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
        .bind(id)
        .first(),
      null,
    );
  }
  assert.equal((await f.usage.remaining("legacy:preview")).questions, 100);
  const late = crypto.randomUUID();
  await assert.rejects(
    f.round("legacy:preview", late, ["A"], { extra: true }),
    { code: "INVALID_INPUT" },
  );
  assert.equal(f.calls(), 1);
  const row = await f.DB.prepare(
    "SELECT * FROM ai_daily_usage WHERE attempt_id=?",
  )
    .bind(late)
    .first();
  assert.equal(row.state, "unknown");
  assert.equal(row.questions, 1);
  assert.equal(row.charged_cost_micros, null);
});

test("native D1: whole-round question shortage rejects every legacy sender before any model call", async (t) => {
  const f = await fixture(t);
  for (const principal of ["legacy:admin", "legacy:preview"]) {
    await f.usage.reserve({
      principalKey: principal,
      attemptId: crypto.randomUUID(),
      requestHash: "b".repeat(64),
      purpose: "practice",
      questions: 99,
      reservedCostMicros: 1,
    });
    await assert.rejects(
      f.round(principal, crypto.randomUUID(), ["A", "B"]),
      (error) => {
        assert.equal(error.code, "USAGE_LIMIT");
        assert.equal(error.status, 429);
        assert.equal(error.remaining.questions, 1);
        return true;
      },
    );
  }
  assert.equal(f.calls(), 0);
});

test("native D1: browser lost acknowledgment replay and same-attempt changed answer cannot consume another question or send again", async (t) => {
  const f = await fixture(t),
    id = crypto.randomUUID();
  await assert.rejects(
    f.round("legacy:preview", id, ["Original answer"], { dropAck: true }),
    /browser response lost/,
  );
  await assert.rejects(f.round("legacy:preview", id, ["Original answer"]), {
    code: "ATTEMPT_REPLAY",
  });
  await assert.rejects(f.round("legacy:preview", id, ["Changed answer"]), {
    code: "IDEMPOTENCY_CONFLICT",
  });
  assert.equal(f.calls(), 1);
  assert.equal((await f.usage.remaining("legacy:preview")).questions, 99);
});

test("native D1: provider acknowledgment lost or missing usage holds the whole round and stops remaining sends", async (t) => {
  for (const mode of ["failure", "missing"]) {
    const f = await fixture(t),
      id = crypto.randomUUID();
    f[mode]();
    await assert.rejects(f.round("legacy:admin", id, ["A", "B"]));
    const row = await f.DB.prepare(
      "SELECT * FROM ai_daily_usage WHERE attempt_id=?",
    )
      .bind(id)
      .first();
    assert.equal(row.state, "unknown");
    assert.equal(row.questions, 2);
    assert.equal(row.charged_cost_micros, null);
    await assert.rejects(f.round("legacy:admin", id, ["A", "B"]), {
      code: "ATTEMPT_REPLAY",
    });
    assert.equal(f.calls(), 1);
  }
});

test("native D1: signed-source revalidation failure before reservation sends nothing; one valid result with unknown usage retains its quote", async (t) => {
  const f = await fixture(t),
    id = crypto.randomUUID();
  await assert.rejects(
    f.round("legacy:preview", id, ["A"], {
      revalidate: async () => {
        throw Error("Synthetic source changed");
      },
    }),
    /source changed/,
  );
  assert.equal(f.calls(), 0);
  assert.equal(
    await f.DB.prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
      .bind(id)
      .first(),
    null,
  );
  f.missing();
  assert.equal((await f.round("legacy:preview", id))[0].verdict, "正确");
  assert.equal(
    (
      await f.DB.prepare("SELECT state FROM ai_daily_usage WHERE attempt_id=?")
        .bind(id)
        .first()
    ).state,
    "unknown",
  );
  assert.equal(f.calls(), 1);
});

test("native D1: reviewed legacy binding clamps output, preserves exact source hash and peak/fixed/minimum fee, and rejects expired money approval while price evidence remains valid", async (t) => {
  const f = await fixture(t),
    review = await modelReviewFixture(f.api);
  let reads = 0,
    sends = 0,
    captured;
  const live = {
    DB: f.DB,
    get GRADER_API_KEY() {
      reads++;
      return "SYNTHETIC_ONLY";
    },
  };
  const options = {
    ...review.options(),
    policy: {
      ...f.api.APPROVED_PLATFORM_AI_LIMITS,
      model: "deepseek-flash",
      intakeIds: [crypto.randomUUID()], // Explicit disposable test scope, never a legacy actor.
      expiresAt: new Date(500).toISOString(),
      maxCalls: 1000,
      perCallCostMicros: 100000,
      maxInputBytes: 256000,
      maxOutputTokens: 128,
    },
    identity: () => {
      throw Error("Legacy cannot acquire a native identity");
    },
    materials: () => {
      throw Error("Legacy cannot read native materials");
    },
  };
  delete options.policy.timeZone;
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(init.redirect, "manual");
    assert.equal(init.headers.Authorization, "Bearer SYNTHETIC_ONLY");
    captured = JSON.parse(init.body);
    sends++;
    return Response.json({
      model: "deepseek-flash",
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              verdict: "正确",
              core_error: false,
              substantive: false,
              gaps: "",
              misconceptions: "",
              key_points: ["Synthetic key"],
              knowledge_point: "Synthetic",
              basis: "Synthetic",
              uncertain: "",
              next_stem: "Synthetic next?",
              next_questions: [],
            }),
          },
        },
      ],
      usage: { prompt_tokens: 100, completion_tokens: 64, total_tokens: 164 },
    });
  };
  try {
    const pair = await f.api.createProductionModelDomainPorts(live, options);
    assert.equal(reads, 0);
    assert.throws(
      () =>
        f.api.bindReviewedLegacyCompletion(live, { ...pair }, async () => {
          throw Error("Unreachable");
        }),
      { code: "MODEL_DISABLED" },
    );
    const run = (id) =>
      f.api.legacyModelRound(
        live,
        "legacy:preview",
        id,
        { route: "synthetic-reviewed" },
        1,
        async () => {},
        (scoped) =>
          f.api.gradeItem(
            scoped,
            {
              id: "SYN1",
              course: "SYN",
              week: "Week01",
              question: "Synthetic?",
              answer: "Synthetic answer",
              state: "answered",
            },
            undefined,
            "Synthetic",
            "Synthetic source",
            "2026-10-14",
          ),
      );
    const id = crypto.randomUUID();
    assert.equal((await run(id)).verdict, "正确");
    assert.equal(captured.max_tokens, 128);
    const source = JSON.parse(captured.messages[1].content);
    assert.equal(
      source.originalSha256,
      await f.api.bytesHash(new TextEncoder().encode(source.source)),
    );
    assert.ok(source.source.includes("Synthetic answer"));
    const row = await f.DB.prepare(
      "SELECT * FROM ai_daily_usage WHERE attempt_id=?",
    )
      .bind(id)
      .first();
    assert.equal(row.reserved_cost_micros, 25000);
    assert.equal(
      row.charged_cost_micros,
      25000,
      "minimum/fixed/quantum cannot be dropped by raw token settlement",
    );
    assert.equal(row.questions, 1);
    review.setTime(500);
    assert.ok(Date.parse(review.approval().evidence.expiresAt) > review.now());
    const expired = crypto.randomUUID();
    await assert.rejects(run(expired), { code: "MODEL_DISABLED" });
    assert.equal(
      await f.DB.prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
        .bind(expired)
        .first(),
      null,
    );
    assert.equal(sends, 1);
    assert.equal(reads, 1);
  } finally {
    globalThis.fetch = savedFetch;
  }
});

test("native D1: active temporary window lifts cumulative legacy quotas, then automatically restores them without changing unknown rows", async (t) => {
  const f = await fixture(t, "2026-10-17T23:59:59.500Z");
  const oldId = crypto.randomUUID();
  await f.DB.prepare(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,'2026-10-18','legacy:admin','practice',?,100,100000000,NULL,'unknown')",
  )
    .bind(oldId, "b".repeat(64))
    .run();
  const old = await f.DB.prepare(
    "SELECT * FROM ai_daily_usage WHERE attempt_id=?",
  )
    .bind(oldId)
    .first();
  assert.equal(
    (await f.round("legacy:admin", crypto.randomUUID()))[0].verdict,
    "正确",
  );
  assert.equal(
    (await f.usage.remaining("legacy:admin")).temporaryUnlimitedUntil,
    f.api.TEMPORARY_QUOTA_UNTIL,
  );
  f.time(f.api.TEMPORARY_QUOTA_UNTIL);
  const remaining = await f.usage.remaining("legacy:admin");
  assert.equal(remaining.temporaryUnlimitedUntil, undefined);
  assert.equal(remaining.questions, 0);
  assert.equal(remaining.dailyCostMicros, 0);
  assert.equal(remaining.monthlyCostMicros, 0);
  await assert.rejects(f.round("legacy:admin", crypto.randomUUID()), {
    code: "USAGE_LIMIT",
  });
  assert.equal(f.calls(), 1);
  assert.deepEqual(
    await f.DB.prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
      .bind(oldId)
      .first(),
    old,
  );
});

for (const crossAt of ["first-final-prepare", "second-final-prepare"])
  test(`native D1: reviewed legacy ${crossAt} crossing quota expiry never sends the expired item and retains conservative unknown`, async (t) => {
    const f = await fixture(t, "2026-10-17T23:59:59.500Z");
    const review = await modelReviewFixture(f.api);
    const live = { DB: f.DB, GRADER_API_KEY: "SYNTHETIC_ONLY" };
    const options = {
      ...review.options(),
      policy: {
        ...f.api.APPROVED_PLATFORM_AI_LIMITS,
        model: "deepseek-flash",
        intakeIds: [crypto.randomUUID()],
        expiresAt: new Date(500).toISOString(),
        maxCalls: 1000,
        perCallCostMicros: 100000,
        maxInputBytes: 256000,
        maxOutputTokens: 128,
      },
      identity() {
        throw Error("No native identity");
      },
      materials() {
        throw Error("No native material");
      },
    };
    delete options.policy.timeZone;
    const savedFetch = globalThis.fetch;
    let sends = 0,
      prepares = 0;
    globalThis.fetch = async () => {
      sends++;
      return Response.json({
        model: "deepseek-flash",
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                verdict: "正确",
                core_error: false,
                substantive: false,
                gaps: "",
                misconceptions: "",
                key_points: ["Synthetic"],
                knowledge_point: "Synthetic",
                basis: "Synthetic source",
                uncertain: "",
                next_stem: "Synthetic next?",
                next_questions: [],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 64, total_tokens: 164 },
      });
    };
    t.after(() => {
      globalThis.fetch = savedFetch;
    });
    const pair = await f.api.createProductionModelDomainPorts(live, options);
    f.api.bindReviewedLegacyCompletion(live, pair, async (body, usage) => {
      if (!usage) {
        prepares++;
        if (prepares === (crossAt === "first-final-prepare" ? 2 : 4))
          f.time(f.api.TEMPORARY_QUOTA_UNTIL);
      }
      return { body, costMicros: usage ? 712 : 1_000_000 };
    });
    const answers = crossAt === "first-final-prepare" ? ["A"] : ["A", "B"];
    const id = crypto.randomUUID();
    const round = () =>
      f.api.legacyModelRound(
        live,
        "legacy:admin",
        id,
        { route: "synthetic-window-legacy" },
        answers.length,
        async () => {},
        (scoped) =>
          Promise.all(
            answers.map((answer, n) =>
              f.api.gradeItem(
                scoped,
                {
                  id: `SYN${n}`,
                  course: "SYN",
                  week: "Week01",
                  question: "Synthetic?",
                  answer,
                  state: "answered",
                },
                undefined,
                "Synthetic",
                "Synthetic source",
                "2026-10-17",
              ),
            ),
          ),
      );
    await assert.rejects(round(), { code: "UNAVAILABLE" });
    assert.equal(sends, crossAt === "first-final-prepare" ? 0 : 1);
    const row = await f.DB.prepare(
      "SELECT * FROM ai_daily_usage WHERE attempt_id=?",
    )
      .bind(id)
      .first();
    assert.equal(row.state, "unknown");
    assert.equal(row.reserved_cost_micros, answers.length * 1_000_000);
    assert.equal(row.charged_cost_micros, null);
    await assert.rejects(round(), { code: "ATTEMPT_REPLAY" });
    assert.equal(sends, crossAt === "first-final-prepare" ? 0 : 1);
    assert.deepEqual(
      await f.DB.prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
        .bind(id)
        .first(),
      row,
    );
  });
