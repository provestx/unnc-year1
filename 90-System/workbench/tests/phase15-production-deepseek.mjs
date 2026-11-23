// Real HTTP adapter + existing executor/budget/ledgers, synthetic offline facts.
// No live key, provider network or production identity.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-phase15-deepseek-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: [
      "production-deepseek",
      "production-model-ports",
      "model-request-proof",
      "model-execution",
      "intake/budget",
      "intake/ledger",
      "intake/deepseek",
      "learning/model-ledger",
    ]
      .map((name) => `export * from "./cloud/${name}.ts";`)
      .join(""),
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "api.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "api.mjs")));
let externalAttempts = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = () => {
  externalAttempts++;
  throw new Error("OUTBOUND_DISABLED");
};
after(() => {
  globalThis.fetch = originalFetch;
  assert.equal(externalAttempts, 0);
});
const epoch = Date.parse("2026-10-14T12:00:00Z");
const evidence = {
  evidenceRef: "synthetic-http-not-production",
  modelVersion: "SYNTHETIC-MODEL",
  priceVersion: "SYNTHETIC-PRICE",
  checkedAt: "2026-10-14T11:00:00Z",
  expiresAt: "2026-10-14T14:00:00Z",
  purposes: ["intake_draft", "private_learning_grade"],
  bound: {
    kind: "hosted_complete_input",
    inputTokens: 1000,
    completeAcceptedBillableInput: true,
    evidenceSha256: "a".repeat(64),
  },
  settlement: {
    currency: "CNY",
    peakUncachedInputMicrosPerMillion: 2000000,
    peakOutputMicrosPerMillion: 8000000,
    outputIncludesReasoning: true,
    roundingQuantumMicros: 1,
    minimumChargeMicros: 0,
    fixedRequestChargeMicros: 0,
    noOtherChargesInSupportedScope: true,
    evidenceSha256: "b".repeat(64),
  },
  maxOutputTokens: 64,
};
const response = (extra = {}) =>
  Response.json(
    {
      model: "deepseek-flash",
      choices: [
        {
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: JSON.stringify({ text: "Synthetic validated output." }),
          },
        },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 2, total_tokens: 1002 },
      ...extra,
    },
    { headers: { "x-request-id": "synthetic-http-response" } },
  );
