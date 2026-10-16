// Disposable local D1 regression coverage. Live production checks are recorded
// separately by the read-only GitHub diagnosis workflow.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
  OWNER,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { COURSE, textPdf } from "./fixtures/stage2-dataset.mjs";

const apiFor = (t) =>
  stage2Api(t, {
    additionalExports:
      'export * from "./cloud/access/site-maintenance.ts";export * from "./cloud/production-assembly.ts";export * from "./cloud/production-deepseek.ts";export * from "./cloud/model-request-proof.ts";export {hasNativeAccountPolicy} from "./cloud/accounts.ts";export {sessionRole} from "./cloud/handler.ts";',
  });
const setting = (enabled) => ({
  enabled,
  message: "正在更新，稍后恢复。",
  estimatedRestoreAt: "今天 22:00（北京时间）",
  retryAfter: 30,
});
async function learningSchema(f) {
  for (const name of [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
    "0011-release-maintenance.sql",
    "0012-ai-daily-usage.sql",
  ])
    for (const sql of stage3SchemaPlan(name).statements) await f.run(sql);
}

test("D1 maintenance immediately rejects ordinary writes, preserves reads and permits only current server administrators", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, { api, runtime: "D1", ownerPreview: true });
  api.bindSiteMaintenance(f.DB);
  const call = async (
    actor,
    path,
    options = {},
    work = async () => new Response("allowed"),
  ) =>
    api.withSiteMaintenanceRequest(
      await f.request(actor, path, options),
      f.env,
      api.sessionRole,
      work,
    );
  assert.equal((await call(ALICE, "/tasks", { method: "POST" })).status, 200);
  const changed = await call(OWNER, "/admin/maintenance", {
    method: "POST",
    input: setting(true),
  });
  assert.equal(changed.status, 200);
  const denied = await call(ALICE, "/tasks", {
    method: "POST",
    headers: { "X-Role": "admin" },
  });
  assert.equal(denied.status, 503);
  assert.equal(denied.headers.get("Retry-After"), "30");
  assert.equal((await denied.json()).error.code, "UNAVAILABLE");
  assert.equal((await call(ALICE, "/me")).status, 200);
  assert.equal(
    (
      await call(OWNER, "/tasks", { method: "POST" }, async () => {
        await api.assertMaintenanceOpen(f.DB);
        return new Response("admin");
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(ALICE, "/admin/maintenance", {
        method: "POST",
        input: setting(false),
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call(OWNER, "/admin/maintenance", {
        method: "POST",
        input: setting(false),
        headers: { "X-Workbench-CSRF": "forged" },
      })
    ).status,
    403,
  );
  await f.run("DELETE FROM platform_owner");
  assert.equal((await call(OWNER, "/tasks", { method: "POST" })).status, 503);
  await f.run(
    "UPDATE task_sync_state SET payload=? WHERE id=?",
    JSON.stringify(setting(false)),
    api.SITE_MAINTENANCE_KEY,
  );
  assert.equal((await call(ALICE, "/tasks", { method: "POST" })).status, 200);
});

test("maintenance keeps the admin login route reachable, does not touch ordinary sessions, and gives UTF-8 maintenance pages", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, { api, runtime: "D1", ownerPreview: true });
  api.bindSiteMaintenance(f.DB);
  await f.run(
    "INSERT INTO task_sync_state(id,payload) VALUES(?,?)",
    api.SITE_MAINTENANCE_KEY,
    JSON.stringify(setting(true)),
  );
  const before = Date.now() - 120000;
  await f.run("UPDATE auth_sessions SET last_seen_at=?", before);
  const request = await f.request(ALICE, "/auth/me");
  const identity = await api.withSiteMaintenanceRequest(
    request,
    f.env,
    api.sessionRole,
    () => api.resolveAccountIdentity(f.env, request, api.sessionRole),
  );
  assert.equal(identity.id, ALICE);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT last_seen_at FROM auth_sessions WHERE user_id=?",
      )
        .bind(ALICE)
        .first()
    ).last_seen_at,
    before,
  );
  const login = await api.withSiteMaintenanceRequest(
    new Request(f.origin + "/auth/login"),
    f.env,
    api.sessionRole,
    () => api.cloudRequest(new Request(f.origin + "/auth/login"), f.env),
  );
  assert.equal(login.status, 200);
  assert.match(await login.text(), /登录学习工作台/);
  const page = await api.withSiteMaintenanceRequest(
    new Request(f.origin + "/"),
    f.env,
    api.sessionRole,
    async () => {
      assert.fail("ordinary shell must be hidden");
    },
  );
  assert.equal(page.status, 503);
  assert.match(page.headers.get("Content-Type"), /charset=utf-8/i);
  const html = await page.text();
  assert.match(html, /网站正在升级，预计今天 22:00（北京时间）恢复/);
  assert.match(html, /正在更新/);
});

