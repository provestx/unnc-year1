// S-030 预览账号与仅 admin 答题结果可上云：合成数据集成测试。不连接 D1、Notion 或真实模型。
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-preview-tests-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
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
        b.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
          contents: "export class DurableObject {}",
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
const origin = "https://workbench.invalid",
  qid = "CALC-W03-RQ01",
  notion = "https://app.notion.com/p/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const files = [
  "synthetic/Week03/revision.md",
  "synthetic/Week03/recall-answers.md",
  "synthetic/recall-tracker.md",
  "synthetic/mistakes.md",
  "synthetic/Week03/week03-lecture-01-intro.pdf",
  "90-System/Recall-Reports/2026-10-09-recall-report.pdf",
  "90-System/Notion-Inbox/CALC-W03.md",
  "synthetic/Feedback/essay-v1.md",
  "synthetic/Week03/week03-draft-01-essay.md",
];
const snapshotData = {
  today: "2026-10-09",
  importedAt: "2026-10-08T00:00:00Z",
  courses: [
    {
      id: "CALC",
      name: "synthetic",
      dir: "synthetic",
      mastery: {},
      questions: 1,
      files: files.map((p) => ({
        path: p,
        name: p.split("/").pop(),
        week: "Week03",
        size: 10,
      })),
    },
  ],
  questions: [
    {
      id: qid,
      course: "CALC",
      week: "Week03",
      short: "synthetic",
      question: "解释 A。",
      originalQuestion: "解释 A。",
      hasReliableOriginal: true,
      mastery: "未作答",
      streak: 0,
      last: "",
      next: "2026-10-09",
      active: true,
      due: true,
    },
  ],
  tasks: [
    {
      id: "T-001",
      title: "synthetic task",
      type: "作业",
      due: "2026-10-12 23:59",
      next: "",
      notion,
      course: "CALC",
      optional: false,
      completed: false,
      verified: true,
      overdue: false,
      withinWeek: true,
      changed: false,
    },
  ],
  sessions: [],
  feedback: [
    {
      course: "CALC",
      path: "90-System/Notion-Inbox/CALC-W03.md",
      status: "synced",
      updatedAt: null,
    },
  ],
  sync: {
    notionReadAt: null,
    notionComplete: true,
    notionTotal: 1,
    localAlignedAt: null,
    recordingsCheckedAt: null,
    liveConfigured: false,
    differences: 0,
  },
  previewAssets: {
    "synthetic/Week03/revision.md": {
      url: "/__private/preview/synthetic-knowledge.md",
      type: "text/plain",
      version: "synthetic",
    },
    "synthetic/Week03/week03-lecture-01-intro.pdf": {
      url: "/__private/lecture.pdf",
      type: "application/pdf",
      version: "synthetic",
    },
  },
  fileAssets: Object.fromEntries(
    files.map((p) => [
      p,
      {
        url: "/__private/" + p,
        type: p.endsWith(".pdf")
          ? "application/pdf"
          : "text/markdown;charset=utf-8",
      },
    ]),
  ),
};
let calls = 0,
  assetReads = [],
  modelInputs = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  assert.equal(url, "https://synthetic-model.invalid/chat/completions");
  calls++;
  modelInputs.push(String(options?.body || ""));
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
            key_points: ["synthetic key"],
            knowledge_point: "synthetic",
            basis: "synthetic",
            uncertain: "",
            next_stem: "换个问法解释 A。",
            next_questions: [],
          }),
        },
      },
    ],
  });
};
const baseEnv = {
  DB: db,
  SESSION_SECRET: "synthetic-test-only",
  LOGIN_PASSWORD_HASH: await digest("synthetic-admin"),
  PREVIEW_PASSWORD_HASH: await digest("synthetic-preview"),
  GRADER_API_KEY: "synthetic-test-only",
  GRADER_BASE_URL: "https://model.invalid",
  IMPORT_ROUTINE_TOKEN: "sk-ant-oat01-synthetic",
  ROUTINE_FIRE: {
    idFromName: () => {
      calls++;
      throw new Error("routine must not be called");
    },
    get: () => {
      calls++;
      throw new Error("routine must not be called");
    },
  },
  ASSETS: {
    fetch: async (r) => {
      assetReads.push(new URL(r.url).pathname);
      return new Response("synthetic file");
    },
  },
};
bindSyntheticModelCompletion(baseEnv, async (body, signal) =>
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
const cookieFor = async (role, env = baseEnv) =>
  "__Host-workbench=" + (await sessionToken(env.SESSION_SECRET, role));
async function call(
  route,
  { cookie, method, body, env = baseEnv, headers = {} } = {},
) {
  const init = {
    method: method || (body === undefined ? "GET" : "POST"),
    headers: {
      Origin: origin,
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
  };
  if (body !== undefined)
    init.body =
      typeof body === "string" || body instanceof ReadableStream
        ? body
        : JSON.stringify(body);
  if (body instanceof ReadableStream) init.duplex = "half";
  const r = await cloudRequest(new Request(origin + route, init), env);
  const text = await r.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { status: r.status, text, body: parsed, headers: r.headers };
}
const login = (username, password, env = baseEnv, ip = "198.51.100.1") =>
  call("/auth/login", {
    env,
    body: new URLSearchParams({ username, password }).toString(),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "CF-Connecting-IP": ip,
    },
  });
const counts = () =>
  Object.fromEntries(
    [
      "cloud_sessions",
      "cloud_reviews",
      "task_checks",
      "cloud_sync",
      "recall_followups",
    ].map((t) => [t, sql.prepare(`SELECT count(*) n FROM ${t}`).get().n]),
  );
const SECRET_ANSWER = "SYNTHETIC-ADMIN-ANSWER-TEXT",
  SECRET_GAP = "SYNTHETIC-ADMIN-GAP-TEXT";
beforeEach(() => {
  calls = 0;
  assetReads = [];
  modelInputs = [];
  sql.exec(
    "DELETE FROM cloud_sessions;DELETE FROM cloud_reviews;DELETE FROM task_checks;DELETE FROM cloud_sync;DELETE FROM recall_followups;DELETE FROM login_attempts;DELETE FROM ai_daily_usage;",
  );
  sql
    .prepare(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
    )
    .run("personal", JSON.stringify(snapshotData));
  // Explicit empty synthetic legacy budget; production missing state remains closed.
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
  // 历史 admin（owner=personal）的一轮已批改练习与一条待同步勾选。
  const sid = "22222222-2222-4222-8222-222222222222";
  sql
    .prepare(
      "INSERT INTO cloud_sessions(id,owner,created_at,updated_at,status,payload) VALUES(?,'personal',?,?,'awaiting-review',?)",
    )
    .run(
      sid,
      "2026-10-09T01:00:00Z",
      "2026-10-09T01:00:00Z",
      JSON.stringify({
        workspace: "personal",
        mode: "mastery",
        label: "CALC 掌握检测",
        index: 1,
        items: [
          {
            id: qid,
            question: "解释 A。",
            course: "CALC",
            week: "Week03",
            answer: SECRET_ANSWER,
            state: "answered",
          },
        ],
      }),
    );
  sql
    .prepare(
      "INSERT INTO cloud_reviews(session_id,status,graded_at,result) VALUES(?,'graded',?,?)",
    )
    .run(
      sid,
      "2026-10-09T02:00:00Z",
      JSON.stringify({
        items: [
          {
            id: qid,
            question: "解释 A。",
            answer: SECRET_ANSWER,
            state: "answered",
            verdict: "部分正确",
            coreError: false,
            substantive: false,
            gaps: SECRET_GAP,
            misconceptions: "",
            keyPoints: ["k"],
            knowledgePoint: "k",
            basis: SECRET_GAP,
            uncertain: "",
            nextStem: "解释 A 的条件。",
            masteryBefore: "未作答",
            mastery: "模糊",
            streak: 0,
            last: "2026-10-09",
            next: "2026-10-12",
          },
        ],
      }),
    );
  sql
    .prepare(
      "INSERT INTO task_checks(page_id,task_id,title,notion,checked_at) VALUES(?,?,?,?,?)",
    )
    .run(
      "a".repeat(32),
      "T-001",
      "synthetic task",
      notion,
      "2026-10-09T03:00:00Z",
    );
  sql
    .prepare(
      "INSERT INTO cloud_sync(id,fired_at,session_url,finished_at) VALUES('routine','2026-10-09T04:00:00Z','https://claude.ai/code/session_synthetic','2026-10-09T04:10:00Z')",
    )
    .run();
});
after(() => {
  globalThis.fetch = originalFetch;
  sql.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

test("admin 与 preview 独立登录，签名会话区分角色", async () => {
  const a = await login("admin", "synthetic-admin");
  assert.equal(a.status, 303);
  assert.match(
    a.headers.get("Set-Cookie"),
    /^__Host-workbench=admin\.\d+\.[a-f0-9]{64}; Path=\/; HttpOnly; Secure; SameSite=Strict/,
  );
  const p = await login(
    "preview",
    "synthetic-preview",
    baseEnv,
    "198.51.100.2",
  );
  assert.equal(p.status, 303);
  assert.match(p.headers.get("Set-Cookie"), /^__Host-workbench=preview\./);
});
test("缺少 PREVIEW_PASSWORD_HASH 时 preview 不可登录，admin 正常；错误统一提示；限流仍生效", async () => {
  const env = { ...baseEnv, PREVIEW_PASSWORD_HASH: undefined };
  assert.equal((await login("admin", "synthetic-admin", env)).status, 303);
  const disabled = await login(
      "preview",
      "synthetic-preview",
      env,
      "198.51.100.3",
    ),
    emptyPw = await login("preview", "", env, "198.51.100.3"),
    wrongAdmin = await login(
      "admin",
      "synthetic-preview",
      baseEnv,
      "198.51.100.3",
    ),
    cross = await login("admin", "synthetic-preview", baseEnv, "198.51.100.3"),
    unknown = await login(
      "personal",
      "synthetic-admin",
      baseEnv,
      "198.51.100.3",
    );
  for (const r of [disabled, emptyPw, wrongAdmin, cross, unknown]) {
    assert.equal(r.status, 401);
    assert.equal(r.text, "用户名或密码不正确，请返回重试。");
  }
  const limited = await login(
    "admin",
    "synthetic-admin",
    baseEnv,
    "198.51.100.3",
  );
  assert.equal(limited.status, 429);
  // preview 密码不能登录 admin，admin 密码也不能登录 preview
  assert.equal(
    (await login("preview", "synthetic-admin", baseEnv, "198.51.100.4")).status,
    401,
  );
});
test("篡改、伪造、过期、未知角色的 Cookie 一律拒绝；旧 personal 签名映射为 admin", async () => {
  const preview = await cookieFor("preview"),
    [, exp, sig] = preview.split("=")[1].split(".");
  assert.equal(
    (
      await call("/api/local/data", {
        cookie: `__Host-workbench=admin.${exp}.${sig}`,
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await call("/api/local/data", {
        cookie: `__Host-workbench=preview.${Number(exp) + 1}.${sig}`,
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await call("/api/local/data", {
        cookie: `__Host-workbench=preview.${exp}.${"0".repeat(64)}`,
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await call("/api/local/data", {
        cookie:
          "__Host-workbench=" +
          (await sessionToken(baseEnv.SESSION_SECRET, "owner")),
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await call("/api/local/data", {
        cookie:
          "__Host-workbench=" +
          (await sessionToken(
            baseEnv.SESSION_SECRET,
            "preview",
            Math.floor(Date.now() / 1000) - 1,
          )),
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await call("/api/local/data", {
        cookie:
          "__Host-workbench=" + (await sessionToken("another-secret", "admin")),
      })
    ).status,
    401,
  );
  assert.equal((await call("/api/local/data")).status, 401);
  const legacy = await call("/api/local/data", {
    cookie:
      "__Host-workbench=" +
      (await sessionToken(baseEnv.SESSION_SECRET, "personal")),
  });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.userRole, "admin");
  assert.equal(legacy.body.sessions.length, 1);
});
test("preview 的所有写入、批改、入账、拆题、同步请求在读取请求体前 403，零写库、零模型、零 routine", async () => {
  const cookie = await cookieFor("preview"),
    before = counts(),
    sid = "22222222-2222-4222-8222-222222222222";
  const routes = [
    [
      "/api/local/sessions/drill-answer",
      { id: sid, answer: "preview answer", role: "admin" },
    ],
    [
      "/api/local/sessions",
      {
        mode: "mastery",
        items: [
          {
            id: qid,
            question: "x",
            course: "CALC",
            week: "Week03",
            answer: "preview answer",
            state: "answered",
          },
        ],
        index: 1,
        finish: true,
        role: "admin",
        owner: "personal",
        canSync: true,
      },
    ],
    ["/api/local/sessions/grade", { id: sid, role: "admin" }],
    ["/api/local/sessions/import", { id: sid, owner: "admin" }],
    ["/api/local/questions/split", { id: qid }],
    [
      "/api/local/tasks/save",
      { requestId: crypto.randomUUID(), completed: true, canSync: true },
    ],
    [
      "/api/local/tasks/operations",
      { kind: "create", patch: { title: "forged" } },
    ],
    ["/api/local/tasks/retry", {}],
    ["/api/local/tasks/pull", {}],
    ["/api/local/tasks/sync", {}],
    ["/api/local/tasks/check", { notion, checked: true, canSync: true }],
    ["/api/local/sync", {}],
    ["/api/local/notion-refresh", {}],
    ["/api/local/future-endpoint", {}],
  ];
  for (const [route, body] of routes) {
    let pulled = false;
    const stream = new ReadableStream(
      {
        pull(c) {
          pulled = true;
          c.enqueue(new TextEncoder().encode(JSON.stringify(body)));
          c.close();
        },
      },
      { highWaterMark: 0 },
    );
    const r = await call(route, {
      cookie,
      body: stream,
      headers: { "Content-Type": "application/json", "X-Role": "admin" },
    });
    assert.equal(r.status, 403, route);
    assert.equal(pulled, false, route + " 不得读取请求体");
  }
  for (const method of ["PUT", "PATCH", "DELETE"])
    assert.equal(
      (await call("/api/local/sessions", { cookie, method, body: {} })).status,
      403,
    );
  assert.equal((await call("/", { cookie, body: {} })).status, 403);
  assert.deepEqual(counts(), before);
  assert.equal(calls, 0);
  // 复制 admin 的练习 ID 也不能读取或批改
  assert.equal(
    (await call("/api/local/sessions/grade", { cookie, body: { id: sid } }))
      .status,
    403,
  );
});
test("preview 读取到 admin 当前状态，但不含练习记录、原始回答、批改依据、报告类资料和同步链接", async () => {
  const r = await call("/api/local/data", {
    cookie: await cookieFor("preview"),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.userRole, "preview");
  assert.deepEqual(r.body.sessions, []);
  assert.deepEqual(r.body.feedback, []);
  assert.ok(
    !r.text.includes(SECRET_ANSWER) && !r.text.includes(SECRET_GAP),
    "不得出现 admin 原始回答或批改依据",
  );
  assert.ok(!r.text.includes("session_synthetic"), "不得出现同步会话链接");
  const q = r.body.questions[0];
  assert.equal(q.mastery, "模糊");
  assert.equal(q.next, "2026-10-12");
  assert.equal(q.question, "解释 A 的条件。");
  assert.equal(q.drillEvidence, null);
  assert.equal(q.revisionBasis, null);
  assert.equal(r.body.tasks[0].completed, false);
  assert.equal(Boolean(r.body.tasks[0].webChecked), false);
  assert.equal(r.body.tasks[0].legacyPending, true);
  assert.deepEqual(
    r.body.courses[0].files.map((f) => f.path),
    [
      "synthetic/Week03/revision.md",
      "synthetic/Week03/week03-lecture-01-intro.pdf",
    ],
  );
  const a = await call("/api/local/data", { cookie: await cookieFor("admin") });
  assert.equal(a.body.userRole, "admin");
  assert.equal(a.body.sessions.length, 1);
  assert.ok(!a.text.includes(SECRET_ANSWER));
  assert.equal(a.body.sessions[0].summaryOnly, true);
  const full = await call(
    "/api/local/history/session?id=" + a.body.sessions[0].id,
    { cookie: await cookieFor("admin") },
  );
  assert.ok(full.text.includes(SECRET_ANSWER));
  assert.equal(a.body.courses[0].files.length, files.length);
  assert.equal(
    a.body.cloudSync.url,
    "https://claude.ai/code/session_synthetic",
  );
});
test("资料接口：preview 直接请求作答与报告类资料 403，课件正常；admin 不受影响", async () => {
  const preview = await cookieFor("preview"),
    admin = await cookieFor("admin");
  for (const p of files
    .slice(1)
    .filter((p) => !p.endsWith(".pdf") || /report/.test(p))) {
    const r = await call("/api/local/file?path=" + encodeURIComponent(p), {
      cookie: preview,
    });
    assert.equal(r.status, 403, p);
  }
  assert.equal(
    (
      await call(
        "/api/local/file?path=" +
          encodeURIComponent("synthetic/Week03/RECALL-ANSWERS.md"),
        { cookie: preview },
      )
    ).status,
    403,
  );
  assert.deepEqual(assetReads, []);
  assert.equal(
    (
      await call("/api/local/file?path=" + encodeURIComponent(files[0]), {
        cookie: preview,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call("/api/local/file?path=" + encodeURIComponent(files[4]), {
        cookie: preview,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call("/api/local/file?path=" + encodeURIComponent(files[1]), {
        cookie: admin,
      })
    ).status,
    200,
  );
});
test("admin 回归：新练习归属 admin，旧 personal 练习可见；退役勾选不改记录，未知归属结果不叠加不显示", async () => {
  const admin = await cookieFor("admin");
  const s = await call("/api/local/sessions", {
    cookie: admin,
    body: {
      mode: "mastery",
      items: [
        {
          id: qid,
          question: "解释 A 的条件。",
          course: "CALC",
          week: "Week03",
          answer: "",
          state: "pending",
        },
      ],
      index: 0,
    },
  });
  assert.equal(s.status, 200, s.text);
  assert.equal(
    sql.prepare("SELECT owner FROM cloud_sessions WHERE id=?").get(s.body.id)
      .owner,
    "admin",
  );
  const s2 = await call("/api/local/sessions", {
    cookie: admin,
    body: {
      ...s.body,
      items: s.body.items.map((i) => ({
        ...i,
        answer: "draft",
        state: "answered",
      })),
    },
  });
  assert.equal(s2.status, 200, s2.text);
  assert.equal(
    sql
      .prepare("SELECT count(*) n FROM cloud_sessions WHERE owner='personal'")
      .get().n,
    1,
  );
  assert.equal(
    (
      await call("/api/local/tasks/check", {
        cookie: admin,
        body: { notion, checked: false },
      })
    ).status,
    410,
  );
  assert.equal(counts().task_checks, 1);
  const tasks = (await call("/api/local/data", { cookie: admin })).body.tasks;
  assert.equal(tasks[0].completed, false);
  assert.equal(Boolean(tasks[0].webChecked), false);
  assert.equal(tasks[0].legacyPending, true);
  // 归属不明（非 admin／personal）的批改结果：不显示、不改变掌握度，也不能被唤起入账
  const foreign = "33333333-3333-4333-8333-333333333333";
  sql
    .prepare(
      "INSERT INTO cloud_sessions(id,owner,created_at,updated_at,status,payload) VALUES(?,'preview',?,?,'awaiting-review','{}')",
    )
    .run(foreign, "2026-10-09T05:00:00Z", "2026-10-09T05:00:00Z");
  sql
    .prepare(
      "INSERT INTO cloud_reviews(session_id,status,graded_at,result) VALUES(?,'graded',?,?)",
    )
    .run(
      foreign,
      "2026-10-09T06:00:00Z",
      JSON.stringify({
        items: [
          {
            id: qid,
            verdict: "正确",
            mastery: "掌握",
            streak: 1,
            last: "2026-10-09",
            next: "2026-10-16",
            nextStem: "FOREIGN",
            gaps: "",
            basis: "",
          },
        ],
      }),
    );
  const d = await call("/api/local/data", { cookie: admin });
  assert.equal(d.body.questions[0].mastery, "模糊");
  assert.ok(!d.body.sessions.some((x) => x.id === foreign));
  assert.equal(
    (
      await call("/api/local/sessions/import", {
        cookie: admin,
        body: { id: foreign },
      })
    ).status,
    400,
  );
  assert.equal(calls, 0);
});
test("退出登录清除 Cookie；preview 也能正常退出", async () => {
  const r = await call("/auth/logout", {
    cookie: await cookieFor("preview"),
    body: "",
  });
  assert.equal(r.status, 303);
  assert.match(r.headers.get("Set-Cookie"), /__Host-workbench=; .*Max-Age=0/);
});

test("草稿网络重试保留同一轮：请求查重、连续保存版本和跨页面冲突", async () => {
  const admin = await cookieFor("admin"),
    id = crypto.randomUUID(),
    requestId = crypto.randomUUID();
  const input = {
    id,
    requestId,
    mode: "mastery",
    index: 0,
    items: [{ id: qid, answer: "typed draft", state: "pending" }],
  };
  const first = await call("/api/local/sessions", {
    cookie: admin,
    body: input,
  });
  assert.equal(first.status, 200, first.text);
  const replay = await call("/api/local/sessions", {
    cookie: admin,
    body: input,
  });
  assert.equal(replay.status, 200, replay.text);
  assert.deepEqual(replay.body, first.body);
  assert.equal(
    sql.prepare("SELECT count(*) n FROM cloud_sessions WHERE id=?").get(id).n,
    1,
  );
  const nextInput = {
    ...input,
    requestId: crypto.randomUUID(),
    updatedAt: first.body.updatedAt,
    items: [{ id: qid, answer: "newer draft", state: "pending" }],
  };
  const next = await call("/api/local/sessions", {
    cookie: admin,
    body: nextInput,
  });
  assert.equal(next.status, 200, next.text);
  assert.ok(next.body.updatedAt > first.body.updatedAt);
  const conflict = await call("/api/local/sessions", {
    cookie: admin,
    body: { ...nextInput, requestId: crypto.randomUUID() },
  });
  assert.equal(conflict.status, 400);
  assert.match(conflict.text, /其他页面/);
  const finish = {
    ...nextInput,
    updatedAt: next.body.updatedAt,
    requestId: crypto.randomUUID(),
    finish: true,
  };
  const ended = await call("/api/local/sessions", {
    cookie: admin,
    body: finish,
  });
  assert.equal(ended.status, 200, ended.text);
  assert.deepEqual(
    (await call("/api/local/sessions", { cookie: admin, body: finish })).body,
    ended.body,
  );
  assert.equal(
    (
      await call("/api/local/sessions", {
        cookie: await cookieFor("preview"),
        body: input,
      })
    ).status,
    403,
  );
});

test("preview 本页模型批改：只返回结果，不写 D1、不改变 admin 状态；题干以服务端为准", async () => {
  const preview = await cookieFor("preview"),
    before = counts();
  const r = await call("/api/local/preview/grade", {
    cookie: preview,
    body: {
      mode: "mastery",
      items: [
        {
          id: qid,
          course: "CALC",
          week: "Week03",
          question: "FORGED STEM",
          answer: "preview answer",
          state: "answered",
        },
      ],
      index: 1,
    },
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, "graded");
  assert.equal(r.body.items[0].verdict, "正确");
  assert.equal(r.body.items[0].question, "解释 A。");
  assert.equal(calls, 1);
  assert.ok(
    modelInputs[0].includes("preview answer") &&
      !modelInputs[0].includes("FORGED STEM"),
  );
  assert.deepEqual(counts(), before);
  const d = await call("/api/local/data", { cookie: preview });
  assert.equal(d.body.questions[0].mastery, "模糊");
  assert.equal(d.body.questions[0].next, "2026-10-12");
  // A configured key and copied env do not acquire synthetic execution trust.
  calls = 0;
  const denied = await call("/api/local/preview/grade", {
    cookie: preview,
    env: { ...baseEnv },
    body: {
      mode: "mastery",
      items: [{ id: qid, answer: "unbound answer", state: "answered" }],
    },
  });
  assert.equal(denied.status, 502);
  assert.equal(denied.body.error, "MODEL_DISABLED");
  assert.equal(calls, 0);
  assert.deepEqual(counts(), before);
  // 未作答不调用模型；未知题目拒绝且不调用模型
  calls = 0;
  assert.equal(
    (
      await call("/api/local/preview/grade", {
        cookie: preview,
        env: { ...baseEnv },
        body: {
          mode: "mastery",
          items: [{ id: qid, answer: "", state: "skipped" }],
        },
      })
    ).status,
    200,
  );
  assert.equal(calls, 0);
  assert.equal(
    (
      await call("/api/local/preview/grade", {
        cookie: preview,
        body: {
          mode: "mastery",
          items: [{ id: "CALC-W99-RQ01", answer: "x", state: "answered" }],
        },
      })
    ).status,
    400,
  );
  assert.equal(calls, 0);
  // 未登录 401；admin 不走此接口（404），也不写入
  assert.equal(
    (await call("/api/local/preview/grade", { body: {} })).status,
    401,
  );
  assert.equal(
    (
      await call("/api/local/preview/grade", {
        cookie: await cookieFor("admin"),
        body: {
          mode: "mastery",
          items: [{ id: qid, answer: "x", state: "answered" }],
        },
      })
    ).status,
    404,
  );
  assert.deepEqual(counts(), before);
  // 未配置模型密钥时明确提示
  assert.equal(
    (
      await call("/api/local/preview/grade", {
        cookie: preview,
        env: { ...baseEnv, GRADER_API_KEY: undefined },
        body: {
          mode: "mastery",
          items: [{ id: qid, answer: "x", state: "answered" }],
        },
      })
    ).status,
    503,
  );
});
