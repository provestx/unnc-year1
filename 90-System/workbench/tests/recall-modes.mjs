// Synthetic integration tests. Never connects to D1, Notion, or a real model.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import {
  parseRevisionForQuestion,
  splitNumberedSubquestions,
  canonicalSession,
  effectiveSubquestions,
} from "../lib/recall.mjs";
import { correctReview } from "../lib/review-corrections.mjs";
import { parseChangelogVersion } from "../build/version-plugin.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-recall-tests-"));
const require = createRequire(path.join(app, "package.json"));
const toolRequire = createRequire(require.resolve("wrangler/package.json"));
const { build } = toolRequire("esbuild");
await build({
  stdin: {
    contents:
      'export * from "./cloud/handler.ts"; export {bindSyntheticModelCompletion} from "./cloud/model-egress.ts";',
    resolveDir: app,
    sourcefile: "synthetic-grader-entry.ts",
    loader: "ts",
  },
  outfile: path.join(temp, "handler.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "worker-base",
      setup(b) {
        b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({
          path: "worker-base",
          namespace: "mock",
        }));
        b.onResolve({ filter: /^@noble\/hashes/ }, () => ({
          path: "noble-mock",
          namespace: "mock-noble",
        }));
        b.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
          contents: "export class DurableObject {}",
        }));
        b.onLoad({ filter: /.*/, namespace: "mock-noble" }, () => ({
          contents: `export const scryptAsync = async () => new Uint8Array(); export const hexToBytes = () => new Uint8Array(); export const bytesToHex = () => "";`,
        }));
      },
    },
  ],
});
const { cloudRequest, sessionToken, digest, bindSyntheticModelCompletion } =
  await import(pathToFileURL(path.join(temp, "handler.mjs")));
