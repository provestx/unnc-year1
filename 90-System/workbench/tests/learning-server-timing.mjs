// Offline numeric observations only: fake clocks, real SQLite service/routes.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  code,
  setup,
  selection,
  mutation,
  aliceId,
  syntheticGrade,
} from "./stage3-learning-fixture.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-safe-timing-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const outfile = path.join(temp, "timing.mjs");
await build({
  entryPoints: [path.join(app, "cloud/learning/timing.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
});
const { timeLearning, withLearningTiming } = await import(
  pathToFileURL(outfile)
);
const route = "/api/local/v2/learning/answer";
const secret = "PRIVATE_ANSWER_SOURCE_TOKEN_USERNAME_ERROR_MARKER";
const uuid = () => crypto.randomUUID();
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

test("session read and quota read overlap without weakening receipt or result checks", async (t) => {
  const f = await setup(t);
  const opened = await f.service.open(f.alice, {
    operationId: uuid(),
    source: { ...selection, questionIds: ["SYN-Q1"] },
  });
  const events = [];
  const observations = [];
  const pause = () => new Promise((resolve) => setTimeout(resolve, 120));
  const learning = Object.create(f.service);
  learning.readSession = async (...args) => {
    events.push("read-start");
    await pause();
    const result = await f.service.readSession(...args);
    events.push("read-end");
    return result;
  };
  learning.remaining = async (...args) => {
    events.push("quota-start");
    await pause();
    const result = await f.service.remaining(...args);
    events.push("quota-end");
    return result;
  };
  const headers = {
    Cookie: "__Host-workbench=v2." + "1".repeat(64),
    Origin: "https://synthetic.invalid",
    "Content-Type": "application/json",
    "X-Workbench-CSRF": await code.tokenHash("csrf:v2." + "1".repeat(64)),
    "X-Learning-Readback": "session",
    "X-Learning-Execution": "background",
  };
  const adapters = {
    identity: {
      ...f.identity,
      resolve: (request) => f.principal(aliceId, request),
    },
    learning,
    learningBackground: true,
    mutationGuard: async (_request, principal) =>
      f.identity.revalidate(principal),
  };
  const call = async (path, input) => {
    events.length = 0;
    const start = performance.now();
    const response = await code.stage2Request(
      new Request(
        "https://synthetic.invalid/api/local/v2/learning/" + path,
        input
          ? {
              method: "POST",
              headers,
              body: JSON.stringify({
                contractVersion: "unnc-stage2-v1",
                ...input,
              }),
            }
          : { headers },
      ),
      adapters,
    );
    const body = await response.json();
    const elapsedMs = Math.round(performance.now() - start);
    console.log(
      "SYNTHETIC_GRADING_STAGE " + JSON.stringify({ path, elapsedMs, events }),
    );
    observations.push({ path, events: [...events] });
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  };
  const saved = await call("answer", {
    ...mutation(opened),
    questionId: "SYN-Q1",
    answer: "SYNTHETIC_ONLY",
    draft: true,
  });
  assert.equal(saved.session.answers[0].text, "SYNTHETIC_ONLY");
  const queued = await call("grade", mutation(saved.receipt));
  assert.equal(queued.session.job.state, "queued");
  assert.equal(f.counters.sends, 0);
  const modelStart = performance.now();
  await f.service.executeGrade(
    f.alice,
    queued.receipt.sessionId,
    queued.receipt.operationId,
  );
  console.log(
    "SYNTHETIC_MODEL_AND_PERSIST_MS " +
      Math.round(performance.now() - modelStart),
  );
  const report = await call("session?sessionId=" + queued.receipt.sessionId);
  assert.equal(report.session.job.state, "complete");
  assert.ok(report.session.answers[0].grade);
  assert.equal(f.counters.sends, 1);
  for (const observation of observations) {
    if (observation.path === "answer") {
      assert.ok(observation.events.includes("read-end"));
      assert.equal(observation.events.includes("quota-start"), false);
    } else {
      assert.ok(
        observation.events.indexOf("quota-start") >= 0 &&
          observation.events.indexOf("quota-start") <
            observation.events.lastIndexOf("read-end"),
        "quota must start before the independent session read finishes",
      );
    }
  }
});

test("delayed synthetic model is called once and its validated result is persisted before report read", async (t) => {
  let modelStart = 0,
    modelEnd = 0;
  const f = await setup(t, {
    send: async (request) => {
      modelStart = performance.now();
      await new Promise((resolve) => setTimeout(resolve, 500));
      modelEnd = performance.now();
      return {
        output: syntheticGrade(request),
        usage: { inputTokens: 10, outputTokens: 20 },
      };
    },
  });
  const opened = await f.service.open(f.alice, {
    operationId: uuid(),
    source: { ...selection, questionIds: ["SYN-Q1"] },
  });
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened),
    questionId: "SYN-Q1",
    answer: "SYNTHETIC_ONLY",
    draft: true,
  });
  const queued = await f.service.requestGrade(f.alice, mutation(saved));
  const started = performance.now();
  await f.service.executeGrade(f.alice, queued.sessionId, queued.operationId);
  const persisted = performance.now();
  const report = await f.service.readSession(f.alice, queued.sessionId);
  const reportRead = performance.now();
  assert.equal(report.job.state, "complete");
  assert.ok(report.answers[0].grade);
  await f.service.executeGrade(f.alice, queued.sessionId, queued.operationId);
  assert.equal(f.counters.sends, 1);
  console.log(
    "SYNTHETIC_BACKGROUND_STAGES " +
      JSON.stringify({
        preModelMs: Math.round(modelStart - started),
        modelMs: Math.round(modelEnd - modelStart),
        postModelPersistMs: Math.round(persisted - modelEnd),
        reportReadMs: Math.round(reportRead - persisted),
        sends: f.counters.sends,
      }),
  );
});

