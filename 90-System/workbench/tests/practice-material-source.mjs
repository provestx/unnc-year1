import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { COURSE_ID, textPdf } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const newer = "2026-11-10T12:00:00.000Z";
const older = "2026-11-01T12:00:00.000Z";
const item = (id, ready, committedAt, name = id) => ({
  materialVersionId: id,
  filename: name + ".pdf",
  displayName: name,
  committedAt,
  uploadedAt: committedAt,
  sourceReady: ready,
});

function score(ready, mode) {
  if (ready === "questions") return 2;
  if (ready === "page_text") return mode === "drill" ? 0 : 1;
  if (ready === "none") return -1;
  return 0;
}
function preferred(items, mode) {
  const ranked = [...items].sort((left, right) => {
    const delta = score(right.sourceReady, mode) - score(left.sourceReady, mode);
    if (delta) return delta;
    return right.committedAt.localeCompare(left.committedAt);
  });
  const top = ranked[0];
  if (!top) return null;
  if (mode === "drill") return top.sourceReady === "questions" ? top : null;
  if (top.sourceReady !== "questions" && top.sourceReady !== "page_text")
    return null;
  return top;
}

test("practice picker prefers current-course materials with usable text", () => {
  const questions = item(
    "11111111-1111-4111-8111-111111111111",
    "questions",
    older,
    "old-questions",
  );
  const pages = item(
    "22222222-2222-4222-8222-222222222222",
    "page_text",
    newer,
    "new-pages",
  );
  const empty = item(
    "33333333-3333-4333-8333-333333333333",
    "none",
    newer,
    "scan",
  );
  assert.equal(preferred([empty, pages, questions], "recall")?.filename, "old-questions.pdf");
  assert.equal(preferred([empty, pages], "recall")?.filename, "new-pages.pdf");
  assert.equal(preferred([empty], "recall"), null);
  assert.equal(preferred([empty, pages], "drill"), null);
  assert.equal(preferred([empty, pages, questions], "drill")?.filename, "old-questions.pdf");
});

test("practice picker groups by course while keeping usable text first", () => {
  const math = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const cs = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const questions = {
    ...item(
      "11111111-1111-4111-8111-111111111111",
      "questions",
      older,
      "old-questions",
    ),
    courseId: math,
  };
  const pages = {
    ...item(
      "22222222-2222-4222-8222-222222222222",
      "page_text",
      newer,
      "new-pages",
    ),
    courseId: cs,
  };
  const empty = {
    ...item(
      "33333333-3333-4333-8333-333333333333",
      "none",
      newer,
      "scan",
    ),
    courseId: cs,
  };
  const groups = new Map();
  for (const row of [empty, pages, questions]) {
    const list = groups.get(row.courseId) ?? [];
    list.push(row);
    groups.set(row.courseId, list);
  }
  const ranked = [...groups.entries()]
    .map(([courseId, groupItems]) => ({
      courseId,
      items: [...groupItems].sort((left, right) => {
        const delta =
          score(right.sourceReady, "recall") - score(left.sourceReady, "recall");
        if (delta) return delta;
        return right.committedAt.localeCompare(left.committedAt);
      }),
    }))
    .sort((left, right) => {
      const delta =
        score(right.items[0].sourceReady, "recall") -
        score(left.items[0].sourceReady, "recall");
      if (delta) return delta;
      return right.items[0].committedAt.localeCompare(left.items[0].committedAt);
    });
  assert.equal(ranked[0].courseId, math);
  assert.equal(ranked[1].items[0].filename, "new-pages.pdf");
  assert.equal(ranked[1].items[1].filename, "scan.pdf");
});

