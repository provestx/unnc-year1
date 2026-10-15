// Exercise the real grading handler and SQLite with synthetic assets/model
// responses. Controlled time reproduces an expired claim without a real wait.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-grading-claim-tests-")),
  require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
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
const { cloudRequest, sessionToken, bindSyntheticModelCompletion } =
  await import(pathToFileURL(path.join(temp, "handler.mjs")));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const origin = "https://grading.invalid",
  questionId = "CALC-W03-RQ01",
  revision = "synthetic/Week03/revision.md",
  snapshot = {
    today: "2026-10-09",
    importedAt: "2026-10-09T00:00:00Z",
    courses: [
      {
        id: "CALC",
        name: "Synthetic course",
        dir: "synthetic",
        mastery: {},
        questions: 1,
        files: [],
      },
    ],
    questions: [
      {
        id: questionId,
        course: "CALC",
        week: "Week03",
        short: "Synthetic",
        question: "Explain A.",
        originalQuestion: "Explain A.",
        hasReliableOriginal: true,
        mastery: "未作答",
        streak: 0,
        last: "",
        next: "2026-10-09",
        active: true,
        due: true,
      },
    ],
    tasks: [],
    sessions: [],
    feedback: [],
    sync: {},
    fileAssets: {
      [revision]: {
        url: "/__private/synthetic-revision.md",
        type: "text/markdown",
      },
    },
  };

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function fixture(t) {
  const sql = new DatabaseSync(":memory:"),
    realDate = globalThis.Date,
    realFetch = globalThis.fetch;
  sql.exec(fs.readFileSync(path.join(app, "cloud/schema.sql"), "utf8"));
  sql.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/0002-isolated-account-preview.sql"),
      "utf8",
    ),
  );
  sql.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/0012-ai-daily-usage.sql"),
      "utf8",
    ),
  );
  let clock = realDate.parse("2026-10-09T10:00:00.000Z"),
    firstReadHook = null,
    modelCalls = 0;
  globalThis.Date = class extends realDate {
    constructor(...args) {
      super(...(args.length ? args : [clock]));
    }
    static now() {
      return clock;
    }
  };
  globalThis.fetch = async (url) => {
    assert.match(String(url), /^https:\/\/synthetic-model\.invalid\//);
    modelCalls++;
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
              basis:
                modelCalls === 1 ? "NEWER_CLAIM_REPORT" : "STALE_CLAIM_REPORT",
              uncertain: "",
              next_stem: "Synthetic next question",
              next_questions: [],
            }),
          },
        },
      ],
    });
  };
  // Shared driver supplies D1 batch for the daily usage ledger; only the
  // review read keeps its race hook.
  const driver = sqliteDriver(sql),
    hooked = (statement) => ({
      ...statement,
      bind: (...values) => hooked(statement.bind(...values)),
      async first(column) {
        const row = await statement.first(column);
        if (firstReadHook) {
          const hook = firstReadHook;
          firstReadHook = null;
          await hook();
        }
        return row;
      },
    }),
    db = {
      ...driver,
      prepare: (query) =>
        query === "SELECT * FROM cloud_reviews WHERE session_id=?"
          ? hooked(driver.prepare(query))
          : driver.prepare(query),
    };
  const id = crypto.randomUUID(),
    session = {
      mode: "mastery",
      index: 1,
      label: "Synthetic claim regression",
      items: [
        {
          id: questionId,
          course: "CALC",
          week: "Week03",
          question: "Explain A.",
          answer: "Synthetic answer",
          state: "answered",
        },
      ],
    },
    payload = JSON.stringify(session),
    snapshotPayload = JSON.stringify(snapshot),
    createdAt = new Date().toISOString(),
    env = {
      DB: db,
      SESSION_SECRET: "synthetic-claim-secret",
      ACCOUNTS_ENABLED: "true",
      GRADER_API_KEY: "synthetic-model-key",
      GRADER_BASE_URL: "https://synthetic-model.invalid",
      ASSETS: {
        async fetch() {
          return new Response("Synthetic revision");
        },
      },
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
  sql
    .prepare("INSERT INTO workbench_snapshot(id,payload) VALUES('personal',?)")
    .run(snapshotPayload);
  // Explicit empty synthetic legacy budget; production missing state remains closed.
  sql.prepare("INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)").run(
    "stage2-budget:platform-ai-budget",
    JSON.stringify({
      schemaVersion: "platform-ai-budget-v2",
      policyHash: "a".repeat(64),
      revision: 0,
      reservations: [],
    }),
  );
  sql
    .prepare(
      "INSERT INTO cloud_sessions(id,owner,created_at,updated_at,status,payload) VALUES(?,'admin',?,?,'awaiting-review',?)",
    )
    .run(id, createdAt, createdAt, payload);
  t.after(() => {
    globalThis.Date = realDate;
    globalThis.fetch = realFetch;
    sql.close();
  });
  return {
    env,
    id,
    sql,
    advance(ms) {
      clock += ms;
    },
    get modelCalls() {
      return modelCalls;
    },
    holdNextRead(hook) {
      firstReadHook = hook;
    },
    row() {
      return sql
        .prepare("SELECT * FROM cloud_reviews WHERE session_id=?")
        .get(id);
    },
    assertLearningUnchanged() {
      assert.equal(
        sql
          .prepare("SELECT payload FROM workbench_snapshot WHERE id='personal'")
          .get().payload,
        snapshotPayload,
      );
      assert.equal(
        sql.prepare("SELECT payload FROM cloud_sessions WHERE id=?").get(id)
          .payload,
        payload,
      );
      assert.equal(
        sql.prepare("SELECT count(*) n FROM recall_followups").get().n,
        0,
      );
      assert.equal(sql.prepare("SELECT count(*) n FROM cloud_sync").get().n, 0);
    },
    async grade() {
      const cookie =
          "__Host-workbench=" +
          (await sessionToken(env.SESSION_SECRET, "admin")),
        response = await cloudRequest(
          new Request(origin + "/api/local/sessions/grade", {
            method: "POST",
            headers: {
              Origin: origin,
              Cookie: cookie,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ id }),
          }),
          env,
        );
      return { status: response.status, body: await response.json() };
    },
  };
}