for (const failedRead of ["session", "quota"]) {
  test(`parallel ${failedRead} failure withholds receipt and exact replay recovers the committed answer`, async (t) => {
    const f = await setup(t);
    const opened = await f.service.open(f.alice, {
      operationId: uuid(),
      source: { ...selection, questionIds: ["SYN-Q1"] },
    });
    const input = {
      ...mutation(opened),
      questionId: "SYN-Q1",
      answer: "SYNTHETIC_REPLAY",
      draft: failedRead === "session",
    };
    let fail = true;
    let sessionReads = 0;
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const learning = Object.create(f.service);
    learning.readSession = async (...args) => {
      sessionReads++;
      await delay(failedRead === "session" ? 60 : 5);
      if (fail && failedRead === "session" && sessionReads > 1)
        throw Error("synthetic read failure");
      return f.service.readSession(...args);
    };
    learning.remaining = async (...args) => {
      await delay(failedRead === "quota" ? 60 : 5);
      if (fail && failedRead === "quota")
        throw Error("synthetic quota failure");
      return f.service.remaining(...args);
    };
    const headers = {
      Cookie: "__Host-workbench=v2." + "1".repeat(64),
      Origin: "https://synthetic.invalid",
      "Content-Type": "application/json",
      "X-Workbench-CSRF": await code.tokenHash("csrf:v2." + "1".repeat(64)),
      "X-Learning-Readback": "session",
    };
    const adapters = {
      identity: {
        ...f.identity,
        resolve: (request) => f.principal(aliceId, request),
      },
      learning,
      mutationGuard: async (_request, principal) =>
        f.identity.revalidate(principal),
    };
    const call = () =>
      code.stage2Request(
        new Request("https://synthetic.invalid/api/local/v2/learning/answer", {
          method: "POST",
          headers,
          body: JSON.stringify({ contractVersion: "unnc-stage2-v1", ...input }),
        }),
        adapters,
      );
    const rejected = await call();
    assert.equal(rejected.status, 503);
    const body = await rejected.json();
    assert.equal(body.session, undefined);
    assert.equal(body.receipt, undefined);
    assert.doesNotMatch(JSON.stringify(body), /SYNTHETIC_REPLAY/);
    const stored = await f.repository.session(aliceId, opened.sessionId);
    assert.equal(stored.answers[0].text, input.answer);
    fail = false;
    const replay = await call();
    assert.equal(replay.status, 200);
    const confirmed = await replay.json();
    assert.equal(confirmed.receipt.operationId, input.operationId);
    assert.equal(confirmed.session.answers[0].text, input.answer);
    assert.equal(confirmed.session.answers.length, 1);
    assert.equal(f.counters.sends, 0);
  });
}

