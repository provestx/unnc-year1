// Real account login and legacy HTTP routes on in-memory SQLite. Only revision
// text and the provider response are synthetic; no socket or outbound is used.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";

const origin = "https://synthetic-v2.invalid";
const questionId = "SYN-W01-RQ01";

async function fixture(t) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {sessionRole,sessionToken,digest} from "./cloud/handler.ts";export {accountMode} from "./cloud/accounts.ts";export {bindSyntheticModelCompletion} from "./cloud/model-egress.ts";',
  });
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  for (const file of [
    "schema.sql",
    "migrations/0002-isolated-account-preview.sql",
    "migrations/0012-ai-daily-usage.sql",
  ])
    sql.exec(
      fs.readFileSync(new URL("../cloud/" + file, import.meta.url), "utf8"),
    );
  const DB = sqliteDriver(sql);
  const snapshot = {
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
        id: questionId,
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
  };
  sql
    .prepare("INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)")
    .run("personal", JSON.stringify(snapshot));
  const emptyPool = JSON.stringify({
    schemaVersion: "platform-ai-budget-v2",
    policyHash: "a".repeat(64),
    revision: 0,
    reservations: [],
  });
  sql
    .prepare("INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)")
    .run("stage2-budget:platform-ai-budget", emptyPool);
  let sends = 0;
  let beforeModel;
  const password = "SYNTHETIC_V2_ADMIN_PASSWORD";
  const env = {
    DB,
    ACCOUNTS_ENABLED: "true",
    SESSION_SECRET: "SYNTHETIC_V2_SESSION_SECRET",
    LOGIN_PASSWORD_HASH: await api.digest(password),
    GRADER_API_KEY: "SYNTHETIC_NOT_A_REAL_CREDENTIAL",
    ASSETS: {
      async fetch(request) {
        assert.equal(new URL(request.url).pathname, "/synthetic-revision");
        await beforeModel?.();
        return new Response("Synthetic revision: supply increases");
      },
    },
  };
  t.mock.method(globalThis, "fetch", () => {
    throw Error("UNEXPECTED_OUTBOUND_FORBIDDEN");
  });
  api.bindSyntheticModelCompletion(env, async (body, signal) => {
    sends++;
    assert.equal(signal.aborted, false);
    assert.equal(body.model, "deepseek-flash");
    assert.match(body.messages[1].content, /Synthetic admin answer/);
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
  });
  const form = await api.cloudRequest(new Request(origin + "/auth/login"), env);
  assert.equal(form.status, 200);
  const html = await form.text();
  const csrf = html.match(/name="csrfToken" value="([a-f0-9]+)"/)?.[1];
  assert.ok(csrf);
  const formCookie = form.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const login = await api.cloudRequest(
    new Request(origin + "/auth/login", {
      method: "POST",
      headers: { Origin: origin, Cookie: formCookie },
      body: new URLSearchParams({
        username: "admin",
        password,
        csrfToken: csrf,
      }),
    }),
    env,
  );
  assert.equal(login.status, 303, await login.text());
  let token = login.headers
    .getSetCookie()
    .find((value) => value.startsWith("__Host-workbench="))
    ?.split(";")[0]
    .split("=")[1];
  assert.match(token, /^v2\.[a-f0-9]{64}$/);
  const sessionDigest = await api.tokenHash(token);
  const request = async (route, input) =>
    new Request(origin + route, {
      method: input === undefined ? "GET" : "POST",
      headers: {
        Origin: origin,
        Cookie: "__Host-workbench=" + token,
        "Content-Type": "application/json",
        "X-Workbench-CSRF": await api.tokenHash("csrf:" + token),
      },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    });
  const me = await api.cloudRequest(await request("/auth/me"), env);
  assert.equal(me.status, 200);
  assert.equal((await me.json()).account.role, "admin");
  const call = async (route, input) => {
    const response = await api.cloudRequest(await request(route, input), env);
    return { status: response.status, body: await response.json() };
  };
  const session = {
    id: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    finish: true,
    items: [
      {
        id: questionId,
        course: "SYN",
        week: "Week01",
        question: "Synthetic supply?",
        answer: "Synthetic admin answer",
        state: "answered",
      },
    ],
  };
  return {
    api,
    sql,
    DB,
    env,
    request,
    call,
    session,
    sessionDigest,
    emptyPool,
    grade: { id: session.id, operationId: crypto.randomUUID() },
    sends: () => sends,
    beforeModel: (hook) => {
      beforeModel = hook;
    },
    useLegacyCookie: async () => {
      token = await api.sessionToken(env.SESSION_SECRET);
    },
  };
}

