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
      'export * from "./cloud/access/site-maintenance.ts";export * from "./cloud/production-assembly.ts";export * from "./cloud/production-deepseek.ts";export * from "./cloud/model-request-proof.ts";export * from "./cloud/intake/automatic-runner-lease.ts";export {hasNativeAccountPolicy} from "./cloud/accounts.ts";export {sessionRole} from "./cloud/handler.ts";export {temporaryQuotaActive} from "./cloud/intake/quota-window.ts";',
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

test("queued regeneration stays account-scoped and completes in background", async (t) => {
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
    rejectRecall = false,
    rejectRecallAt = 0,
    addUnrelatedCourse = false,
    includeInvalidQuestion = false,
    recallGate = null,
    onRecallStarted = () => {};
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
    if (recallOnly && recallGate) {
      onRecallStarted();
      await recallGate;
    }
    if (recallOnly && rejectRecallAt > 0 && --rejectRecallAt === 0)
      return Response.json(
        { error: { code: "synthetic_rejection" } },
        { status: 403 },
      );
    if (recallOnly && rejectRecall)
      return Response.json(
        { error: { code: "synthetic_rejection" } },
        { status: 403 },
      );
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
  const missing = await uploadWithoutQuestions(
    "Background question generation",
  );
  const input = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    materialVersionId: missing.receipt.materialVersionId,
  };
  const before = sends.length;
  const queued = await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input,
  });
  assert.equal(queued.modelJob.state, "queued");
  assert.equal(sends.length, before, "admission must not send a model request");
  const duplicate = await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: { ...input, operationId: crypto.randomUUID() },
  });
  assert.equal(duplicate.modelJob.operationId, input.operationId);
  assert.equal(sends.length, before);
  const foreign = await f.request(
    BOB,
    "/materials/regenerate-questions?" + new URLSearchParams(input),
    { headers: { "X-Workbench-Question-Status": "question-status-v4" } },
  );
  foreign.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(BOB));
  assert.notEqual((await runtime.request(foreign)).status, 200);
  await runtime.automatic(false);
  const status = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(input),
    { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
  );
  assert.equal(status.modelJob.state, "complete");
  assert.equal(sends.length, before + 1);
  assert.ok(status.draft.value.recallQuestions.length);

  // A scheduled question sweep selects one job per wake. It does not use the
  // automatic-upload runner slots; each source retains its own receipt.
  const queuedSources = [];
  for (const label of ["A", "B", "C"])
    queuedSources.push(await uploadWithoutQuestions("Queued source " + label));
  const queuedInputs = queuedSources.map((source) => ({
    ...input,
    operationId: crypto.randomUUID(),
    materialVersionId: source.receipt.materialVersionId,
  }));
  for (const entry of queuedInputs)
    await call(ALICE, "/materials/regenerate-questions", {
      method: "POST",
      input: entry,
    });
  const beforeQueued = sends.length;
  for (let completed = 1; completed <= queuedInputs.length; completed++) {
    await runtime.automatic(false);
    assert.equal(sends.length, beforeQueued + completed);
    const states = [];
    for (const entry of queuedInputs) {
      const value = await call(
        ALICE,
        "/materials/regenerate-questions?" + new URLSearchParams(entry),
        { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
      );
      states.push(value.modelJob.state);
      if (value.modelJob.state === "complete")
        assert.ok(value.draft.value.recallQuestions.length);
    }
    assert.equal(
      states.filter((state) => state === "complete").length,
      completed,
    );
    assert.equal(
      states.filter((state) => state === "queued").length,
      queuedInputs.length - completed,
    );
  }
  await runtime.automatic(false);
  assert.equal(
    sends.length,
    beforeQueued + queuedInputs.length,
    "a completed job is not sent again",
  );

  // With the cutover fence absent, a scan and a question job may both make
  // progress in one wake, but they run through their respective paths.
  const mixedSource = await uploadWithoutQuestions(
    "Mixed archived question source",
  );
  const mixedInput = {
    ...input,
    operationId: crypto.randomUUID(),
    materialVersionId: mixedSource.receipt.materialVersionId,
  };
  await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: mixedInput,
  });
  const courseId = (await call(ALICE, "/courses")).courses[0].courseId;
  const mixedForm = new FormData();
  mixedForm.set("contractVersion", "unnc-stage2-v1");
  mixedForm.set("operationId", crypto.randomUUID());
  mixedForm.set("filename", "mixed-upload.pdf");
  mixedForm.set(
    "file",
    new Blob([textPdf("Mixed uploaded material. " + prose)]),
    "mixed-upload.pdf",
  );
  mixedForm.set("processingMode", "automatic");
  mixedForm.set("courseId", courseId);
  mixedForm.set("generateExercises", "true");
  const mixedUpload = await call(ALICE, "/intake/upload", {
    method: "POST",
    form: mixedForm,
  });
  const beforeMixed = sends.length;
  await runtime.automatic(false);
  assert.equal(sends.length, beforeMixed + 2);
  const mixedQuestion = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(mixedInput),
    { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
  );
  assert.equal(mixedQuestion.modelJob.state, "complete");
  const mixedStored = await f.DB.prepare(
    "SELECT owner_id,payload FROM material_intakes WHERE intake_id=?",
  )
    .bind(mixedUpload.intakeId)
    .first();
  assert.equal(mixedStored.owner_id, ALICE);
  assert.equal(
    JSON.parse(mixedStored.payload).status.modelJob.state,
    "complete",
  );
  await runtime.automatic(false);
  assert.equal(
    sends.length,
    beforeMixed + 2,
    "completed mixed work is not resent",
  );

  // Two scheduler wakeups for the same in-flight question must not send it
  // twice. After its work deadline expires, recovery is capture-only and must
  // still not replay the model request, even while the first call is held.
  const heldSource = await uploadWithoutQuestions(
    "In-flight question recovery",
  );
  const heldInput = {
    ...input,
    operationId: crypto.randomUUID(),
    materialVersionId: heldSource.receipt.materialVersionId,
  };
  await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: heldInput,
  });
  let releaseRecall, markStarted;
  recallGate = new Promise((resolve) => {
    releaseRecall = resolve;
  });
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  onRecallStarted = markStarted;
  const beforeHeld = sends.length;
  const running = runtime.automatic(false);
  try {
    await Promise.race([
      started,
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("question request did not start")),
          15000,
        ).unref(),
      ),
    ]);
    assert.equal(sends.length, beforeHeld + 1);
    const slots = await f.DB.prepare(
      "SELECT id FROM workbench_snapshot WHERE id IN (?,?)",
    )
      .bind("automatic-upload-runner:v1", "automatic-upload-runner:v1:slot:1")
      .all();
    assert.equal(
      slots.results.length,
      0,
      "question sweep does not claim upload slots",
    );
    const publicStatus = await call(
      ALICE,
      "/materials/regenerate-questions?" + new URLSearchParams(heldInput),
      { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
    );
    assert.equal(publicStatus.modelJob.operationId, heldInput.operationId);
    const current = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(heldSource.receipt.intakeId)
      .first();
    assert.equal(JSON.parse(current.payload).status.modelJob.state, "running");
    await runtime.automatic(false);
    assert.equal(
      sends.length,
      beforeHeld + 1,
      "concurrent wake must not resend the in-flight question",
    );
    await f.run(
      "UPDATE material_intakes SET payload=json_set(payload,'$.workDeadline',?) WHERE intake_id=?",
      new Date(Date.now() - 1000).toISOString(),
      heldSource.receipt.intakeId,
    );
    await runtime.automatic(false);
    assert.equal(
      sends.length,
      beforeHeld + 1,
      "expired question recovery must not resend",
    );
  } finally {
    releaseRecall();
    recallGate = null;
    onRecallStarted = () => {};
  }
  await running;
  await runtime.automatic(false);
  assert.equal(
    sends.length,
    beforeHeld + 1,
    "recovery must not replay the provider call",
  );
  // Keep unresolved work behind later independent test cases without changing
  // its job state, source, receipt, or delivery evidence.
  await f.run(
    "UPDATE material_intakes SET payload=json_set(payload,'$.touchedAt','2999-01-01T00:00:00.000Z') WHERE intake_id=?",
    heldSource.receipt.intakeId,
  );

  const rejectedSource = await uploadWithoutQuestions(
    "Rejected background question generation",
  );
  const rejectedInput = {
    ...input,
    operationId: crypto.randomUUID(),
    materialVersionId: rejectedSource.receipt.materialVersionId,
  };

  rejectRecall = true;
  await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: rejectedInput,
  });
  const beforeRejection = sends.length;
  await runtime.automatic(false);
  const rejected = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(rejectedInput),
    { headers: { "X-Workbench-Question-Status": "question-status-v4" } },
  );
  assert.equal(rejected.modelJob.state, "unknown");
  assert.equal(rejected.providerRejection, "access_denied");
  assert.equal(sends.length, beforeRejection + 1);
  rejectRecall = false;
  const retry = { ...rejectedInput, operationId: crypto.randomUUID() };
  const readmitted = await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: retry,
  });
  assert.equal(readmitted.modelJob.state, "queued");
  assert.equal(
    sends.length,
    beforeRejection + 1,
    "explicit retry only queues work",
  );
  await runtime.automatic(false);
  const retried = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(retry),
    { headers: { "X-Workbench-Question-Status": "question-status-v4" } },
  );
  assert.equal(retried.modelJob.state, "complete");

  // A rejected later batch must not discard or repeat already paid work.
  const longText = "Synthetic concept and evidence. ".repeat(10000);
  const office = unzipSync(officeSample("docx"));
  office["word/document.xml"] = strToU8(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${longText}</w:t></w:r></w:p></w:body></w:document>`,
  );
  omitRecallQuestions = true;
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "synthetic-private.docx");
  form.set(
    "file",
    new Blob([zipSync(office, { level: 0 })]),
    "synthetic-private.docx",
  );
  const uploaded = await call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  const parsed = await call(ALICE, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: uploaded.intakeId,
      expectedRevision: uploaded.revision,
    },
  });
  const drafted = await call(ALICE, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: parsed.modelJob.operationId,
      intakeId: uploaded.intakeId,
      expectedRevision: parsed.revision,
    },
  });
  assert.equal(drafted.modelJob.state, "complete");
  const longReceipt = await call(ALICE, "/intake/confirm", {
    method: "POST",
    input: f.confirmation(drafted),
  });
  omitRecallQuestions = false;
  const longInput = {
    ...input,
    operationId: crypto.randomUUID(),
    materialVersionId: longReceipt.materialVersionId,
  };
  const queuedLong = await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: longInput,
  });
  assert.equal(queuedLong.modelJob.state, "queued");
  rejectRecallAt = 2;
  const beforeLong = sends.length;
  await runtime.automatic(false);
  const partial = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(longInput),
    { headers: { "X-Workbench-Question-Status": "question-status-v5" } },
  );
  assert.equal(partial.modelJob.state, "unknown");
  assert.equal(partial.providerRejection, "access_denied_partial");
  assert.equal(sends.length, beforeLong + 2);
  const older = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(longInput),
    { headers: { "X-Workbench-Question-Status": "question-status-v4" } },
  );
  assert.equal(older.providerRejection, undefined);
  const ledgerBeforeBlockedRetry = await f.DB.prepare(
    "SELECT attempt_id,state,payload FROM material_model_calls WHERE intake_id=? ORDER BY attempt_id",
  )
    .bind(longReceipt.intakeId)
    .all();
  assert.ok(ledgerBeforeBlockedRetry.results.length >= 2);
  const blockedLong = await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: { ...longInput, operationId: crypto.randomUUID() },
  });
  assert.equal(blockedLong.modelJob.operationId, longInput.operationId);
  assert.equal(sends.length, beforeLong + 2);
  const ledgerAfterBlockedRetry = await f.DB.prepare(
    "SELECT attempt_id,state,payload FROM material_model_calls WHERE intake_id=? ORDER BY attempt_id",
  )
    .bind(longReceipt.intakeId)
    .all();
  assert.deepEqual(
    ledgerAfterBlockedRetry.results,
    ledgerBeforeBlockedRetry.results,
  );
  const saved = await f.DB.prepare(
    "SELECT payload FROM material_intakes WHERE intake_id=?",
  )
    .bind(longReceipt.intakeId)
    .first();
  assert.equal(
    JSON.parse(saved.payload).textBatches.batches[0].state,
    "complete",
  );
  form.set("filename", "synthetic-private.pdf");

  const unknownSource = await uploadWithoutQuestions(
    "Unknown background question generation",
  );
  const unknownInput = {
    ...input,
    operationId: crypto.randomUUID(),
    materialVersionId: unknownSource.receipt.materialVersionId,
  };
  await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: unknownInput,
  });
  loseResponse = true;
  const beforeUnknown = sends.length;
  await runtime.automatic(false);
  let unknown = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(unknownInput),
    { headers: { "X-Workbench-Question-Status": "question-status-v4" } },
  );
  if (unknown.modelJob.state === "queued") {
    await runtime.automatic(false);
    unknown = await call(
      ALICE,
      "/materials/regenerate-questions?" + new URLSearchParams(unknownInput),
      { headers: { "X-Workbench-Question-Status": "question-status-v4" } },
    );
  }
  assert.equal(unknown.modelJob.state, "unknown");
  assert.equal(unknown.providerRejection, undefined);
  assert.equal(sends.length, beforeUnknown + 1);
  await runtime.automatic(false);
  const blocked = await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: { ...unknownInput, operationId: crypto.randomUUID() },
  });
  assert.equal(blocked.modelJob.operationId, unknownInput.operationId);
  assert.equal(
    sends.length,
    beforeUnknown + 1,
    "unknown work must not be resent",
  );

  loseResponse = false;
  const staleSource = await uploadWithoutQuestions(
    "Revoked source queue fairness",
  );
  const validSource = await uploadWithoutQuestions(
    "Valid source queue fairness",
  );
  const staleInput = {
    ...input,
    operationId: crypto.randomUUID(),
    materialVersionId: staleSource.receipt.materialVersionId,
  };
  const validInput = {
    ...input,
    operationId: crypto.randomUUID(),
    materialVersionId: validSource.receipt.materialVersionId,
  };
  await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: staleInput,
  });
  await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: validInput,
  });
  await f.run(
    "UPDATE material_intakes SET payload=json_set(payload,'$.touchedAt','2999-01-01T00:00:00.000Z') WHERE json_extract(payload,'$.status.modelJob.state')='unknown'",
  );
  await f.run(
    "UPDATE material_intakes SET payload=json_set(payload,'$.touchedAt','2000-01-01T00:00:00.000Z') WHERE intake_id=?",
    staleSource.receipt.intakeId,
  );
  await f.run(
    "UPDATE material_intakes SET payload=json_set(payload,'$.touchedAt','2001-01-01T00:00:00.000Z') WHERE intake_id=?",
    validSource.receipt.intakeId,
  );
  const revokedAt = new Date().toISOString();
  await f.run(
    "UPDATE material_upload_receipts SET revoked_at=?, payload=json_set(payload,'$.revokedAt',?) WHERE version_id=?",
    revokedAt,
    revokedAt,
    staleInput.materialVersionId,
  );
  const beforeSkip = sends.length;
  const staleCallsBefore = (
    await f.DB.prepare(
      "SELECT count(*) AS n FROM material_model_calls WHERE intake_id=?",
    )
      .bind(staleSource.receipt.intakeId)
      .first()
  ).n;
  const staleBefore = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(staleSource.receipt.intakeId)
        .first()
    ).payload,
  );
  await runtime.automatic(false);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) AS n FROM material_model_calls WHERE intake_id=?",
      )
        .bind(staleSource.receipt.intakeId)
        .first()
    ).n,
    staleCallsBefore,
    "revoked source must not create a provider attempt",
  );
  assert.equal(
    sends.length,
    beforeSkip,
    "the revoked source cannot start a model call",
  );
  const staleAfter = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(staleSource.receipt.intakeId)
        .first()
    ).payload,
  );

  assert.ok(staleAfter.touchedAt > staleBefore.touchedAt);
  delete staleAfter.touchedAt;
  delete staleBefore.touchedAt;
  assert.deepEqual(
    staleAfter,
    staleBefore,
    "skipping cannot alter status, source, batches or receipts",
  );
  await runtime.automatic(false);
  const validStatus = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(validInput),
    { headers: { "X-Workbench-Question-Status": "question-status-v5" } },
  );
  assert.equal(
    validStatus.modelJob.state,
    "complete",
    "a blocked task cannot starve a later task",
  );
  assert.equal(sends.length, beforeSkip + 1);

  const candidateSource = await uploadWithoutQuestions(
    "Per-intake candidate question source",
  );
  const candidateInput = {
    ...input,
    operationId: crypto.randomUUID(),
    materialVersionId: candidateSource.receipt.materialVersionId,
  };
  const candidateQueued = await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: candidateInput,
  });
  assert.equal(candidateQueued.modelJob.state, "queued");
  const beforeCandidate = sends.length;
  await runtime.automaticCandidate(ALICE, candidateQueued.intakeId);
  const candidateDone = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(candidateInput),
    { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
  );
  assert.equal(candidateDone.modelJob.state, "complete");
  assert.equal(sends.length, beforeCandidate + 1);
  assert.ok(candidateDone.draft.value.recallQuestions.length);

  const failedSource = await uploadWithoutQuestions(
    "Visible question generation failure",
  );
  const failedInput = {
    ...input,
    operationId: crypto.randomUUID(),
    materialVersionId: failedSource.receipt.materialVersionId,
  };
  const failedQueued = await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: failedInput,
  });
  assert.equal(failedQueued.modelJob.state, "queued");
  rejectRecall = true;
  await runtime.automaticCandidate(ALICE, failedQueued.intakeId);
  rejectRecall = false;
  const failedStatus = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(failedInput),
    { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
  );
  assert.notEqual(failedStatus.modelJob.state, "queued");
  assert.ok(
    failedStatus.modelJob.state === "failed" ||
      failedStatus.modelJob.state === "unknown",
  );
  assert.ok(failedStatus.failure?.code);

  const revokedCandidateSource = await uploadWithoutQuestions(
    "Per-intake revoked source must not stay queued",
  );
  const revokedCandidateInput = {
    ...input,
    operationId: crypto.randomUUID(),
    materialVersionId: revokedCandidateSource.receipt.materialVersionId,
  };
  const revokedQueued = await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: revokedCandidateInput,
  });
  assert.equal(revokedQueued.modelJob.state, "queued");
  const revokedAtCandidate = new Date().toISOString();
  await f.run(
    "UPDATE material_upload_receipts SET revoked_at=?, payload=json_set(payload,'$.revokedAt',?) WHERE version_id=?",
    revokedAtCandidate,
    revokedAtCandidate,
    revokedCandidateInput.materialVersionId,
  );
  const beforeRevokedCandidate = sends.length;
  await runtime.automaticCandidate(
    ALICE,
    revokedCandidateSource.receipt.intakeId,
  );
  const revokedCandidateRecord = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(revokedCandidateSource.receipt.intakeId)
        .first()
    ).payload,
  );
  assert.equal(revokedCandidateRecord.status.modelJob.state, "failed");
  assert.ok(revokedCandidateRecord.status.failure?.code);
  assert.equal(sends.length, beforeRevokedCandidate);
});
