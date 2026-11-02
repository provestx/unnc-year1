// Isolated native D1, synthetic source/provider, and actual foreground routes.
// No remote database, credentials, or provider network is used.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  ALICE,
  BOB,
  runtimeFixture,
} from "./fixtures/stage2-runtime-fixture.mjs";
import {
  COURSE,
  syntheticProvider,
  textPdf,
} from "./fixtures/stage2-dataset.mjs";

const operation = (status, operationId = crypto.randomUUID()) => ({
  contractVersion: "unnc-stage2-v1",
  intakeId: status.intakeId,
  expectedRevision: status.revision,
  operationId,
});

async function fixture(t) {
  const api = await stage2Api(t, {
    additionalExports: 'export * from "./cloud/production-model-ports.ts";',
  });
  let pair,
    sends = 0,
    beforeResponse = async () => {};
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    runtimeOptions: { requestDrivenIntake: true },
    provider: {
      ...syntheticProvider,
      classify: (input) => pair.draftProvider.classify(input),
    },
    extendModules(ports, options, { api, DB }) {
      return api.createStage2Modules(DB, ports, {
        ...options,
        requestDrivenIntake: true,
      });
    },
  });
  for (const name of [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
    "0012-ai-daily-usage.sql",
  ])
    for (const sql of stage3SchemaPlan(name).statements) await f.run(sql);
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
  pair = await api.createProductionModelDomainPorts(
    { DB: f.DB, GRADER_API_KEY: "SYNTHETIC_ONLY" },
    {
      configured: true,
      policy: api.RUNTIME_PLATFORM_BUDGET_POLICY,
      identity: () => f.instance.access.identity,
      materials: () => {
        throw Error("INTAKE_CANNOT_READ_LEARNING_MATERIALS");
      },
      templates: [
        {
          id: "intake-v1",
          purpose: "intake_draft",
          text: "SYNTHETIC return JSON.",
        },
        {
          id: "learning-v1",
          purpose: "private_learning_grade",
          text: "SYNTHETIC return JSON.",
        },
      ],
      outputTokens: { intake: 128, learning: 128 },
      async fetch(_url, init) {
        sends++;
        const wire = JSON.parse(init.body);
        const input = JSON.parse(JSON.parse(wire.messages[1].content).source);
        const draft = await syntheticProvider.classify(input);
        await beforeResponse();
        return Response.json({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: JSON.stringify(draft) },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 10,
            total_tokens: 1010,
          },
        });
      },
    },
  );
  const staged = await f.stage(ALICE, textPdf());
  const parsed = await f.call(ALICE, "/intake/draft", {
    method: "POST",
    input: operation(staged),
  });
  assert.equal(parsed.status, 200, await parsed.clone().text());
  const queued = await parsed.json();
  assert.equal(queued.modelJob.state, "queued");
  return {
    ...f,
    pair,
    queued,
    sends: () => sends,
    beforeResponse(fn) {
      beforeResponse = fn;
    },
    runModel: () =>
      f.call(ALICE, "/intake/draft", {
        method: "POST",
        input: operation(queued, queued.modelJob.operationId),
      }),
  };
}

test("configured recognition bounds a large course catalog and marks the result for review", async (t) => {
  const f = await fixture(t);
  const statements = Array.from({ length: 201 }, (_, index) => {
    const courseId = `f0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    return f.DB.prepare(
      "INSERT INTO course_catalog(course_id,payload) VALUES(?,?)",
    ).bind(courseId, JSON.stringify({ ...COURSE, courseId }));
  });
  await f.DB.batch(statements);
  const response = await f.runModel();
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json();
  assert.equal(result.modelJob.state, "complete");
  assert.ok(
    result.draft.value.warnings.some((warning) => /课程候选过多/.test(warning)),
  );
  assert.equal(f.sends(), 1);
});

test("D1: each current intake context uses one row snapshot without a second payload round trip", async (t) => {
  const f = await fixture(t);
  const prepare = f.DB.prepare.bind(f.DB);
  let contextReads = 0,
    duplicateReads = 0,
    contextJustRead = false;
  const watch = (statement) =>
    new Proxy(statement, {
      get(target, property) {
        if (property === "bind")
          return (...values) => watch(target.bind(...values));
        if (property === "first")
          return async (...args) => {
            const row = await target.first(...args);
            contextReads++;
            contextJustRead = true;
            return row;
          };
        const member = Reflect.get(target, property);
        return typeof member === "function" ? member.bind(target) : member;
      },
    });
  f.DB.prepare = (sql) => {
    if (contextJustRead) {
      if (sql === "SELECT payload FROM material_intakes WHERE intake_id=?")
        duplicateReads++;
      contextJustRead = false;
    }
    const statement = prepare(sql);
    return sql ===
      "SELECT owner_id,state,revision,attempt,payload FROM material_intakes WHERE intake_id=?"
      ? watch(statement)
      : statement;
  };
  const response = await f.runModel();
  assert.equal(response.status, 200, await response.clone().text());
  const status = await response.json();
  assert.equal(
    status.modelJob.state,
    "complete",
    JSON.stringify({ status, sends: f.sends(), contextReads }),
  );
  assert.ok(status.draft);
  assert.equal(f.sends(), 1);
  assert.equal(duplicateReads, 0);
  assert.ok(
    contextReads >= 8,
    `Expected repeated authorization, got ${contextReads}`,
  );
});

test("D1: same-snapshot original ownership must still agree before send", async (t) => {
  const f = await fixture(t);
  const { payload } = await f.DB.prepare(
    "SELECT payload FROM material_intakes WHERE intake_id=?",
  )
    .bind(f.queued.intakeId)
    .first();
  const record = JSON.parse(payload);
  record.status.modelJob.state = "running";
  record.workDeadline = new Date(Date.now() + 60000).toISOString();
  record.original.ownerId = BOB;
  await f.run(
    "UPDATE material_intakes SET payload=? WHERE intake_id=?",
    JSON.stringify(record),
    f.queued.intakeId,
  );
  const catalog = await f.DB.prepare(
    "SELECT payload FROM course_catalog",
  ).all();
  await assert.rejects(
    f.pair.draftProvider.classify({
      intakeId: f.queued.intakeId,
      operationId: f.queued.modelJob.operationId,
      extractedPages: record.pages,
      document: record.status.document,
      courses: catalog.results.map((row) => JSON.parse(row.payload)),
    }),
    (error) => error.code === "FORBIDDEN" && error.status === 403,
  );
  assert.equal(f.sends(), 0);
});

test("D1: session revoked during response cannot disclose the generated draft", async (t) => {
  const f = await fixture(t);
  f.beforeResponse(() =>
    f.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE),
  );
  const response = await f.runModel();
  assert.ok(
    [401, 403].includes(response.status),
    await response.clone().text(),
  );
  const body = await response.json();
  assert.ok(["AUTH_REQUIRED", "FORBIDDEN"].includes(body.error.code));
  assert.equal(body.draft, undefined);
  assert.equal(f.sends(), 1);
  const reservation = await f.DB.prepare(
    "SELECT state,charged_cost_micros FROM ai_daily_usage WHERE state!='imported'",
  ).first();
  assert.equal(reservation.state, "settled");
  assert.equal(reservation.charged_cost_micros, 2080);
});
