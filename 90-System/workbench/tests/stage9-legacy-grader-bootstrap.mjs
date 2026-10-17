// Real reviewed bootstrap/admission and legacy HTTP routes on disposable D1/R2.
// Only the provider HTTP response and static revision are synthetic; no outbound.
import test from "node:test";
import assert from "node:assert/strict";
import {
  bootstrapFixture,
  EMPTY_BUDGET_POOL,
  ALICE,
} from "./phase15-production-bootstrap-helper.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";

test("D1: reviewed open preserves signed admin legacy save/grading and charges one idempotent round", async (t) => {
  const signing = await stage2Api(t, {
    additionalExports: 'export {sessionToken} from "./cloud/handler.ts";',
  });
  let sends = 0;
  const originalFetch = globalThis.fetch;
  const provider = async (url, options) => {
    sends++;
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "manual");
    assert.equal(options.credentials, "omit");
    assert.ok(options.signal instanceof AbortSignal);
    const body = JSON.parse(options.body);
    assert.equal(body.model, "deepseek-flash");
    assert.equal(body.max_tokens, 512);
    assert.equal(body.stream, false);
    assert.deepEqual(body.thinking, { type: "enabled" });
    assert.equal(body.reasoning_effort, "low");
    const { source } = JSON.parse(body.messages[1].content);
    assert.match(source, /Synthetic admin answer/);
    assert.match(source, /Synthetic revision: supply increases/);
    return Response.json({
      model: "deepseek-flash",
      choices: [
        {
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: JSON.stringify({
              verdict: "正确",
              core_error: false,
              substantive: false,
              gaps: "",
              misconceptions: "",
              key_points: ["Synthetic supply increases"],
              knowledge_point: "Synthetic supply",
              basis: "Synthetic revision",
              uncertain: "",
              next_stem: "Synthetic application?",
              next_questions: [],
            }),
          },
        },
      ],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 64,
        total_tokens: 164,
        prompt_cache_hit_tokens: 0,
        prompt_cache_miss_tokens: 100,
        completion_tokens_details: { reasoning_tokens: 0 },
      },
    });
  };
  const f = await bootstrapFixture(t, { model: true, budgetPool: true });
  // The real production transport captures the explicit synthetic HTTP port.
  // Restore process fetch before requests: accidental outbound must fail locally.
  try {
    globalThis.fetch = (url, options) =>
      url === "https://api.deepseek.com/chat/completions"
        ? provider(url, options)
        : originalFetch(url, options);
    f.env.SESSION_SECRET = "SYNTHETIC_LEGACY_SESSION_SECRET";
    f.env.ASSETS = {
      async fetch(request) {
        assert.equal(new URL(request.url).pathname, "/synthetic-revision");
        return new Response("Synthetic revision: supply increases");
      },
    };
    // Seed only disposable fixture data through its captured native test port;
    // every HTTP save/grade below still traverses the installed release fence.
    await f.native
      .prepare("UPDATE workbench_snapshot SET payload=? WHERE id='personal'")
      .bind(
        JSON.stringify({
          today: "2026-10-15",
          importedAt: "2026-10-15T00:00:00Z",
          courses: [
            {
              id: "SYN",
              name: "Synthetic",
              dir: "synthetic",
              mastery: {},
              questions: 1,
            },
          ],
          questions: [
            {
              id: "SYN-W01-RQ01",
              course: "SYN",
              week: "Week01",
              short: "Synthetic supply",
              question: "Synthetic supply?",
              mastery: "未掌握",
              streak: 0,
              last: "2026-10-14",
              next: "2026-10-15",
              active: true,
              due: true,
            },
          ],
          tasks: [],
          sessions: [],
          sync: {},
          fileAssets: {
            "synthetic/Week01/revision.md": { url: "/synthetic-revision" },
          },
        }),
      )
      .run();
    await f.api.registerProductionResourceBootstrap(f.env, f.sourceRevision);
    await f.api.ensureReviewedProductionRuntime(f.env, f.sourceRevision);
  } finally {
    globalThis.fetch = originalFetch;
  }
  t.mock.method(globalThis, "fetch", () => {
    throw Error("UNEXPECTED_OUTBOUND_FORBIDDEN");
  });
  const token = await signing.sessionToken(f.env.SESSION_SECRET, "admin");
  const call = async (route, input, cookie = token) => {
    const response = await f.api.cloudRequest(
      new Request("https://synthetic-bootstrap.invalid" + route, {
        method: "POST",
        headers: {
          Origin: "https://synthetic-bootstrap.invalid",
          Cookie: "__Host-workbench=" + cookie,
          "Content-Type": "application/json",
          "X-Workbench-CSRF": await f.api.tokenHash("csrf:" + cookie),
        },
        body: JSON.stringify(input),
      }),
      f.env,
    );
    return { status: response.status, body: await response.json() };
  };
  const session = {
    id: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    finish: true,
    items: [
      {
        id: "SYN-W01-RQ01",
        course: "SYN",
        week: "Week01",
        question: "Synthetic supply?",
        answer: "Synthetic admin answer",
        state: "answered",
      },
    ],
  };
  const grade = { id: session.id, operationId: crypto.randomUUID() };
  assert.equal((await f.api.maintenanceSnapshot(f.DB)).state, "closed");
  assert.equal((await call("/api/local/sessions", session)).status, 503);
  assert.equal((await call("/api/local/sessions/grade", grade)).status, 503);
  assert.equal(sends, 0);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM cloud_sessions").first()).n,
    0,
  );
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM ai_daily_usage").first()).n,
    0,
  );

  await f.open();
  assert.equal((await f.api.maintenanceSnapshot(f.DB)).state, "open");
  // Native user sessions cannot acquire admin legacy grading by naming a role.
  const denied = await f.api.cloudRequest(
    await f.request(ALICE, "/api/local/sessions/grade", {
      method: "POST",
      input: { ...grade, role: "admin" },
    }),
    f.env,
  );
  assert.equal(denied.status, 403);
  assert.equal(sends, 0);

  const saved = await call("/api/local/sessions", session);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.id, session.id);
  assert.equal(saved.body.status, "awaiting-review");
  const result = await call("/api/local/sessions/grade", grade);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.items.length, 1);
  assert.equal(result.body.items[0].answer, "Synthetic admin answer");
  assert.equal(result.body.items[0].verdict, "正确");
  assert.equal(result.body.items[0].mastery, "掌握");
  assert.equal(result.body.items[0].streak, 1);
  assert.equal(sends, 1);
  const stored = await f.DB.prepare(
    "SELECT s.owner,r.status,r.result FROM cloud_sessions s JOIN cloud_reviews r ON r.session_id=s.id WHERE s.id=?",
  )
    .bind(session.id)
    .first();
  assert.equal(stored.owner, "admin");
  assert.equal(stored.status, "graded");
  assert.deepEqual(JSON.parse(stored.result).items, result.body.items);
  const usage = (
    await f.DB.prepare(
      "SELECT principal_key,attempt_id,purpose,questions,state,charged_cost_micros FROM ai_daily_usage WHERE state!='imported'",
    ).all()
  ).results;
  assert.equal(usage.length, 1);
  assert.equal(usage[0].principal_key, "legacy:admin");
  assert.equal(usage[0].attempt_id, grade.operationId);
  assert.equal(usage[0].purpose, "practice");
  assert.equal(usage[0].questions, 1);
  assert.equal(usage[0].state, "settled");
  assert.equal(usage[0].charged_cost_micros, 25000);
  const replay = await call("/api/local/sessions/grade", grade);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body.items, result.body.items);
  assert.equal(sends, 1);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM ai_daily_usage WHERE state!='imported'",
      ).first()
    ).n,
    1,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'",
      ).first()
    ).payload,
    EMPTY_BUDGET_POOL,
  );
});
