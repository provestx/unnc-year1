// Legacy writes are retired. Exercise that boundary on its original SQLite
// fixture and exercise the active claim protocol with two service instances.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  code,
  setup,
  queued,
  mutation,
  syntheticGrade,
} from "./stage3-learning-fixture.mjs";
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
      mode: "recall",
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

test("retired grading returns 410 without acquiring a claim or changing history", async (t) => {
  const f = fixture(t);
  f.sql
    .prepare(
      "INSERT INTO cloud_reviews(session_id,status,started_at,error) VALUES(?,'failed',?,'synthetic previous failure')",
    )
    .run(f.id, new Date().toISOString());
  const history = f.row();
  let reads = 0;
  f.holdNextRead(async () => {
    reads++;
  });
  for (const offset of [0, 300001]) {
    f.advance(offset);
    const result = await f.grade();
    assert.equal(result.status, 410);
    assert.equal(result.body.code, "LEGACY_FEATURE_RETIRED");
    assert.equal(result.body.destination, "/practice/recall");
    assert.deepEqual(f.row(), history);
    f.assertLearningUnchanged();
  }
  assert.equal(reads, 0);
  assert.equal(f.modelCalls, 0);
});

for (const outcome of ["success", "failure"]) {
  test(
    "late grading " +
      outcome +
      " cannot overwrite an explicitly recovered attempt",
    async (t) => {
      const entered = deferred(),
        release = deferred();
      const f = await setup(t, {
        async send(request) {
          entered.resolve();
          await release.promise;
          if (outcome === "failure") throw Error("synthetic late failure");
          return { output: syntheticGrade(request) };
        },
      });
      const {
        receipt: { sessionId, operationId },
      } = await queued(f);
      const pending = f.service.executeGrade(f.alice, sessionId, operationId);
      const other = new code.PrivateLearningService({
        ...f.dependencies,
        repository: f.reopenRepository(),
      });
      await entered.promise;
      try {
        const current = await other.readSession(f.alice, sessionId);
        await other.recoverGrade(f.alice, mutation(current));
        const recovered = await other.readSession(f.alice, sessionId);
        assert.equal(recovered.job.state, "unknown");
        release.resolve();
        await assert.rejects(pending);
        assert.deepEqual(
          await other.readSession(f.alice, sessionId),
          recovered,
        );
        assert.equal(
          (await other.executeGrade(f.alice, sessionId, operationId)).state,
          "unknown",
        );
        assert.equal(f.counters.sends, 1);
        assert.equal(f.counters.reserves, 1);
      } finally {
        release.resolve();
      }
    },
  );
}

test("same-millisecond retry after confirmed non-delivery uses a new attempt and sends once", async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = await setup(t, {
    async send(request) {
      entered.resolve();
      await release.promise;
      return { output: syntheticGrade(request) };
    },
  });
  const {
    receipt: { sessionId, operationId },
  } = await queued(f);
  assert.equal(
    await f.service.rejectQueuedGrade(
      f.alice,
      sessionId,
      operationId,
      "UNAVAILABLE",
    ),
    true,
  );
  const failed = await f.service.readSession(f.alice, sessionId);
  const retry = await f.service.requestGrade(f.alice, mutation(failed));
  const active = await f.service.readSession(f.alice, sessionId);
  assert.equal(active.updatedAt, failed.updatedAt);
  assert.notEqual(active.job.attemptId, failed.job.attemptId);
  const running = f.service.executeGrade(f.alice, sessionId, retry.operationId);
  const other = new code.PrivateLearningService({
    ...f.dependencies,
    repository: f.reopenRepository(),
  });
  await entered.promise;
  try {
    assert.equal(
      (await other.executeGrade(f.alice, sessionId, retry.operationId)).state,
      "running",
    );
    assert.equal(
      await other.rejectQueuedGrade(
        f.alice,
        sessionId,
        operationId,
        "UNAVAILABLE",
      ),
      false,
    );
    release.resolve();
    assert.equal((await running).state, "complete");
    assert.equal(
      (await other.executeGrade(f.alice, sessionId, retry.operationId)).state,
      "complete",
    );
    assert.equal(f.counters.sends, 1);
  } finally {
    release.resolve();
  }
});

test("a stale pre-read cannot claim a replaced job after a second failure in the same millisecond", async (t) => {
  const f = await setup(t),
    {
      receipt: { sessionId, operationId },
    } = await queued(f);
  const repository = f.reopenRepository(),
    read = repository.session.bind(repository);
  const entered = deferred(),
    release = deferred();
  repository.session = async (...args) => {
    const value = await read(...args);
    repository.session = read;
    entered.resolve();
    await release.promise;
    return value;
  };
  const other = new code.PrivateLearningService({
    ...f.dependencies,
    repository,
  });
  const delayed = other.executeGrade(f.alice, sessionId, operationId);
  await entered.promise;
  try {
    assert.equal(
      await f.service.rejectQueuedGrade(
        f.alice,
        sessionId,
        operationId,
        "UNAVAILABLE",
      ),
      true,
    );
    const first = await f.service.readSession(f.alice, sessionId);
    const retry = await f.service.requestGrade(f.alice, mutation(first));
    assert.equal(
      await f.service.rejectQueuedGrade(
        f.alice,
        sessionId,
        retry.operationId,
        "DAY_CHANGED",
      ),
      true,
    );
    const second = await f.service.readSession(f.alice, sessionId);
    assert.equal(second.updatedAt, first.updatedAt);
    assert.equal(second.job.failureCode, "DAY_CHANGED");
    release.resolve();
    await assert.rejects(
      delayed,
      (error) => error.code === "REVISION_CONFLICT",
    );
    assert.deepEqual(await f.service.readSession(f.alice, sessionId), second);
    assert.equal(f.counters.sends, 0);
    assert.equal(f.counters.reserves, 0);
  } finally {
    release.resolve();
  }
});
