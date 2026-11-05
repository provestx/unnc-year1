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
    onRecallStarted = () => {},
    mixedGate = null,
    onMixedStarted = () => {},
    expireOnReadIntake = null,
    runnerExpired = false;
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
    if (mixedGate) {
      onMixedStarted();
      await mixedGate;
    }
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
  const originals = new Proxy(f.r2.MATERIAL_ORIGINALS, {
    get(target, key) {
      if (key === "get")
        return async (name) => {
          if (expireOnReadIntake && !runnerExpired) {
            const row = await f.DB.prepare(
              "SELECT payload FROM material_intakes WHERE intake_id=?",
            )
              .bind(expireOnReadIntake)
              .first();
            const token =
              row && JSON.parse(row.payload).questionRecovery?.runnerToken;
            if (token) {
              const slots = await f.DB.prepare(
                "SELECT id,payload FROM workbench_snapshot WHERE id IN (?,?)",
              )
                .bind(
                  "automatic-upload-runner:v1",
                  "automatic-upload-runner:v1:slot:1",
                )
                .all();
              const slot = slots.results.find(
                (value) => JSON.parse(value.payload).token === token,
              );
              assert.ok(slot);
              const lease = JSON.parse(slot.payload);
              lease.until = new Date(Date.now() - 1000).toISOString();
              await f.run(
                "UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=?",
                JSON.stringify(lease),
                slot.id,
                slot.payload,
              );
              runnerExpired = true;
            }
          }
          return target.get(name);
        };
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

  // Distinct archived originals can generate in parallel while sharing the
  // same two execution slots and retaining independent operation receipts.
  const parallelA = await uploadWithoutQuestions(
    "Parallel archived question A",
  );
  const parallelB = await uploadWithoutQuestions(
    "Parallel archived question B",
  );
  const parallelC = await uploadWithoutQuestions(
    "Parallel archived question C",
  );
  const parallelInputs = [parallelA, parallelB, parallelC].map((source) => ({
    ...input,
    operationId: crypto.randomUUID(),
    materialVersionId: source.receipt.materialVersionId,
  }));
  for (const entry of parallelInputs)
    await call(ALICE, "/materials/regenerate-questions", {
      method: "POST",
      input: entry,
    });
  let releaseRecall,
    bothStarted,
    activeRecall = 0;
  recallGate = new Promise((resolve) => (releaseRecall = resolve));
  const ready = new Promise((resolve) => (bothStarted = resolve));
  onRecallStarted = () => {
    if (++activeRecall === 2) bothStarted();
  };
  const beforeParallel = sends.length;
  const runParallel = runtime.automatic(false);
  try {
    await Promise.race([
      ready,
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("two question requests did not start")),
          15000,
        ).unref(),
      ),
    ]);
    assert.equal(sends.length, beforeParallel + 2);
    assert.equal(await api.acquireAutomaticRunner(f.DB), null);
    assert.equal(await api.acquireAutomaticRunner(f.DB, new Date(), 1), null);
    const slots = await f.DB.prepare(
      "SELECT payload FROM workbench_snapshot WHERE id IN (?,?)",
    )
      .bind("automatic-upload-runner:v1", "automatic-upload-runner:v1:slot:1")
      .all();
    const publicStatus = await call(
      ALICE,
      "/materials/regenerate-questions?" +
        new URLSearchParams(parallelInputs[0]),
      { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
    );
    for (const slot of slots.results) {
      assert.equal(
        JSON.stringify(sends.slice(beforeParallel)).includes(
          JSON.parse(slot.payload).token,
        ),
        false,
        "private slot token must not enter model input",
      );
      assert.equal(
        JSON.stringify(publicStatus).includes(JSON.parse(slot.payload).token),
        false,
        "private slot token must not enter status output",
      );
    }
    assert.deepEqual(await runtime.automatic(false), []);
    assert.equal(
      sends.length,
      beforeParallel + 2,
      "a concurrent wake must not resend either job",
    );
  } finally {
    releaseRecall();
    recallGate = null;
    onRecallStarted = () => {};
  }
  await runParallel;
  for (const entry of parallelInputs.slice(0, 2)) {
    const result = await call(
      ALICE,
      "/materials/regenerate-questions?" + new URLSearchParams(entry),
      { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
    );
    assert.equal(result.modelJob.state, "complete");
    assert.ok(result.draft.value.recallQuestions.length);
  }
  const thirdBefore = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(parallelInputs[2]),
    { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
  );
  assert.equal(thirdBefore.modelJob.state, "queued");
  await runtime.automatic(false);
  const thirdAfter = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(parallelInputs[2]),
    { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
  );
  assert.equal(thirdAfter.modelJob.state, "complete");
  assert.equal(sends.length, beforeParallel + 3);

  // One fresh upload and one archived-material question job can overlap,
  // while occupying the same two slots and keeping their own receipts.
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
  let releaseMixed,
    bothMixed,
    mixedStarted = 0;
  mixedGate = new Promise((resolve) => (releaseMixed = resolve));
  const mixedReady = new Promise((resolve) => (bothMixed = resolve));
  onMixedStarted = () => {
    if (++mixedStarted === 2) bothMixed();
  };
  const beforeMixed = sends.length;
  const runningMixed = runtime.automatic(false);
  try {
    await Promise.race([
      mixedReady,
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("mixed jobs did not overlap")),
          15000,
        ).unref(),
      ),
    ]);
    assert.equal(sends.length, beforeMixed + 2);
    assert.equal(await api.acquireAutomaticRunner(f.DB), null);
    assert.equal(await api.acquireAutomaticRunner(f.DB, new Date(), 1), null);
  } finally {
    releaseMixed();
    mixedGate = null;
    onMixedStarted = () => {};
  }
  await runningMixed;
  const mixedResult = await call(
    ALICE,
    "/materials/regenerate-questions?" + new URLSearchParams(mixedInput),
    { headers: { "X-Workbench-Question-Status": "question-status-v3" } },
  );
  assert.equal(mixedResult.modelJob.state, "complete");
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

  const expiredSource = await uploadWithoutQuestions(
    "Expired runner before model send",
  );
  const expiredInput = {
    ...input,
    operationId: crypto.randomUUID(),
    materialVersionId: expiredSource.receipt.materialVersionId,
  };
  await call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    input: expiredInput,
  });
  const beforeExpiry = sends.length;
  expireOnReadIntake = expiredSource.receipt.intakeId;
  try {
    await runtime.automatic(false);
  } finally {
    expireOnReadIntake = null;
  }
  assert.equal(runnerExpired, true);
  assert.equal(
    sends.length,
    beforeExpiry,
    "expired shared slot must block model send",
  );
  await runtime.automatic(false);
  assert.equal(
    sends.length,
    beforeExpiry,
    "an expired worker cannot trigger a blind resend",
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
    beforeSkip + 1,
    "the independent valid source may run concurrently",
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
});