const rejected = (code) => (error) => {
  assert.equal(error.code, code);
  return true;
};
async function fixture(t, kind = "intake") {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(`
    CREATE TABLE auth_users(id TEXT PRIMARY KEY, username TEXT NOT NULL);
    CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE material_intakes(intake_id TEXT PRIMARY KEY,state TEXT NOT NULL,payload TEXT NOT NULL);
    CREATE TABLE material_model_calls(attempt_id TEXT PRIMARY KEY,intake_id TEXT NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL);
  `);
  sql.exec(
    fs.readFileSync(
      path.join(
        app,
        "cloud/migrations/stage3-drafts/0009-private-learning.sql",
      ),
      "utf8",
    ),
  );
  const db = sqliteDriver(sql);
  const accountId = crypto.randomUUID();
  const actor = {
    kind: "account",
    accountId,
    dataOwner: accountId,
    username: "SyntheticUser",
    role: "user",
    capabilities: ["own:uploads:write", "own:learning:grade"],
    grantRevision: "synthetic-1",
  };
  sql
    .prepare("INSERT INTO auth_users VALUES(?,?)")
    .run(accountId, actor.username);
  const raw = {
    actor,
    purpose: kind === "intake" ? "intake_draft" : "private_learning_grade",
    operationId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    resource: { kind, id: crypto.randomUUID() },
    templateId: kind,
    maxOutputTokens: 64,
    source: {
      kind: "text",
      text: "Synthetic source or private answer only.",
      originalSha256: "c".repeat(64),
    },
  };
  const authority = api.createSyntheticModelProofAuthority(evidence, [
    {
      id: kind,
      purpose: raw.purpose,
      text: "SYNTHETIC: return one JSON object from the supplied text.",
    },
  ]);
  const prepared = await api.prepareModelRequest(authority, raw, epoch);
  const quote = api.quoteModelRequest(prepared, epoch);
  const permit = api.issueModelExecutionPermit(
    quote,
    new Date(epoch + 60000).toISOString(),
    epoch,
  );
  if (kind === "intake") {
    sql
      .prepare(
        "INSERT INTO material_intakes VALUES(?,'awaiting_confirmation',?)",
      )
      .run(
        raw.resource.id,
        JSON.stringify({
          workDeadline: "2030-01-01T00:00:00Z",
          status: { modelJob: { operationId: raw.operationId } },
        }),
      );
  } else {
    const revision = crypto.randomUUID();
    const time = new Date(epoch).toISOString();
    sql
      .prepare(
        "INSERT INTO private_learning_sessions VALUES(?,?,?,'active',?,?,?)",
      )
      .run(
        accountId,
        raw.resource.id,
        revision,
        time,
        time,
        JSON.stringify({
          ownerId: accountId,
          sessionId: raw.resource.id,
          revision,
          state: "active",
          createdAt: time,
          updatedAt: time,
          source: { fingerprint: prepared.sourceSha256 },
          job: {
            state: "running",
            attemptId: raw.attemptId,
            operationId: raw.operationId,
            requestHash: prepared.requestHash,
          },
        }),
      );
  }
  const store = new api.D1BudgetStateStore(db);
  const { timeZone, ...limits } = api.APPROVED_PLATFORM_AI_LIMITS;
  assert.equal(timeZone, "Asia/Shanghai");
  const guard = new api.FiniteBudgetGuard({
    store,
    now: () => new Date(epoch),
    policy: {
      ...limits,
      model: "deepseek-flash",
      intakeIds: kind === "intake" ? [raw.resource.id] : [],
      ...(kind === "learning_session"
        ? { resourceScopes: [raw.resource] }
        : {}),
      expiresAt: "2026-10-14T14:00:00Z",
      maxCalls: 10,
      perCallCostMicros: 1000000,
      maxInputBytes: 256000,
      maxOutputTokens: 64,
    },
  });
  const intakeLedger = new api.D1DraftAttemptLedger(db);
  const learningLedger = api.createReviewedLearningModelLedger({
    database: db,
    transactionChecks: async (start) => [
      {
        sql: "SELECT COUNT(*)=1 FROM auth_users WHERE id=?",
        bindings: [start.ownerId],
      },
    ],
  });
  const executor = (transport, override = {}) =>
    api.createSyntheticModelExecutor({
      store,
      guard,
      intakeLedger,
      learningLedger,
      now: () => epoch,
      revalidate: async () => {},
      validateOutput: async (output) => {
        assert.deepEqual(Object.keys(output), ["text"]);
        assert.equal(typeof output.text, "string");
        return output;
      },
      transport,
      verifySettlement: api.createProductionModelSettlementVerifier(
        async () => {
          throw Error("ACCOUNT_SETTLEMENT_MUST_NOT_BE_READ");
        },
      ),
      ...override,
    });
  return {
    raw,
    intakeLedger,
    guard,
    store,
    body: api.requirePreparedModelRequest(prepared).body,
    execute: (transport, override) =>
      executor(transport, override).execute(prepared, quote, permit),
    pool: async () => JSON.parse(await store.read("platform-ai-budget")),
    call: () =>
      sql
        .prepare(
          `SELECT state,payload FROM ${kind === "intake" ? "material_model_calls" : "private_learning_model_calls"} WHERE attempt_id=?`,
        )
        .get(raw.attemptId),
  };
}

for (const lost of ["execution", "ledger"]) {
  test(`reported intake rejection stays uncertain after lost ${lost} acknowledgment, then reconciles without resend or refund`, async (t) => {
    const f = await fixture(t);
    let sends = 0,
      faulted = false;
    if (lost === "execution") {
      const cas = f.store.compareAndSwap.bind(f.store);
      f.store.compareAndSwap = async (key, previous, next) => {
        const result = await cas(key, previous, next);
        const value = JSON.parse(next);
        if (
          !faulted &&
          key.startsWith("execution.") &&
          value.result?.code === "UNSAFE_OUTPUT"
        ) {
          faulted = true;
          throw Error("SYNTHETIC_EXECUTION_ACK_LOST");
        }
        return result;
      };
    } else {
      const finish = f.intakeLedger.finish.bind(f.intakeLedger);
      f.intakeLedger.finish = async (result) => {
        await finish(result);
        if (!faulted) {
          faulted = true;
          throw Error("SYNTHETIC_LEDGER_ACK_LOST");
        }
      };
    }
    const transport = api.createProductionDeepSeekTransport(
      { GRADER_API_KEY: "synthetic-secret-only" },
      {
        fetch: async () => {
          sends++;
          return response({
            choices: [
              {
                finish_reason: "length",
                message: { content: "PRIVATE_PARTIAL" },
              },
            ],
          });
        },
      },
    );
    await assert.rejects(f.execute(transport), rejected("UNAVAILABLE"));
    assert.equal(faulted, true);
    assert.equal(sends, 1);
    assert.notEqual((await f.pool()).reservations[0].state, "not_sent");
    await assert.rejects(f.execute(transport), rejected("UNSAFE_OUTPUT"));
    assert.equal(sends, 1);
    assert.equal(f.call().state, "complete");
    const held = (await f.pool()).reservations[0];
    assert.equal(held.state, "consumed");
    assert.equal(held.chargedCostMicros, 2016);
  });
}

