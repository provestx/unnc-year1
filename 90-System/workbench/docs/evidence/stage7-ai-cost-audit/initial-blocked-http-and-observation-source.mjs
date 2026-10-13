// Fixed-candidate audit observations using synthetic responses and disposable D1.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { stage3Fixture, ALICE } from "./fixtures/stage3-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage7-ai-cost-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))("esbuild");
await build({
  stdin: {
    contents: 'export * from "./cloud/grader.ts"; export * from "./cloud/intake/budget.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "modules.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "modules.mjs")));
const mutation = (input) => ({ contractVersion: "unnc-stage2-v1", ...input });
async function json(response, status = 200) {
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value;
}
async function learningSession(f) {
  const upload = await f.upload();
  const confirmed = await json(await f.call(ALICE, "/intake/confirm", {
    method: "POST", input: f.confirmation(upload),
  }));
  const set = await json(await f.call(ALICE,
    "/materials/initial-questions?materialVersionId=" + confirmed.materialVersionId));
  const source = {
    materialVersionId: confirmed.materialVersionId,
    setId: set.setId, setRevision: set.revision,
    questionIds: set.questions.map((q) => q.questionId),
  };
  const opened = await json(await f.call(ALICE, "/learning/open", {
    method: "POST", input: mutation({ operationId: crypto.randomUUID(), source }),
  }));
  await json(await f.call(ALICE, "/learning/answer", {
    method: "POST", input: mutation({ operationId: crypto.randomUUID(),
      sessionId: opened.receipt.sessionId, expectedRevision: opened.receipt.revision,
      questionId: source.questionIds[0], answer: "SYNTHETIC_SOURCE_ONLY" }),
  }));
  const session = (await json(await f.call(ALICE,
    "/learning/session?sessionId=" + opened.receipt.sessionId))).session;
  return mutation({ operationId: crypto.randomUUID(), sessionId: session.sessionId,
    expectedRevision: session.revision });
}

test("actual D1 learning reservation and rehydrated intake guard share the ten-yuan pool across midnight", async (t) => {
  const f = await stage3Fixture(t, { async transport() {
    throw new Error("SYNTHETIC_RESPONSE_LOST");
  } });
  const grade = await learningSession(f);
  const failure = await json(await f.call(ALICE, "/learning/grade", {
    method: "POST", input: grade,
  }), 503);
  assert.equal(failure.error.code, "GRADE_UNCERTAIN");
  const store = new api.D1BudgetStateStore(f.DB);
  const state = JSON.parse(await store.read("platform-ai-budget"));
  assert.equal(state.reservations.length, 1);
  assert.equal(state.reservations[0].state, "unknown");
  const intakeId = crypto.randomUUID();
  const { timeZone, ...limits } = api.APPROVED_PLATFORM_AI_LIMITS;
  assert.equal(timeZone, "Asia/Shanghai");
  const policy = { ...limits, model: "deepseek-flash", intakeIds: [intakeId],
    expiresAt: "2030-01-01T00:00:00.000Z", maxCalls: 1000,
    perCallCostMicros: 1_000_000, maxInputBytes: 256_000, maxOutputTokens: 8192 };
  let clock = new Date(state.reservations[0].reservedAt);
  const makeGuard = () => new api.FiniteBudgetGuard({ policy, store, now: () => clock });
  const request = () => ({ attemptId: crypto.randomUUID(), intakeId,
    budgetStage: "acceptance", model: "deepseek-flash", inputBytes: 500, maxOutputTokens: 100 });
  const reserved = [];
  for (let i = 0; i < 9; i++) {
    const r = request();
    assert.ok(await makeGuard().approveRequest(r));
    reserved.push(r);
  }
  assert.equal(await makeGuard().approveRequest(request()), null);
  const retry = await makeGuard().approveRequest(reserved[0]);
  assert.ok(retry);
  assert.equal(JSON.parse(await store.read(policy.approvalId)).reservations.length, 10);
  clock = new Date(clock.getTime() + 86400000);
  assert.equal(await makeGuard().approveRequest(request()), null);
  assert.equal(f.sendCount, 1);
  const held = JSON.parse(await store.read(policy.approvalId));
  assert.equal(held.reservations.reduce((n, r) => n + r.reservedCostMicros, 0), 10_000_000);
  assert.equal(held.reservations[0].state, "unknown");
});

test("candidate observation: valid grade without usage completes while actual D1 financial state remains unknown", async (t) => {
  const f = await stage3Fixture(t, { async transport(payload) {
    return { output: { schemaVersion: "unnc-private-grade-v1", items: payload.answers.map((answer) => ({
      answerId: answer.answerId, questionId: answer.questionId, verdict: "correct",
      errorKind: "none", feedback: "Synthetic valid feedback.", nextPrompt: "Repeat synthetic marker.",
      sources: payload.source.questions.find((q) => q.questionId === answer.questionId).sources,
    })) } };
  } });
  const grade = await learningSession(f);
  const result = await json(await f.call(ALICE, "/learning/grade", {
    method: "POST", input: grade,
  }));
  assert.equal(result.state, "complete");
  const session = (await json(await f.call(ALICE,
    "/learning/session?sessionId=" + grade.sessionId))).session;
  assert.equal(session.job.state, "complete");
  assert.equal(session.answers[0].grade.verdict, "correct");
  const ledger = await f.DB.prepare("SELECT state,payload FROM private_learning_model_calls").first();
  assert.equal(ledger.state, "unknown");
  assert.equal(JSON.parse(ledger.payload).result.billing, "unknown");
  const pool = JSON.parse((await f.DB.prepare(
    "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'").first()).payload);
  assert.equal(pool.reservations[0].state, "unknown");
  assert.equal(pool.reservations[0].reservedCostMicros, 1_000_000);
  assert.equal(f.sendCount, 1);
});

test("candidate observation: legacy grader rejects unbound credentials but bound synthetic response bypasses strict schema and usage", async () => {
  const env = { GRADER_API_KEY: "SYNTHETIC_NOT_A_CREDENTIAL" };
  const item = { id: "Q1", course: "SYN", question: "Synthetic?", answer: "Synthetic.", state: "answered" };
  const grade = () => api.gradeItem(env, item, undefined, "Synthetic course",
    "Synthetic source.", "2026-10-13");
  await assert.rejects(grade(), { code: "MODEL_DISABLED" });
  let sends = 0;
  api.bindSyntheticModelCompletion(env, async () => {
    sends++;
    return Response.json({ model: "UNEXPECTED_MODEL", choices: [
      { finish_reason: "content_filter", message: { content:
        'wrapper {"verdict":"错误","verdict":"正确","core_error":"false","unexpected":"accepted"} trailer' } },
      { finish_reason: "stop", message: { content: "{}" } },
    ] });
  });
  const result = await grade();
  assert.equal(result.verdict, "正确");
  assert.equal(result.coreError, true);
  assert.equal(result.usage, null);
  assert.equal(sends, 1);
  await assert.rejects(api.gradeItem({ ...env }, item, undefined,
    "Synthetic", "Synthetic", "2026-10-13"), { code: "MODEL_DISABLED" });
});
