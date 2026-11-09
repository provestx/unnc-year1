// SQLite + real service/router, synthetic model output; no paid AI or production.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  setup,
  queued,
  answered,
  code,
  syntheticGrade,
  initialSet,
  materialId,
  selection,
  mutation,
  op,
  aliceId,
  rejects,
} from "./stage3-learning-fixture.mjs";
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "course-monitor-review-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({
  stdin: {
    contents:
      'export * from "./cloud/site-tasks.ts"; export * from "./lib/learning/review.ts";',
    resolveDir: path.resolve(import.meta.dirname, ".."),
    loader: "ts",
  },
  outfile: path.join(temp, "code.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
await build({
  stdin: {
    contents:
      'export * from "./lib/learning/evidence.ts"; export * from "./lib/learning/monitor-view.ts";',
    resolveDir: path.resolve(import.meta.dirname, ".."),
    loader: "ts",
  },
  outfile: path.join(temp, "evidence.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const evidenceCode = import(pathToFileURL(path.join(temp, "evidence.mjs")));
const { saveSiteTask, reviewTime } = await import(
  pathToFileURL(path.join(temp, "code.mjs"))
);
const courseId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const library = [
  {
    materialVersionId: materialId,
    filename: "Synthetic calculus.pdf",
    courseId,
    committedAt: "2026-10-13T00:00:00.000Z",
    contributor: null,
  },
];
test("course monitor reads metadata only for the selected course", async (t) => {
  const f = await fixture(t);
  const calls = [];
  const service = new code.PrivateLearningService({
    ...f.dependencies,
    repository: { ...f.repository, monitoringSessions: async () => [] },
    materials: {
      ...f.dependencies.materials,
      learningSourceMetadata: async (_principal, id) => {
        calls.push(id);
        return null;
      },
    },
  });
  const other = {
    ...library[0],
    materialVersionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    courseId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  };
  const result = await service.readMonitoring(
    f.alice,
    [library[0], other],
    courseId,
  );
  assert.deepEqual(calls, [materialId]);
  assert.deepEqual(
    result.materials.map((m) => m.materialVersionId),
    [materialId],
  );
});
test("monitor starts independent library and session reads together only after authorization", async (t) => {
  const f = await fixture(t);
  const started = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const service = new code.PrivateLearningService({
    ...f.dependencies,
    repository: {
      ...f.repository,
      monitoringSessions: async () => {
        started.push("sessions");
        await gate;
        return [];
      },
    },
  });
  const read = service.readMonitoring(f.alice, async () => {
    started.push("library");
    await gate;
    return [];
  });
  t.after(() => release());
  for (let i = 0; i < 100 && started.length < 2; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(started.sort(), ["library", "sessions"]);
  release();
  assert.deepEqual((await read).materials, []);
  await f.revoke();
  started.length = 0;
  await rejects(
    service.readMonitoring(f.alice, async () => {
      started.push("library");
      return [];
    }),
    "AUTH_REQUIRED",
    401,
  );
  assert.deepEqual(started, []);
});
test("monitor rejects disclosure if authorization is revoked during concurrent reads", async (t) => {
  const f = await fixture(t);
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let started = 0;
  const service = new code.PrivateLearningService({
    ...f.dependencies,
    repository: {
      ...f.repository,
      monitoringSessions: async () => {
        started++;
        await gate;
        return [];
      },
    },
  });
  const read = service.readMonitoring(f.alice, async () => {
    started++;
    await gate;
    return [];
  });
  t.after(() => release());
  for (let i = 0; i < 100 && started < 2; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(started, 2);
  await f.revoke();
  release();
  await rejects(read, "AUTH_REQUIRED", 401);
});
test("monitor fails closed when either parallel read fails or returns another owner", async (t) => {
  const f = await fixture(t);
  const withSessions = (monitoringSessions) =>
    new code.PrivateLearningService({
      ...f.dependencies,
      repository: { ...f.repository, monitoringSessions },
    });
  await assert.rejects(
    withSessions(async () => {
      throw new Error("sessions failed");
    }).readMonitoring(f.alice, async () => []),
    /sessions failed/,
  );
  await assert.rejects(
    withSessions(async () => []).readMonitoring(f.alice, () => {
      throw new Error("library failed");
    }),
    /library failed/,
  );
  await assert.rejects(
    withSessions(async () => {
      throw new Error("sessions failed");
    }).readMonitoring(f.alice, () => {
      throw new Error("library failed");
    }),
  );
  await rejects(
    withSessions(async () => [{ ownerId: "another-owner" }]).readMonitoring(
      f.alice,
      async () => [],
    ),
    "FORBIDDEN",
    403,
  );
  await withSessions(async () => [{ ownerId: "another-owner" }])
    .readMonitoring(f.alice, async () => [])
    .then(
      () => {
        throw new Error("expected denial");
      },
      (error) => {
        assert.equal(error.code, "FORBIDDEN");
        assert.equal(error.reason, "session-owner-mismatch");
      },
    );
});
test("monitor keeps readable owned materials when one source metadata is unavailable", async (t) => {
  const f = await fixture(t);
  const brokenId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const service = new code.PrivateLearningService({
    ...f.dependencies,
    repository: { ...f.repository, monitoringSessions: async () => [] },
    materials: {
      ...f.dependencies.materials,
      learningSourceMetadata: async (_principal, id) => {
        if (id === brokenId)
          throw new code.LearningError(
            "SOURCE_UNAVAILABLE",
            403,
            false,
            false,
            {
              reason: "snapshot-integrity",
            },
          );
        return {
          availability: await f.dependencies.materials.availability(
            f.alice,
            id,
          ),
          initialQuestions: await f.dependencies.materials.initialQuestions(
            f.alice,
            id,
          ),
          qualificationRevision: null,
        };
      },
    },
  });
  const result = await service.readMonitoring(f.alice, [
    library[0],
    {
      ...library[0],
      materialVersionId: brokenId,
      filename: "Broken source.pdf",
    },
  ]);
  const byId = Object.fromEntries(
    result.materials.map((row) => [row.materialVersionId, row]),
  );
  assert.equal(byId[materialId].available, true);
  assert.equal(byId[materialId].title, "Synthetic calculus.pdf");
  assert.equal(byId[brokenId].available, false);
  assert.equal(byId[brokenId].title, "这份资料暂时无法核对");
  assert.equal(byId[brokenId].courseId, null);
  assert.deepEqual(byId[brokenId].evidence, []);
  assert.deepEqual(byId[brokenId].points, []);
  assert.equal(
    JSON.stringify(byId[brokenId]).includes("Broken source.pdf"),
    false,
  );
});
test("monitor does not skip a material whose source metadata is a forbidden owner mismatch", async (t) => {
  const f = await fixture(t);
  const foreignId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const service = new code.PrivateLearningService({
    ...f.dependencies,
    repository: { ...f.repository, monitoringSessions: async () => [] },
    materials: {
      ...f.dependencies.materials,
      learningSourceMetadata: async (_principal, id) => {
        if (id === foreignId)
          throw new code.LearningError("SOURCE_UNAVAILABLE", 403, false, false, {
            reason: "session-owner-mismatch",
          });
        return {
          availability: await f.dependencies.materials.availability(f.alice, id),
          initialQuestions: await f.dependencies.materials.initialQuestions(
            f.alice,
            id,
          ),
          qualificationRevision: null,
        };
      },
    },
  });
  await service
    .readMonitoring(f.alice, [
      library[0],
      {
        ...library[0],
        materialVersionId: foreignId,
        filename: "Foreign owner.pdf",
      },
    ])
    .then(
      (result) => {
        throw new Error(
          "expected denial, got " + JSON.stringify(result.materials),
        );
      },
      (error) => {
        assert.equal(error.code, "FORBIDDEN");
        assert.equal(error.status, 403);
        assert.equal(error.reason, "session-owner-mismatch");
      },
    );
});
test("monitor fails closed when material metadata is forbidden", async (t) => {
  const f = await fixture(t);
  const service = new code.PrivateLearningService({
    ...f.dependencies,
    repository: { ...f.repository, monitoringSessions: async () => [] },
    materials: {
      ...f.dependencies.materials,
      learningSourceMetadata: async () => {
        throw new code.LearningError("FORBIDDEN", 403);
      },
    },
  });
  await rejects(service.readMonitoring(f.alice, library), "FORBIDDEN", 403);
});
const options = [
  {
    afterDays: 1,
    localTime: "19:00",
    durationMinutes: 8,
    reason: "你遗漏了内层导数，明天换时段检查能否独立运用。",
  },
  {
    afterDays: 3,
    localTime: "10:00",
    durationMinutes: 10,
    reason: "间隔三天再检查复合函数求导步骤是否保持完整。",
  },
];
function output(request, review = { options }) {
  const grade = syntheticGrade(request);
  for (const item of grade.items)
    Object.assign(item, {
      verdict: "partial",
      errorKind: "minor",
      report: {
        missingPoints: ["Inner derivative"],
        allPoints: ["Outer derivative", "Inner derivative"],
        review,
      },
    });
  return grade;
}
async function fixture(t, review) {
  const f = await setup(t, {
    send: async (request) => ({
      output: output(request, review),
      usage: { inputTokens: 10, outputTokens: 20 },
    }),
  });
  f.dependencies.materials.learningSourceMetadata = async (
    principal,
    version,
  ) => ({
    availability: await f.dependencies.materials.availability(
      principal,
      version,
    ),
    initialQuestions: await f.dependencies.materials.initialQuestions(
      principal,
      version,
    ),
    qualificationRevision: null,
  });
  return f;
}
async function graded(f) {
  const { receipt } = await queued(f);
  await f.service.executeGrade(f.alice, receipt.sessionId, receipt.operationId);
  return f.service.readSession(f.alice, receipt.sessionId);
}
test("report saves personalized choices in the same single model call and uses server Beijing dates", async (t) => {
  const f = await fixture(t, { options, generatedAt: "2099-01-01T00:00:00Z" });
  const session = await graded(f),
    plan = session.answers[0].grade.report.review;
  assert.equal(f.counters.sends, 1);
  assert.deepEqual(plan.options, options);
  assert.equal(plan.generatedAt, "2026-10-13T00:00:00.000Z");
  assert.equal(reviewTime(plan, 0), "2026-10-14T19:00:00+08:00");
  const input = await f.service.reviewTaskInput(
    f.alice,
    {
      sessionId: session.sessionId,
      answerId: session.answers[0].answerId,
      choice: 0,
    },
    library,
  );
  assert.equal(input.taskInput.patch.start, "2026-10-14 19:00");
  assert.equal(input.taskInput.patch.due, "2026-10-14 19:08");
  assert.equal(input.replayOnly, false);
  assert.equal(f.counters.sends, 1, "choosing a time never dispatches AI");
});
test("invalid optional recommendations preserve normal grading and original answer", async (t) => {
  for (const review of [
    { options: [options[0]] },
    { options: [options[0], { ...options[1], reason: "bad\u202e" }] },
    { options: "bad" },
  ]) {
    const f = await fixture(t, review),
      session = await graded(f);
    assert.equal(session.answers[0].grade.report.review, null);
    assert.equal(session.answers[0].text, "SYNTHETIC_ANSWER_ONLY");
    assert.deepEqual(session.answers[0].grade.report.missingPoints, [
      "Inner derivative",
    ]);
  }
});
test("monitor keeps historical review targets separately while the latest ungraded response is pending", async (t) => {
  const f = await fixture(t),
    session = await graded(f),
    answerId = session.answers[0].answerId;
  f.advance(1);
  const latestReceipt = await answered(f);
  const latest = await f.service.readSession(f.alice, latestReceipt.sessionId);
  const monitor = await f.service.readMonitoring(f.alice, library),
    [point, untested] = monitor.materials[0].points;
  assert.equal(point.state, "pending");
  assert.equal(point.pending, true);
  assert.equal(point.answerId, latest.answers[0].answerId);
  assert.equal(point.sessionId, latest.sessionId);
  assert.deepEqual(point.reviewAnswerIds, [answerId]);
  assert.equal(untested.state, "untested");
  assert.equal(
    JSON.stringify(monitor).includes("SYNTHETIC_ANSWER_ONLY"),
    false,
  );
  assert.equal(f.counters.sends, 1);
});
test("monitor excludes withdrawn/current-source revisions and never substitutes another owner", async (t) => {
  const f = await fixture(t),
    session = await graded(f);
  const other = await f.service.readMonitoring(f.bob, library);
  assert.equal(other.materials[0].points[0].state, "untested");
  await rejects(
    f.service.reviewTaskInput(
      f.bob,
      {
        sessionId: session.sessionId,
        answerId: session.answers[0].answerId,
        choice: 0,
      },
      library,
    ),
    "NOT_FOUND",
  );
  await rejects(
    f.service.reviewSelection(f.bob, session.answers[0].answerId),
    "NOT_FOUND",
  );
  f.source({ ...initialSet, revision: "new-version" });
  assert.equal(
    (await f.service.readMonitoring(f.alice, library)).materials[0].points[0]
      .state,
    "untested",
  );
  f.eligible(false);
  const withdrawn = await f.service.readMonitoring(f.alice, library);
  assert.equal(withdrawn.materials[0].available, false);
  assert.equal(withdrawn.materials[0].points.length, 0);
  await rejects(
    f.service.reviewSelection(f.alice, session.answers[0].answerId),
    "SOURCE_UNAVAILABLE",
  );
});
test("monitor carries a real empty dont-know choice and does not inherit an older grade at an equal timestamp", async (t) => {
  const f = await fixture(t),
    original = await graded(f),
    source = f.counters.sends;
  const receipt = await f.service.saveAnswer(f.alice, {
    ...mutation(original),
    questionId: original.source.questions[0].questionId,
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  const current = await f.service.readSession(f.alice, receipt.sessionId),
    chosen = current.answers.at(-1);
  const monitor = await f.service.readMonitoring(f.alice, library),
    material = monitor.materials[0];
  assert.equal(material.evidence[0].answerId, chosen.answerId);
  assert.equal(material.evidence[0].kind, "dont_know");
  assert.equal(material.evidence[0].verdict, null);
  assert.equal(material.points[0].answerId, chosen.answerId);
  assert.equal(material.points[0].pending, false);
  const { projectMonitorMaterial } = await evidenceCode;
  assert.equal(
    projectMonitorMaterial(material).questions[0].status,
    "dont_know",
  );
  assert.equal(f.counters.sends, source);
  assert.equal(
    JSON.stringify(monitor).includes(original.answers[0].text),
    false,
  );
});
test("clearing a previously graded response keeps its old feedback only in history, not as the current target", async (t) => {
  const f = await fixture(t),
    original = await graded(f);
  const sent = f.counters.sends;
  const receipt = await f.service.saveAnswer(f.alice, {
    ...mutation(original),
    questionId: original.source.questions[0].questionId,
    answer: "",
    answerKind: "text",
    draft: true,
  });
  const monitor = await f.service.readMonitoring(f.alice, library),
    point = monitor.materials[0].points[0];
  assert.equal(point.state, "untested");
  assert.equal(point.pending, false);
  const { projectMonitorMaterial } = await evidenceCode;
  const projected = projectMonitorMaterial(monitor.materials[0]).questions[0];
  assert.equal(projected.status, "unpracticed");
  assert.equal(projected.report, null);
  assert.equal(projected.target, null);
  assert.ok(
    projected.history.some(
      (row) => row.answerId === original.answers[0].answerId,
    ),
  );
  assert.equal(f.counters.sends, sent);
  assert.equal(receipt.sessionId, original.sessionId);
});
test("truncated history marks absent evidence unknown, not untested; a revoked read discloses nothing", async (t) => {
  const f = await fixture(t),
    base = await f.service.readSession(f.alice, (await answered(f)).sessionId);
  const service = new code.PrivateLearningService({
    ...f.dependencies,
    repository: {
      ...f.repository,
      monitoringSessions: async () => Array.from({ length: 100 }, () => base),
    },
  });
  const monitor = await service.readMonitoring(f.alice, library);
  assert.equal(monitor.historyLimited, true);
  assert.equal(monitor.materials[0].points[1].state, "unknown");
  await f.revoke();
  await rejects(
    f.service.readMonitoring(f.alice, library),
    "AUTH_REQUIRED",
    401,
  );
});
test("confirmed scheduling replays after expiry and cannot create an expired or duplicate task", async (t) => {
  const f = await fixture(t),
    session = await graded(f);
  f.sql.exec(
    "CREATE TABLE IF NOT EXISTS workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
  );
  const data = {
    today: "2026-10-13",
    courses: [{ id: courseId, name: "Synthetic calculus", files: [] }],
    tasks: [],
  };
  const scope = { ownerId: aliceId, source: "provided" };
  const request = {
    sessionId: session.sessionId,
    answerId: session.answers[0].answerId,
    choice: 0,
  };
  const first = await f.service.reviewTaskInput(f.alice, request, library);
  const saved = await saveSiteTask({ DB: f.DB }, data, first.taskInput, scope, {
    replayOnly: first.replayOnly,
  });
  assert.equal(saved.operationId, session.answers[0].answerId);
  assert.equal(saved.task.pageId, "site_" + session.answers[0].answerId);
  const replay = await saveSiteTask({ DB: f.DB }, data, first.taskInput, scope);
  assert.equal(replay.task.pageId, saved.task.pageId);
  f.advance(5);
  const expired = await f.service.reviewTaskInput(f.alice, request, library);
  assert.equal(expired.replayOnly, true);
  assert.equal(
    (
      await saveSiteTask({ DB: f.DB }, data, expired.taskInput, scope, {
        replayOnly: true,
      })
    ).task.pageId,
    saved.task.pageId,
  );
  await assert.rejects(
    saveSiteTask(
      { DB: f.DB },
      data,
      { ...first.taskInput, opId: op() },
      scope,
      { replayOnly: true },
    ),
  );
  const changed = await f.service.reviewTaskInput(
    f.alice,
    { ...request, choice: 1 },
    library,
  );
  await assert.rejects(
    saveSiteTask({ DB: f.DB }, data, changed.taskInput, scope),
  );
  assert.equal(f.counters.sends, 1);
  const source = await f.service.reviewSelection(f.alice, request.answerId);
  assert.deepEqual(source, { ...selection, questionIds: ["SYN-Q1"] });
});
test("monitor endpoint enforces authentication and private no-store responses", async (t) => {
  const f = await fixture(t);
  await graded(f);
  const adapters = {
    identity: f.identity,
    learning: f.service,
    materialLibrary: async () => library,
    mutationGuard: async () => {},
  };
  const url = "https://synthetic.invalid/api/local/v2/learning/monitor";
  const denied = await code.stage2Request(new Request(url), adapters);
  assert.equal(denied.status, 401);
  const ok = await code.stage2Request(
    new Request(url, {
      headers: { Cookie: "__Host-workbench=v2." + "1".repeat(64) },
    }),
    adapters,
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "private, no-store");
  const body = await ok.json();
  assert.equal(body.monitor.materials[0].points[0].state, "review");
  const filtered = await code.stage2Request(
    new Request(`${url}?courseId=${courseId}`, {
      headers: { Cookie: "__Host-workbench=v2." + "1".repeat(64) },
    }),
    adapters,
  );
  assert.equal(filtered.status, 200);
  assert.deepEqual(
    (await filtered.json()).monitor.materials.map((m) => m.materialVersionId),
    [materialId],
  );
  const invalid = await code.stage2Request(
    new Request(`${url}?courseId=invalid`, {
      headers: { Cookie: "__Host-workbench=v2." + "1".repeat(64) },
    }),
    adapters,
  );
  assert.equal(invalid.status, 422);
  const mismatch = await code.stage2Request(
    new Request(url, {
      headers: { Cookie: "__Host-workbench=v2." + "1".repeat(64) },
    }),
    {
      ...adapters,
      learning: {
        readMonitoring: async () => {
          throw new code.LearningError("FORBIDDEN", 403, false, false, {
            reason: "session-owner-mismatch",
          });
        },
      },
    },
  );
  assert.equal(mismatch.status, 403);
  const mismatchBody = await mismatch.json();
  assert.equal(mismatchBody.error.code, "FORBIDDEN");
  assert.equal(mismatchBody.error.reason, "session-owner-mismatch");
  assert.equal(mismatchBody.error.message, undefined);
});

test("evidence is a bounded read projection: replay, refresh and draft saves never multiply graded evidence", async (t) => {
  const f = await fixture(t),
    session = await graded(f);
  const before = f.sql
    .prepare(
      "SELECT payload FROM private_learning_sessions ORDER BY session_id",
    )
    .all();
  const monitor = await f.service.readMonitoring(f.alice, library);
  assert.equal(monitor.materials[0].evidence.length, 1);
  assert.equal(
    monitor.materials[0].evidence[0].answerId,
    session.answers[0].answerId,
  );
  assert.deepEqual(monitor.materials[0].evidence[0].missingPoints, [
    "Inner derivative",
  ]);
  assert.equal(monitor.materials[0].evidence[0].state, "graded");
  const repeat = await f.service.readMonitoring(f.alice, library);
  assert.deepEqual(repeat, monitor);
  assert.deepEqual(
    f.sql
      .prepare(
        "SELECT payload FROM private_learning_sessions ORDER BY session_id",
      )
      .all(),
    before,
  );
  let draftSession = session;
  for (let i = 0; i < 3; i++) {
    const saveRequest = {
      ...mutation(draftSession),
      questionId: session.answers[0].questionId,
      answer: "Synthetic updated draft " + i,
      draft: true,
    };
    const receipt = await f.service.saveAnswer(f.alice, saveRequest);
    assert.deepEqual(await f.service.saveAnswer(f.alice, saveRequest), receipt);
    draftSession = await f.service.readSession(f.alice, session.sessionId);
  }
  const afterDraft = (await f.service.readMonitoring(f.alice, library))
    .materials[0].evidence;
  assert.equal(
    afterDraft.length,
    2,
    "autosaves replace the ungraded draft instead of adding evidence",
  );
  assert.equal(afterDraft.filter((row) => row.state === "graded").length, 1);
  const ownerOther = await f.service.readMonitoring(f.bob, library);
  assert.deepEqual(ownerOther.materials[0].evidence, []);
  f.source({ ...initialSet, revision: "replaced-source" });
  const changed = await f.service.readMonitoring(f.alice, library);
  assert.equal(changed.materials[0].sourceExcluded, true);
  assert.deepEqual(changed.materials[0].evidence, []);
  assert.equal(f.counters.sends, 1, "reads never dispatch another model call");
});

test("evidence distinguishes saved, grading, failed, uncertain and cancelled per answer, preserving earlier grades", async (t) => {
  const f = await fixture(t),
    session = await graded(f);
  const { learningEvidence } = await evidenceCode;
  const answer = { ...session.answers[0], answerId: op(), grade: null };
  const view = (state) => ({
    ...session,
    answers: [...session.answers, answer],
    job: {
      ...session.job,
      answerIds: [answer.answerId],
      state,
      delivery: "not_sent",
    },
  });
  for (const [state, expected] of [
    ["queued", "grading"],
    ["running", "grading"],
    ["validated", "grading"],
    ["failed", "failed"],
    ["unknown", "unknown"],
    ["cancelled", "cancelled"],
    ["complete", "unknown"],
  ]) {
    const rows = learningEvidence([view(state), view(state)]);
    assert.equal(rows.length, 2, "stable ids deduplicate reads");
    assert.equal(
      rows.find((r) => r.answerId === answer.answerId).state,
      expected,
    );
    assert.equal(
      rows.find((r) => r.answerId === session.answers[0].answerId).state,
      "graded",
    );
  }
  assert.equal(
    learningEvidence([{ ...view("failed"), job: null }]).find(
      (r) => r.answerId === answer.answerId,
    ).state,
    "awaiting_grade",
  );
  assert.equal(
    learningEvidence([
      {
        ...view("failed"),
        job: { ...view("failed").job, delivery: "possibly_sent" },
      },
    ]).find((r) => r.answerId === answer.answerId).state,
    "unknown",
  );
  assert.deepEqual(learningEvidence([{ ...session, mode: "drill" }]), []);
});