test("original-only archive with page text exposes understanding pages without recall questions", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/learning/private-source.ts"; export * from "./cloud/learning/source.ts";',
  });
  let identity, modules;
  const f = await runtimeFixture(t, {
    api,
    parser: {
      async parse() {
        return {
          mediaType: "application/pdf",
          sourceUnit: "page",
          pages: [
            { page: 1, unit: "page", text: "Original-only page one about limits." },
            { page: 2, unit: "page", text: "" },
          ],
        };
      },
    },
    async beforeRuntime({ DB }) {
      for (const migration of [
        "0009-private-learning.sql",
        "0010-owner-material-lifecycle.sql",
      ])
        for (const sql of stage3SchemaPlan(migration).statements)
          await DB.prepare(sql).run();
    },
    extendModules(ports, options, { DB, api }) {
      identity = ports.identity;
      modules = api.createStage2Modules(DB, ports, {
        ...options,
        materialLifecycle: true,
        learning: {},
        privateLearningSource: api.createD1PrivateLearningSource(
          DB,
          options.storage,
          { materialLifecycle: true },
        ),
      });
      return modules;
    },
  });
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "limits.pdf");
  form.set("file", new Blob([textPdf()]), "limits.pdf");
  form.set("processingMode", "automatic");
  form.set("courseId", COURSE_ID);
  form.set("generateExercises", "false");
  const uploaded = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  assert.equal(uploaded.status, 200, await uploaded.clone().text());
  await f.flush();
  if (typeof f.instance.automatic === "function")
    await f.instance.automatic(false);
  const staged = await uploaded.json();
  let status = await (
    await f.call(ALICE, "/intake/status?intakeId=" + staged.intakeId)
  ).json();
  if (status.state !== "awaiting_confirmation") {
    await f.flush();
    status = await (
      await f.call(ALICE, "/intake/status?intakeId=" + staged.intakeId)
    ).json();
  }
  if (status.state !== "awaiting_confirmation") {
    await f.instance?.automatic?.(false);
    status = await (
      await f.call(ALICE, "/intake/status?intakeId=" + staged.intakeId)
    ).json();
  }
  assert.equal(status.state, "awaiting_confirmation", JSON.stringify(status));
  assert.equal(status.modelJob, undefined);
  const confirmed = await f.call(ALICE, "/intake/confirm", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: status.intakeId,
      expectedRevision: status.revision,
      draftRevision: status.draft.revision,
      classification: {
        courseId: COURSE_ID,
        academicYear: "2026-2027",
        term: "semester_1",
        officialWeek: null,
        materialType: "lecture",
        title: "Limits",
        confidence: "low",
        evidence: [],
      },
      tasks: [],
    },
  });
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const receipt = await confirmed.json();
  const library = await (
    await f.call(ALICE, "/materials/mine", {
      headers: {
        "X-Workbench-Material-Course": "1",
        "X-Workbench-Material-Details": "1",
        "X-Workbench-Material-Format": "personal-v1",
      },
    })
  ).json();
  const listed = library.materials.find(
    (row) => row.materialVersionId === receipt.materialVersionId,
  );
  assert.equal(listed.sourceReady, "page_text");
  const ocrSource = await f.DB.prepare(
    `SELECT r.receipt_id receiptId, r.original_id originalId, r.intake_id intakeId, v.server_hash hash
     FROM material_upload_receipts r
     JOIN material_versions v ON v.version_id=r.version_id
     WHERE r.version_id=? AND r.owner_id=?`,
  )
    .bind(receipt.materialVersionId, ALICE)
    .first();
  const revisionId = crypto.randomUUID();
  const ocrOperationId = crypto.randomUUID();
  const rowRevision = crypto.randomUUID();
  const ocrPages = [{ page: 1, text: "OCR recovered page text about limits." }];
  const ocrPayload = (state, checkpoint) => ({
    revisionId,
    ownerId: ALICE,
    versionId: receipt.materialVersionId,
    receiptId: ocrSource.receiptId,
    intakeId: ocrSource.intakeId,
    originalId: ocrSource.originalId,
    originalSha256: ocrSource.hash,
    originalByteLength: 1000,
    pageCount: 2,
    operationId: ocrOperationId,
    grantRevision: "test",
    sourceHash: ocrSource.hash,
    rowRevision,
    state,
    createdAt: "2026-11-10T12:00:00.000Z",
    workDeadline: null,
    checkpoint,
  });
  const listedReady = async () =>
    (
      await (
        await f.call(ALICE, "/materials/mine", {
          headers: {
            "X-Workbench-Material-Course": "1",
            "X-Workbench-Material-Details": "1",
            "X-Workbench-Material-Format": "personal-v1",
          },
        })
      ).json()
    ).materials.find(
      (row) => row.materialVersionId === receipt.materialVersionId,
    )?.sourceReady;
  await f.DB.prepare(
    "INSERT INTO material_ocr_revisions VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
  )
    .bind(
      revisionId,
      ALICE,
      receipt.materialVersionId,
      ocrSource.receiptId,
      ocrSource.intakeId,
      ocrSource.originalId,
      ocrSource.hash,
      ocrOperationId,
      ocrSource.hash,
      "running",
      rowRevision,
      JSON.stringify(ocrPayload("running", { result: { pages: ocrPages } })),
    )
    .run();
  assert.equal(await listedReady(), "page_text");
  await f.DB.prepare(
    "UPDATE material_ocr_revisions SET state=?,payload=? WHERE revision_id=? AND owner_id=?",
  )
    .bind(
      "complete",
      JSON.stringify(
        ocrPayload("complete", { result: { pages: ocrPages } }),
      ),
      revisionId,
      ALICE,
    )
    .run();
  assert.equal(await listedReady(), "page_text");
  await f.DB.prepare(
    "UPDATE material_ocr_revisions SET payload=? WHERE revision_id=? AND owner_id=?",
  )
    .bind(
      JSON.stringify(
        ocrPayload("complete", {
          result: { pages: ocrPages, draft: { recallQuestions: [] } },
        }),
      ),
      revisionId,
      ALICE,
    )
    .run();
  assert.equal(await listedReady(), "empty_questions");
  await f.DB.prepare(
    "UPDATE material_intakes SET payload=json_set(payload,'$.status.modelJob',json(?)) WHERE intake_id=?",
  )
    .bind(
      JSON.stringify({
        operationId: crypto.randomUUID(),
        state: "running",
        intent: "recall_questions",
        revision: crypto.randomUUID(),
        attempt: 1,
      }),
      ocrSource.intakeId,
    )
    .run();
  assert.equal(await listedReady(), "page_text");
  await f.DB.prepare(
    "UPDATE material_intakes SET payload=json_remove(payload,'$.status.modelJob') WHERE intake_id=?",
  )
    .bind(ocrSource.intakeId)
    .run();
  assert.equal(await listedReady(), "empty_questions");
  const preview = await (
    await f.call(
      ALICE,
      "/materials/preview?materialVersionId=" + receipt.materialVersionId,
    )
  ).json();
  assert.equal(preview.personalOriginal.initialQuestions, "unavailable");
  assert.equal(preview.personalOriginal.pageText, "present");
  const recall = await (
    await f.call(
      ALICE,
      "/materials/initial-questions?materialVersionId=" +
        receipt.materialVersionId,
    )
  ).json();
  assert.equal(recall?.questions?.length ?? 0, 0);
  const pages = await (
    await f.call(
      ALICE,
      "/materials/initial-questions?materialVersionId=" +
        receipt.materialVersionId +
        "&purpose=understanding",
    )
  ).json();
  assert.equal(pages.provenance, "private_pages");
  assert.equal(pages.questions.length, 1);
  assert.match(pages.questions[0].prompt, /第 1 页/);
  assert.ok(pages.questions[0].sourceText?.[0]?.text);
  const foreignPages = await f.call(
    BOB,
    "/materials/initial-questions?materialVersionId=" +
      receipt.materialVersionId +
      "&purpose=understanding",
  );
  assert.equal(foreignPages.status, 200, await foreignPages.clone().text());
  assert.equal(await foreignPages.json(), null);
  const foreignLibrary = await (
    await f.call(BOB, "/materials/mine", {
      headers: {
        "X-Workbench-Material-Course": "1",
        "X-Workbench-Material-Details": "1",
        "X-Workbench-Material-Format": "personal-v1",
      },
    })
  ).json();
  assert.equal(
    foreignLibrary.materials.some(
      (row) => row.materialVersionId === receipt.materialVersionId,
    ),
    false,
  );
  const actor = await identity.resolve(
    await f.request(ALICE, "/learning/history"),
  );
  const operationId = crypto.randomUUID();
  const opened = await modules.learning.open(actor, {
    operationId,
    mode: "understanding",
    source: {
      materialVersionId: receipt.materialVersionId,
      setId: pages.setId,
      setRevision: pages.revision,
      questionIds: [pages.questions[0].questionId],
    },
    understanding: {
      question: "What is on this page?",
      excerpt: "Original-only page one about limits.",
    },
  });
  assert.equal(opened.status, "saved");
  const replayed = await modules.learning.open(actor, {
    operationId,
    mode: "understanding",
    source: {
      materialVersionId: receipt.materialVersionId,
      setId: pages.setId,
      setRevision: pages.revision,
      questionIds: [pages.questions[0].questionId],
    },
    understanding: {
      question: "What is on this page?",
      excerpt: "Original-only page one about limits.",
    },
  });
  assert.equal(replayed.sessionId, opened.sessionId);
  await f.DB.prepare(
    "UPDATE material_intakes SET payload=json_set(json_remove(payload,'$.draft.value.recallQuestions'),'$.status.generatedQuestions',json(?)) WHERE intake_id=?",
  )
    .bind(
      JSON.stringify({
        operationId: crypto.randomUUID(),
        questions: [
          {
            prompt: "Generated-only question",
            sources: [{ page: 1, excerpt: "limits", unit: "page" }],
          },
        ],
      }),
      staged.intakeId,
    )
    .run();
  const afterGenerated = await (
    await f.call(ALICE, "/materials/mine", {
      headers: {
        "X-Workbench-Material-Course": "1",
        "X-Workbench-Material-Details": "1",
        "X-Workbench-Material-Format": "personal-v1",
      },
    })
  ).json();
  assert.equal(
    afterGenerated.materials.find(
      (row) => row.materialVersionId === receipt.materialVersionId,
    )?.sourceReady,
    "questions",
  );
});