const sql = new DatabaseSync(":memory:");
sql.exec(fs.readFileSync(path.join(app, "cloud/schema.sql"), "utf8"));
sql.exec(
  fs.readFileSync(
    path.join(app, "cloud/migrations/0012-ai-daily-usage.sql"),
    "utf8",
  ),
);
const db = sqliteDriver(sql);
const id = "CALC-W03-RQ01";
const original = "解释 A、B、C。";
const q = {
  id,
  course: "CALC",
  week: "Week03",
  short: "synthetic",
  question: "1. 解释 B？2. 解释 C？",
  originalQuestion: original,
  hasReliableOriginal: true,
  revisedQuestion: "1. 解释 B？2. 解释 C？",
  revisionBasis: "A 已答对；B/C 漏答",
  drillEvidence: { verdict: "部分正确", gaps: "B/C 漏答", basis: "synthetic" },
  drillQuestions: ["解释 B？", "解释 C？"],
  mastery: "未掌握",
  streak: 0,
  last: "2026-10-08",
  next: "2026-10-09",
  active: true,
  due: true,
};
const data = {
  today: "2026-10-09",
  importedAt: "2026-10-08T00:00:00Z",
  courses: [
    {
      id: "CALC",
      name: "synthetic",
      dir: "synthetic",
      mastery: {},
      questions: 1,
    },
  ],
  questions: [q],
  tasks: [],
  sessions: [],
  sync: {},
  fileAssets: { "synthetic/Week03/revision.md": { url: "/synthetic" } },
  previewAssets: {
    "synthetic/Week03/revision.md": {
      url: "/synthetic-public",
      type: "text/markdown",
      version: "synthetic-reviewed",
    },
  },
};
function reset() {
  sql.exec(
    "DELETE FROM cloud_sessions;DELETE FROM cloud_reviews;DELETE FROM recall_followups;DELETE FROM ai_daily_usage;",
  );
  sql
    .prepare(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
    )
    .run("personal", JSON.stringify(data)); // Explicit empty synthetic legacy budget; production missing state remains closed.
  sql
    .prepare(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
    )
    .run(
      "stage2-budget:platform-ai-budget",
      JSON.stringify({
        schemaVersion: "platform-ai-budget-v2",
        policyHash: "a".repeat(64),
        revision: 0,
        reservations: [],
      }),
    );
}
const env = {
  DB: db,
  SESSION_SECRET: "synthetic-test-only",
  LOGIN_PASSWORD_HASH: await digest("synthetic-test-only"),
  GRADER_API_KEY: "synthetic-test-only",
  GRADER_BASE_URL: "https://model.invalid",
  ASSETS: { fetch: async () => new Response("synthetic revision: A/B/C") },
};
const cookie = "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET));
async function request(route, body, options = {}) {
  const r = await cloudRequest(
    new Request("https://workbench.invalid" + route, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Cookie: cookie,
        Origin: "https://workbench.invalid",
        "Content-Type": "application/json",
        ...options.headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    options.env ?? env,
  );
  return { status: r.status, body: await r.json() };
}
const items = (states = ["pending", "pending"]) =>
  q.drillQuestions.map((question, i) => ({
    id,
    course: q.course,
    week: q.week,
    subIndex: i + 1,
    subTotal: 2,
    question,
    answer: states[i] === "answered" ? "synthetic answer" : "",
    state: states[i],
  }));
let calls = 0,
  modelVerdict = "正确",
  modelQuestions = [],
  modelGate = null,
  modelInputs = [],
  modelFailure = false,
  emptyPoints = false;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  assert.equal(url, "https://synthetic-model.invalid/chat/completions");
  calls++;
  const input = JSON.parse(options.body);
  assert.equal(input.model, "deepseek-flash");
  assert.deepEqual(input.thinking, { type: "enabled" });
  assert.equal(input.max_tokens, 8192);
  assert.equal(input.stream, false);
  assert.equal(input.reasoning_effort, "low");
  modelInputs.push(input);
  if (modelGate) await modelGate;
  if (modelFailure) return new Response("synthetic failure", { status: 502 });
  const generate = input.messages[0].content.includes("你只生成");
  return Response.json({
    model: "deepseek-flash",
    choices: [
      {
        finish_reason: "stop",
        message: {
          content: JSON.stringify(
            generate
              ? { questions: modelQuestions }
              : {
                  verdict: modelVerdict,
                  core_error: false,
                  substantive: false,
                  gaps: "",
                  misconceptions: "",
                  key_points: emptyPoints ? [] : ["synthetic key"],
                  knowledge_point: "synthetic",
                  basis: "synthetic",
                  uncertain: "",
                  next_stem:
                    modelVerdict === "正确" ? "换问法。" : "1. 解释 B？",
                  next_questions: modelVerdict === "正确" ? [] : ["解释 B？"],
                },
          ),
        },
      },
    ],
  });
};
bindSyntheticModelCompletion(env, async (body, signal) =>
  globalThis.fetch("https://synthetic-model.invalid/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer synthetic-test-only",
    },
    body: JSON.stringify(body),
    signal,
  }),
);
after(() => {
  globalThis.fetch = originalFetch;
  sql.close();
  fs.rmSync(temp, { recursive: true, force: true });
});
test("parser preserves multiline, inner parentheses, exact ID and section boundary", () => {
  const text = `## Active recall\n- ${id}：解释 A。\n  比较 B 与 C。\n  - （2026-10-08 修订：（1）解释 B？（2）解释 C？；依据：漏答 B/C）\n- CALC-W03-RQ010：不要误认\n## 反馈\n- ${id}：反馈文字`;
  const p = parseRevisionForQuestion(text, id);
  assert.equal(p.originalQuestion, "解释 A。\n比较 B 与 C。");
  assert.equal(p.latestRevision, "（1）解释 B？（2）解释 C？");
  assert.equal(p.revisionBasis, "漏答 B/C");
  assert.equal(
    parseRevisionForQuestion("## 反馈\n- " + id + "：fake", id)
      .originalQuestion,
    null,
  );
});
test("only sequential numbered, complete subquestions are parsed; decimals rejected", () => {
  for (const text of [
    "1. 解释 B？2. 解释 C？",
    "(1) 解释 B？(2) 解释 C？",
    "（1）解释 B？（2）解释 C？",
    "1、解释 B？2、解释 C？",
  ])
    assert.deepEqual(splitNumberedSubquestions(text), q.drillQuestions);
  for (const text of [
    "比较 1.5 与 2.5 的不同？",
    "1.5 是什么？",
    "2. 解释 B？",
    "1. 解释 B？3. 解释 C？",
  ])
    assert.deepEqual(splitNumberedSubquestions(text), []);
});
test("version ignores comments, backtick and tilde code fences and malformed headings", () => {
  for (const content of [
    "<!-- ## v9.9.9 -->\n",
    "```md\n## v9.9.9\n```\n",
    "~~~\n## v9.9.9\n~~~\n",
    "## v9.9.9.9\n",
  ])
    assert.equal(
      parseChangelogVersion(content + "## v0.3.8 草稿\n## v0.5.1"),
      "v0.3.8",
    );
  assert.equal(parseChangelogVersion(""), "v0.1");
});
test("canonical validation rejects invalid mode, inactive parent, duplicates and forged course/subindex", () => {
  for (const mode of [false, 0, "invalid"])
    assert.throws(() => canonicalSession({ mode, items: items() }, [q]));
  assert.throws(() =>
    canonicalSession({ mode: "drill", items: items() }, [
      { ...q, active: false },
    ]),
  );
  for (const patch of [
    { subIndex: 1 },
    { course: "FORGED" },
    { week: "Week99" },
  ]) {
    const a = items();
    Object.assign(a[1], patch);
    assert.throws(() => canonicalSession({ mode: "drill", items: a }, [q]));
  }
  assert.throws(() =>
    canonicalSession({ mode: "drill", items: items().slice(0, 1) }, [q]),
  );
  const a = [{ id, question: "forged", answer: "answer", state: "answered" }];
  assert.equal(
    canonicalSession({ items: a }, [q]).items[0].question,
    q.question,
  );
  assert.equal(
    canonicalSession({ mode: "mastery", items: a }, [q]).items[0].question,
    original,
  );
  assert.throws(() =>
    canonicalSession({ mode: "mastery", items: a }, [
      { ...q, hasReliableOriginal: false },
    ]),
  );
});
test("existing draft freezes stems and mode even when current question becomes ineligible", () => {
  const draft = canonicalSession({ mode: "drill", items: items() }, [q]);
  const saved = canonicalSession(
    { ...draft, items: items(["answered", "pending"]) },
    [],
    draft,
  );
  assert.equal(saved.items[0].question, "解释 B？");
  assert.throws(() =>
    canonicalSession({ ...draft, mode: undefined }, [q], draft),
  );
  const legacy = canonicalSession(
    { items: [{ id, answer: "", state: "pending" }] },
    [q],
  );
  assert.equal(canonicalSession(legacy, [], legacy).mode, undefined);
});
test("review correction retains original and invalidates stale followups", () => {
  const review = {
    verdict: "部分正确",
    mastery: "模糊",
    nextStem: "旧问题",
    nextQuestions: ["旧问题"],
  };
  correctReview(review, {
    nextStem: "1. 更正后的问题？",
    correctionNote: "correction",
  });
  assert.equal(review.nextQuestions, undefined);
  assert.deepEqual(effectiveSubquestions(review), ["更正后的问题？"]);
  assert.deepEqual(review.cloudOriginal.nextQuestions, ["旧问题"]);
  assert.deepEqual(effectiveSubquestions({ ...review, verdict: "正确" }), []);
});
test("cloud API requires signed existing admin session and matching Origin", async () => {
  reset();
  assert.equal(
    (await request("/api/local/data", undefined, { headers: { Cookie: "" } }))
      .status,
    401,
  );
  assert.equal(
    (
      await request(
        "/api/local/sessions",
        {},
        { headers: { Origin: "https://foreign.invalid" } },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await request("/api/local/data", undefined, {
        headers: { Cookie: "__Host-workbench=preview.9999999999.fake" },
      })
    ).status,
    401,
  );
});
test("cloud canonicalization, mode freeze, stale save and read-only finish", async () => {
  reset();
  const a = {
    mode: "mastery",
    items: [
      {
        id,
        course: "CALC",
        week: "Week03",
        question: "forged",
        answer: "",
        state: "pending",
      },
    ],
  };
  const first = await request("/api/local/sessions", a);
  assert.equal(first.status, 200);
  assert.equal(first.body.items[0].question, original);
  assert.equal(
    (await request("/api/local/sessions", { ...first.body, mode: undefined }))
      .status,
    400,
  );
  assert.equal(
    (
      await request("/api/local/sessions", {
        ...first.body,
        updatedAt: "stale",
      })
    ).status,
    400,
  );
  const races = await Promise.all(
    ["A", "B"].map((answer) =>
      request("/api/local/sessions", {
        ...first.body,
        items: first.body.items.map((i) => ({ ...i, answer })),
      }),
    ),
  );
  assert.deepEqual(races.map((r) => r.status).sort(), [200, 400]);
  const latest = races.find((r) => r.status === 200).body;
  const finish = await request("/api/local/sessions", {
    ...latest,
    finish: true,
  });
  assert.equal(finish.status, 200);
  assert.equal((await request("/api/local/sessions", finish.body)).status, 400);
});
test("wholly unanswered or skipped drill preserves state with zero grading calls", async () => {
  for (const states of [
    ["pending", "pending"],
    ["skipped", "pending"],
    ["skipped", "skipped"],
  ]) {
    reset();
    calls = 0;
    const s = await request("/api/local/sessions", {
      mode: "drill",
      items: items(states),
      finish: true,
    });
    assert.equal(s.status, 200);
    const r = await request(
      "/api/local/sessions/grade",
      { id: s.body.id },
      { env: { ...env } },
    );
    assert.equal(r.status, 200);
    assert.equal(calls, 0);
    assert.equal(r.body.items.length, 1);
    assert.equal(r.body.items[0].verdict, null);
    assert.equal(r.body.items[0].next, q.next);
  }
});
test("partial drill cannot become mastered; skipped question stays in next questions; grading idempotent", async () => {
  reset();
  calls = 0;
  modelVerdict = "正确";
  const s = await request("/api/local/sessions", {
    mode: "drill",
    items: items(["answered", "skipped"]),
    finish: true,
  });
  const r = await request("/api/local/sessions/grade", { id: s.body.id });
  assert.equal(r.status, 200);
  assert.equal(r.body.items.length, 1);
  const result = r.body.items[0];
  assert.equal(result.verdict, "部分正确");
  assert.equal(result.mastery, "模糊");
  assert.equal(result.streak, 0);
  assert.equal(result.substantive, false);
  assert.equal(result.subItems.length, 2);
  assert.ok(result.nextQuestions.includes("解释 C？"));
  assert.equal(result.drillCompleted, false);
  assert.equal(
    (await request("/api/local/sessions/grade", { id: s.body.id })).status,
    200,
  );
  assert.equal(calls, 1);
});
test("all correct drill counts one parent result and one streak; all dont-know forced wrong", async () => {
  for (const unknown of [false, true]) {
    reset();
    calls = 0;
    modelVerdict = "正确";
    const a = items(["answered", "answered"]);
    if (unknown) a.forEach((i) => (i.answer = "不会"));
    const s = await request("/api/local/sessions", {
      mode: "drill",
      items: a,
      finish: true,
    });
    const r = await request("/api/local/sessions/grade", { id: s.body.id });
    assert.equal(r.status, 200);
    assert.equal(calls, unknown ? 0 : 1);
    assert.equal(r.body.items.length, 1);
    assert.equal(r.body.items[0].verdict, unknown ? "错误" : "正确");
    assert.equal(r.body.items[0].streak, unknown ? 0 : 1);
  }
});
for (const mode of ["recall", "drill"]) {
  for (const allUnknown of [false, true]) {
    test(
      `${mode}: ${allUnknown ? "all" : "mixed"} dont-know counts both parents with exact model sends and replay`,
      { timeout: 5000 },
      async () => {
        reset();
        calls = 0;
        modelVerdict = "正确";
        const second = { ...q, id: "CALC-W03-RQ02" };
        const snap = { ...data, questions: [q, second] };
        sql
          .prepare(
            "UPDATE workbench_snapshot SET payload=? WHERE id='personal'",
          )
          .run(JSON.stringify(snap));
        const input =
          mode === "drill"
            ? [
                ...items(["answered", "answered"]).map((item) => ({
                  ...item,
                  answer: "不会",
                })),
                ...items(["answered", "answered"]).map((item) => ({
                  ...item,
                  id: second.id,
                  answer: allUnknown ? "不会" : item.answer,
                })),
              ]
            : [
                { id, answer: "不会", state: "answered" },
                {
                  id: second.id,
                  answer: allUnknown ? "不会" : "Synthetic answer",
                  state: "answered",
                },
              ];
        const saved = await request("/api/local/sessions", {
          ...(mode === "drill" ? { mode } : {}),
          items: input,
          finish: true,
        });
        assert.equal(saved.status, 200);
        const result = await request("/api/local/sessions/grade", {
          id: saved.body.id,
        });
        assert.equal(result.status, 200);
        assert.equal(calls, allUnknown ? 0 : 1);
        assert.deepEqual(
          result.body.items.map((item) => item.verdict),
          ["错误", allUnknown ? "错误" : "正确"],
        );
        const rows = sql
          .prepare("SELECT * FROM ai_daily_usage WHERE purpose='practice'")
          .all();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].questions, 2);
        if (allUnknown) {
          assert.equal(rows[0].reserved_cost_micros, 0);
          assert.equal(rows[0].charged_cost_micros, 0);
          assert.equal(rows[0].sent_at, null);
        }
        assert.equal(
          (await request("/api/local/sessions/grade", { id: saved.body.id }))
            .status,
          200,
        );
        assert.equal(calls, allUnknown ? 0 : 1);
        assert.equal(
          sql
            .prepare(
              "SELECT count(*) n FROM ai_daily_usage WHERE purpose='practice'",
            )
            .get().n,
          1,
        );
      },
    );
  }
}
test("unstructured source generation is cached, concurrent requests reuse claim, malformed result retryable", async () => {
  reset();
  calls = 0;
  const changed = structuredClone(data);
  changed.questions[0].drillQuestions = [];
  changed.questions[0].revisedQuestion = "解释遗漏的 B 和 C。";
  sql
    .prepare("UPDATE workbench_snapshot SET payload=? WHERE id='personal'")
    .run(JSON.stringify(changed));
  let release;
  modelGate = new Promise((r) => (release = r));
  modelQuestions = ["解释 B？", "解释 C？"];
  const first = request("/api/local/questions/split", { id });
  while (calls === 0) await new Promise((r) => setImmediate(r));
  assert.equal(
    (await request("/api/local/questions/split", { id })).status,
    202,
  );
  release();
  assert.equal((await first).status, 200);
  modelGate = null;
  assert.equal(
    (await request("/api/local/questions/split", { id }, { env: { ...env } }))
      .status,
    200,
  );
  assert.equal(calls, 1);
  assert.deepEqual(
    (await request("/api/local/data")).body.questions[0].drillQuestions,
    q.drillQuestions,
  );
  sql.exec("DELETE FROM recall_followups");
  modelQuestions = [""];
  assert.equal(
    (
      await request("/api/local/questions/split", {
        id,
        operationId: crypto.randomUUID(),
      })
    ).status,
    400,
  );
  modelQuestions = ["解释 B？"];
  assert.equal(
    (
      await request("/api/local/questions/split", {
        id,
        operationId: crypto.randomUUID(),
      })
    ).status,
    200,
  );
});