for (const phase of ["send authorization", "final identity check"]) {
  test(`executor deadline bounds stalled ${phase} and never dispatches after late completion`, async (t) => {
    const f = await fixture(t);
    let release;
    const stalled = new Promise((resolve) => {
      release = resolve;
    });
    let checks = 0,
      sends = 0,
      notSentChecks = 0;
    const confirmNotSent = f.guard.confirmNotSent.bind(f.guard);
    f.guard.confirmNotSent = (...args) => {
      notSentChecks++;
      return confirmNotSent(...args);
    };
    const transport = api.createProductionDeepSeekTransport(
      { GRADER_API_KEY: "synthetic-secret-only" },
      {
        fetch: async () => {
          sends++;
          return response();
        },
      },
    );
    const execution = f
      .execute(transport, {
        timeoutMs: 25,
        ...(phase === "send authorization"
          ? {
              intakeLedger: {
                begin: (start) => f.intakeLedger.begin(start),
                beforeSend: () => stalled,
                finish: (result) => f.intakeLedger.finish(result),
              },
            }
          : {
              revalidate: async () => {
                if (++checks === 3) await stalled;
              },
            }),
      })
      .then(
        () => ({ succeeded: true }),
        (error) => error,
      );
    let timer;
    const observed = await Promise.race([
      execution,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ pending: true }), 250);
      }),
    ]);
    clearTimeout(timer);
    release();
    await execution;
    await new Promise(setImmediate);
    assert.equal(observed.code, "UNAVAILABLE");
    assert.equal(sends, 0);
    assert.equal(notSentChecks, 0);
    await assert.rejects(f.execute(transport), rejected("UNAVAILABLE"));
    assert.equal(sends, 0);
    const held = (await f.pool()).reservations[0];
    assert.equal(held.state, "unknown");
    assert.equal(held.reservedCostMicros, 1000000);
    const executionState = JSON.parse(
      await f.store.read(
        `execution.${f.raw.actor.accountId}.${f.raw.operationId}`,
      ),
    );
    assert.equal(executionState.state, "unknown");
    assert.equal(executionState.result.billing, "unknown");
    assert.equal(
      executionState.failurePhase,
      phase === "send authorization"
        ? "send_authorization"
        : "identity_revalidation",
    );
  });
}

for (const unavailable of [false, true]) {
  test(`pre-transport D1 failure converges safely with persistence ${unavailable ? "unavailable" : "available"}`, async (t) => {
    const f = await fixture(t);
    let fault = false,
      checks = 0,
      sends = 0,
      notSentChecks = 0;
    const read = f.store.read.bind(f.store);
    const cas = f.store.compareAndSwap.bind(f.store);
    const privateError = () =>
      new Error("PRIVATE_D1_FAILURE_WITH_BODY_AND_KEY");
    f.store.read = (key) => {
      if (fault) throw privateError();
      return read(key);
    };
    f.store.compareAndSwap = (...args) => {
      if (fault) throw privateError();
      return cas(...args);
    };
    const confirmNotSent = f.guard.confirmNotSent.bind(f.guard);
    f.guard.confirmNotSent = (...args) => {
      notSentChecks++;
      return confirmNotSent(...args);
    };
    const logs = [];
    const originalError = console.error;
    console.error = (line) => logs.push(JSON.parse(line));
    try {
      await assert.rejects(
        f.execute(
          async () => {
            sends++;
            return response();
          },
          {
            revalidate: async () => {
              if (++checks === 3) {
                fault = unavailable;
                throw privateError();
              }
            },
          },
        ),
        rejected("UNAVAILABLE"),
      );
    } finally {
      console.error = originalError;
      fault = false;
    }
    assert.equal(sends, 0);
    assert.equal(notSentChecks, 0);
    assert.ok(
      logs.some(
        (entry) =>
          entry.step === "model_execution" &&
          entry.phase === "identity_revalidation" &&
          entry.code === "UNAVAILABLE",
      ),
    );
    assert.equal(JSON.stringify(logs).includes("PRIVATE_"), false);
    const saved = JSON.parse(
      await f.store.read(
        `execution.${f.raw.actor.accountId}.${f.raw.operationId}`,
      ),
    );
    assert.equal(saved.state, unavailable ? "dispatch_intent" : "unknown");
    if (unavailable)
      assert.ok(
        logs.some(
          (entry) =>
            entry.phase === "capture_persist" && entry.code === "UNAVAILABLE",
        ),
      );
    else {
      assert.equal(saved.failurePhase, "identity_revalidation");
      assert.equal(saved.result.billing, "unknown");
    }
    const held = (await f.pool()).reservations[0];
    assert.equal(held.state, unavailable ? "reserved" : "unknown");
    assert.equal(held.reservedCostMicros, 1000000);
    await assert.rejects(
      f.execute(async () => {
        sends++;
        return response();
      }),
      rejected("UNAVAILABLE"),
    );
    assert.equal(sends, 0);
  });
}

