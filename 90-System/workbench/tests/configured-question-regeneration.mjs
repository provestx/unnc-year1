// Disposable local D1 regression coverage. Live production checks are recorded
// separately by the read-only GitHub diagnosis workflow.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { COURSE, textPdf } from "./fixtures/stage2-dataset.mjs";

const apiFor = (t) =>
  stage2Api(t, {
    additionalExports:
      'export * from "./cloud/access/site-maintenance.ts";export * from "./cloud/production-assembly.ts";export * from "./cloud/production-deepseek.ts";export * from "./cloud/model-request-proof.ts";export {hasNativeAccountPolicy} from "./cloud/accounts.ts";export {sessionRole} from "./cloud/handler.ts";',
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

test("configured production regenerates missing questions from confirmed original pages with quota and unknown replay protection", async (t) => {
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
  let omitRecallQuestions = false,
    loseResponse = false;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    const body = JSON.parse(init.body);
    const input = JSON.parse(JSON.parse(body.messages[1].content).source);
    sends.push(input);
    if (loseResponse) throw new Error("SYNTHETIC_RESPONSE_LOST_AFTER_FETCH");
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
            recallQuestions: omitRecallQuestions
              ? undefined
              : [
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
  // Confirmed originals with no AI questions can explicitly generate them once.
  // This uses the same configured executor, original bucket and actual PDF parse.
  const uploadWithoutQuestions = async (label) => {
    omitRecallQuestions = true;
    form.set("operationId", crypto.randomUUID());
    form.set(
      "file",
      new Blob([textPdf(label + " " + prose)]),
      "synthetic-private.pdf",
    );
    const upload = await call(ALICE, "/intake/upload", {
      method: "POST",
      form,
    });
    await runtime.process({
      kind: "parse",
      intakeId: upload.intakeId,
      revision: upload.revision,
      attempt: upload.attempt,
    });
    await runtime.reconcile(false);
    const draft = await call(
      ALICE,
      "/intake/status?intakeId=" + upload.intakeId,
    );
    assert.equal(draft.modelJob.state, "complete");
    assert.equal(draft.draft.value.recallQuestions, undefined);
    const receipt = await call(ALICE, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(draft),
    });
    omitRecallQuestions = false;
    return { receipt, draft };
  };
  const capAttempt = crypto.randomUUID();
  const beijingDay = new Date(Date.now() + 8 * 3600_000)
    .toISOString()
    .slice(0, 10);
  const missing = await uploadWithoutQuestions("Regeneration");
  const regenerate = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    materialVersionId: missing.receipt.materialVersionId,
  };
  const requestAs = async (actor, route, input) => {
    const request = await f.request(actor, route, { method: "POST", input });
    request.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(actor));
    return runtime.request(request);
  };
  assert.equal(
    (await requestAs(BOB, "/materials/regenerate-questions", regenerate))
      .status,
    403,
  );
  assert.equal(sends.length, 1);
  // A failed quota attempt preserves the exact confirmed source and permits an
  // explicit new operation after the cap is cleared, without re-uploading.
  await f.run(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,?,'legacy:admin','upload',?,0,10000000,10000000,'settled')",
    capAttempt,
    beijingDay,
    "c".repeat(64),
  );
  const capped = await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: regenerate,
  });
  assert.equal(capped.state, "committed");
  assert.equal(capped.modelJob.state, "failed");
  assert.equal(capped.failure.code, "USAGE_LIMIT");
  assert.deepEqual(capped.draft, missing.draft.draft);
  assert.equal(sends.length, 1);
  await f.run("DELETE FROM ai_daily_usage WHERE attempt_id=?", capAttempt);
  const retryGeneration = { ...regenerate, operationId: crypto.randomUUID() };
  const generated = await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: retryGeneration,
  });
  assert.equal(generated.state, "committed");
  assert.equal(generated.modelJob.intent, "recall_questions");
  assert.equal(generated.modelJob.state, "complete");
  assert.equal(generated.draft.value.recallQuestions.length, 5);
  assert.deepEqual(
    generated.draft.value.classification,
    missing.draft.draft.value.classification,
  );
  assert.equal(sends.length, 2);
  assert.equal(sends[1].domain, "unnc-intake-model-v1");
  assert.equal(
    sends[1].extractedPages[0].text,
    sends[0].extractedPages[0].text,
  );
  assert.equal(sends[1].image, undefined);
  assert.equal(sends[1].images, undefined);
  assert.deepEqual(
    await call(ALICE, "/materials/regenerate-questions", {
      method: "POST",
      input: retryGeneration,
    }),
    generated,
  );
  assert.equal(sends.length, 2);
  const generatedSet = await call(
    ALICE,
    "/materials/initial-questions?materialVersionId=" +
      missing.receipt.materialVersionId,
  );
  assert.equal(generatedSet.provenance, "private_original");
  assert.equal(
    generatedSet.questions[0].sourceText[0].text,
    sends[1].extractedPages[0].text,
  );
  const regenUsage = await f.DB.prepare(
    "SELECT purpose,questions,state FROM ai_daily_usage WHERE principal_key=? ORDER BY reserved_at DESC LIMIT 1",
  )
    .bind("native:" + ALICE)
    .first();
  assert.deepEqual(
    { ...regenUsage },
    { purpose: "upload", questions: 0, state: "settled" },
  );
  // Actual fetch invocation with a lost response remains unknown across both
  // same-operation replay and a new operation; no automatic second send.
  const unknownSource = await uploadWithoutQuestions("Unknown regeneration");
  loseResponse = true;
  const unknownInput = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    materialVersionId: unknownSource.receipt.materialVersionId,
  };
  const unknown = await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: unknownInput,
  });
  loseResponse = false;
  assert.equal(unknown.state, "committed");
  assert.equal(unknown.modelJob.state, "unknown");
  assert.equal(sends.length, 4);
  await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: unknownInput,
  });
  await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: { ...unknownInput, operationId: crypto.randomUUID() },
  });
  assert.equal(sends.length, 4);
  assert.equal(cleanObjects.size, 0);
  // The source can fail after the running job CAS but before provider entry.
  // That server-known zero-send failure remains retryable with a new op.
  const interrupted = await uploadWithoutQuestions(
    "Pre-provider source failure",
  );
  const interruptedInput = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    materialVersionId: interrupted.receipt.materialVersionId,
  };
  const prepare = f.DB.prepare;
  let sourceReads = 0;
  f.DB.prepare = (sql) => {
    const statement = prepare(sql);
    if (!sql.startsWith("SELECT\n v.version_id")) return statement;
    return {
      bind(...bindings) {
        const bound = statement.bind(...bindings);
        return {
          async first(...args) {
            if (++sourceReads === 2)
              throw new Error("SYNTHETIC_POST_CAS_SOURCE_READ_FAILURE");
            return bound.first(...args);
          },
        };
      },
    };
  };
  let beforeProvider;
  try {
    beforeProvider = await call(ALICE, "/materials/regenerate-questions", {
      method: "POST",
      input: interruptedInput,
    });
  } finally {
    f.DB.prepare = prepare;
  }
  assert.ok(sourceReads >= 2);
  assert.equal(beforeProvider.state, "committed");
  assert.equal(beforeProvider.modelJob.state, "failed");
  assert.equal(
    sends.length,
    5,
    "post-CAS source read failure invoked no transport",
  );
  const persisted = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(interrupted.receipt.intakeId)
        .first()
    ).payload,
  );
  assert.equal(persisted.workDeadline, null);
  assert.deepEqual(beforeProvider.draft, interrupted.draft.draft);
  const recovered = await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: { ...interruptedInput, operationId: crypto.randomUUID() },
  });
  assert.equal(recovered.modelJob.state, "complete");
  assert.equal(recovered.draft.value.recallQuestions.length, 5);
  assert.equal(
    sends.length,
    6,
    "explicit new operation sends once after source recovery",
  );
});