test("cloud saved drill keeps original stems when latest eligibility changes", async () => {
  reset();
  const first = await request("/api/local/sessions", {
    mode: "drill",
    items: items(),
  });
  assert.equal(first.status, 200);
  const changed = structuredClone(data);
  changed.questions[0].mastery = "掌握";
  changed.questions[0].drillQuestions = [];
  sql
    .prepare("UPDATE workbench_snapshot SET payload=? WHERE id='personal'")
    .run(JSON.stringify(changed));
  const resumed = await request("/api/local/sessions", {
    ...first.body,
    items: first.body.items.map((i) => ({ ...i, answer: "still valid draft" })),
  });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.items[0].question, "解释 B？");
  assert.equal(
    (await request("/api/local/sessions", { mode: "drill", items: items() }))
      .status,
    400,
  );
});
test("cloud corrected latest review replaces stale questions; older reviews cannot override fresh snapshot", async () => {
  reset();
  const review = {
    id,
    verdict: "部分正确",
    mastery: "模糊",
    streak: 0,
    last: "2026-10-09",
    next: "2026-10-12",
    nextStem: "1. 更正后的问题？",
    nextQuestions: ["旧问题"],
    gaps: "synthetic",
    misconceptions: "",
    basis: "synthetic",
    correctionNote: "correction",
  };
  sql
    .prepare(
      "INSERT INTO cloud_sessions(id,owner,created_at,updated_at,status,payload) VALUES(?,'personal',?,?,'awaiting-review','{}')",
    )
    .run(
      "11111111-1111-4111-8111-111111111111",
      "2099-10-09T00:00:00Z",
      "2099-10-09T00:00:00Z",
    );
  sql
    .prepare(
      "INSERT INTO cloud_reviews(session_id,status,graded_at,result) VALUES(?,'graded',?,?)",
    )
    .run(
      "11111111-1111-4111-8111-111111111111",
      "2099-10-09T00:00:00Z",
      JSON.stringify({ items: [review] }),
    );
  assert.deepEqual(
    (await request("/api/local/data")).body.questions[0].drillQuestions,
    ["更正后的问题？"],
  );
  const formal = structuredClone(data);
  formal.formalEvents = { [id]: "2026-10-08T12:00:00Z" };
  sql
    .prepare("UPDATE workbench_snapshot SET payload=? WHERE id='personal'")
    .run(JSON.stringify(formal));
  sql
    .prepare("UPDATE cloud_reviews SET graded_at=?")
    .run("2026-10-07T00:00:00Z");
  assert.deepEqual(
    (await request("/api/local/data")).body.questions[0].drillQuestions,
    q.drillQuestions,
  );
});

