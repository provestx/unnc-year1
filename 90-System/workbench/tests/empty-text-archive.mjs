// A one-page PDF with no extractable text can still be archived by hand.
// The course chosen at confirmation must remain readable, and question
// generation must not answer that owned original with a permission denial.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { COURSE_ID, textPdf } from "./fixtures/stage2-dataset.mjs";

const png = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
    "base64",
  ),
);

test("manual archive of an empty scan stays on its course and asks for OCR instead of 403", async (t) => {
  let modelCalls = 0;
  const api = await stage2Api(t);
  const f = await runtimeFixture(t, {
    api,
    parser: {
      async parse() {
        return {
          mediaType: "application/pdf",
          sourceUnit: "page",
          pages: [{ page: 1, unit: "page", text: "" }],
        };
      },
    },
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify(input) {
        modelCalls += 1;
        assert.notEqual(input.generationIntent, "recall_questions");
        return {
          visualPages: [{ page: 1, unit: "page", text: "" }],
          draft: { ignored: true },
        };
      },
    },
  });
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "e2e-test-derivatives.pdf");
  form.set("file", new Blob([textPdf()]), "e2e-test-derivatives.pdf");
  form.set("image1", new Blob([png]), "page-1.png");
  form.set("processingMode", "automatic");
  form.set("courseId", COURSE_ID);
  form.set("generateExercises", "true");
  form.set("reviewBeforeArchive", "true");
  const uploaded = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  assert.equal(uploaded.status, 200, await uploaded.clone().text());
  const staged = await uploaded.json();
  await f.flush();
  const parsedResponse = await f.call(
    ALICE,
    "/intake/status?intakeId=" + staged.intakeId,
  );
  assert.equal(parsedResponse.status, 200, await parsedResponse.clone().text());
  const parsed = await parsedResponse.json();
  assert.equal(parsed.state, "awaiting_confirmation");
  let draft = parsed;
  if (parsed.modelJob?.state === "queued") {
    const drafted = await f.call(ALICE, "/intake/draft", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: parsed.intakeId,
        expectedRevision: parsed.revision,
      },
    });
    assert.equal(drafted.status, 200, await drafted.clone().text());
    draft = await drafted.json();
  }
  assert.equal(draft.modelJob.state, "complete");
  assert.equal(draft.draft.value.classification.courseId, null);
  assert.equal(draft.draft.value.classification.title, "未识别到文字");
  assert.match(draft.draft.value.warnings.join("\n"), /未识别到页面文字/);
  assert.equal(modelCalls, 1);
  const confirmed = await f.call(ALICE, "/intake/confirm", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: draft.intakeId,
      expectedRevision: draft.revision,
      draftRevision: draft.draft.revision,
      classification: {
        courseId: COURSE_ID,
        academicYear: "2026-2027",
        term: "semester_1",
        officialWeek: null,
        materialType: "lecture",
        title: "导数测试课件",
        confidence: "low",
        evidence: [],
      },
      tasks: [],
    },
  });
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const receipt = await confirmed.json();
  const stored = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(draft.intakeId)
        .first()
    ).payload,
  );
  assert.equal(stored.draft.value.classification.courseId, null);
  assert.equal(stored.draft.value.classification.title, "未识别到文字");
  const queue = await f.call(ALICE, "/intake/queue");
  assert.equal(queue.status, 200, await queue.clone().text());
  const queued = (await queue.json()).items.find(
    (item) => item.intakeId === draft.intakeId,
  );
  assert.equal(queued.state, "archived");
  assert.equal(queued.courseId, COURSE_ID);
  assert.equal(queued.materialVersionId, receipt.materialVersionId);
  assert.equal(
    JSON.parse(
      (
        await f.DB.prepare(
          "SELECT payload FROM material_versions WHERE version_id=?",
        )
          .bind(receipt.materialVersionId)
          .first()
      ).payload,
    ).version.courseId,
    COURSE_ID,
  );
  const library = await f.call(ALICE, "/materials/mine", {
    headers: {
      "X-Workbench-Material-Course": "1",
      "X-Workbench-Material-Details": "1",
    },
  });
  assert.equal(library.status, 200, await library.clone().text());
  const materials = (await library.json()).materials;
  assert.equal(materials.length, 1);
  assert.equal(materials[0].materialVersionId, receipt.materialVersionId);
  assert.equal(materials[0].courseId, COURSE_ID);
  assert.equal(materials[0].filename, "e2e-test-derivatives.pdf");
  assert.equal(materials[0].sourceReady, "none");
  const preview = await f.call(
    ALICE,
    "/materials/preview?materialVersionId=" + receipt.materialVersionId,
  );
  assert.equal(preview.status, 200, await preview.clone().text());
  const descriptor = (await preview.json()).personalOriginal;
  assert.equal(descriptor.initialQuestions, "unavailable");
  assert.equal(descriptor.pageText, "empty");
  const understanding = await f.call(
    ALICE,
    "/materials/initial-questions?materialVersionId=" +
      receipt.materialVersionId +
      "&purpose=understanding",
  );
  assert.equal(understanding.status, 200, await understanding.clone().text());
  assert.equal((await understanding.json())?.questions?.length ?? 0, 0);
  const storedPayload = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(draft.intakeId)
        .first()
    ).payload,
  );
  storedPayload.workDeadline = new Date(Date.now() + 120_000).toISOString();
  storedPayload.status.modelJob = {
    operationId: storedPayload.status.modelJob?.operationId ?? crypto.randomUUID(),
    state: "running",
    revision: storedPayload.status.revision,
    attempt: storedPayload.status.attempt,
    intent: "recall_questions",
  };
  await f.run(
    "UPDATE material_intakes SET payload=? WHERE intake_id=?",
    JSON.stringify(storedPayload),
    draft.intakeId,
  );
  const previewDuringGeneration = await f.call(
    ALICE,
    "/materials/preview?materialVersionId=" + receipt.materialVersionId,
  );
  assert.equal(
    previewDuringGeneration.status,
    200,
    await previewDuringGeneration.clone().text(),
  );
  const understandingDuringGeneration = await f.call(
    ALICE,
    "/materials/initial-questions?materialVersionId=" +
      receipt.materialVersionId +
      "&purpose=understanding",
  );
  assert.equal(
    understandingDuringGeneration.status,
    200,
    await understandingDuringGeneration.clone().text(),
  );
  storedPayload.workDeadline = "2020-01-01T00:00:00.000Z";
  storedPayload.status.modelJob.state = "unknown";
  await f.run(
    "UPDATE material_intakes SET payload=? WHERE intake_id=?",
    JSON.stringify(storedPayload),
    draft.intakeId,
  );
  const previewAfterExpiry = await f.call(
    ALICE,
    "/materials/preview?materialVersionId=" + receipt.materialVersionId,
  );
  assert.equal(
    previewAfterExpiry.status,
    200,
    await previewAfterExpiry.clone().text(),
  );
  const understandingAfterExpiry = await f.call(
    ALICE,
    "/materials/initial-questions?materialVersionId=" +
      receipt.materialVersionId +
      "&purpose=understanding",
  );
  assert.equal(
    understandingAfterExpiry.status,
    200,
    await understandingAfterExpiry.clone().text(),
  );
  await f.run(
    "UPDATE material_intakes SET payload=? WHERE intake_id=?",
    JSON.stringify(stored),
    draft.intakeId,
  );
  const foreignUnderstanding = await f.call(
    BOB,
    "/materials/initial-questions?materialVersionId=" +
      receipt.materialVersionId +
      "&purpose=understanding",
  );
  assert.equal(
    foreignUnderstanding.status,
    200,
    await foreignUnderstanding.clone().text(),
  );
  assert.equal(await foreignUnderstanding.json(), null);
  const regenerated = await f.call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    headers: { "X-Workbench-Question-Status": "question-status-v2" },
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      materialVersionId: receipt.materialVersionId,
    },
  });
  assert.equal(regenerated.status, 409, await regenerated.clone().text());
  assert.equal((await regenerated.json()).error.code, "NO_PAGE_TEXT");
  assert.equal(modelCalls, 1);
  const foreign = await f.call(BOB, "/materials/regenerate-questions", {
    method: "POST",
    headers: { "X-Workbench-Question-Status": "question-status-v2" },
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      materialVersionId: receipt.materialVersionId,
    },
  });
  assert.notEqual(foreign.status, 409);
  assert.notEqual((await foreign.json()).error.code, "NO_PAGE_TEXT");
  const initial = await f.call(
    ALICE,
    "/materials/initial-questions?materialVersionId=" +
      receipt.materialVersionId,
  );
  assert.equal(initial.status, 200, await initial.clone().text());
  const questions = await initial.json();
  assert.equal(questions?.questions?.length ?? 0, 0);
  f.objects.clear();
  const missing = await f.call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    headers: { "X-Workbench-Question-Status": "question-status-v2" },
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      materialVersionId: receipt.materialVersionId,
    },
  });
  assert.equal(missing.status, 403, await missing.clone().text());
  assert.equal((await missing.json()).error.code, "SOURCE_UNAVAILABLE");
});