for (const fast of ["session", "quota"]) {
  test(`session revoked after ${fast} completes cannot disclose concurrent response`, async (t) => {
    const f = await setup(t);
    const opened = await f.service.open(f.alice, {
      operationId: uuid(),
      source: { ...selection, questionIds: ["SYN-Q1"] },
    });
    const saved = await f.service.saveAnswer(f.alice, {
      ...mutation(opened),
      questionId: "SYN-Q1",
      answer: "SYNTHETIC_SECRET",
      draft: true,
    });
    const gate = deferred();
    const learning = Object.create(f.service);
    learning.readSession = async (...args) => {
      if (fast !== "session") await gate.promise;
      const result = await f.service.readSession(...args);
      if (fast === "session") {
        await f.revoke();
        gate.resolve();
      }
      return result;
    };
    learning.remaining = async (...args) => {
      if (fast !== "quota") await gate.promise;
      const result = await f.service.remaining(...args);
      if (fast === "quota") {
        await f.revoke();
        gate.resolve();
      }
      return result;
    };
    const adapters = {
      identity: {
        ...f.identity,
        resolve: (request) => f.principal(aliceId, request),
      },
      learning,
    };
    const response = await code.stage2Request(
      new Request(
        "https://synthetic.invalid/api/local/v2/learning/session?sessionId=" +
          saved.sessionId,
        { headers: { Cookie: "__Host-workbench=v2." + "1".repeat(64) } },
      ),
      adapters,
    );
    assert.notEqual(response.status, 200);
    const body = await response.text();
    assert.doesNotMatch(body, /SYNTHETIC_SECRET/);
    assert.equal(JSON.parse(body).session, undefined);
  });
}

test("fake clock attributes inclusive waits and emits only fixed bounded numeric fields", async () => {
  let now = 10;
  const logs = [],
    requestId = uuid();
  const response = await withLearningTiming(
    route,
    requestId,
    async () => {
      await timeLearning("auth", async () => {
        now += 2;
        return secret;
      });
      await timeLearning("save", () =>
        timeLearning("db_write", async () => {
          now += 7;
          return { body: secret };
        }),
      );
      await timeLearning("db_read", async () => {
        now += 3;
      });
      await timeLearning(secret, async () => {
        now += 1;
      });
      return Response.json({ answer: secret });
    },
    { now: () => now, log: (entry) => logs.push(entry) },
  );
  assert.deepEqual(logs, [
    {
      step: "learning_timing",
      route: "answer",
      requestId,
      status: 200,
      outcome: "ok",
      timingsMs: { total: 13, auth: 2, db_read: 3, db_write: 7, save: 7 },
      counts: { auth: 1, db_read: 1, db_write: 1, save: 1 },
      failures: { auth: 0, db_read: 0, db_write: 0, save: 0 },
    },
  ]);
  assert.equal(response.headers.get("X-Workbench-Request-Id"), requestId);
  assert.equal(
    response.headers.get("Server-Timing"),
    "total;dur=13, auth;dur=2, db_read;dur=3, db_write;dur=7, save;dur=7",
  );
  assert.ok(!JSON.stringify(logs).includes(secret));
  assert.equal((await response.json()).answer, secret);
});

test("concurrent request contexts and late acknowledgments cannot mix or amend completed observations", async () => {
  const a = deferred(),
    b = deferred(),
    late = deferred(),
    logs = [];
  let clockA = 0,
    clockB = 100,
    lateWork;
  const first = withLearningTiming(
    route,
    uuid(),
    async () => {
      lateWork = timeLearning("ledger", async () => {
        await late.promise;
        clockA += 99;
      });
      await timeLearning("db_read", async () => {
        await a.promise;
        clockA += 5;
      });
      return new Response("first");
    },
    { now: () => clockA, log: (entry) => logs.push(entry) },
  );
  const second = withLearningTiming(
    "/api/local/v2/learning/grade",
    uuid(),
    async () => {
      await timeLearning("model", async () => {
        await b.promise;
        clockB += 11;
      });
      return new Response("second");
    },
    { now: () => clockB, log: (entry) => logs.push(entry) },
  );
  b.resolve();
  await second;
  a.resolve();
  await first;
  assert.deepEqual(
    logs.map((entry) => entry.timingsMs),
    [
      { total: 11, model: 11 },
      { total: 5, db_read: 5 },
    ],
  );
  const before = JSON.stringify(logs);
  late.resolve();
  await lateWork;
  assert.equal(JSON.stringify(logs), before);
});