for (const [code, status] of [
  ["AUTH_REQUIRED", 401],
  ["FORBIDDEN", 403],
]) {
  for (const outage of [false, true]) {
    test(`pre-transport ${code} preserves session rejection during storage ${outage ? "outage" : "availability"}`, async (t) => {
      const f = await fixture(t);
      let checks = 0,
        sends = 0,
        refunds = 0,
        unavailable = false;
      const read = f.store.read.bind(f.store),
        cas = f.store.compareAndSwap.bind(f.store);
      f.store.read = (key) => {
        if (unavailable) throw Error("PRIVATE_STORAGE_ERROR");
        return read(key);
      };
      f.store.compareAndSwap = (...args) => {
        if (unavailable) throw Error("PRIVATE_STORAGE_ERROR");
        return cas(...args);
      };
      f.guard.confirmNotSent = async () => {
        refunds++;
      };
      await assert.rejects(
        f.execute(
          async () => {
            sends++;
            return response();
          },
          {
            revalidate: async () => {
              if (++checks === 3) {
                unavailable = outage;
                throw Object.assign(Error("PRIVATE_SESSION_ERROR"), {
                  code,
                  status,
                });
              }
            },
          },
        ),
        (error) => {
          assert.equal(error.code, code);
          assert.equal(error.status, status);
          assert.equal(error.message.includes("PRIVATE_"), false);
          return true;
        },
      );
      unavailable = false;
      assert.equal(sends, 0);
      assert.equal(refunds, 0);
      const pool = (await f.pool()).reservations[0];
      assert.equal(pool.state, outage ? "reserved" : "unknown");
      assert.equal(pool.reservedCostMicros, 1000000);
      await assert.rejects(
        f.execute(async () => {
          sends++;
          return response();
        }),
        rejected("UNAVAILABLE"),
      );
      assert.equal(sends, 0);
    });
  }
}

test("post-response identity deadline retains paid capture without exposing output or resending", async (t) => {
  const f = await fixture(t);
  let release;
  const stalled = new Promise((resolve) => {
    release = resolve;
  });
  let checks = 0,
    sends = 0,
    notSentChecks = 0;
  const confirmNotSent = f.guard.confirmNotSent.bind(f.guard);
  f.guard.confirmNotSent = (...args) => {
    notSentChecks++;
    return confirmNotSent(...args);
  };
  const transport = api.createProductionDeepSeekTransport(
    { GRADER_API_KEY: "synthetic-secret-only" },
    {
      fetch: async () => {
        sends++;
        return response();
      },
    },
  );
  let returned = 0;
  const execution = f
    .execute(transport, {
      timeoutMs: 100,
      revalidate: async () => {
        if (++checks === 4) await stalled;
      },
    })
    .then(
      (value) => {
        returned++;
        return value;
      },
      (error) => error,
    );
  let timer;
  const observed = await Promise.race([
    execution,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve({ pending: true }), 500);
    }),
  ]);
  clearTimeout(timer);
  release();
  await execution;
  await new Promise(setImmediate);
  assert.equal(observed.code, "UNAVAILABLE");
  assert.equal(returned, 0);
  assert.equal(sends, 1);
  assert.equal(notSentChecks, 0);
  const key = `execution.${f.raw.actor.accountId}.${f.raw.operationId}`;
  const saved = JSON.parse(await f.store.read(key));
  assert.equal(saved.state, "captured");
  assert.equal(saved.result.billing, "reported");
  assert.equal(saved.result.usage.promptTokens, 1000);
  assert.equal(saved.receipt.capture.rawResponse, await response().text());
  assert.deepEqual(saved.receipt.output, {
    text: "Synthetic validated output.",
  });
  const pending = (await f.pool()).reservations[0];
  assert.equal(pending.state, "reserved");
  assert.equal(pending.reservedCostMicros, 1000000);
  assert.equal(pending.settledAt, null);
  let replayChecks = 0;
  await assert.rejects(
    f.execute(transport, {
      revalidate: async () => {
        if (++replayChecks === 2)
          throw Object.assign(new Error("FORBIDDEN"), { code: "FORBIDDEN" });
      },
    }),
    rejected("FORBIDDEN"),
  );
  assert.equal(replayChecks, 2);
  const restored = await f.execute(transport);
  assert.deepEqual(restored, saved.receipt);
  const complete = JSON.parse(await f.store.read(key));
  assert.equal(complete.state, "complete");
  const held = (await f.pool()).reservations[0];
  assert.equal(held.state, "consumed");
  assert.equal(held.reservedCostMicros, 1000000);
  assert.equal(
    held.chargedCostMicros,
    api.deepSeekUsageCostMicros(saved.result.usage),
  );
  const call = JSON.parse(f.call().payload);
  assert.equal(call.billing, "reported");
  assert.equal(call.usage.promptTokens, 1000);
  assert.equal(sends, 1);
  assert.equal(notSentChecks, 0);
});

