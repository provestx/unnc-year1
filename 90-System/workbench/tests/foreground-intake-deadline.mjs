// Synthetic execution only: actual executor/guard/SQLite, no provider or key.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-intake-deadline-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: [
      "model-request-proof",
      "model-execution",
      "intake/budget",
      "intake/ledger",
      "production-model-ports",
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
const originalFetch = globalThis.fetch;
globalThis.fetch = () => {
  throw Error("OUTBOUND_DISABLED");
};
after(() => {
  globalThis.fetch = originalFetch;
});
const epoch = Date.parse("2026-10-14T12:00:00Z");
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const response = () =>
  Response.json({
    model: "deepseek-flash",
    choices: [
      {
        finish_reason: "stop",
        message: {
          role: "assistant",
          content: '{"text":"Synthetic output."}',
        },
      },
    ],
    usage: { prompt_tokens: 1000, completion_tokens: 2, total_tokens: 1002 },
  });
const rejected = (code) => (error) => {
  assert.equal(error.code, code);
  return true;
};

async function fixture(t, kind = "intake") {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE material_intakes(intake_id TEXT PRIMARY KEY,state TEXT NOT NULL,payload TEXT NOT NULL);
    CREATE TABLE material_model_calls(attempt_id TEXT PRIMARY KEY,intake_id TEXT NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL);
  `);
  const owner = crypto.randomUUID(),
    purpose = kind === "intake" ? "intake_draft" : "private_learning_grade";
  const raw = {
    actor: {
      kind: "account",
      accountId: owner,
      dataOwner: owner,
      username: "SyntheticUser",
      role: "user",
      capabilities: ["own:uploads:write", "own:learning:grade"],
      grantRevision: "synthetic-1",
    },
    purpose,
    operationId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    resource: { kind, id: crypto.randomUUID() },
    templateId: purpose,
    maxOutputTokens: 64,
    source: {
      kind: "text",
      text: "Synthetic source.",
      originalSha256: "c".repeat(64),
    },
  };
  const authority = api.createSyntheticModelProofAuthority(
    {
      evidenceRef: "synthetic-offline",
      modelVersion: "SYNTHETIC",
      priceVersion: "SYNTHETIC",
      checkedAt: "2026-10-14T11:00:00Z",
      expiresAt: "2026-10-14T14:00:00Z",
      purposes: [purpose],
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
    },
    [{ id: purpose, purpose, text: "SYNTHETIC return JSON." }],
  );
  const request = await api.prepareModelRequest(authority, raw, epoch);
  const quote = api.quoteModelRequest(request, epoch);
  const permit = api.issueModelExecutionPermit(
    quote,
    new Date(epoch + 120000).toISOString(),
    epoch,
  );
  if (kind === "intake")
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
  const db = sqliteDriver(sql),
    store = new api.D1BudgetStateStore(db);
  const { timeZone, ...limits } = api.APPROVED_PLATFORM_AI_LIMITS;
  assert.equal(timeZone, "Asia/Shanghai");
  const guard = new api.FiniteBudgetGuard({
    store,
    now: () => new Date(epoch),
    policy: {
      ...limits,
      model: "deepseek-flash",
      intakeIds: kind === "intake" ? [raw.resource.id] : [],
      ...(kind === "intake" ? {} : { resourceScopes: [raw.resource] }),
      expiresAt: "2026-10-14T14:00:00Z",
      maxCalls: 10,
      perCallCostMicros: 1000000,
      maxInputBytes: 256000,
      maxOutputTokens: 64,
    },
  });
  const intakeLedger = new api.D1DraftAttemptLedger(db);
  let sends = 0,
    refunds = 0;
  guard.confirmNotSent = async () => {
    refunds++;
  };
  const runner = (overrides = {}) =>
    api.createSyntheticModelExecutor({
      store,
      guard,
      intakeLedger,
      // The learning case only checks dispatch deadline selection; no source or
      // academic authorization is claimed by this synthetic ledger.
      learningLedger: {
        async begin() {},
        async beforeSend() {},
        async finish() {},
      },
      now: () => epoch,
      revalidate: async () => {},
      validateOutput: async (value) => value,
      transport: async () => {
        sends++;
        return response();
      },
      verifySettlement: async () => ({
        currency: "CNY",
        chargedCostMicros: 2016,
        settlementRef: "synthetic-settlement",
      }),
      ...overrides,
    });
  return {
    db,
    raw,
    store,
    intakeLedger,
    runner,
    sends: () => sends,
    refunds: () => refunds,
    execute: (executor) => executor.execute(request, quote, permit),
    saved: async () =>
      JSON.parse(await store.read(`execution.${owner}.${raw.operationId}`)),
    held: async () =>
      JSON.parse(await store.read("platform-ai-budget")).reservations[0],
  };
}

test("deadline configuration validates both values and reports effective per-purpose metadata", async (t) => {
  const f = await fixture(t);
  for (const key of [
    "timeoutMs",
    "intakeTimeoutMs",
    "learningPreflightTimeoutMs",
  ]) {
    for (const value of [0, -1, 1.5, NaN, Infinity, 150001])
      assert.throws(
        () => f.runner({ [key]: value }),
        rejected("MODEL_DISABLED"),
      );
    for (const value of [1, 150000])
      assert.equal(
        api.modelExecutorBinding(f.runner({ [key]: value }))[key],
        value,
      );
  }
  const defaults = api.modelExecutorBinding(f.runner());
  assert.equal(defaults.timeoutMs, 15000);
  assert.equal(defaults.intakeTimeoutMs, 15000);
  assert.equal(defaults.learningPreflightTimeoutMs, undefined);
  const configured = api.modelExecutorBinding(
    f.runner({ intakeTimeoutMs: 90000 }),
  );
  assert.equal(configured.timeoutMs, 15000);
  assert.equal(configured.intakeTimeoutMs, 90000);
  const production = await api.createConfiguredProductionModelDomainPorts(
    { DB: f.db },
    {
      identity: () => {
        throw Error("IDENTITY_MUST_NOT_BE_USED_AT_CONSTRUCTION");
      },
      materials: () => {
        throw Error("MATERIALS_MUST_NOT_BE_USED_AT_CONSTRUCTION");
      },
    },
  );
  const deployed = api.modelExecutorBinding(production.executor);
  assert.equal(deployed.timeoutMs, 90000);
  assert.equal(deployed.intakeTimeoutMs, 120000);
  assert.equal(deployed.learningPreflightTimeoutMs, 75000);
});

test("intake override changes only intake dispatch and legacy timeout remains compatible", async (t) => {
  const originalTimeout = AbortSignal.timeout;
  const deadlines = [];
  AbortSignal.timeout = (ms) => {
    deadlines.push(ms);
    return originalTimeout(ms);
  };
  t.after(() => {
    AbortSignal.timeout = originalTimeout;
  });
  for (const [kind, options, expected] of [
    ["intake", {}, 15000],
    ["intake", { timeoutMs: 400 }, 400],
    ["intake", { timeoutMs: 25, intakeTimeoutMs: 90000 }, 90000],
    ["learning_session", { intakeTimeoutMs: 90000 }, 15000],
    ["learning_session", { timeoutMs: 400, intakeTimeoutMs: 90000 }, 400],
  ]) {
    const f = await fixture(t, kind);
    assert.equal(
      (await f.execute(f.runner(options))).output.text,
      "Synthetic output.",
    );
    assert.equal(deadlines.at(-1), expected);
    assert.equal(f.sends(), 1);
    assert.equal(f.refunds(), 0);
  }
});

test(
  "same 16-second grading response exceeds legacy 15 seconds but completes within configured background window",
  { timeout: 45000 },
  async (t) => {
    const setup = await fixture(t, "learning_session");
    const production = await api.createConfiguredProductionModelDomainPorts(
      { DB: setup.db },
      {
        identity: () => {
          throw Error("CONSTRUCTION_ONLY");
        },
        materials: () => {
          throw Error("CONSTRUCTION_ONLY");
        },
      },
    );
    const configured = api.modelExecutorBinding(production.executor);
    const observations = [];
    for (const [label, timeoutMs] of [
      ["baseline", 15000],
      ["candidate", configured.timeoutMs],
    ]) {
      const f = await fixture(t, "learning_session");
      let sends = 0;
      const executor = f.runner({
        timeoutMs,
        learningPreflightTimeoutMs: configured.learningPreflightTimeoutMs,
        transport: async (_body, signal, beforeSend) => {
          beforeSend();
          sends++;
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, 16000);
            signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                reject(Error("SYNTHETIC_DEADLINE"));
              },
              { once: true },
            );
          });
          return response();
        },
      });
      const start = performance.now();
      if (label === "baseline") {
        await assert.rejects(f.execute(executor), rejected("UNAVAILABLE"));
        assert.equal((await f.saved()).failurePhase, "transport");
        assert.equal((await f.held()).state, "unknown");
      } else {
        assert.equal(
          (await f.execute(executor)).output.text,
          "Synthetic output.",
        );
        assert.equal((await f.saved()).state, "complete");
      }
      observations.push({
        label,
        providerDelayMs: 16000,
        timeoutMs,
        elapsedMs: Math.round(performance.now() - start),
        state: (await f.saved()).state,
        sends,
      });
      await (label === "baseline"
        ? assert.rejects(f.execute(executor), rejected("UNAVAILABLE"))
        : f.execute(executor));
      assert.equal(
        sends,
        1,
        "replay never repeats either failed or completed model request",
      );
      assert.equal(f.refunds(), 0);
    }
    console.log("GRADING_DEADLINE_COMPARISON " + JSON.stringify(observations));
  },
);

test("bounded extra intake time accommodates authorization and response without resending", async (t) => {
  for (const [timeout, succeeds] of [
    [100, false],
    [240, true],
  ]) {
    const f = await fixture(t);
    let sends = 0;
    const runner = f.runner({
      intakeTimeoutMs: timeout,
      intakeLedger: {
        begin: (start) => f.intakeLedger.begin(start),
        beforeSend: async () => {
          await pause(50);
        },
        finish: (result) => f.intakeLedger.finish(result),
      },
      transport: async (_body, signal, beforeSend) => {
        sends++;
        beforeSend();
        await pause(100);
        if (signal.aborted) throw Error("SYNTHETIC_TIMEOUT");
        return response();
      },
    });
    if (succeeds) {
      assert.equal((await f.execute(runner)).output.text, "Synthetic output.");
      assert.equal((await f.saved()).state, "complete");
    } else {
      await assert.rejects(f.execute(runner), rejected("UNAVAILABLE"));
      assert.equal((await f.saved()).result.billing, "unknown");
      await assert.rejects(f.execute(runner), rejected("UNAVAILABLE"));
    }
    assert.equal(sends, 1);
    assert.equal(f.refunds(), 0);
  }
});

test("one intake deadline includes beforeSend and transport; timeout holds money and replay never resends", async (t) => {
  const f = await fixture(t);
  const deadlines = [],
    originalTimeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => {
    deadlines.push(ms);
    return originalTimeout(ms);
  };
  t.after(() => {
    AbortSignal.timeout = originalTimeout;
  });
  let sends = 0;
  const runner = f.runner({
    timeoutMs: 10,
    intakeTimeoutMs: 120,
    intakeLedger: {
      begin: (start) => f.intakeLedger.begin(start),
      beforeSend: async () => {
        await pause(60);
      },
      finish: (result) => f.intakeLedger.finish(result),
    },
    transport: async (_body, signal, beforeSend) => {
      sends++;
      beforeSend();
      return new Promise((_resolve, reject) =>
        signal.addEventListener(
          "abort",
          () => reject(Error("SYNTHETIC_TIMEOUT")),
          { once: true },
        ),
      );
    },
  });
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(f.execute(runner), rejected("UNAVAILABLE"));
  } finally {
    clearTimeout(keepAlive);
  }
  assert.deepEqual(deadlines, [120]);
  assert.equal(sends, 1);
  assert.equal(f.refunds(), 0);
  assert.equal((await f.saved()).result.billing, "unknown");
  const held = await f.held();
  assert.equal(held.state, "unknown");
  assert.equal(held.reservedCostMicros, 1000000);
  await assert.rejects(f.execute(runner), rejected("UNAVAILABLE"));
  assert.equal(sends, 1);
  assert.equal(f.refunds(), 0);
});

test("intake preflight timeout cannot resume dispatch after delayed authorization", async (t) => {
  const f = await fixture(t);
  let release;
  const delayed = new Promise((resolve) => {
    release = resolve;
  });
  const runner = f.runner({
    intakeTimeoutMs: 25,
    intakeLedger: {
      begin: (start) => f.intakeLedger.begin(start),
      beforeSend: () => delayed,
      finish: (result) => f.intakeLedger.finish(result),
    },
  });
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(f.execute(runner), rejected("UNAVAILABLE"));
  } finally {
    clearTimeout(keepAlive);
    release();
  }
  await new Promise(setImmediate);
  assert.equal(f.sends(), 0);
  assert.equal(f.refunds(), 0);
  assert.equal((await f.held()).reservedCostMicros, 1000000);
  await assert.rejects(f.execute(runner), rejected("UNAVAILABLE"));
  assert.equal(f.sends(), 0);
});