test("throw, abort, invalid clock, immutable headers and failed logger preserve business outcomes without reading errors", async () => {
  let getters = 0;
  const error = new Error(secret);
  for (const key of ["code", "status", "message", "stack"])
    Object.defineProperty(error, key, {
      get() {
        getters++;
        throw Error(secret);
      },
    });
  let now = 0;
  const logs = [];
  await assert.rejects(
    withLearningTiming(
      route,
      uuid(),
      async () => {
        await timeLearning("db_write", async () => {
          now += 4;
          throw error;
        });
        return new Response("unreachable");
      },
      { now: () => now, log: (entry) => logs.push(entry) },
    ),
    (observed) => observed === error,
  );
  assert.equal(getters, 0);
  assert.equal(logs[0].status, 500);
  assert.equal(logs[0].failures.db_write, 1);
  assert.ok(!JSON.stringify(logs).includes(secret));
  const controller = new AbortController();
  controller.abort(error);
  const aborted = await withLearningTiming(
    route,
    uuid(),
    async () => {
      try {
        await timeLearning("model", async () => {
          controller.signal.throwIfAborted();
        });
      } catch {
        return new Response("unknown", { status: 503 });
      }
    },
    { log: (entry) => logs.push(entry) },
  );
  assert.equal(aborted.status, 503);
  assert.equal(logs.at(-1).outcome, "error");
  assert.equal(logs.at(-1).failures.model, 1);
  let writes = 0;
  const saved = await withLearningTiming(
    route,
    uuid(),
    async () => {
      await timeLearning("save", async () => {
        writes++;
      });
      return new Response("confirmed");
    },
    {
      now: () => NaN,
      log() {
        throw error;
      },
    },
  );
  assert.equal(await saved.text(), "confirmed");
  assert.equal(writes, 1);
  const frozen = Response.redirect("https://synthetic.invalid");
  assert.equal(
    await withLearningTiming(route, uuid(), async () => frozen, {
      log: (entry) => logs.push(entry),
    }),
    frozen,
  );
  assert.equal(logs.at(-1).status, 302);
  assert.equal(getters, 0);
});

test("unrecognized routes and invalid trace IDs do not collect arbitrary names", async () => {
  const logs = [];
  for (const [pathname, requestId] of [
    [route + secret, uuid()],
    [route, secret],
  ]) {
    const result = await withLearningTiming(
      pathname,
      requestId,
      async () => {
        await timeLearning("model", async () => {});
        return new Response("saved");
      },
      { log: (entry) => logs.push(entry) },
    );
    assert.equal(result.headers.get("Server-Timing"), null);
  }
  assert.deepEqual(logs, []);
});

test("review and identity timing exposes only bounded fixed metrics", async () => {
  for (const routeName of [
    "review-plan",
    "review-preferences",
    "calendar",
    "calendar-provenance",
    "task-deadlines",
    "identity",
    "model-status",
    "courses",
    "monitor",
    "lifecycle",
  ]) {
    let now = 0;
    const logs = [];
    const pathname =
      routeName === "identity"
        ? "/api/local/v2/me"
        : routeName === "model-status"
          ? "/api/local/v2/model-status"
          : routeName === "courses"
            ? "/api/local/v2/courses"
            : routeName === "lifecycle"
              ? "/api/local/v2/materials/lifecycle"
              : `/api/local/v2/learning/${routeName}`;
    const response = await withLearningTiming(
      pathname,
      uuid(),
      async () => {
        await timeLearning("auth", async () => {
          now += 3;
        });
        await timeLearning("db_read", async () => {
          now += 7;
        });
        return Response.json({ value: secret });
      },
      { now: () => now, log: (entry) => logs.push(entry) },
    );
    assert.equal(
      response.headers.get("Server-Timing"),
      "total;dur=10, auth;dur=3, db_read;dur=7",
    );
    assert.equal(logs[0].route, routeName);
    assert.ok(!JSON.stringify(logs).includes(secret));
    assert.equal((await response.json()).value, secret);
  }
});