for (const outcome of ["success", "failure"]) {
  test(
    `迟到的${outcome === "success" ? "成功" : "失败"}批改保留新 claim 的完整结果并返回最新 Review`,
    { timeout: 5000 },
    async (t) => {
      const f = fixture(t),
        entered = deferred(),
        release = deferred();
      let assetCalls = 0;
      f.env.ASSETS.fetch = async () => {
        assetCalls++;
        if (assetCalls === 1) {
          entered.resolve();
          await release.promise;
          if (outcome === "failure")
            throw new Error("synthetic stale asset failure");
        }
        return new Response("Synthetic revision");
      };
      const staleRequest = f.grade();
      try {
        await entered.promise;
        const oldStartedAt = f.row().started_at;
        f.advance(300001);
        const newer = await f.grade(),
          newerRow = f.row();
        assert.equal(newer.status, 200);
        assert.equal(newerRow.status, "graded");
        assert.notEqual(newerRow.started_at, oldStartedAt);
        assert.equal(newer.body.items[0].basis, "NEWER_CLAIM_REPORT");
        release.resolve();
        const stale = await staleRequest;
        assert.deepEqual(f.row(), newerRow, "迟到写回不得改变新结果的任何字段");
        assert.equal(stale.status, 200);
        assert.deepEqual(
          stale.body,
          newer.body,
          "旧请求必须返回新 Review，不得返回旧结果或旧错误",
        );
        assert.equal(assetCalls, 2);
        // The daily ledger treats the stale round as a replay of the same
        // attempt, so it returns the newer review without a second paid call.
        assert.equal(f.modelCalls, 1);
        f.assertLearningUnchanged();
      } finally {
        release.resolve();
        await staleRequest;
      }
    },
  );
}

test(
  "同毫秒失败重试领取不同 claim，重复请求返回当前 grading 且不启动第二次模型",
  { timeout: 5000 },
  async (t) => {
    const f = fixture(t),
      entered = deferred(),
      release = deferred();
    let assetCalls = 0;
    f.env.ASSETS.fetch = async () => {
      assetCalls++;
      if (assetCalls === 1) throw new Error("synthetic first failure");
      entered.resolve();
      await release.promise;
      return new Response("Synthetic revision");
    };
    const first = await f.grade(),
      old = f.row();
    assert.equal(first.status, 502);
    assert.equal(old.status, "failed");
    const retry = f.grade();
    try {
      await entered.promise;
      const active = f.row();
      assert.ok(
        active.started_at > old.started_at,
        "同毫秒新 claim 时间必须递增",
      );
      const duplicate = await f.grade();
      assert.equal(duplicate.status, 202);
      assert.equal(duplicate.body.status, "grading");
      assert.equal(duplicate.body.startedAt, active.started_at);
      assert.equal(assetCalls, 2);
      assert.equal(f.modelCalls, 0);
      release.resolve();
      const completed = await retry;
      assert.equal(completed.status, 200);
      assert.equal(completed.body.startedAt, active.started_at);
      assert.equal(f.modelCalls, 1);
      f.assertLearningUnchanged();
    } finally {
      release.resolve();
      await retry;
    }
  },
);

test(
  "旧预读在同毫秒新 claim 失败后不能重用 claim，返回可信的最新 failed Review",
  { timeout: 5000 },
  async (t) => {
    const f = fixture(t),
      entered = deferred(),
      release = deferred();
    f.sql
      .prepare(
        "INSERT INTO cloud_reviews(session_id,status,started_at,error) VALUES(?,'failed',?,'synthetic previous failure')",
      )
      .run(f.id, new Date().toISOString());
    f.holdNextRead(async () => {
      entered.resolve();
      await release.promise;
    });
    let assetCalls = 0;
    f.env.ASSETS.fetch = async () => {
      assetCalls++;
      throw new Error("synthetic newer failure");
    };
    const delayed = f.grade();
    try {
      await entered.promise;
      const newer = await f.grade(),
        newerRow = f.row();
      assert.equal(newer.status, 502);
      assert.equal(newerRow.status, "failed");
      assert.equal(newerRow.error, "synthetic newer failure");
      release.resolve();
      const stale = await delayed;
      assert.equal(stale.status, 200);
      assert.equal(stale.body.status, "failed");
      assert.equal(stale.body.startedAt, newerRow.started_at);
      assert.equal(stale.body.error, newerRow.error);
      assert.deepEqual(f.row(), newerRow);
      assert.equal(assetCalls, 1, "旧预读不得再次进入批改");
      assert.equal(f.modelCalls, 0);
      f.assertLearningUnchanged();
    } finally {
      release.resolve();
      await delayed;
    }
  },
);
