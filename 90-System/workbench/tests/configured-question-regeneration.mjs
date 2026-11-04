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
import { COURSE, textPdf, officeSample } from "./fixtures/stage2-dataset.mjs";
import { unzipSync, zipSync, strToU8 } from "fflate";

const apiFor = (t) =>
  stage2Api(t, {
    additionalExports:
      'export * from "./cloud/access/site-maintenance.ts";export * from "./cloud/production-assembly.ts";export * from "./cloud/production-deepseek.ts";export * from "./cloud/model-request-proof.ts";export {hasNativeAccountPolicy} from "./cloud/accounts.ts";export {sessionRole} from "./cloud/handler.ts";export {temporaryQuotaActive} from "./cloud/intake/quota-window.ts";',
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
  // Use the same live clock as D1 session fences. During the explicitly
  // authorized temporary unlimited window, the finite-cap subcase is skipped;
  // the remaining source, recovery and replay assertions still run.
  const api = await apiFor(t);
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    r2Buckets: ["MATERIAL_ORIGINALS", "MATERIAL_CLEAN"],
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
  const sends = [];
  let omitRecallQuestions = false,
    loseResponse = false,
    addUnrelatedCourse = false,
    includeInvalidQuestion = false;
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    const body = JSON.parse(init.body);
    const input = JSON.parse(JSON.parse(body.messages[1].content).source);
    const recallOnly = input.generationIntent === "recall_questions";
    assert.deepEqual(body.thinking, {
      type: recallOnly ? "enabled" : "disabled",
    });
    assert.equal(body.reasoning_effort, recallOnly ? "low" : undefined);
    sends.push(input);
    if (recallOnly && addUnrelatedCourse) {
      addUnrelatedCourse = false;
      const courseId = crypto.randomUUID();
      await f.run(
        "INSERT INTO course_catalog(course_id,payload) VALUES(?,?)",
        courseId,
        JSON.stringify({ ...COURSE, courseId }),
      );
    }
    if (loseResponse) throw new Error("SYNTHETIC_RESPONSE_LOST_AFTER_FETCH");
    let output =
      input.domain === "unnc-intake-model-v1"
        ? {
            schemaVersion: "unnc-stage2-v1",
            classification: {
              courseId: input.courses[0]?.courseId ?? null,
              academicYear: input.courses[0]?.academicYear ?? null,
              term: input.courses[0]?.term ?? null,
              officialWeek: null,
              materialType: "lecture",
              title: "Synthetic private source",
              confidence: "high",
              evidence: [
                {
                  page: 1,
                  unit: input.document?.sourceUnit ?? "page",
                  excerpt: input.extractedPages[0].text.slice(0, 200),
                },
              ],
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
                  sources: [
                    {
                      page: 1,
                      unit: input.document?.sourceUnit ?? "page",
                      excerpt: input.extractedPages[0].text.slice(0, 200),
                    },
                  ],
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
    if (input.generationIntent === "recall_questions") {
      assert.match(
        body.messages[0].content,
        /intake-recall-only-v1|Generate active recall questions/,
      );
      assert.equal(body.max_tokens, 4096);
      output = {
        schemaVersion: output.schemaVersion,
        recallQuestions: includeInvalidQuestion
          ? [
              ...output.recallQuestions,
              {
                prompt: "Unsupported question?",
                sources: [{ page: 1, excerpt: "Invented source" }],
              },
            ]
          : output.recallQuestions,
      };
      includeInvalidQuestion = false;
    }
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
    MATERIAL_ORIGINALS: f.r2.MATERIAL_ORIGINALS,
    MATERIAL_CLEAN: f.r2.MATERIAL_CLEAN,
    GRADER_API_KEY: "SYNTHETIC_ONLY",
  });
  const runtime = await api.ensureConfiguredProductionRuntime(f.env);
  const call = async (actor, route, options) => {
    const request = await f.request(actor, route, options);
    request.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(actor));
    const response = await runtime.request(request);
    const json = await response.json();
    assert.equal(response.status, 200, JSON.stringify(json));
    // The request now admits a durable background job. Exercise the same
    // fault-injection assertions after its scheduled step has run.
    if (
      route === "/materials/regenerate-questions" &&
      options?.method === "POST" &&
      !options?.headers?.["X-Workbench-Question-Recovery"] &&
      json.modelJob?.state === "queued"
    ) {
      await runtime.automatic(false);
      const statusRequest = await f.request(
        actor,
        route + "?" + new URLSearchParams(options.input),
        {
          headers: options.headers,
        },
      );
      statusRequest.headers.set(
        "Cookie",
        "__Host-workbench=" + f.tokens.get(actor),
      );
      const statusResponse = await runtime.request(statusRequest);
      const status = await statusResponse.json();
      assert.equal(statusResponse.status, 200, JSON.stringify(status));
      return status;
    }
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
    const parsed = await call(ALICE, "/intake/draft", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: upload.intakeId,
        expectedRevision: upload.revision,
      },
    });
    assert.equal(parsed.modelJob.state, "queued");
    const draft = await call(ALICE, "/intake/draft", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: parsed.modelJob.operationId,
        intakeId: upload.intakeId,
        expectedRevision: parsed.revision,
      },
    });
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
  if (!api.temporaryQuotaActive(new Date())) {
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
  } else {
    t.diagnostic(
      "Skipped finite-quota subcase: authorized temporary unlimited window is active",
    );
  }
  const retryGeneration = { ...regenerate, operationId: crypto.randomUUID() };
  addUnrelatedCourse = true;
  includeInvalidQuestion = true;
  // Fail background settlement once, then recover the same persisted capture
  // explicitly after the job becomes unknown.
  const originalPrepare = f.DB.prepare;
  let injectedLedgerFailures = 0;
  f.DB.prepare = (sql) => {
    const statement = originalPrepare(sql);
    if (!sql.startsWith("UPDATE material_model_calls SET state='complete'"))
      return statement;
    return {
      bind(...bindings) {
        const bound = statement.bind(...bindings);
        return {
          async run() {
            if (injectedLedgerFailures < 1) {
              injectedLedgerFailures++;
              throw Error("SYNTHETIC_LEDGER_FINISH_FAILURE");
            }
            return bound.run();
          },
        };
      },
    };
  };
  let interruptedCapture;
  try {
    interruptedCapture = await call(ALICE, "/materials/regenerate-questions", {
      method: "POST",
      input: retryGeneration,
    });
  } finally {
    f.DB.prepare = originalPrepare;
  }
  assert.equal(injectedLedgerFailures, 1);
  assert.equal(interruptedCapture.modelJob.state, "unknown");
  assert.equal(sends.length, 2);
  const foreign = await f.request(BOB, "/materials/regenerate-questions", {
    method: "POST",
    headers: {
      "X-Workbench-Question-Status": "question-status-v2",
      "X-Workbench-Question-Recovery": "captured-v1",
    },
    input: retryGeneration,
  });
  foreign.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(BOB));
  assert.notEqual((await runtime.request(foreign)).status, 200);
  assert.equal(sends.length, 2);
  const revokedAt = new Date().toISOString();
  await f.run(
    "UPDATE material_upload_receipts SET revoked_at=?, payload=json_set(payload,'$.revokedAt',?) WHERE version_id=?",
    revokedAt,
    revokedAt,
    missing.receipt.materialVersionId,
  );
  const revoked = await f.request(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    headers: {
      "X-Workbench-Question-Status": "question-status-v2",
      "X-Workbench-Question-Recovery": "captured-v1",
    },
    input: retryGeneration,
  });
  revoked.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(ALICE));
  assert.notEqual((await runtime.request(revoked)).status, 200);
  assert.equal(sends.length, 2);
  await f.run(
    "UPDATE material_upload_receipts SET revoked_at=NULL, payload=json_set(payload,'$.revokedAt',NULL) WHERE version_id=?",
    missing.receipt.materialVersionId,
  );
  const generated = await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    headers: {
      "X-Workbench-Question-Status": "question-status-v2",
      "X-Workbench-Question-Recovery": "captured-v1",
    },
    input: retryGeneration,
  });
  assert.equal(generated.state, "committed");
  assert.equal(generated.modelJob.intent, "recall_questions");
  assert.equal(generated.modelJob.state, "complete");
  assert.equal(generated.draft.value.recallQuestions.length, 5);
  assert.ok(
    generated.draft.value.warnings.some((warning) =>
      /1 道练习因核对或数量限制未保留/.test(warning),
    ),
  );
  assert.deepEqual(
    generated.draft.value.classification,
    missing.draft.draft.value.classification,
  );
  assert.equal(sends.length, 2);
  assert.equal(sends[1].domain, "unnc-intake-model-v1");
  assert.equal(sends[1].generationIntent, "recall_questions");
  assert.deepEqual(sends[1].courses, []);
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
  assert.deepEqual(
    await call(
      ALICE,
      "/materials/regenerate-questions?" + new URLSearchParams(unknownInput),
    ),
    unknown,
  );
  assert.equal(
    sends.length,
    4,
    "read-only unknown status sends no model request",
  );
  await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: unknownInput,
  });
  await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: { ...unknownInput, operationId: crypto.randomUUID() },
  });
  assert.equal(sends.length, 4);
  const missingCapture = await f.request(
    ALICE,
    "/materials/regenerate-questions",
    {
      method: "POST",
      headers: {
        "X-Workbench-Question-Status": "question-status-v2",
        "X-Workbench-Question-Recovery": "captured-v1",
      },
      input: unknownInput,
    },
  );
  missingCapture.headers.set(
    "Cookie",
    "__Host-workbench=" + f.tokens.get(ALICE),
  );
  const missingCaptureResponse = await runtime.request(missingCapture);
  assert.equal(missingCaptureResponse.status, 200);
  assert.equal((await missingCaptureResponse.json()).modelJob.state, "unknown");
  assert.equal(sends.length, 4);
  assert.equal((await f.r2.MATERIAL_CLEAN.list()).objects.length, 0);
  // A source read can fail before the background job is claimed. The same
  // queued operation remains available to the next scheduled step.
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
            if (++sourceReads === 3)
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
  assert.ok(sourceReads >= 3);
  assert.equal(beforeProvider.state, "committed");
  assert.equal(beforeProvider.modelJob.state, "queued");
  assert.equal(
    sends.length,
    5,
    "pre-claim source read failure invoked no transport",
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
  await runtime.automatic(false);
  const recovered = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(interruptedInput),
    { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
  );
  assert.equal(recovered.modelJob.state, "complete");
  assert.equal(recovered.draft.value.recallQuestions.length, 5);
  assert.equal(
    sends.length,
    6,
    "the original queued operation sends once after source recovery",
  );
  // Historical OCR can have persisted an empty page snapshot. It remains a
  // retained own material, but cannot support question generation or a charge.
  const empty = await uploadWithoutQuestions("Empty stored OCR");
  const emptyRow = await f.DB.prepare(
    "SELECT payload FROM material_intakes WHERE intake_id=?",
  )
    .bind(empty.receipt.intakeId)
    .first();
  const emptyRecord = JSON.parse(emptyRow.payload);
  emptyRecord.pages = emptyRecord.pages.map((page) => ({
    ...page,
    text: "   \n",
  }));
  emptyRecord.status.document.visualPageCount = 1;
  await f.run(
    "UPDATE material_intakes SET payload=? WHERE intake_id=?",
    JSON.stringify(emptyRecord),
    empty.receipt.intakeId,
  );
  const usageBefore = (
    await f.DB.prepare("SELECT COUNT(*) n FROM ai_daily_usage").first()
  ).n;
  const sendsBefore = sends.length;
  const unsupported = await requestAs(
    ALICE,
    "/materials/regenerate-questions",
    {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      materialVersionId: empty.receipt.materialVersionId,
    },
  );
  assert.equal(unsupported.status, 403);
  assert.equal((await unsupported.json()).error.code, "SOURCE_UNAVAILABLE");
  assert.equal(
    sends.length,
    sendsBefore,
    "empty stored OCR invokes no model transport",
  );
  assert.equal(
    (await f.DB.prepare("SELECT COUNT(*) n FROM ai_daily_usage").first()).n,
    usageBefore,
    "empty stored OCR creates no reservation or charge",
  );
  const longText = "Synthetic concept and evidence. ".repeat(10000);
  omitRecallQuestions = true;
  const office = unzipSync(officeSample("docx"));
  office["word/document.xml"] = strToU8(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${longText}</w:t></w:r></w:p></w:body></w:document>`,
  );
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "synthetic-private.docx");
  form.set(
    "file",
    new Blob([zipSync(office, { level: 0 })]),
    "synthetic-private.docx",
  );
  const longUpload = await call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  const longParsed = await call(ALICE, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: longUpload.intakeId,
      expectedRevision: longUpload.revision,
    },
  });
  const beforeLong = sends.length;
  assert.equal(longParsed.modelJob.state, "queued");
  const longDraft = await call(ALICE, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: longParsed.modelJob.operationId,
      intakeId: longUpload.intakeId,
      expectedRevision: longParsed.revision,
    },
  });
  assert.equal(longDraft.modelJob.state, "complete");
  const parts = sends.slice(beforeLong);
  assert.ok(
    parts.length > 1,
    JSON.stringify({
      count: parts.length,
      state: longDraft.modelJob.state,
      pages: parts.map((part) => part.extractedPages[0].text.length),
      failure: longDraft.failure,
    }),
  );
  const longReceipt = await call(ALICE, "/intake/confirm", {
    method: "POST",
    input: f.confirmation(longDraft),
  });
  omitRecallQuestions = false;
  const beforeLongQuestions = sends.length;
  const longQuestionInput = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    materialVersionId: longReceipt.materialVersionId,
  };
  let failedQuestionLedger = false;
  f.DB.prepare = (sql) => {
    const statement = originalPrepare(sql);
    if (!sql.startsWith("UPDATE material_model_calls SET state='complete'"))
      return statement;
    return {
      bind(...bindings) {
        const bound = statement.bind(...bindings);
        return {
          async run() {
            if (!failedQuestionLedger) {
              failedQuestionLedger = true;
              throw Error("SYNTHETIC_BATCH_QUESTION_LEDGER_FAILURE");
            }
            return bound.run();
          },
        };
      },
    };
  };
  let interruptedQuestions;
  try {
    interruptedQuestions = await call(
      ALICE,
      "/materials/regenerate-questions",
      {
        method: "POST",
        headers: { "X-Workbench-Question-Status": "question-status-v3" },
        input: longQuestionInput,
      },
    );
    // Other older unknown jobs may receive a fair scan first.
    for (
      let i = 0;
      i < 8 && interruptedQuestions.modelJob.state === "queued";
      i++
    ) {
      await runtime.automatic(false);
      interruptedQuestions = await call(
        ALICE,
        "/materials/regenerate-questions?" +
          new URLSearchParams(longQuestionInput),
        { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
      );
    }
  } finally {
    f.DB.prepare = originalPrepare;
  }
  assert.equal(interruptedQuestions.modelJob.state, "unknown");
  assert.equal(sends.length, beforeLongQuestions + 1);
  const recoveredQuestion = await call(
    ALICE,
    "/materials/regenerate-questions",
    {
      method: "POST",
      headers: {
        "X-Workbench-Question-Status": "question-status-v3",
        "X-Workbench-Question-Recovery": "captured-v1",
      },
      input: longQuestionInput,
    },
  );
  assert.equal(recoveredQuestion.modelJob.state, "queued");
  assert.equal(
    sends.length,
    beforeLongQuestions + 1,
    "capture-only recovery must not send the remaining child",
  );
  await f.run(
    "UPDATE platform_owner SET revision='synthetic-owner-changed' WHERE singleton=1",
  );
  await runtime.automatic(false);
  assert.equal(
    sends.length,
    beforeLongQuestions + 1,
    "changed authority must prevent background continuation",
  );
  await f.run(
    "UPDATE platform_owner SET revision='synthetic-owner' WHERE singleton=1",
  );
  const batchRevokedAt = new Date().toISOString();
  await f.run(
    "UPDATE material_upload_receipts SET revoked_at=?, payload=json_set(payload,'$.revokedAt',?) WHERE version_id=?",
    batchRevokedAt,
    batchRevokedAt,
    longReceipt.materialVersionId,
  );
  await runtime.automatic(false);
  assert.equal(
    sends.length,
    beforeLongQuestions + 1,
    "revoked original must prevent background continuation",
  );
  await f.run(
    "UPDATE material_upload_receipts SET revoked_at=NULL, payload=json_set(payload,'$.revokedAt',NULL) WHERE version_id=?",
    longReceipt.materialVersionId,
  );
  await runtime.automatic(false);
  let longQuestions = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(longQuestionInput),
    { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
  );
  for (let i = 0; i < 8 && longQuestions.modelJob.state === "queued"; i++) {
    await runtime.automatic(false);
    longQuestions = await call(
      ALICE,
      "/materials/regenerate-questions?" +
        new URLSearchParams(longQuestionInput),
      { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
    );
  }
  assert.equal(longQuestions.modelJob.state, "complete");
  assert.ok(sends.length > beforeLongQuestions + 1);
  assert.ok(longQuestions.draft.value.recallQuestions.length > 0);
  assert.ok(
    longQuestions.draft.value.warnings.some((item) =>
      item.includes("分批结果"),
    ),
  );
  assert.equal(
    parts.map((part) => part.extractedPages[0].text).join(""),
    longText.trim(),
  );
  assert.equal(
    new Set(parts.map((part) => part.operationId)).size,
    parts.length,
  );
  assert.ok(
    parts.every(
      (part) =>
        part.textBatch.parentOperationId === longParsed.modelJob.operationId,
    ),
  );
  // The next synthetic upload loses the first ledger acknowledgment. The
  // automatic runner must recover that same capture before sending batch two.
  omitRecallQuestions = true;
  form.set("operationId", crypto.randomUUID());
  form.set("processingMode", "automatic");
  form.set("courseId", longDraft.draft.value.classification.courseId);
  form.set("generateExercises", "false");
  const auto = await call(ALICE, "/intake/upload", { method: "POST", form });
  const beforeAuto = sends.length;
  let injected = false;
  f.DB.prepare = (sql) => {
    const statement = originalPrepare(sql);
    if (!sql.startsWith("UPDATE material_model_calls SET state='complete'"))
      return statement;
    return {
      bind(...bindings) {
        const bound = statement.bind(...bindings);
        return {
          async run() {
            if (!injected) {
              injected = true;
              throw Error("SYNTHETIC_BATCH_LEDGER_FAILURE");
            }
            return bound.run();
          },
        };
      },
    };
  };
  try {
    await runtime.automatic(false);
  } finally {
    f.DB.prepare = originalPrepare;
  }
  assert.equal(injected, true);
  const afterFailure = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(auto.intakeId)
        .first()
    ).payload,
  );
  assert.equal(afterFailure.status.modelJob.state, "unknown");
  assert.equal(sends.length, beforeAuto + 1);
  await runtime.automatic(false);
  const afterResume = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(auto.intakeId)
        .first()
    ).payload,
  );
  assert.equal(afterResume.status.modelJob.state, "complete");
  assert.ok(sends.length > beforeAuto + 1);
  assert.equal(
    new Set(sends.slice(beforeAuto).map((item) => item.operationId)).size,
    sends.length - beforeAuto,
  );
  form.set("operationId", crypto.randomUUID());
  const noCapture = await call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  const beforeUnknown = sends.length;
  loseResponse = true;
  try {
    await runtime.automatic(false);
  } finally {
    loseResponse = false;
  }
  assert.equal(sends.length, beforeUnknown + 1);
  await runtime.automatic(false);
  const stillUnknown = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(noCapture.intakeId)
        .first()
    ).payload,
  );
  assert.equal(stillUnknown.status.modelJob.state, "unknown");
  assert.equal(
    sends.length,
    beforeUnknown + 1,
    "missing capture must not resend the uncertain child",
  );
});

test("configured visual continuation preserves two blank pages between content batches", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    r2Buckets: ["MATERIAL_ORIGINALS", "MATERIAL_CLEAN"],
    enabled: false,
    origin: "https://runtime.example.invalid",
  });
  await learningSchema(f);
  await f.run("DELETE FROM course_catalog");
  await f.run(
    "INSERT INTO platform_owner(singleton,user_id,revision) VALUES(1,?,'synthetic-owner')",
    ALICE,
  );
  const monetary = { ...api.RUNTIME_PLATFORM_BUDGET_POLICY };
  delete monetary.intakeIds;
  delete monetary.resourceScopes;
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    "stage2-budget:platform-ai-budget",
    JSON.stringify({
      schemaVersion: "platform-ai-budget-v2",
      policyHash: await api.requestHash(monetary),
      revision: 0,
      reservations: [],
    }),
  );
  let denyThird = false;
  const originals = new Proxy(f.r2.MATERIAL_ORIGINALS, {
    get(target, key) {
      if (key === "get")
        return async (name) =>
          denyThird && /\/3$/.test(name) ? null : target.get(name);
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    STAGE2_ACCESS_ENABLED: "true",
    MATERIAL_ORIGINALS: originals,
    MATERIAL_CLEAN: f.r2.MATERIAL_CLEAN,
    GRADER_API_KEY: "SYNTHETIC_ONLY",
  });
  const sends = [];
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = async (_url, init) => {
    const wire = JSON.parse(init.body);
    const input = JSON.parse(
      JSON.parse(wire.messages[1].content[0].text).source.split("\n")[0],
    );
    sends.push(input);
    const visualPages = input.extractedPages.map(({ page }) => ({
      page,
      unit: "page",
      text:
        page === 3 || page === 4 ? "" : `Synthetic recognized page ${page}.`,
    }));
    const first = visualPages[0];
    const draft = {
      schemaVersion: "unnc-stage2-v1",
      classification: {
        courseId: input.courses[0].courseId,
        academicYear: input.courses[0].academicYear,
        term: input.courses[0].term,
        officialWeek: null,
        materialType: "lecture",
        title: first.text
          ? "Synthetic scanned material"
          : "UNTRUSTED BLANK BATCH",
        confidence: "high",
        evidence: [
          { page: first.page, unit: "page", excerpt: first.text || "invented" },
        ],
      },
      tasks: [],
      warnings: [],
    };
    return Response.json({
      model: "deepseek-flash",
      choices: [
        {
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: JSON.stringify({ visualPages, draft }),
          },
        },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 },
    });
  };
  const runtime = await api.ensureConfiguredProductionRuntime(f.env);
  const call = async (actor, route, options) => {
    const request = await f.request(actor, route, options);
    request.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(actor));
    const response = await runtime.request(request);
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  };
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
  const courses = await call(ALICE, "/courses");
  const courseId = Array.isArray(courses)
    ? courses[0].courseId
    : courses.courses[0].courseId;
  const objects = Array.from(
    new TextDecoder()
      .decode(textPdf(""))
      .matchAll(/\d+ 0 obj\n([\s\S]*?)\nendobj/g),
    (match) => match[1],
  );
  const refs = [3, ...Array.from({ length: 8 }, (_, index) => index + 6)];
  objects[1] = `<< /Type /Pages /Kids [${refs.map((id) => `${id} 0 R`).join(" ")}] /Count 9 >>`;
  objects.push(...Array(8).fill(objects[2]));
  let pdf = "%PDF-1.7\n";
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const png = Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
      "base64",
    ),
  );
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "synthetic.pdf");
  form.set("file", new Blob([pdf]), "synthetic.pdf");
  form.set("processingMode", "automatic");
  form.set("courseId", courseId);
  form.set("generateExercises", "false");
  form.set("visualContinuation", "true");
  form.set("reviewBeforeArchive", "true");
  for (let page = 1; page <= 8; page++)
    form.set(`image${page}`, new Blob([png]), `page-${page}.png`);
  const upload = await call(ALICE, "/intake/upload", { method: "POST", form });
  await runtime.automatic(false);
  const parsed = await call(
    ALICE,
    `/intake/status?intakeId=${upload.intakeId}`,
  );
  assert.equal(parsed.document.unitCount, 9);
  const continuation = new FormData();
  continuation.set("contractVersion", "unnc-stage2-v1");
  continuation.set("operationId", crypto.randomUUID());
  continuation.set("intakeId", upload.intakeId);
  continuation.set("expectedRevision", parsed.revision);
  continuation.set("firstPage", "9");
  continuation.set("image1", new Blob([png]), "page-9.png");
  await call(ALICE, "/intake/visual-batch", {
    method: "POST",
    form: continuation,
  });
  const prepare = f.DB.prepare;
  let injected = false;
  f.DB.prepare = (sql) => {
    const statement = prepare(sql);
    if (!sql.startsWith("UPDATE material_model_calls SET state='complete'"))
      return statement;
    return {
      bind(...bindings) {
        const bound = statement.bind(...bindings);
        return {
          async run() {
            if (!injected) {
              injected = true;
              throw Error("SYNTHETIC_CAPTURE_ACK_LOST");
            }
            return bound.run();
          },
        };
      },
    };
  };
  try {
    await runtime.automatic(false);
  } finally {
    f.DB.prepare = prepare;
  }
  assert.equal(injected, true);
  const interrupted = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(upload.intakeId)
        .first()
    ).payload,
  );
  assert.equal(interrupted.status.modelJob.state, "unknown");
  assert.equal(sends.length, 1);
  denyThird = true;
  await runtime.automatic(false);
  let failed = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(upload.intakeId)
        .first()
    ).payload,
  );
  assert.equal(failed.status.modelJob.state, "failed");
  assert.equal(failed.visualBatches.batches[0].state, "complete");
  assert.equal(failed.visualBatches.batches[1].state, "not_sent");
  assert.equal(sends.length, 1);
  const progress = await call(
    ALICE,
    `/intake/visual-progress?intakeId=${upload.intakeId}`,
  );
  assert.equal(progress.resumable, true);
  const resume = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: upload.intakeId,
    expectedRevision: progress.revision,
  };
  const foreign = await f.request(BOB, "/intake/visual-resume", {
    method: "POST",
    input: resume,
  });
  foreign.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(BOB));
  assert.notEqual((await runtime.request(foreign)).status, 200);
  denyThird = false;
  const resumed = await call(ALICE, "/intake/visual-resume", {
    method: "POST",
    input: resume,
  });
  assert.equal(resumed.modelJob.state, "queued");
  assert.deepEqual(
    await call(ALICE, "/intake/visual-resume", {
      method: "POST",
      input: resume,
    }),
    resumed,
  );
  const afterResume = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(upload.intakeId)
        .first()
    ).payload,
  );
  assert.equal(
    afterResume.visualBatches.batches[0].operationId,
    failed.visualBatches.batches[0].operationId,
  );
  assert.notEqual(
    afterResume.visualBatches.batches[1].operationId,
    failed.visualBatches.batches[1].operationId,
  );
  let record;
  for (let attempt = 0; attempt < 5; attempt++) {
    await runtime.automatic(false);
    const row = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(upload.intakeId)
      .first();
    record = JSON.parse(row.payload);
    if (record.status.modelJob.state === "complete") break;
  }
  assert.equal(
    record.status.modelJob.state,
    "complete",
    JSON.stringify(record.status),
  );
  assert.equal(sends.length, 5);
  assert.deepEqual(
    sends.map((item) => item.extractedPages.map((page) => page.page)),
    [[1, 2], [3, 4], [5, 6], [7, 8], [9]],
  );
  assert.equal(record.pages[2].text, "");
  assert.equal(record.pages[3].text, "");
  assert.equal(
    record.draft.value.classification.title,
    "Synthetic scanned material",
  );
  assert.equal(record.pages[8].text, "Synthetic recognized page 9.");
  if (record.autoProcess.state !== "needs_review") {
    await runtime.automatic(false);
    record = JSON.parse(
      (
        await f.DB.prepare(
          "SELECT payload FROM material_intakes WHERE intake_id=?",
        )
          .bind(upload.intakeId)
          .first()
      ).payload,
    );
  }
  assert.equal(record.autoProcess.state, "needs_review");
  assert.equal(record.status.receipt.materialVersionId, null);
});