for (const kind of ["intake", "learning_session"]) {
  test(`${kind}: fixed endpoint sends quoted bytes once through actual executor, budget and native ledger`, async (t) => {
    const f = await fixture(t, kind);
    let reads = 0,
      sends = 0;
    const env = {
      get GRADER_API_KEY() {
        reads++;
        return "synthetic-secret-only";
      },
      get GRADER_MODEL() {
        throw new Error("MODEL_SECRET_MUST_NOT_BE_READ");
      },
      get GRADER_BASE_URL() {
        throw new Error("URL_MUST_NOT_BE_READ");
      },
    };
    const transport = api.createProductionDeepSeekTransport(env, {
      fetch: async (url, init) => {
        sends++;
        assert.equal(url, "https://api.deepseek.com/chat/completions");
        assert.equal(init.method, "POST");
        assert.equal(init.redirect, "manual");
        assert.equal(init.credentials, "omit");
        assert.equal(
          init.headers.Authorization,
          "Bearer synthetic-secret-only",
        );
        assert.equal(init.body, f.body);
        assert.ok(init.signal instanceof AbortSignal);
        const wire = JSON.parse(init.body);
        assert.equal(wire.model, "deepseek-flash");
        assert.deepEqual(wire.thinking, {
          type: kind === "intake" ? "disabled" : "enabled",
        });
        assert.equal(
          wire.reasoning_effort,
          kind === "intake" ? undefined : "low",
        );
        assert.deepEqual(wire.response_format, { type: "json_object" });
        assert.equal(wire.stream, false);
        return response();
      },
    });
    assert.equal(reads, 0);
    const first = await f.execute(transport);
    const repeated = await f.execute(transport);
    assert.deepEqual(repeated, first);
    assert.equal(first.output.text, "Synthetic validated output.");
    assert.equal(sends, 1);
    assert.equal(reads, 1);
    const pool = await f.pool();
    assert.equal(pool.reservations.length, 1);
    assert.equal(pool.reservations[0].state, "consumed");
    assert.equal(pool.reservations[0].reservedCostMicros, 1000000);
    assert.equal(pool.reservations[0].chargedCostMicros, 2016);
    assert.equal(f.call().state, "complete");
  });
  test(`${kind}: valid response usage settles before rejecting truncated or invalid output, and replay never resends`, async (t) => {
    const logs = [];
    t.mock.method(console, "error", (line) => logs.push(JSON.parse(line)));
    for (const [choice, validationStage, reason] of [
      [
        { finish_reason: "length", message: { content: "PRIVATE_PARTIAL" } },
        kind === "intake" ? "inner_json" : "envelope",
        kind === "intake" ? "json_invalid_token" : "envelope_finish",
      ],
      [
        { finish_reason: "stop", message: { content: "PRIVATE_NON_JSON" } },
        kind === "intake" ? "inner_json" : "business",
        kind === "intake" ? "json_invalid_token" : undefined,
      ],
      [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({ ownerId: "PRIVATE_BAD_OUTPUT" }),
          },
        },
        "business",
        undefined,
      ],
    ]) {
      logs.length = 0;
      const f = await fixture(t, kind);
      let sends = 0;
      const transport = api.createProductionDeepSeekTransport(
        { GRADER_API_KEY: "synthetic-secret-only" },
        {
          fetch: async () => {
            sends++;
            return response({ choices: [choice] });
          },
        },
      );
      // Typed, settled intake validation failures remain definite on replay.
      // Generic validator exceptions and uncertain acknowledgments stay unknown.
      await assert.rejects(
        f.execute(transport),
        rejected(
          validationStage !== "business" ||
            (kind === "learning_session" && choice.finish_reason === "length")
            ? "UNSAFE_OUTPUT"
            : "UNAVAILABLE",
        ),
      );
      await assert.rejects(
        f.execute(transport),
        rejected(
          kind === "intake" && validationStage !== "business"
            ? "UNSAFE_OUTPUT"
            : "UNAVAILABLE",
        ),
      );
      assert.equal(sends, 1);
      const pool = await f.pool();
      assert.equal(pool.reservations[0].state, "consumed");
      assert.equal(pool.reservations[0].chargedCostMicros, 2016);
      const payload = JSON.parse(f.call().payload);
      const result = kind === "intake" ? payload : payload.result;
      assert.equal(result.billing, "reported");
      assert.equal(result.usage.totalTokens, 1002);
      assert.equal(result.outcome, "failed");
      assert.equal(
        result.code,
        kind === "intake" && validationStage !== "business"
          ? "UNSAFE_OUTPUT"
          : "UNAVAILABLE",
      );
      assert.ok(!JSON.stringify(result).includes("PRIVATE"));
      const validation = logs.filter(
        (entry) => entry.phase === "response_validation",
      );
      assert.equal(validation.length, 1);
      assert.equal(validation[0].validationStage, validationStage);
      assert.equal(validation[0].reason, reason);
      assert.ok(!JSON.stringify(logs).includes("PRIVATE"));
      if (kind === "intake" && validationStage === "inner_json") {
        const execution = JSON.parse(
          await f.store.read(
            `execution.${f.raw.actor.accountId}.${f.raw.operationId}`,
          ),
        );
        const stored = JSON.stringify(execution);
        assert.equal(execution.failurePhase, "response_validation");
        assert.equal(execution.failureDiagnostic.validationStage, "inner_json");
        assert.equal(execution.failureDiagnostic.reason, reason);
        assert.equal(execution.receipt, undefined);
        assert.equal(execution.returnedLearningCapture, undefined);
        assert.equal(Object.hasOwn(execution, "rawResponse"), false);
        assert.equal(stored.includes("finish_reason"), false);
        assert.equal(
          execution.failureDiagnostic.finishReason,
          choice.finish_reason === "length" ? "length" : "stop",
        );
        assert.equal(
          execution.failureDiagnostic.contentChars,
          choice.message.content.length,
        );
        assert.equal(stored.includes("PRIVATE"), false);
        assert.equal(execution.result.usage.completionTokens, 2);
        assert.ok(
          execution.result.usage.completionTokens < f.raw.maxOutputTokens,
        );
        const contentHash = Buffer.from(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(choice.message.content),
          ),
        ).toString("hex");
        const held = (await f.pool()).reservations[0];
        assert.equal(held.resultHash === contentHash, false);
        assert.equal(execution.requestHash === contentHash, false);
      }
    }
  });
}