test("understanding can cite a later chunk beyond the hundredth PDF page while recall keeps its own set", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/learning/private-source.ts"; export * from "./cloud/learning/source.ts";',
  });
  const materialVersionId = crypto.randomUUID();
  const digest = "a".repeat(64);
  const pages = Array.from({ length: 102 }, (_, index) => ({
    page: index + 1,
    unit: "page",
    text: index === 100 ? "A".repeat(4000) + "Verified tail." : "Other original page.",
  }));
  const set = await api.privateOriginalPageSourceSet({
    version: { materialVersionId },
    pages,
    sourceDigest: digest,
  });
  assert.equal(set.questions.length, 103);
  const first = set.questions[100];
  const tail = set.questions[101];
  assert.equal(first.questionId, "PAGE-" + digest.slice(0, 16) + "-101");
  assert.notEqual(tail.questionId, first.questionId);
  const selection = {
    setId: set.setId,
    setRevision: set.revision,
    materialVersionId,
    questionIds: [tail.questionId],
  };
  let reads = 0;
  const materials = {
    async learningSourceSnapshot() {
      return {
        availability: { available: true, materialVersionId, initialQuestions: "ready" },
        initialQuestions: null,
        async loadUnderstandingPages() {
          reads++;
          return set;
        },
      };
    },
  };
  const resolved = await api.resolveLearningSource(materials, {}, selection);
  assert.equal(resolved.questions[0].sourceText[0].text, "Verified tail.");
  assert.equal(resolved.questions[0].sources[0].page, 101);
  await assert.rejects(
    api.resolveLearningSource(materials, {}, { ...selection, setRevision: "recall" }),
    (e) => e.code === "SOURCE_UNAVAILABLE",
  );
  assert.equal(reads, 1);
});