test("SQLite: actual v2 admin login saves and grades legacy practice and replays without a second send", async (t) => {
  const f = await fixture(t);
  const request = await f.request("/api/local/sessions/grade", f.grade);
  assert.equal(await f.api.sessionRole(request, f.env.SESSION_SECRET), null);
  const identity = await f.api.resolveAccountIdentity(
    f.env,
    request,
    f.api.sessionRole,
    { touchSession: false },
  );
  assert.equal(identity.role, "admin");
  assert.equal(identity.id, "legacy:admin");
  const saved = await f.call("/api/local/sessions", f.session);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.status, "awaiting-review");
  const result = await f.call("/api/local/sessions/grade", f.grade);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.items[0].answer, "Synthetic admin answer");
  assert.equal(result.body.items[0].verdict, "正确");
  assert.equal(f.sends(), 1);
  const replay = await f.call("/api/local/sessions/grade", f.grade);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body.items, result.body.items);
  assert.equal(f.sends(), 1);
  const usage = f.sql
    .prepare("SELECT * FROM ai_daily_usage WHERE state!='imported'")
    .all();
  assert.equal(usage.length, 1);
  assert.equal(usage[0].principal_key, "legacy:admin");
  assert.equal(usage[0].state, "settled");
  assert.equal(usage[0].charged_cost_micros, 712);
  assert.equal(
    f.sql
      .prepare(
        "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'",
      )
      .get().payload,
    f.emptyPool,
  );
});

for (const failure of ["revoked", "expired", "demoted", "source-changed"]) {
  test(`SQLite: v2 legacy grading revalidates ${failure} after route authentication and before provider dispatch`, async (t) => {
    const f = await fixture(t);
    assert.equal((await f.call("/api/local/sessions", f.session)).status, 200);
    let changed = false;
    f.beforeModel(() => {
      changed = true;
      if (failure === "revoked")
        f.sql
          .prepare("DELETE FROM auth_sessions WHERE token_hash=?")
          .run(f.sessionDigest);
      if (failure === "expired")
        f.sql
          .prepare("UPDATE auth_sessions SET expires_at=0 WHERE token_hash=?")
          .run(f.sessionDigest);
      if (failure === "demoted")
        f.sql
          .prepare("UPDATE auth_sessions SET role='preview' WHERE token_hash=?")
          .run(f.sessionDigest);
      if (failure === "source-changed")
        f.sql
          .prepare(
            "UPDATE workbench_snapshot SET payload=json_set(payload,'$.changed',1) WHERE id='personal'",
          )
          .run();
    });
    const result = await f.call("/api/local/sessions/grade", f.grade);
    assert.equal(
      changed,
      true,
      "failure is injected after entry authentication",
    );
    assert.equal(result.status, 502);
    assert.equal(result.body.error, "FORBIDDEN");
    assert.equal(f.sends(), 0);
    assert.equal(
      f.sql.prepare("SELECT count(*) n FROM ai_daily_usage").get().n,
      0,
    );
    assert.equal(
      f.sql
        .prepare("SELECT status FROM cloud_reviews WHERE session_id=?")
        .get(f.session.id).status,
      "failed",
    );
  });
}

test("SQLite: ACCOUNTS_ENABLED='false' retains signed-cookie legacy save and grading", async (t) => {
  const f = await fixture(t);
  f.env.ACCOUNTS_ENABLED = "false";
  assert.equal(f.api.accountMode(f.env), false);
  await f.useLegacyCookie();
  assert.equal((await f.call("/api/local/sessions", f.session)).status, 200);
  const result = await f.call("/api/local/sessions/grade", f.grade);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.items[0].verdict, "正确");
  assert.equal(f.sends(), 1);
});