test("maintenance preserves older settings and escapes the owner's recovery text", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, { api, runtime: "D1", ownerPreview: true });
  api.bindSiteMaintenance(f.DB);
  const old = setting(true);
  delete old.estimatedRestoreAt;
  await f.run(
    "INSERT INTO task_sync_state(id,payload) VALUES(?,?)",
    api.SITE_MAINTENANCE_KEY,
    JSON.stringify(old),
  );
  assert.equal(
    (await api.readSiteMaintenance(f.DB)).estimatedRestoreAt,
    "稍后",
  );
  const response = api.siteMaintenanceResponse(
    {
      ...setting(true),
      estimatedRestoreAt: '<script>alert("x")</script>',
      message: "<b>维护说明</b>",
    },
    true,
  );
  const html = await response.text();
  assert.doesNotMatch(html, /<script>|<b>/);
  assert.match(html, /预计&lt;script&gt;/);
});

test("maintenance setting refuses an owner revoked while the request body is read", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, { api, runtime: "D1", ownerPreview: true });
  api.bindSiteMaintenance(f.DB);
  const request = await f.request(OWNER, "/admin/maintenance", {
    method: "POST",
    input: setting(true),
  });
  const readBody = request.text.bind(request);
  request.text = async () => {
    const body = await readBody();
    await f.run("DELETE FROM platform_owner");
    return body;
  };
  const response = await api.withSiteMaintenanceRequest(
    request,
    f.env,
    api.sessionRole,
    async () => new Response("must not reach handler"),
  );
  assert.equal(response.status, 403);
  assert.equal((await api.readSiteMaintenance(f.DB)).enabled, false);
});

test("configured production runtime constructs without reading any R2 release record or modifying existing maintenance epochs", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, { api, runtime: "D1", enabled: false });
  await learningSchema(f);
  await f.run(
    "INSERT INTO release_maintenance(singleton,state,revision,manifest_hash,deployment_revision,receipt_state,operation_id,request_hash,receipt) VALUES(1,'open',?,NULL,'retained-1-0','confirmed',?,?,?)",
    crypto.randomUUID(),
    crypto.randomUUID(),
    "a".repeat(64),
    "{}",
  );
  const retainedMaintenance = await f.DB.prepare(
    "SELECT * FROM release_maintenance",
  ).first();
  const bucket = {
    async get() {
      assert.fail("runtime construction must not read R2");
    },
    async put() {
      assert.fail("no construction write");
    },
    async delete() {
      assert.fail("no construction delete");
    },
  };
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    STAGE2_ACCESS_ENABLED: "true",
    MATERIAL_ORIGINALS: bucket,
    MATERIAL_CLEAN: { ...bucket },
  });
  const runtime = await api.ensureConfiguredProductionRuntime(f.env);
  assert.equal(api.stage2Runtime(f.env), runtime);
  assert.equal(await api.ensureConfiguredProductionRuntime(f.env), runtime);
  assert.equal(
    (
      await f.DB.prepare("SELECT COUNT(*) n FROM task_sync_state WHERE id=?")
        .bind(api.SITE_MAINTENANCE_KEY)
        .first()
    ).n,
    0,
  );
  assert.equal(api.hasReleaseMaintenance(f.DB), false);
  assert.equal(api.hasNativeAccountPolicy(f.DB), true);
  assert.deepEqual(
    await f.DB.prepare("SELECT * FROM release_maintenance").first(),
    retainedMaintenance,
  );
});