test("disabled-thinking recognition accepts absent, null and empty reasoning metadata without losing usage or replay protection", async (t) => {
  for (const metadata of [
    {},
    { reasoning_content: null },
    { reasoning_content: "" },
  ]) {
    const f = await fixture(t);
    let sends = 0;
    const transport = api.createProductionDeepSeekTransport(
      { GRADER_API_KEY: "synthetic-secret-only" },
      {
        fetch: async (_url, init) => {
          sends++;
          const wire = JSON.parse(init.body);
          assert.deepEqual(wire.thinking, { type: "disabled" });
          assert.equal(Object.hasOwn(wire, "reasoning_effort"), false);
          return response({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: JSON.stringify({
                    text: "Synthetic validated output.",
                  }),
                  ...metadata,
                },
              },
            ],
          });
        },
      },
    );
    const receipt = await f.execute(transport);
    assert.deepEqual(receipt.capture.requestParameters, {
      model: "deepseek-flash",
      thinkingType: "disabled",
    });
    assert.equal(receipt.output.text, "Synthetic validated output.");
    assert.deepEqual(await f.execute(transport), receipt);
    assert.equal(sends, 1);
    assert.equal((await f.pool()).reservations[0].chargedCostMicros, 2016);
  }
});

test("strict wire rejects unsupported provider/fields/invalid image content/duplicates and text/output overflow before key or fetch", async (t) => {
  const f = await fixture(t);
  let reads = 0,
    sends = 0;
  const transport = api.createProductionDeepSeekTransport(
    {
      get GRADER_API_KEY() {
        reads++;
        return "synthetic-secret-only";
      },
    },
    {
      fetch: async () => {
        sends++;
        return response();
      },
    },
  );
  const wire = JSON.parse(f.body);
  const withoutEffort = { ...wire };
  delete withoutEffort.reasoning_effort;
  const withoutThinking = { ...wire };
  delete withoutThinking.thinking;
  const invalid = [
    { ...wire, model: "other-provider" },
    { ...wire, tools: [] },
    { ...wire, stream: true },
    { ...withoutEffort, thinking: { type: "enabled" } },
    withoutThinking,
    { ...wire, reasoning_effort: "high" },
    { ...wire, reasoning_effort: "max" },
    { ...wire, thinking: { type: "disabled" }, reasoning_effort: "low" },
    { ...wire, thinking: { type: "unknown" } },
    { ...wire, thinking: { type: "enabled", extra: true } },
    { ...wire, response_format: { type: "text" } },
    { ...wire, max_tokens: 8193 },
    { ...wire, max_tokens: 0 },
    {
      ...wire,
      messages: [
        wire.messages[0],
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: "data:image/png;base64,SYNTHETIC" },
            },
          ],
        },
      ],
    },
    {
      ...wire,
      messages: [...wire.messages, { role: "assistant", content: "extra" }],
    },
    {
      ...wire,
      messages: [
        wire.messages[0],
        {
          role: "user",
          content:
            '{"source":"one","source":"two","originalSha256":"' +
            "c".repeat(64) +
            '","upstreamOcrCaptureSha256":null}',
        },
      ],
    },
    {
      ...wire,
      messages: [
        { role: "system", content: "汉".repeat(90000) },
        wire.messages[1],
      ],
    },
  ].map(JSON.stringify);
  invalid.push(f.body.replace('"model":', '"model":"deepseek-flash","model":'));
  for (const body of invalid)
    await assert.rejects(
      transport(body, new AbortController().signal),
      rejected("INVALID_INPUT"),
    );
  assert.equal(reads, 0);
  assert.equal(sends, 0);
});