const guided = () => ({
  mode: "drill",
  drillFlow: "guided-v1",
  items: items(),
  index: 0,
});
const check = (s, answer) =>
  request("/api/local/sessions/drill-answer", {
    // Each explicit synthetic re-answer is a new attempt; replay is tested separately.
    operationId: crypto.randomUUID(),
    id: s.id,
    updatedAt: s.updatedAt,
    answer,
  });
test("guided drill checks one subquestion, stays on it until correct, stores retries and unlocks one step", async () => {
  reset();
  calls = 0;
  modelInputs = [];
  modelVerdict = "错误";
  let s = (await request("/api/local/sessions", guided())).body;
  const wrong = await check(s, "first raw answer");
  assert.equal(wrong.status, 200);
  s = wrong.body;
  assert.equal(s.index, 0);
  assert.equal(s.items[1].answer, "");
  assert.equal(s.items[0].drillAttempts[0].answer, "first raw answer");
  assert.deepEqual(s.items[0].drillAttempts[0].keyPoints, ["synthetic key"]);
  assert.match(modelInputs[0].messages[1].content, /只检查一个精细追问小问/);
  assert.match(modelInputs[0].messages[1].content, /本次题干：解释 B？/);
  assert.ok(!modelInputs[0].messages[1].content.includes("本次题干：解释 C？"));
  assert.equal(
    (
      await request("/api/local/sessions", {
        ...s,
        index: 1,
        advanceDrill: true,
      })
    ).status,
    400,
  );
  modelVerdict = "部分正确";
  s = (await check(s, "partial raw answer")).body;
  assert.equal(s.index, 0);
  assert.equal(
    (
      await request("/api/local/sessions", {
        ...s,
        index: 1,
        advanceDrill: true,
      })
    ).status,
    400,
  );
  modelVerdict = "正确";
  s = (await check(s, "correct raw answer")).body;
  assert.equal(s.index, 0);
  assert.equal(s.items[0].drillAttempts.length, 3);
  assert.equal((await check(s, "correct raw answer")).status, 200);
  assert.equal(calls, 3, "same successful request reuses stored check");
  const changed = structuredClone(s);
  changed.items[0].answer = "modified after check";
  assert.equal(
    (
      await request("/api/local/sessions", {
        ...changed,
        index: 1,
        advanceDrill: true,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request("/api/local/sessions", {
        ...s,
        index: 2,
        advanceDrill: true,
      })
    ).status,
    400,
  );
  const advanced = await request("/api/local/sessions", {
    ...s,
    index: 1,
    advanceDrill: true,
  });
  assert.equal(advanced.status, 200);
  assert.equal(advanced.body.index, 1);
  assert.equal(advanced.body.items[0].drillAttempts.length, 3);
  const summary = (await request("/api/local/data")).body.sessions[0];
  assert.equal(summary.summaryOnly, true);
  assert.equal(summary.items[0].drillAttempts, undefined);
  const reopened = (
    await request("/api/local/history/session?id=" + summary.id)
  ).body.session;
  assert.equal(reopened.index, 1);
  assert.equal(reopened.items[0].drillAttempts[0].answer, "first raw answer");
});
test("client cannot forge guided approval, strip flow, replace prior answers or race the saved draft", async () => {
  reset();
  modelVerdict = "正确";
  const forged = guided();
  forged.items[0].answer = "forged";
  forged.items[0].drillAttempts = [
    { answer: "forged", verdict: "正确", keyPoints: ["forged"] },
  ];
  assert.equal(
    (
      await request("/api/local/sessions", {
        ...forged,
        index: 1,
        advanceDrill: true,
      })
    ).status,
    400,
  );
  let s = (await request("/api/local/sessions", forged)).body;
  assert.equal(s.items[0].drillAttempts, undefined);
  assert.equal(
    (
      await request("/api/local/sessions", {
        ...s,
        drillFlow: undefined,
        index: 1,
        advanceDrill: true,
      })
    ).status,
    400,
  );
  const races = await Promise.all(
    ["one", "two"].map((answer) => check(s, answer)),
  );
  assert.deepEqual(races.map((r) => r.status).sort(), [200, 400]);
  s = races.find((r) => r.status === 200).body;
  assert.equal(s.items[0].drillAttempts.length, 1);
  s = (
    await request("/api/local/sessions", { ...s, index: 1, advanceDrill: true })
  ).body;
  const modified = structuredClone(s);
  modified.items[0].answer = "overwrite original";
  assert.equal((await request("/api/local/sessions", modified)).status, 400);
});
test("dont-know, failed model or missing points never unlock next; retry keeps input and earlier checks", async () => {
  reset();
  modelVerdict = "正确";
  let s = (await request("/api/local/sessions", guided())).body;
  s = (await check(s, "不会")).body;
  assert.equal(s.items[0].drillAttempts[0].verdict, "错误");
  assert.equal(s.index, 0);
  modelFailure = true;
  assert.equal((await check(s, "retry answer")).status, 502);
  modelFailure = false;
  emptyPoints = true;
  assert.equal((await check(s, "retry answer")).status, 502);
  emptyPoints = false;
  const row = JSON.parse(
    sql.prepare("SELECT payload FROM cloud_sessions WHERE id=?").get(s.id)
      .payload,
  );
  assert.equal(row.items[0].drillAttempts.length, 1);
  assert.equal(row.items[0].answer, "不会");
  s = (await check(s, "retry answer")).body;
  assert.equal(s.items[0].drillAttempts.length, 2);
  assert.equal(s.items[0].drillAttempts[0].answer, "不会");
});
test("guided completion aggregates checks without regrading, promotion, extra streak or substantive errors", async () => {
  reset();
  calls = 0;
  modelVerdict = "正确";
  let s = (await request("/api/local/sessions", guided())).body;
  for (let index = 0; index < 2; index++) {
    s = (await check(s, "correct " + index)).body;
    s = (
      await request("/api/local/sessions", {
        ...s,
        index: index + 1,
        advanceDrill: true,
        finish: index === 1,
      })
    ).body;
  }
  const r = await request(
    "/api/local/sessions/grade",
    { id: s.id },
    { env: { ...env } },
  );
  assert.equal(r.status, 200);
  assert.equal(calls, 2);
  assert.equal(r.body.items.length, 1);
  const result = r.body.items[0];
  assert.equal(result.verdict, "正确");
  assert.equal(result.guidedPractice, true);
  assert.equal(result.drillCompleted, true);
  assert.equal(result.substantive, false);
  assert.equal(result.mastery, q.mastery);
  assert.equal(result.streak, q.streak);
  assert.equal(result.next, q.next);
  assert.equal(result.last, q.last);
  const live = (await request("/api/local/data")).body.questions[0];
  assert.equal(live.mastery, q.mastery);
  assert.equal(live.next, q.next);
  assert.deepEqual(live.drillQuestions, q.drillQuestions);
  assert.equal((await check(s, "overwrite finished")).status, 400);
});
test("guided early finish keeps unfinished questions and unsubmitted draft, preserves original schedule", async () => {
  reset();
  modelVerdict = "错误";
  let s = (await request("/api/local/sessions", guided())).body;
  s = (await check(s, "initial wrong")).body;
  s.items[0].answer = "not yet checked";
  s = (await request("/api/local/sessions", { ...s, finish: true })).body;
  const r = (await request("/api/local/sessions/grade", { id: s.id })).body
    .items[0];
  assert.equal(r.drillCompleted, false);
  assert.equal(r.next, q.next);
  assert.equal(r.substantive, false);
  assert.match(r.answer, /initial wrong/);
  assert.match(r.answer, /not yet checked/);
  assert.match(r.gaps, /小问 2/);
});
test("preview step feedback uses canonical prompt, writes nothing, cannot use admin check route", async () => {
  reset();
  modelVerdict = "正确";
  modelInputs = [];
  const before = sql.prepare("SELECT count(*) n FROM cloud_sessions").get().n;
  const payload = guided();
  payload.items[0].answer = "preview own answer";
  payload.items[0].question = "FORGED PROMPT";
  payload.items[0].state = "answered";
  const cookie =
    "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "preview"));
  const r = await request("/api/local/preview/drill-answer", payload, {
    headers: { Cookie: cookie },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.verdict, "正确");
  assert.equal(r.body.answer, "preview own answer");
  assert.match(modelInputs[0].messages[1].content, /本次题干：解释 B？/);
  assert.ok(!modelInputs[0].messages[1].content.includes("FORGED PROMPT"));
  assert.equal(
    sql.prepare("SELECT count(*) n FROM cloud_sessions").get().n,
    before,
  );
  assert.equal(sql.prepare("SELECT count(*) n FROM cloud_reviews").get().n, 0);
  assert.equal(
    (
      await request(
        "/api/local/sessions/drill-answer",
        {},
        { headers: { Cookie: cookie } },
      )
    ).status,
    403,
  );
  assert.equal(
    (await request("/api/local/preview/drill-answer", payload)).status,
    404,
  );
});

test("configured legacy grading rejects an unbound env before any model call", async () => {
  reset();
  calls = 0;
  const sess = await request("/api/local/sessions", {
    mode: "drill",
    items: items(["answered", "answered"]),
    finish: true,
  });
  assert.equal(sess.status, 200);
  const denied = await request(
    "/api/local/sessions/grade",
    { id: sess.body.id },
    { env: { ...env } },
  );
  assert.equal(denied.status, 502);
  assert.equal(denied.body.error, "MODEL_DISABLED");
  assert.equal(calls, 0);
  assert.equal(
    sql
      .prepare("SELECT status FROM cloud_reviews WHERE session_id=?")
      .get(sess.body.id).status,
    "failed",
  );
});

test("unbound admin and preview step checks make zero model calls and preserve drafts", async () => {
  reset();
  calls = 0;
  const sess = (await request("/api/local/sessions", guided())).body;
  const before = sql
    .prepare("SELECT payload,updated_at FROM cloud_sessions WHERE id=?")
    .get(sess.id);
  const denied = await request(
    "/api/local/sessions/drill-answer",
    { id: sess.id, updatedAt: sess.updatedAt, answer: "unbound answer" },
    { env: { ...env } },
  );
  assert.equal(denied.status, 502);
  assert.equal(denied.body.error, "MODEL_DISABLED");
  assert.equal(calls, 0);
  assert.deepEqual(
    sql
      .prepare("SELECT payload,updated_at FROM cloud_sessions WHERE id=?")
      .get(sess.id),
    before,
  );
  const payload = guided();
  payload.items[0].answer = "unbound preview answer";
  payload.items[0].state = "answered";
  const preview =
    "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, "preview"));
  const deniedPreview = await request(
    "/api/local/preview/drill-answer",
    payload,
    { env: { ...env }, headers: { Cookie: preview } },
  );
  assert.equal(deniedPreview.status, 400);
  assert.equal(deniedPreview.body.error, "MODEL_DISABLED");
  assert.equal(calls, 0);
  assert.equal(sql.prepare("SELECT count(*) n FROM cloud_sessions").get().n, 1);
  assert.equal(sql.prepare("SELECT count(*) n FROM cloud_reviews").get().n, 0);
});

test("unbound split generation is denied before its claim while cached questions remain usable", async () => {
  reset();
  calls = 0;
  const changed = structuredClone(data);
  changed.questions[0].drillQuestions = [];
  changed.questions[0].revisedQuestion = "解释遗漏的 B 和 C。";
  sql
    .prepare("UPDATE workbench_snapshot SET payload=? WHERE id='personal'")
    .run(JSON.stringify(changed));
  const unbound = { ...env };
  const denied = await request(
    "/api/local/questions/split",
    { id },
    { env: unbound },
  );
  assert.equal(denied.status, 400);
  assert.equal(denied.body.error, "MODEL_DISABLED");
  assert.equal(calls, 0);
  assert.equal(
    sql.prepare("SELECT count(*) n FROM recall_followups").get().n,
    0,
  );
  modelQuestions = ["解释 B？", "解释 C？"];
  assert.equal(
    (await request("/api/local/questions/split", { id })).status,
    200,
  );
  assert.equal(calls, 1);
  const cached = await request(
    "/api/local/questions/split",
    { id },
    { env: unbound },
  );
  assert.equal(cached.status, 200);
  assert.deepEqual(cached.body.nextQuestions, modelQuestions);
  assert.equal(calls, 1);
});