test("the actual provider boundary rechecks send permission inside its queued dispatch", async (t) => {
  const api = await apiFor(t);
  let sends = 0;
  const transport = api.createProductionDeepSeekTransport(
    { GRADER_API_KEY: "SYNTHETIC_ONLY" },
    {
      fetch: async () => {
        sends++;
        throw Error("must not send");
      },
    },
  );
  const body = JSON.stringify({
    model: "deepseek-flash",
    messages: [
      { role: "system", content: "Synthetic test instructions" },
      {
        role: "user",
        content: JSON.stringify({
          source: "Synthetic test source",
          originalSha256: "a".repeat(64),
          upstreamOcrCaptureSha256: null,
        }),
      },
    ],
    thinking: { type: "disabled" },
    response_format: { type: "json_object" },
    max_tokens: 64,
    stream: false,
  });
  let checks = 0;
  await assert.rejects(
    transport(body, new AbortController().signal, () => {
      checks++;
      throw Error("Beijing send period changed");
    }),
  );
  assert.equal(checks, 1);
  assert.equal(sends, 0);
});

test("configured production wiring parses a private original, recognizes real question fields once, grades with exact excerpts and isolates the second account", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    enabled: false,
    origin: "https://runtime.example.invalid",
  });
  await learningSchema(f);
  // Remove the fixture's shared synthetic course to start both accounts empty.
  await f.run("DELETE FROM course_catalog");
  await f.run(
    "INSERT INTO platform_owner(singleton,user_id,revision) VALUES(1,?,'synthetic-owner')",
    ALICE,
  );
  const originalObjects = new Map(),
    cleanObjects = new Map();
  const monetaryPolicy = { ...api.RUNTIME_PLATFORM_BUDGET_POLICY };
  delete monetaryPolicy.intakeIds;
  delete monetaryPolicy.resourceScopes;
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    "stage2-budget:platform-ai-budget",
    JSON.stringify({
      schemaVersion: "platform-ai-budget-v2",
      policyHash: await api.requestHash(monetaryPolicy),
      revision: 0,
      reservations: [],
    }),
  );
  const bucket = (objects) => ({
    async get(key) {
      assert.doesNotMatch(key, /^release-reviews\//);
      const bytes = objects.get(key);
      return bytes
        ? { size: bytes.length, arrayBuffer: async () => bytes.slice().buffer }
        : null;
    },
    async put(key, value) {
      objects.set(key, Uint8Array.from(value));
      return { key };
    },
    async delete(key) {
      objects.delete(key);
    },
  });
  const sends = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    const body = JSON.parse(init.body);
    const input = JSON.parse(JSON.parse(body.messages[1].content).source);
    sends.push(input);
    const output =
      input.domain === "unnc-intake-model-v1"
        ? {
            schemaVersion: "unnc-stage2-v1",
            classification: {
              courseId: input.courses[0].courseId,
              academicYear: input.courses[0].academicYear,
              term: input.courses[0].term,
              officialWeek: null,
              materialType: "lecture",
              title: "Synthetic private source",
              confidence: "high",
              evidence: [{ page: 1, excerpt: input.extractedPages[0].text }],
            },
            tasks: [],
            warnings: [],
            recallQuestions: [
              "opportunity cost",
              "scarcity",
              "alternative uses",
              "benefits",
              "allocation",
            ].map((concept) => ({
              prompt: `Explain ${concept} using the source.`,
              sources: [{ page: 1, excerpt: input.extractedPages[0].text }],
            })),
          }
        : {
            schemaVersion: "unnc-private-grade-v1",
            items: input.answers.map((answer) => ({
              answerId: answer.answerId,
              questionId: answer.questionId,
              verdict: "correct",
              errorKind: "none",
              feedback: "Synthetic controlled HTTP grade",
              nextPrompt: "Apply this concept to another choice.",
              sources: input.source.questions.find(
                (q) => q.questionId === answer.questionId,
              ).sources,
            })),
          };
    return Response.json({
      model: "deepseek-flash",
      choices: [
        {
          finish_reason: "stop",
          message: { role: "assistant", content: JSON.stringify(output) },
        },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 },
    });
  };
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    STAGE2_ACCESS_ENABLED: "true",
    MATERIAL_ORIGINALS: bucket(originalObjects),
    MATERIAL_CLEAN: bucket(cleanObjects),
    GRADER_API_KEY: "SYNTHETIC_ONLY",
  });
  let runtime;
  try {
    runtime = await api.ensureConfiguredProductionRuntime(f.env);
  } finally {
    globalThis.fetch = previousFetch;
  }
  const call = async (actor, route, options) => {
    const request = await f.request(actor, route, options);
    request.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(actor));
    const response = await runtime.request(request);
    const json = await response.json();
    assert.equal(response.status, 200, JSON.stringify(json));
    return json;
  };
  const prose =
    "Opportunity cost is the value of the next best alternative forgone when a choice is made. Scarcity requires choices because resources have alternative uses. Comparing benefits with opportunity costs explains the allocation of scarce resources.";
  assert.equal((await call(ALICE, "/me")).role, "platform_owner");
  assert.equal((await call(BOB, "/me")).role, "user");
  await call(ALICE, "/courses", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      name: COURSE.name,
      code: COURSE.code,
      academicYear: COURSE.academicYear,
      term: COURSE.term,
    },
  });
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "synthetic-private.pdf");
  form.set("file", new Blob([textPdf(prose)]), "synthetic-private.pdf");
  const uploaded = await call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  await runtime.process({
    kind: "parse",
    intakeId: uploaded.intakeId,
    revision: uploaded.revision,
    attempt: uploaded.attempt,
  });
  await runtime.reconcile(false);
  const status = await call(
    ALICE,
    "/intake/status?intakeId=" + uploaded.intakeId,
  );
  assert.ok(status.draft, JSON.stringify(status));
  assert.equal(status.draft.value.recallQuestions.length, 5);
  assert.equal(sends.length, 1);
  const confirmed = await call(ALICE, "/intake/confirm", {
    method: "POST",
    input: f.confirmation(status),
  });
  const initial = await call(
    ALICE,
    "/materials/initial-questions?materialVersionId=" +
      confirmed.materialVersionId,
  );
  assert.equal(initial.provenance, "private_original");
  assert.equal(initial.questions.length, 5);
  const extractedSource = sends[0].extractedPages[0].text;
  assert.ok(extractedSource.length > 60);
  assert.ok(prose.includes(extractedSource));
  assert.equal(initial.questions[0].sourceText[0].text, extractedSource);
  assert.equal(cleanObjects.size, 0);
  const source = {
    materialVersionId: confirmed.materialVersionId,
    setId: initial.setId,
    setRevision: initial.revision,
    questionIds: initial.questions.map((q) => q.questionId),
  };
  const opened = await call(ALICE, "/learning/open", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      source,
    },
  });
  const saved = await call(ALICE, "/learning/answer", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      sessionId: opened.receipt.sessionId,
      expectedRevision: opened.receipt.revision,
      questionId: source.questionIds[0],
      answer: "The next best alternative forgone.",
    },
  });
  const gradeInput = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    sessionId: opened.receipt.sessionId,
    expectedRevision: saved.receipt.revision,
  };
  await call(ALICE, "/learning/grade", { method: "POST", input: gradeInput });
  await call(ALICE, "/learning/grade", { method: "POST", input: gradeInput });
  const aliceRefreshed = await call(
    ALICE,
    "/learning/session?sessionId=" + opened.receipt.sessionId,
  );
  assert.equal(aliceRefreshed.session.job.state, "complete");
  assert.equal(aliceRefreshed.session.answers[0].grade.verdict, "correct");
  assert.deepEqual(
    (await call(ALICE, "/learning/history")).history.map(
      (entry) => entry.sessionId,
    ),
    [opened.receipt.sessionId],
  );
  assert.equal(sends.length, 2);
  assert.equal(
    sends[1].source.questions[0].sourceText[0].text,
    extractedSource,
  );
  const rows = (
    await f.DB.prepare(
      "SELECT purpose,questions,state FROM ai_daily_usage WHERE state!='imported' ORDER BY purpose",
    ).all()
  ).results;
  assert.deepEqual(
    rows.map((r) => ({ ...r })),
    [
      { purpose: "practice", questions: 1, state: "settled" },
      { purpose: "upload", questions: 0, state: "settled" },
    ],
  );
  const deniedRequest = await f.request(
    BOB,
    "/materials/initial-questions?materialVersionId=" +
      confirmed.materialVersionId,
  );
  deniedRequest.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(BOB));
  const denied = await runtime.request(deniedRequest);
  assert.equal(denied.status, 403);
  // An empty second account can recognize its own upload without a course code.
  await call(BOB, "/courses", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      name: "Bob private course",
      academicYear: COURSE.academicYear,
      term: COURSE.term,
    },
  });
  assert.equal((await call(ALICE, "/courses")).courses.length, 1);
  assert.equal((await call(BOB, "/courses")).courses.length, 1);
  form.set("operationId", crypto.randomUUID());
  const bobUpload = await call(BOB, "/intake/upload", { method: "POST", form });
  await runtime.process({
    kind: "parse",
    intakeId: bobUpload.intakeId,
    revision: bobUpload.revision,
    attempt: bobUpload.attempt,
  });
  await runtime.reconcile(false);
  const bobStatus = await call(
    BOB,
    "/intake/status?intakeId=" + bobUpload.intakeId,
  );
  assert.ok(bobStatus.draft, JSON.stringify(bobStatus));
  const beijingDay = new Date(Date.now() + 8 * 3600_000)
    .toISOString()
    .slice(0, 10);
  const capAttempt = crypto.randomUUID();
  const objectsBeforeLimit = [...originalObjects].map(([key, bytes]) => [
    key,
    [...bytes],
  ]);
  await f.run(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,?,'legacy:admin','upload',?,0,10000000,10000000,'settled')",
    capAttempt,
    beijingDay,
    "b".repeat(64),
  );
  const retryInput = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: bobStatus.intakeId,
    expectedRevision: bobStatus.revision,
  };
  const limited = await call(BOB, "/intake/draft", {
    method: "POST",
    input: retryInput,
  });
  assert.deepEqual(limited.failure, { code: "USAGE_LIMIT", retryable: true });
  assert.equal(limited.modelJob.state, "failed");
  assert.deepEqual(limited.draft, bobStatus.draft);
  assert.deepEqual(limited.receipt, bobStatus.receipt);
  assert.deepEqual(
    [...originalObjects].map(([key, bytes]) => [key, [...bytes]]),
    objectsBeforeLimit,
  );
  assert.equal(
    sends.length,
    3,
    "refused upload recognition sends no model request",
  );
  assert.deepEqual(
    await call(BOB, "/intake/draft", { method: "POST", input: retryInput }),
    limited,
  );
  assert.equal(sends.length, 3, "same refused operation is a receipt replay");
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM ai_daily_usage WHERE state='prepared'",
      ).first()
    ).n,
    0,
  );
  await f.run("DELETE FROM ai_daily_usage WHERE attempt_id=?", capAttempt);
  const retried = await call(BOB, "/intake/draft", {
    method: "POST",
    input: {
      ...retryInput,
      operationId: crypto.randomUUID(),
      expectedRevision: limited.revision,
    },
  });
  assert.equal(retried.failure, null);
  assert.equal(retried.modelJob.state, "complete");
  assert.equal(
    sends.length,
    4,
    "a new explicit operation may send once after allowance becomes available",
  );
  const bobConfirmed = await call(BOB, "/intake/confirm", {
    method: "POST",
    input: f.confirmation(retried),
  });
  const bobInitial = await call(
    BOB,
    "/materials/initial-questions?materialVersionId=" +
      bobConfirmed.materialVersionId,
  );
  assert.equal(bobInitial.provenance, "private_original");
  assert.equal(bobInitial.questions.length, 5);
  assert.notEqual(bobConfirmed.materialVersionId, confirmed.materialVersionId);
  assert.equal(sends.length, 4);
  const bobSource = {
    materialVersionId: bobConfirmed.materialVersionId,
    setId: bobInitial.setId,
    setRevision: bobInitial.revision,
    questionIds: bobInitial.questions.map((q) => q.questionId),
  };
  const bobOpened = await call(BOB, "/learning/open", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      source: bobSource,
    },
  });
  const bobSaved = await call(BOB, "/learning/answer", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      sessionId: bobOpened.receipt.sessionId,
      expectedRevision: bobOpened.receipt.revision,
      questionId: bobSource.questionIds[0],
      answer: "The alternative forgone when choosing.",
    },
  });
  const bobGrade = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    sessionId: bobOpened.receipt.sessionId,
    expectedRevision: bobSaved.receipt.revision,
  };
  await call(BOB, "/learning/grade", { method: "POST", input: bobGrade });
  await call(BOB, "/learning/grade", { method: "POST", input: bobGrade });
  assert.equal(sends.length, 5);
  const bobRefreshed = await call(
    BOB,
    "/learning/session?sessionId=" + bobOpened.receipt.sessionId,
  );
  assert.equal(bobRefreshed.session.job.state, "complete");
  assert.equal(bobRefreshed.session.answers[0].grade.verdict, "correct");
  assert.deepEqual(
    (await call(BOB, "/learning/history")).history.map(
      (entry) => entry.sessionId,
    ),
    [bobOpened.receipt.sessionId],
  );
  assert.deepEqual(
    (await call(ALICE, "/learning/history")).history.map(
      (entry) => entry.sessionId,
    ),
    [opened.receipt.sessionId],
  );
});