test("transport accepts ordered PNG/JPEG inline arrays through the 8 MiB boundary and rejects image/count/request overflow before key or fetch", async (t) => {
  const f = await fixture(t);
  const wire = JSON.parse(f.body);
  let reads = 0,
    sends = 0;
  const transport = api.createProductionDeepSeekTransport(
    {
      get GRADER_API_KEY() {
        reads++;
        return "synthetic-secret-only";
      },
    },
    {
      fetch: async (_url, init) => {
        sends++;
        const content = JSON.parse(init.body).messages[1].content;
        assert.equal(content[0].type, "text");
        assert.equal(content[0].text, wire.messages[1].content);
        assert.ok(content.slice(1).every((part) => part.type === "image_url"));
        return response();
      },
    },
  );
  const image = (mediaType, bytes) => {
    const buffer = Buffer.alloc(bytes);
    buffer.set(
      mediaType === "image/png"
        ? Buffer.from("\x89PNG\r\n\x1a\n", "latin1")
        : Buffer.from("\xff\xd8\xff", "latin1"),
    );
    return { mediaType, base64: buffer.toString("base64") };
  };
  const png = image("image/png", 16);
  const jpeg = image("image/jpeg", 16);
  const body = (content) =>
    JSON.stringify({
      ...wire,
      messages: [wire.messages[0], { role: "user", content }],
    });
  for (const images of [
    [png, jpeg],
    Array.from({ length: 8 }, () => png),
    [image("image/png", 8 * 1024 * 1024)],
  ]) {
    await transport(
      body(api.screenshotContent(wire.messages[1].content, images)),
      new AbortController().signal,
    );
  }
  assert.equal(reads, 3);
  assert.equal(sends, 3);
  const inline = (shot) => ({
    type: "image_url",
    image_url: { url: `data:${shot.mediaType};base64,${shot.base64}` },
  });
  const text = { type: "text", text: wire.messages[1].content };
  for (const content of [
    [text, ...Array.from({ length: 9 }, () => inline(png))],
    [text, inline(image("image/png", 8 * 1024 * 1024 + 1))],
    [text, inline({ ...png, mediaType: "image/gif" })],
    [text, inline({ ...png, mediaType: "image/webp" })],
    [text, inline({ ...jpeg, mediaType: "image/png" })],
    [
      text,
      {
        type: "image_url",
        image_url: { url: "https://synthetic.invalid/image" },
      },
    ],
    [inline(png), text],
    [text, { ...inline(png), extra: true }],
  ]) {
    await assert.rejects(
      transport(body(content), new AbortController().signal),
      rejected("INVALID_INPUT"),
    );
  }
  await assert.rejects(
    transport(
      f.body + " ".repeat(api.DEEPSEEK_REQUEST_LIMITS.requestBytes),
      new AbortController().signal,
    ),
    rejected("INVALID_INPUT"),
  );
  assert.equal(reads, 3);
  assert.equal(sends, 3);
});

test("HTTP classification keeps only the original status and retryability while cancelling unread error bodies", async (t) => {
  const f = await fixture(t);
  for (const status of [400, 401, 402, 403, 408, 413, 422, 429, 500, 503]) {
    let bodyReads = 0,
      cancellations = 0;
    const transport = api.createProductionDeepSeekTransport(
      { GRADER_API_KEY: "synthetic-secret-only" },
      {
        fetch: async () =>
          new Response(
            new ReadableStream(
              {
                pull() {
                  bodyReads++;
                  throw Error("PRIVATE_PROVIDER_ERROR_MUST_NOT_BE_READ");
                },
                cancel() {
                  cancellations++;
                },
              },
              { highWaterMark: 0 },
            ),
            { status },
          ),
      },
    );
    await assert.rejects(
      transport(f.body, new AbortController().signal),
      (error) => {
        assert.equal(error.code, "UNAVAILABLE");
        assert.equal(error.message, "UNAVAILABLE");
        assert.equal(error.status, status);
        assert.equal(error.retryable, status === 429 || status >= 500);
        assert.equal(error.cause, undefined);
        assert.ok(!JSON.stringify(error).includes("PRIVATE"));
        return true;
      },
    );
    assert.equal(bodyReads, 0);
    assert.equal(cancellations, 1);
  }
});

test("already cancelled request never reads secret or invokes fetch", async (t) => {
  const f = await fixture(t);
  const transport = api.createProductionDeepSeekTransport(
    {
      get GRADER_API_KEY() {
        throw new Error("SECRET_MUST_NOT_BE_READ");
      },
    },
    {
      fetch: async () => {
        throw new Error("FETCH_MUST_NOT_RUN");
      },
    },
  );
  await assert.rejects(
    transport(f.body, AbortSignal.abort("synthetic-cancel")),
    rejected("UNAVAILABLE"),
  );
});

