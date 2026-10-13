// Synthetic observations and disposable D1 only; no model/network transport.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage7-ai-cost-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/grader.ts"; export * from "./cloud/intake/budget.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "modules.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "modules.mjs")));

test("actual D1 mixed intake/learning reservations share the ten-yuan pool after restart and midnight", async (t) => {
  let externalAttempts = 0;
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic D1')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "stage7-ai-budget-synthetic" },
    d1Persist: false,
    outboundService: () => {
      externalAttempts++;
      throw new Error("OUTBOUND_DISABLED");
    },
  });
  t.after(async () => {
    await mf.dispose();
    assert.equal(externalAttempts, 0);
  });
  const db = await mf.getD1Database("DB");
  await db
    .prepare(
      "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
    )
    .run();
  const store = new api.D1BudgetStateStore(db);
  const intakeId = crypto.randomUUID();
  const resource = { kind: "learning_session", id: crypto.randomUUID() };
  const { timeZone, ...limits } = api.APPROVED_PLATFORM_AI_LIMITS;
  assert.equal(timeZone, "Asia/Shanghai");
  assert.equal(limits.maxDailyCostMicros, 10_000_000);
  assert.equal(limits.maxTotalCostMicros, 100_000_000);
  assert.equal(limits.maxAcceptanceCostMicros, 20_000_000);
  const policy = {
    ...limits,
    model: "deepseek-flash",
    intakeIds: [intakeId],
    resourceScopes: [resource],
    expiresAt: "2030-01-01T00:00:00.000Z",
    maxCalls: 1000,
    perCallCostMicros: 1_000_000,
    maxInputBytes: 256_000,
    maxOutputTokens: 8192,
  };
  let clock = new Date("2026-10-13T15:59:59Z");
  const guard = () =>
    new api.FiniteBudgetGuard({ policy, store, now: () => clock });
  const learning = {
    attemptId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    budgetStage: "acceptance",
    resource,
    ownerId: crypto.randomUUID(),
    payloadHash: "a".repeat(64),
    sourceFingerprint: "b".repeat(64),
    model: "deepseek-flash",
    inputBytes: 500,
    maxOutputTokens: 100,
  };
  const approval = await guard().approveResourceRequest(learning);
  assert.ok(approval);
  const start = {
    attemptId: learning.attemptId,
    operationId: learning.operationId,
    resource,
    ownerId: learning.ownerId,
    payloadHash: learning.payloadHash,
    sourceFingerprint: learning.sourceFingerprint,
    provider: "deepseek",
    model: "deepseek-flash",
    startedAt: clock.toISOString(),
    approvalId: approval.approvalId,
    reservedCostMicros: approval.reservedCostMicros,
  };
  const ledger = guard().wrapResourceLedger({
    async begin() {},
    async finish() {},
  });
  await ledger.begin(start);
  await ledger.beforeSend(start);
  await ledger.finish({
    ...start,
    finishedAt: clock.toISOString(),
    durationMs: 0,
    outcome: "failed",
    code: "UNAVAILABLE",
    billing: "unknown",
    usage: null,
    providerRequestId: null,
  });
  await assert.rejects(ledger.beforeSend(start), { code: "MODEL_DISABLED" });
  await assert.rejects(
    ledger.finish({
      ...start,
      finishedAt: clock.toISOString(),
      durationMs: 0,
      outcome: "failed",
      code: "UNAVAILABLE",
      billing: "not_sent",
      usage: null,
      providerRequestId: null,
    }),
    { code: "IDEMPOTENCY_CONFLICT" },
  );
  const request = () => ({
    attemptId: crypto.randomUUID(),
    intakeId,
    budgetStage: "acceptance",
    model: "deepseek-flash",
    inputBytes: 500,
    maxOutputTokens: 100,
  });
  const reserved = [];
  for (let i = 0; i < 9; i++) {
    const r = request();
    assert.ok(await guard().approveRequest(r));
    reserved.push(r);
  }
  assert.equal(await guard().approveRequest(request()), null);
  assert.ok(await guard().approveRequest(reserved[0]));
  clock = new Date("2026-10-13T16:00:01Z");
  assert.equal(await guard().approveRequest(request()), null);
  const held = JSON.parse(await store.read(policy.approvalId));
  assert.equal(held.reservations.length, 10);
  assert.equal(
    held.reservations.reduce((n, r) => n + r.reservedCostMicros, 0),
    10_000_000,
  );
  assert.equal(held.reservations[0].state, "unknown");
});

test("legacy grader rejects unbound credentials and the previously observed unsafe synthetic response", async () => {
  const env = { GRADER_API_KEY: "SYNTHETIC_NOT_A_CREDENTIAL" };
  const item = {
    id: "Q1",
    course: "SYN",
    question: "Synthetic?",
    answer: "Synthetic.",
    state: "answered",
  };
  const grade = () =>
    api.gradeItem(
      env,
      item,
      undefined,
      "Synthetic course",
      "Synthetic source.",
      "2026-10-13",
    );
  await assert.rejects(grade(), { code: "MODEL_DISABLED" });
  let sends = 0;
  api.bindSyntheticModelCompletion(env, async () => {
    sends++;
    return Response.json({
      model: "UNEXPECTED_MODEL",
      choices: [
        {
          finish_reason: "content_filter",
          message: {
            content:
              'wrapper {"verdict":"错误","verdict":"正确","core_error":"false","unexpected":"accepted"} trailer',
          },
        },
        { finish_reason: "stop", message: { content: "{}" } },
      ],
    });
  });
  const result = await grade().then(
    () => assert.fail("Unsafe model response reached the caller"),
    (error) => error,
  );
  assert.equal(result.code, "UNSAFE_OUTPUT");
  assert.equal(result.verdict, undefined);
  assert.equal(result.coreError, undefined);
  assert.equal(result.usage, undefined);
  assert.equal(sends, 1);
  await assert.rejects(
    api.gradeItem(
      { ...env },
      item,
      undefined,
      "Synthetic",
      "Synthetic",
      "2026-10-13",
    ),
    { code: "MODEL_DISABLED" },
  );
});