for (const mode of ["success", "lost-response", "broken-logger"])
  test(`real route ${mode}: saving/replay/UNKNOWN emits safe final timing and never sends twice`, async (t) => {
    const f = await setup(
      t,
      mode === "lost-response"
        ? {
            send() {
              throw Error(secret);
            },
          }
        : {},
    );
    const logs = [];
    t.mock.method(console, "info", (line) => {
      if (mode === "broken-logger") throw Error(secret);
      logs.push(JSON.parse(line));
    });
    const headers = {
      Cookie: "__Host-workbench=v2." + "1".repeat(64),
      Origin: "https://synthetic.invalid",
      "Content-Type": "application/json",
      "X-Workbench-CSRF": await code.tokenHash("csrf:v2." + "1".repeat(64)),
      "X-Learning-Readback": "session",
      "X-Workbench-Request-Id": secret,
    };
    const adapters = {
      identity: {
        ...f.identity,
        resolve: (request) => f.principal(aliceId, request),
      },
      learning: f.service,
      mutationGuard: async (_request, principal) => {
        await f.identity.revalidate(principal);
      },
    };
    const call = (path, input) =>
      code.stage2Request(
        new Request("https://synthetic.invalid/api/local/v2/learning/" + path, {
          method: "POST",
          headers,
          body: JSON.stringify({ contractVersion: "unnc-stage2-v1", ...input }),
        }),
        adapters,
      );
    const openResponse = await call("open", {
      operationId: uuid(),
      source: { ...selection, questionIds: ["SYN-Q1"] },
    });
    const opened = await openResponse.json();
    assert.equal(openResponse.status, 200, JSON.stringify(opened));
    const save = {
      ...mutation(opened.receipt),
      questionId: "SYN-Q1",
      answer: secret,
      draft: true,
    };
    const firstSave = await call("answer", save);
    assert.equal(firstSave.status, 200);
    const saved = await firstSave.json();
    assert.equal(saved.session.answers[0].text, secret);
    assert.deepEqual(
      (await (await call("answer", save)).json()).receipt,
      saved.receipt,
    );
    const grade = mutation(saved.receipt);
    const gradedResponse = await call("grade", grade);
    assert.equal(gradedResponse.status, mode === "lost-response" ? 503 : 200);
    const beforeReplay = f.counters.sends;
    await call("grade", grade);
    assert.equal(f.counters.sends, beforeReplay);
    assert.equal(f.counters.sends, 1);
    assert.equal(f.counters.reserves, 1);
    assert.equal(
      f.counters.settlements[0].state,
      mode === "lost-response" ? "unknown" : "reported",
    );
    if (mode === "broken-logger") {
      assert.deepEqual(logs, []);
      return;
    }
    const gradeLog = logs.find((entry) => entry.route === "grade");
    assert.equal(gradeLog.status, gradedResponse.status);
    for (const metric of [
      "auth",
      "source",
      "db_read",
      "db_write",
      "model",
      "save",
    ])
      assert.ok(gradeLog.counts[metric] >= 1, metric);
    const saveLog = logs.find((entry) => entry.route === "answer");
    assert.ok(saveLog.counts.readback >= 1);
    assert.equal(saveLog.counts.quota ?? 0, 0);
    const serialized =
      JSON.stringify(logs) + gradedResponse.headers.get("Server-Timing");
    for (const marker of [
      secret,
      aliceId,
      save.operationId,
      saved.receipt.sessionId,
      "synthetic_a",
      "v2." + "1".repeat(64),
    ])
      assert.ok(!serialized.includes(marker));
    assert.notEqual(
      gradedResponse.headers.get("X-Workbench-Request-Id"),
      secret,
    );
    assert.equal(
      new Set(logs.map((entry) => entry.requestId)).size,
      logs.length,
    );
  });

test("dashboard and quota GETs start independently and the response waits for both", async (t) => {
  const f = await setup(t);
  const started = deferred(),
    hold = deferred();
  let running = false;
  const learning = Object.create(f.service);
  learning.readMasteryDashboard = async () => {
    running = true;
    await hold.promise;
    return { ready: true };
  };
  learning.remaining = async () => {
    started.resolve(running);
    return null;
  };
  const response = code.stage2Request(
    new Request("https://synthetic.invalid/api/local/v2/learning/dashboard", {
      headers: { Cookie: "__Host-workbench=v2." + "1".repeat(64) },
    }),
    {
      identity: {
        ...f.identity,
        resolve: (request) => f.principal(aliceId, request),
      },
      learning,
      materialLibrary: async () => [],
    },
  );
  let settled = false;
  void response.then(() => {
    settled = true;
  });
  let timeout;
  try {
    const concurrent = await Promise.race([
      started.promise,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error("quota did not start")), 5000);
      }),
    ]);
    assert.equal(concurrent, true);
    assert.equal(settled, false);
  } finally {
    clearTimeout(timeout);
    hold.resolve();
  }
  const r = await response;
  assert.equal(r.status, 200);
  assert.equal((await r.json()).dashboard.ready, true);
});