test("missing/malformed/throwing secret is disabled without leaking its value", async (t) => {
  const f = await fixture(t);
  let sends = 0;
  for (const env of [
    {},
    { GRADER_API_KEY: "synthetic\r\nheader" },
    {
      get GRADER_API_KEY() {
        throw new Error("SENSITIVE-SECRET-SOURCE");
      },
    },
  ]) {
    const transport = api.createProductionDeepSeekTransport(env, {
      fetch: async () => {
        sends++;
        return response();
      },
    });
    await assert.rejects(
      transport(f.body, new AbortController().signal),
      (error) => {
        assert.equal(error.code, "MODEL_DISABLED");
        assert.equal(error.message, "MODEL_DISABLED");
        assert.equal(error.cause, undefined);
        return true;
      },
    );
  }
  assert.equal(sends, 0);
});

test("HTTP/redirect/response overflow/transport loss becomes durable unknown with one dispatch and no replay", async (t) => {
  for (const scenario of [400, 413, 429, 500, "redirect", "overflow", "loss"]) {
    const f = await fixture(t);
    let sends = 0,
      cancelled = 0;
    const transport = api.createProductionDeepSeekTransport(
      { GRADER_API_KEY: "synthetic-secret-only" },
      {
        fetch: async () => {
          sends++;
          if (scenario === "loss") throw new Error("SENSITIVE-SECRET/BODY");
          return new Response(
            new ReadableStream({
              cancel() {
                cancelled++;
              },
            }),
            {
              status:
                typeof scenario === "number"
                  ? scenario
                  : scenario === "redirect"
                    ? 302
                    : 200,
              headers:
                scenario === "overflow"
                  ? { "content-length": "256001" }
                  : { Location: "https://untrusted.invalid" },
            },
          );
        },
      },
    );
    await assert.rejects(f.execute(transport), rejected("UNAVAILABLE"));
    await assert.rejects(f.execute(transport), rejected("UNAVAILABLE"));
    assert.equal(sends, 1);
    assert.equal(cancelled, scenario === "loss" ? 0 : 1);
    assert.equal((await f.pool()).reservations[0].state, "unknown");
    assert.equal((await f.pool()).reservations[0].reservedCostMicros, 1000000);
    assert.equal(JSON.parse(f.call().payload).billing, "unknown");
    assert.equal(
      JSON.parse(f.call().payload).providerHttpStatus,
      typeof scenario === "number"
        ? scenario
        : scenario === "redirect"
          ? 302
          : undefined,
    );
  }
});

test("executor deadline aborts noncooperative fetch and cancels late body without retry", async (t) => {
  const f = await fixture(t);
  let sends = 0,
    cancelled = 0,
    resolveFetch;
  const transport = api.createProductionDeepSeekTransport(
    { GRADER_API_KEY: "synthetic-secret-only" },
    {
      fetch: async () => {
        sends++;
        return new Promise((resolve) => {
          resolveFetch = resolve;
        });
      },
    },
  );
  // Keep the synthetic child alive; AbortSignal.timeout itself is unref'ed.
  const timer = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(
      f.execute(transport, { timeoutMs: 25 }),
      rejected("UNAVAILABLE"),
    );
    resolveFetch(
      new Response(
        new ReadableStream({
          cancel() {
            cancelled++;
          },
        }),
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(f.execute(transport), rejected("UNAVAILABLE"));
    assert.equal(sends, 1);
    assert.equal(cancelled, 1);
    assert.equal((await f.pool()).reservations[0].state, "unknown");
  } finally {
    clearTimeout(timer);
  }
});

test("valid HTTP without response usage stays unknown and never resends or reads account settlement", async (t) => {
  const f = await fixture(t, "learning_session");
  let sends = 0,
    settlements = 0;
  const transport = api.createProductionDeepSeekTransport(
    { GRADER_API_KEY: "synthetic-secret-only" },
    {
      fetch: async () => {
        sends++;
        return response({ usage: undefined });
      },
    },
  );
  const verifySettlement = api.createProductionModelSettlementVerifier(
    async () => {
      settlements++;
      throw Error("ACCOUNT_SETTLEMENT_MUST_NOT_BE_READ");
    },
  );
  await assert.rejects(
    f.execute(transport, { verifySettlement }),
    rejected("UNAVAILABLE"),
  );
  await assert.rejects(
    f.execute(transport, { verifySettlement }),
    rejected("UNAVAILABLE"),
  );
  assert.equal(sends, 1);
  assert.equal(settlements, 0);
  assert.equal((await f.pool()).reservations[0].state, "unknown");
  assert.equal((await f.pool()).reservations[0].reservedCostMicros, 1000000);
  assert.equal(f.call().state, "unknown");
  assert.equal(JSON.parse(f.call().payload).result.billing, "unknown");
});
