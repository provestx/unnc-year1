// Actual executor and budget guard, with local controlled I/O and no provider.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temporary = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-learning-deadline-"),
);
after(() => fs.rmSync(temporary, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const outfile = path.join(temporary, "executor.mjs");
await build({
  stdin: {
    resolveDir: app,
    loader: "ts",
    contents: `export * from "./cloud/model-request-proof.ts";
      export {createSyntheticModelExecutor} from "./cloud/model-execution.ts";
      export {FiniteBudgetGuard,APPROVED_PLATFORM_AI_LIMITS} from "./cloud/intake/budget.ts";
      export * from "./cloud/learning/timing.ts";`,
  },
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(outfile));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const aborted = (signal) =>
  signal.aborted
    ? Promise.resolve()
    : new Promise((resolve) =>
        signal.addEventListener("abort", resolve, { once: true }),
      );

async function fixture(
  t,
  {
    revalidate,
    begin,
    beforeSend,
    read,
    reserve,
    transport,
    settlement,
    finish,
    timeoutMs = 150,
    preflightMs = 1000,
  } = {},
) {
  const logs = [];
  t.mock.method(console, "error", (line) => logs.push(JSON.parse(line)));
  const created = Date.now();
  let clock;
  const now = () => clock ?? Date.now();
  const saved = new Map();
  const store = {
    async read(key) {
      await read?.(key);
      return saved.get(key) ?? null;
    },
    async compareAndSwap(key, previous, next) {
      if ((saved.get(key) ?? null) !== previous) return false;
      saved.set(key, next);
      return true;
    },
  };
  const accountId = crypto.randomUUID();
  const raw = {
    actor: {
      kind: "account",
      accountId,
      dataOwner: accountId,
      username: "SyntheticUser",
      role: "user",
      capabilities: ["own:learning:grade"],
      grantRevision: "synthetic-1",
    },
    purpose: "private_learning_grade",
    operationId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    resource: { kind: "learning_session", id: crypto.randomUUID() },
    templateId: "learning",
    maxOutputTokens: 64,
    source: {
      kind: "text",
      text: "Synthetic source only.",
      originalSha256: "c".repeat(64),
    },
  };
  const expiresAt = new Date(created + 600000).toISOString();
  const authority = api.createSyntheticModelProofAuthority(
    {
      evidenceRef: "synthetic-only",
      modelVersion: "SYNTHETIC",
      priceVersion: "SYNTHETIC",
      checkedAt: new Date(created - 60000).toISOString(),
      expiresAt,
      purposes: [raw.purpose],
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
    [{ id: "learning", purpose: raw.purpose, text: "SYNTHETIC: return JSON." }],
  );
  const prepared = await api.prepareModelRequest(authority, raw, now());
  const quote = api.quoteModelRequest(prepared, now());
  const permit = api.issueModelExecutionPermit(
    quote,
    new Date(created + 120000).toISOString(),
    now(),
  );
  const limits = { ...api.APPROVED_PLATFORM_AI_LIMITS };
  delete limits.timeZone;
  const guard = new api.FiniteBudgetGuard({
    store,
    now: () => new Date(now()),
    policy: {
      ...limits,
      model: "deepseek-flash",
      intakeIds: [],
      resourceScopes: [raw.resource],
      expiresAt,
      maxCalls: 10,
      perCallCostMicros: 1000000,
      maxInputBytes: 256000,
      maxOutputTokens: 64,
    },
  });
  const approve = guard.approveResourceRequest.bind(guard);
  guard.approveResourceRequest = async (input) => {
    const approval = await approve(input);
    await reserve?.();
    return approval;
  };
  let identities = 0,
    sends = 0,
    begins = 0,
    finished;
  const executor = api.createSyntheticModelExecutor({
    store,
    guard,
    now,
    timeoutMs,
    learningPreflightTimeoutMs: preflightMs,
    learningLedger: {
      async begin() {
        begins++;
        await begin?.();
      },
      async beforeSend(_start, signal) {
        await beforeSend?.(signal);
      },
      async finish(result) {
        finished = result;
        await finish?.();
      },
    },
    async revalidate(_request, _actor, signal) {
      await revalidate?.(++identities, signal);
    },
    validateOutput: async (value) => value,
    verifySettlement: settlement ?? (async () => null),
    async transport(...args) {
      sends++;
      if (transport) return transport(...args);
      throw Error("Synthetic transport must never run");
    },
  });
  return {
    execute: (signal) => executor.execute(prepared, quote, permit, { signal }),
    expirePermit() {
      clock = created + 120001;
    },
    get sends() {
      return sends;
    },
    get begins() {
      return begins;
    },
    get finished() {
      return finished;
    },
    get record() {
      return JSON.parse(
        saved.get(`execution.${accountId}.${raw.operationId}`) ?? "null",
      );
    },
    get reservation() {
      return JSON.parse(saved.get("platform-ai-budget") ?? "null")
        ?.reservations[0];
    },
    logs,
  };
}

for (const identity of [1, 2, 3])
  test(`learning deadline stops later I/O at identity check ${identity}`, async (t) => {
    const entered = deferred(),
      release = deferred();
    let phaseSignal,
      laterReads = 0;
    const f = await fixture(t, {
      preflightMs: 100,
      async revalidate(count, signal) {
        if (count !== identity) return;
        phaseSignal = signal;
        entered.resolve();
        await release.promise;
        if (signal.aborted) return;
        laterReads++;
      },
    });
    // Native AbortSignal.timeout is unref'ed in Node; this keeps the test alive.
    const keepAlive = setTimeout(() => {}, 5000);
    t.after(() => clearTimeout(keepAlive));
    const result = assert.rejects(f.execute(), { code: "UNAVAILABLE" });
    await entered.promise;
    await aborted(phaseSignal);
    release.resolve();
    await result;
    assert.equal(laterReads, 0);
    assert.equal(f.sends, 0);
    if (identity === 1) {
      assert.equal(f.record, null);
      assert.equal(f.reservation, undefined);
    } else {
      assert.equal(f.record.failurePhase, "preflight_timeout");
      assert.equal(f.record.state, "unknown");
      assert.equal(f.finished.billing, "unknown");
      assert.equal(f.reservation.state, "unknown");
      assert.equal(f.reservation.reservedCostMicros, 1000000);
      await assert.rejects(f.execute(), { code: "UNAVAILABLE" });
      assert.equal(f.sends, 0);
    }
  });

for (const boundary of ["reserve", "begin"])
  test(`late ${boundary} acknowledgment is recorded unknown without sending`, async (t) => {
    const entered = deferred(),
      release = deferred(),
      caller = new AbortController();
    const f = await fixture(t, {
      [boundary]: async () => {
        entered.resolve();
        await release.promise;
      },
    });
    let returned = false;
    const result = assert
      .rejects(f.execute(caller.signal), { code: "UNAVAILABLE" })
      .then(() => {
        returned = true;
      });
    await entered.promise;
    caller.abort();
    await Promise.resolve();
    assert.equal(returned, false);
    release.resolve();
    await result;
    assert.equal(f.begins, 1);
    assert.equal(f.record.state, "unknown");
    assert.equal(f.finished.billing, "unknown");
    assert.equal(f.reservation.state, "unknown");
    assert.equal(f.reservation.reservedCostMicros, 1000000);
    assert.equal(f.sends, 0);
  });

test("permit expiry is persisted separately from a preflight timeout", async (t) => {
  let f;
  f = await fixture(t, {
    async revalidate(count) {
      if (count === 3) f.expirePermit();
    },
  });
  await assert.rejects(f.execute(), { code: "UNAVAILABLE" });
  assert.equal(f.record.failurePhase, "permit_expiry");
  assert.equal(f.record.state, "unknown");
  assert.equal(f.finished.billing, "unknown");
  assert.equal(f.reservation.state, "unknown");
  assert.equal(f.sends, 0);
  assert.ok(
    f.logs.some(
      (entry) =>
        entry.phase === "permit_expiry" && entry.code === "MODEL_DISABLED",
    ),
  );
});

for (const boundary of ["ledger", "budget-read"])
  test(`cancelled ${boundary} acknowledgment cannot start budget dispatch I/O`, async (t) => {
    const entered = deferred(),
      release = deferred(),
      caller = new AbortController();
    let gateRead = false,
      budgetReads = 0;
    const f = await fixture(t, {
      async beforeSend(signal) {
        assert.equal(signal.aborted, false);
        if (boundary === "budget-read") {
          gateRead = true;
          return;
        }
        entered.resolve();
        await release.promise;
      },
      async read(key) {
        if (key !== "platform-ai-budget") return;
        budgetReads++;
        if (!gateRead) return;
        gateRead = false;
        entered.resolve();
        await release.promise;
      },
    });
    const result = assert.rejects(f.execute(caller.signal), {
      code: "UNAVAILABLE",
    });
    await entered.promise;
    caller.abort();
    await result;
    const readsAtReturn = budgetReads;
    release.resolve();
    await new Promise(setImmediate);
    assert.equal(budgetReads, readsAtReturn);
    assert.equal(f.reservation.dispatchedAt, null);
    assert.equal(f.reservation.state, "unknown");
    assert.equal(f.reservation.reservedCostMicros, 1000000);
    assert.equal(f.sends, 0);
  });

test("executor timings separate provider headers/body/settlement/ledger without changing settled replay", async (t) => {
  let clock = 0;
  const observations = [];
  const f = await fixture(t, {
    timeoutMs: 5000,
    revalidate: async () => {
      clock += 2;
    },
    reserve: async () => {
      clock += 1;
    },
    begin: async () => {
      clock += 3;
    },
    beforeSend: async () => {
      clock += 5;
    },
    finish: async () => {
      clock += 17;
    },
    settlement: async () => {
      clock += 13;
      return {
        currency: "CNY",
        chargedCostMicros: 2016,
        settlementRef: "synthetic-settlement",
      };
    },
    transport: async (_body, _signal, beforeSend) => {
      beforeSend();
      clock += 11;
      const bytes = new TextEncoder().encode(
        JSON.stringify({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: '{"text":"PRIVATE_PROVIDER_OUTPUT_MARKER"}',
              },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 2,
            total_tokens: 1002,
          },
        }),
      );
      return new Response(
        new ReadableStream({
          async pull(controller) {
            await new Promise(setImmediate);
            clock += 7;
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      );
    },
  });
  const run = () =>
    api.withLearningTiming(
      "/api/local/v2/learning/grade",
      crypto.randomUUID(),
      async () => {
        await f.execute();
        return new Response("confirmed");
      },
      { now: () => clock, log: (entry) => observations.push(entry) },
    );
  assert.equal(await (await run()).text(), "confirmed");
  assert.equal(f.finished.billing, "reported");
  assert.equal(f.reservation.state, "consumed");
  for (const [metric, expected] of Object.entries({
    provider_headers: 11,
    provider_body: 7,
    settlement: 13,
    ledger: 17,
  }))
    assert.equal(observations[0].timingsMs[metric], expected, metric);
  assert.ok(observations[0].counts.model_auth >= 1);
  assert.ok(observations[0].counts.model_prepare >= 1);
  assert.ok(observations[0].counts.capture >= 1);
  assert.equal(observations[0].counts.model_budget, 1);
  assert.equal(await (await run()).text(), "confirmed");
  assert.equal(f.sends, 1);
  assert.equal(observations[1].counts.provider_headers, undefined);
  assert.equal(observations[1].counts.settlement, undefined);
  assert.ok(
    !JSON.stringify(observations).includes("PRIVATE_PROVIDER_OUTPUT_MARKER"),
  );
});
