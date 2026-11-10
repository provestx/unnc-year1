// Actual HTTP routing, PDF parsing and SQLite/Miniflare D1 transactions.
// Model responses and failures are explicitly controlled synthetic fixtures.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  COURSE_ID,
  syntheticProvider,
  textPdf,
  officeSample,
} from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { unzipSync, zipSync, strToU8 } from "fflate";

const op = () => crypto.randomUUID();
async function fixture(t, runtime, mode = "synthetic") {
  const control = {
    questions: false,
    sends: 0,
    hook: null,
    failure: null,
    limited: false,
  };
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/learning/private-source.ts"; export {IntakeError} from "./lib/intake/errors.ts"; export {markLimitedRecallOutput} from "./lib/intake/validation.ts";',
  });
  const f = await runtimeFixture(t, {
    runtime,
    api,
    provider: {
      ...syntheticProvider,
      mode,
      async classify(input) {
        control.sends++;
        await control.hook?.();
        if (control.failure)
          throw new api.IntakeError(control.failure, 503, true);
        const draft = await syntheticProvider.classify(input);
        const output = {
          ...(input.generationIntent === "recall_questions"
            ? { schemaVersion: draft.schemaVersion }
            : draft),
          recallQuestions: control.questions
            ? [
                {
                  prompt: "What does the synthetic source instruct?",
                  ...(control.questions === "redundant"
                    ? { rubricPoints: ["SYNTHETIC_SOURCE_ONLY"] }
                    : {}),
                  sources: [
                    {
                      page: 1,
                      unit: input.extractedPages[0].unit ?? "page",
                      excerpt:
                        control.questions === "invalid"
                          ? "Invented text"
                          : input.extractedPages[0].text,
                    },
                    ...(control.questions === "redundant"
                      ? [10, 200, 400].map((start) => ({
                          page: 1,
                          unit: input.extractedPages[0].unit ?? "page",
                          excerpt: input.extractedPages[0].text.slice(
                            start,
                            start + 80,
                          ),
                        }))
                      : []),
                  ],
                },
                ...(control.questions === "mixed"
                  ? [
                      {
                        prompt: "Unsupported question?",
                        sources: [{ page: 1, excerpt: "Invented text" }],
                      },
                    ]
                  : []),
                ...(control.questions === "overflow"
                  ? Array.from({ length: 8 }, (_, index) => ({
                      prompt: `Additional question ${index + 1}?`,
                      sources: [
                        {
                          page: 1,
                          unit: "page",
                          excerpt: input.extractedPages[0].text,
                        },
                      ],
                    }))
                  : []),
              ]
            : [],
        };
        if (control.limited && input.generationIntent === "recall_questions")
          api.markLimitedRecallOutput(output);
        return output;
      },
    },
    async beforeRuntime({ DB }) {
      for (const name of [
        "0009-private-learning.sql",
        "0010-owner-material-lifecycle.sql",
      ])
        for (const sql of stage3SchemaPlan(name).statements)
          await DB.prepare(sql).run();
    },
    extendModules(ports, options, { DB, api }) {
      return api.createStage2Modules(DB, ports, {
        ...options,
        materialLifecycle: true,
        learning: {},
        privateLearningSource: api.createD1PrivateLearningSource(
          DB,
          options.storage,
          { materialLifecycle: true },
        ),
      });
    },
  });
  const post = (actor, route, input) =>
    f.call(actor, route, { method: "POST", input });
  async function confirm(status, actor = ALICE) {
    const response = await post(actor, "/intake/confirm", {
      ...f.confirmation(status),
      tasks: [],
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }
  const initial = (receipt, actor = ALICE) =>
    f.call(
      actor,
      "/materials/initial-questions?materialVersionId=" +
        receipt.materialVersionId,
    );
  const regenerate = (receipt, operationId = op(), actor = ALICE) =>
    f.call(actor, "/materials/regenerate-questions", {
      method: "POST",
      headers: { "X-Workbench-Question-Status": "question-status-v2" },
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId,
        materialVersionId: receipt.materialVersionId,
      },
    });
  return { ...f, control, post, confirm, initial, regenerate };
}

test("SQLite: long exact evidence survives regeneration, replay, and question reading", async (t) => {
  const f = await fixture(t, "SQLite");
  const text =
    "SYNTHETIC_SOURCE_ONLY. " + "Literal source evidence. ".repeat(150);
  const office = unzipSync(officeSample("docx"));
  office["word/document.xml"] = strToU8(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  );
  const status = await f.upload(
    ALICE,
    zipSync(office, { level: 0 }),
    "synthetic.docx",
  );
  const receipt = await f.confirm(status);
  const stored = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(status.intakeId)
        .first()
    ).payload,
  );
  const expected = stored.pages[0].text;
  assert.ok(expected.length > 2000 && expected.length <= 8000);
  f.control.questions = "redundant";
  const operationId = op();
  const response = await f.regenerate(receipt, operationId);
  assert.equal(response.status, 200, await response.clone().text());
  const completed = await response.json();
  assert.equal(completed.modelJob.state, "complete");
  assert.deepEqual(completed.draft.value.recallQuestions[0].rubricPoints, [
    "SYNTHETIC_SOURCE_ONLY",
  ]);
  assert.equal(
    completed.draft.value.recallQuestions[0].sources
      .map((part) => part.excerpt)
      .join(""),
    expected,
  );
  assert.deepEqual(
    await (await f.regenerate(receipt, operationId)).json(),
    completed,
  );
  const initial = await f.initial(receipt);
  assert.equal(initial.status, 200);
  const initialBody = await initial.json();
  assert.deepEqual(initialBody.questions[0].rubricPoints, [
    "SYNTHETIC_SOURCE_ONLY",
  ]);
  assert.equal(
    initialBody.questions[0].sourceText.map((part) => part.text).join(""),
    expected,
  );
  assert.equal(f.control.sends, 2);
});

test("extra valid questions are retained up to the limit with a visible notice", async (t) => {
  const f = await fixture(t, "SQLite");
  f.control.failure = "MODEL_DISABLED";
  const status = await f.upload(ALICE);
  const saved = await f.post(ALICE, "/intake/confirm", {
    contractVersion: "unnc-stage2-v1",
    operationId: op(),
    intakeId: status.intakeId,
    expectedRevision: status.revision,
    draftRevision: status.revision,
    classification: {
      courseId: COURSE_ID,
      academicYear: "2026-2027",
      term: "semester_1",
      officialWeek: null,
      materialType: "lecture",
      title: "Synthetic",
      confidence: "medium",
      evidence: [],
    },
    tasks: [],
  });
  assert.equal(saved.status, 200);
  const receipt = await saved.json();
  f.control.failure = null;
  f.control.questions = "overflow";
  const request = {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: op(),
      materialVersionId: receipt.materialVersionId,
    },
    headers: { "X-Workbench-Question-Status": "question-status-v3" },
  };
  const response = await f.call(
    ALICE,
    "/materials/regenerate-questions",
    request,
  );
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.generatedQuestions.questions.length, 8);
  assert.match(
    result.generatedQuestions.batchNotice,
    /1 道题因核对或数量限制未保留/,
  );
  const old = await f.call(ALICE, "/materials/regenerate-questions", {
    ...request,
    headers: { "X-Workbench-Question-Status": "question-status-v2" },
  });
  assert.equal(old.status, 503);
  assert.equal(f.control.sends, 2);
});
test("length-limited recovered questions require a client able to display the notice", async (t) => {
  const f = await fixture(t, "SQLite");
  f.control.failure = "MODEL_DISABLED";
  const status = await f.upload(ALICE);
  const saved = await f.post(ALICE, "/intake/confirm", {
    contractVersion: "unnc-stage2-v1",
    operationId: op(),
    intakeId: status.intakeId,
    expectedRevision: status.revision,
    draftRevision: status.revision,
    classification: {
      courseId: COURSE_ID,
      academicYear: "2026-2027",
      term: "semester_1",
      officialWeek: null,
      materialType: "lecture",
      title: "Synthetic",
      confidence: "medium",
      evidence: [],
    },
    tasks: [],
  });
  assert.equal(saved.status, 200);
  const receipt = await saved.json();
  f.control.failure = null;
  f.control.questions = true;
  f.control.limited = true;
  const operationId = op();
  const payload = {
    contractVersion: "unnc-stage2-v1",
    operationId,
    materialVersionId: receipt.materialVersionId,
  };
  const request = {
    method: "POST",
    input: payload,
    headers: { "X-Workbench-Question-Status": "question-status-v3" },
  };
  const response = await f.call(
    ALICE,
    "/materials/regenerate-questions",
    request,
  );
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.modelJob.state, "complete");
  assert.match(result.generatedQuestions.batchNotice, /输出长度上限/);
  const old = await f.call(ALICE, "/materials/regenerate-questions", {
    ...request,
    headers: { "X-Workbench-Question-Status": "question-status-v2" },
  });
  assert.equal(old.status, 503);
  assert.equal(f.control.sends, 2);
});

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: OFF then ON keeps personal versions separate, selects their own private questions and preserves recoverable history`, async (t) => {
    const f = await fixture(t, runtime);
    const off = await f.confirm(await f.upload(ALICE));
    const emptyBefore = await f.initial(off);
    assert.equal(emptyBefore.status, 200);
    assert.equal(await emptyBefore.json(), null);
    f.control.questions = true;
    const on = await f.confirm(await f.upload(ALICE));
    assert.notEqual(on.materialVersionId, off.materialVersionId);
    assert.equal((await f.initial(off)).status, 200);
    assert.equal(
      await (await f.initial(off)).json(),
      null,
      "A later upload must not add questions to the earlier personal version",
    );
    assert.notEqual(on.intakeId, off.intakeId);
    const generic = await f.api.readPrivateOriginalSnapshot(
      f.DB,
      ALICE,
      on.materialVersionId,
      { materialLifecycle: true },
    );
    assert.equal(
      generic.row.intakeId,
      on.intakeId,
      "Generic original selection stays on this personal version's receipt",
    );
    const selected = await f.api.readPrivateOriginalSnapshot(
      f.DB,
      ALICE,
      on.materialVersionId,
      { materialLifecycle: true, preferQuestions: true },
    );
    assert.equal(selected.row.intakeId, on.intakeId);
    for (const check of f.api.privateOriginalSnapshotChecks(selected, {
      materialLifecycle: true,
    }))
      assert.equal(
        Object.values(
          await f.DB.prepare(check.sql)
            .bind(...check.bindings)
            .first(),
        )[0],
        1,
      );
    const initial = await (await f.initial(on)).json();
    assert.equal(initial.questions.length, 1);
    const operationId = op();
    const reused = await (await f.regenerate(on, operationId)).json();
    assert.equal(reused.intakeId, on.intakeId);
    assert.deepEqual(
      await (await f.regenerate(on, operationId)).json(),
      reused,
    );
    assert.equal(
      f.control.sends,
      2,
      "Existing completed questions never need another model call",
    );
    const contributor = await f.DB.prepare(
      "SELECT receipt_id FROM material_contributors WHERE version_id=?",
    )
      .bind(on.materialVersionId)
      .first();
    assert.equal(
      contributor,
      null,
      "Personal uploads do not create shared contributor records",
    );
    const bob = await f.confirm(await f.upload(BOB), BOB);
    assert.notEqual(bob.materialVersionId, on.materialVersionId);
    assert.notEqual(bob.materialVersionId, off.materialVersionId);
    assert.notEqual((await f.initial(on, BOB)).status, 200);
    assert.notEqual((await f.initial(bob, ALICE)).status, 200);
    assert.equal((await f.regenerate(on, op(), BOB)).status, 403);
    const versions = (
      await f.DB.prepare(
        "SELECT version_id,server_hash FROM material_versions ORDER BY version_id",
      ).all()
    ).results;
    assert.deepEqual(
      versions.map((row) => row.version_id),
      [
        off.materialVersionId,
        on.materialVersionId,
        bob.materialVersionId,
      ].sort(),
    );
    assert.equal(new Set(versions.map((row) => row.server_hash)).size, 1);
    const other = await f.confirm(
      await f.upload(
        ALICE,
        textPdf("SYNTHETIC_SOURCE_ONLY. A distinct retained source."),
      ),
    );
    const source = {
      materialVersionId: on.materialVersionId,
      setId: initial.setId,
      setRevision: initial.revision,
      questionIds: initial.questions.map((question) => question.questionId),
    };
    const open = await f.post(ALICE, "/learning/open", {
      contractVersion: "unnc-stage2-v1",
      operationId: op(),
      source,
    });
    assert.equal(open.status, 200, await open.clone().text());
    const opened = (await open.json()).receipt;
    const answer = await f.post(ALICE, "/learning/answer", {
      contractVersion: "unnc-stage2-v1",
      operationId: op(),
      sessionId: opened.sessionId,
      expectedRevision: opened.revision,
      questionId: source.questionIds[0],
      answer: "Synthetic retained historical answer.",
    });
    assert.equal(answer.status, 200, await answer.clone().text());
    const saved = await f.DB.prepare(
      "SELECT payload FROM private_learning_sessions WHERE session_id=?",
    )
      .bind(opened.sessionId)
      .first();
    const lifecycle = await f.call(
      ALICE,
      "/materials/lifecycle?materialVersionId=" + on.materialVersionId,
    );
    assert.equal(lifecycle.status, 200, await lifecycle.clone().text());
    const view = (await lifecycle.json()).lifecycle;
    const removed = await f.post(ALICE, "/materials/withdraw", {
      contractVersion: "unnc-stage2-v1",
      operationId: op(),
      materialVersionId: on.materialVersionId,
      expectedRevision: view.revision,
    });
    assert.equal(removed.status, 200, await removed.clone().text());
    const withdrawn = (await removed.json()).material;
    assert.notEqual((await f.initial(on)).status, 200);
    assert.notEqual((await f.regenerate(on)).status, 200);
    assert.notEqual(
      (
        await f.post(ALICE, "/learning/open", {
          contractVersion: "unnc-stage2-v1",
          operationId: op(),
          source,
        })
      ).status,
      200,
    );
    assert.deepEqual(
      await f.DB.prepare(
        "SELECT payload FROM private_learning_sessions WHERE session_id=?",
      )
        .bind(opened.sessionId)
        .first(),
      saved,
    );
    const history = await f.call(ALICE, "/learning/history");
    assert.equal(history.status, 200);
    assert.equal(
      (await history.json()).history.some(
        (item) => item.sessionId === opened.sessionId,
      ),
      true,
    );
    assert.equal(
      (await f.initial(bob, BOB)).status,
      200,
      "Another owner keeps access to their independent version",
    );
    assert.equal(
      (await f.initial(other)).status,
      200,
      "A distinct source remains available",
    );
    const restored = await f.post(ALICE, "/materials/restore", {
      contractVersion: "unnc-stage2-v1",
      operationId: op(),
      materialVersionId: on.materialVersionId,
      expectedRevision: withdrawn.revision,
    });
    assert.equal(restored.status, 200, await restored.clone().text());
    assert.equal((await f.initial(on)).status, 200);
    assert.deepEqual(
      await f.DB.prepare(
        "SELECT payload FROM private_learning_sessions WHERE session_id=?",
      )
        .bind(opened.sessionId)
        .first(),
      saved,
    );
    assert.equal(
      f.control.sends,
      4,
      "Question reuse, deletion and restoration do not call the model",
    );
  });

  test(`${runtime}: committed upload without questions regenerates once and preserves confirmed data`, async (t) => {
    const f = await fixture(t, runtime);
    const status = await f.upload(ALICE);
    assert.deepEqual(status.draft.value.recallQuestions, []);
    const receipt = await f.confirm(status);
    const before = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(status.intakeId)
      .first();
    const frozen = JSON.parse(before.payload);
    const receipts = (
      await f.DB.prepare("SELECT * FROM material_upload_receipts").all()
    ).results;
    const emptyRead = await f.initial(receipt);
    assert.equal(emptyRead.status, 200);
    assert.equal(await emptyRead.json(), null);
    const sendsBeforeMissing = f.control.sends;
    const cannotOpen = await f.post(ALICE, "/learning/open", {
      contractVersion: "unnc-stage2-v1",
      operationId: op(),
      source: {
        materialVersionId: receipt.materialVersionId,
        setId: op(),
        setRevision: "no-ready-set",
        questionIds: ["missing"],
      },
    });
    assert.equal(cannotOpen.status, 403);
    assert.equal(f.control.sends, sendsBeforeMissing);
    assert.equal((await f.regenerate(receipt, op(), BOB)).status, 403);
    assert.notEqual((await f.initial(receipt, BOB)).status, 200);
    const original = f.objects.get(frozen.original.privateStorageKey);
    f.objects.set(frozen.original.privateStorageKey, new Uint8Array([1, 2, 3]));
    assert.equal((await f.regenerate(receipt)).status, 403);
    assert.equal(f.control.sends, 1);
    f.objects.set(frozen.original.privateStorageKey, original);
    f.control.questions = true;
    const operationId = op();
    const response = await f.regenerate(receipt, operationId);
    assert.equal(response.status, 200, await response.clone().text());
    const completed = await response.json();
    assert.equal(completed.state, "committed");
    assert.equal(completed.modelJob.state, "complete");
    assert.equal(completed.modelJob.intent, "recall_questions");
    assert.equal(completed.draft.value.recallQuestions.length, 1);
    assert.deepEqual(
      await (await f.regenerate(receipt, operationId)).json(),
      completed,
    );
    f.objects.delete(frozen.original.privateStorageKey);
    assert.deepEqual(
      await (await f.regenerate(receipt, operationId)).json(),
      completed,
    );
    f.objects.set(frozen.original.privateStorageKey, original);
    await f.regenerate(receipt);
    assert.equal(f.control.sends, 2);
    const after = JSON.parse(
      (
        await f.DB.prepare(
          "SELECT payload FROM material_intakes WHERE intake_id=?",
        )
          .bind(status.intakeId)
          .first()
      ).payload,
    );
    for (const key of ["pages", "parsedRevision", "original", "byteLength"])
      assert.deepEqual(after[key], frozen[key]);
    assert.deepEqual(after.status.receipt, frozen.status.receipt);
    assert.deepEqual(
      after.draft.value.classification,
      frozen.draft.value.classification,
    );
    assert.deepEqual(after.draft.value.tasks, frozen.draft.value.tasks);
    assert.deepEqual(after.draft.value.warnings, frozen.draft.value.warnings);
    assert.deepEqual(
      (await f.DB.prepare("SELECT * FROM material_upload_receipts").all())
        .results,
      receipts,
    );
    const initial = await f.initial(receipt);
    assert.equal(initial.status, 200, await initial.clone().text());
    const source = await initial.json();
    assert.equal(source.provenance, "private_original");
    assert.equal(source.questions[0].sourceText[0].text, frozen.pages[0].text);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_initial_questions",
        ).first()
      ).n,
      0,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_question_proofs",
        ).first()
      ).n,
      0,
    );
  });

  test(`${runtime}: regeneration GET binds one operation and never starts or repairs model work`, async (t) => {
    const f = await fixture(t, runtime);
    const receipt = await f.confirm(await f.upload(ALICE));
    const operationId = op();
    const route = (
      version = receipt.materialVersionId,
      operation = operationId,
    ) =>
      "/materials/regenerate-questions?" +
      new URLSearchParams({
        contractVersion: "unnc-stage2-v1",
        materialVersionId: version,
        operationId: operation,
      });
    assert.equal((await f.call(ALICE, route())).status, 404);
    assert.equal(f.control.sends, 1);
    let release, entered;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    f.control.questions = true;
    f.control.hook = async () => {
      entered();
      await gate;
    };
    const work = f.regenerate(receipt, operationId);
    t.after(async () => {
      release();
      await work;
    });
    await started;
    const previewDuring = await f.call(
      ALICE,
      "/materials/preview?materialVersionId=" + receipt.materialVersionId,
    );
    assert.equal(previewDuring.status, 200, await previewDuring.clone().text());
    const understandingDuring = await f.call(
      ALICE,
      "/materials/initial-questions?materialVersionId=" +
        receipt.materialVersionId +
        "&purpose=understanding",
    );
    assert.equal(
      understandingDuring.status,
      200,
      await understandingDuring.clone().text(),
    );
    const rows = async () =>
      Promise.all([
        f.DB.prepare(
          "SELECT * FROM material_intake_operations ORDER BY operation_id",
        ).all(),
        f.DB.prepare("SELECT * FROM material_intakes ORDER BY intake_id").all(),
      ]).then((items) => items.map((item) => item.results));
    const before = await rows();
    const pending = await f.call(ALICE, route());
    assert.equal(pending.status, 200, await pending.clone().text());
    assert.equal((await pending.json()).modelJob.state, "running");
    assert.equal((await f.call(BOB, route())).status, 404);
    assert.equal((await f.call(ALICE, route(op()))).status, 409);
    assert.equal(
      (await f.call(ALICE, route(receipt.materialVersionId, op()))).status,
      404,
    );
    assert.deepEqual(await rows(), before);
    assert.equal(f.control.sends, 2);
    // Expiry has no read-side mutation and is never represented as not-sent.
    await f.run(
      "UPDATE material_intakes SET payload=json_set(payload,'$.workDeadline','2020-01-01T00:00:00.000Z') WHERE intake_id=?",
      receipt.intakeId,
    );
    const expiredBefore = await rows();
    const expired = await f.call(ALICE, route());
    assert.equal(expired.status, 200, await expired.clone().text());
    assert.equal((await expired.json()).modelJob.state, "unknown");
    assert.deepEqual(await rows(), expiredBefore);
    // Restore only this local fixture row so the original POST may commit.
    await f.run(
      "UPDATE material_intakes SET payload=? WHERE intake_id=?",
      before[1].find((row) => row.intake_id === receipt.intakeId).payload,
      receipt.intakeId,
    );
    release();
    const completed = await (await work).json();
    assert.equal(completed.modelJob.state, "complete");
    assert.deepEqual(await (await f.call(ALICE, route())).json(), completed);
    assert.equal(f.control.sends, 2);
    const stamp = new Date().toISOString();
    await f.run(
      "UPDATE material_upload_receipts SET revoked_at=?,payload=json_set(payload,'$.revokedAt',?) WHERE version_id=?",
      stamp,
      stamp,
      receipt.materialVersionId,
    );
    assert.equal((await f.call(ALICE, route())).status, 403);
    assert.equal(f.control.sends, 2);
  });

  test(`${runtime}: pending replay dispatches once; invalid excerpts and concurrent source revocation fail closed`, async (t) => {
    const f = await fixture(t, runtime);
    const receipt = await f.confirm(await f.upload(ALICE));
    let release, entered;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    f.control.hook = async () => {
      entered();
      await gate;
    };
    f.control.questions = true;
    const operationId = op();
    const work = f.regenerate(receipt, operationId);
    await started;
    const pending = await f.regenerate(receipt, operationId);
    assert.equal(pending.status, 200, await pending.clone().text());
    assert.equal((await pending.json()).modelJob.state, "running");
    assert.equal(f.control.sends, 2);
    release();
    assert.equal((await work).status, 200);
    // A separate confirmed material remains empty after unsafe model output.
    f.control.hook = null;
    f.control.questions = false;
    const empty = await f.confirm(
      await f.upload(ALICE, textPdf("SYNTHETIC_SOURCE_ONLY. A second source.")),
    );
    f.control.questions = "invalid";
    assert.equal((await f.regenerate(empty, operationId)).status, 409);
    const rejected = await f.regenerate(empty);
    assert.equal(rejected.status, 200, await rejected.clone().text());
    assert.equal((await rejected.json()).failure.code, "UNSAFE_OUTPUT");
    const noQuestions = await f.initial(empty);
    assert.equal(noQuestions.status, 200);
    assert.equal(await noQuestions.json(), null);
    f.control.questions = true;
    f.control.hook = async () => {
      const now = new Date().toISOString();
      await f.run(
        "UPDATE material_upload_receipts SET revoked_at=?,payload=json_set(payload,'$.revokedAt',?) WHERE version_id=?",
        now,
        now,
        empty.materialVersionId,
      );
    };
    const revoked = await f.regenerate(empty);
    assert.notEqual(revoked.status, 200);
    const record = JSON.parse(
      (
        await f.DB.prepare(
          "SELECT payload FROM material_intakes WHERE intake_id=?",
        )
          .bind(empty.intakeId)
          .first()
      ).payload,
    );
    assert.deepEqual(record.draft.value.recallQuestions, []);
    assert.notEqual((await f.initial(empty)).status, 200);
  });

  test(`${runtime}: quota failure preserves completed old draft proof; forged completion receipts are rejected`, async (t) => {
    const f = await fixture(t, runtime);
    f.control.questions = true;
    const complete = await f.upload(ALICE);
    f.control.failure = "USAGE_LIMIT";
    const failed = await f.post(ALICE, "/intake/draft", {
      contractVersion: "unnc-stage2-v1",
      operationId: op(),
      intakeId: complete.intakeId,
      expectedRevision: complete.revision,
    });
    assert.equal(failed.status, 200, await failed.clone().text());
    const current = await failed.json();
    assert.equal(current.failure.code, "USAGE_LIMIT");
    assert.equal(current.modelJob.state, "failed");
    assert.deepEqual(current.draft, complete.draft);
    const receipt = await f.confirm(current);
    assert.equal((await f.initial(receipt)).status, 200);
    const stored = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(complete.intakeId)
      .first();
    const record = JSON.parse(stored.payload);
    for (const patch of [
      { route: "/materials/regenerate-questions" },
      { operationId: op() },
      { attempt: record.draftCompletion.attempt + 1 },
    ]) {
      await f.run(
        "UPDATE material_intakes SET payload=? WHERE intake_id=?",
        JSON.stringify({
          ...record,
          draftCompletion: { ...record.draftCompletion, ...patch },
        }),
        complete.intakeId,
      );
      assert.equal((await f.initial(receipt)).status, 403);
    }
    await f.run(
      "UPDATE material_intakes SET payload=? WHERE intake_id=?",
      stored.payload,
      complete.intakeId,
    );
    await f.run(
      "UPDATE material_intake_operations SET receipt=json_set(receipt,'$.modelJob.state','failed') WHERE intake_id=? AND operation_id=?",
      complete.intakeId,
      complete.modelJob.operationId,
    );
    assert.equal((await f.initial(receipt)).status, 403);
  });

  test(`${runtime}: unknown delivery blocks every new regeneration operation`, async (t) => {
    // Simulate a durable unknown receipt from a lost worker. Configured
    // transport delivery and budget behavior have separate executor tests.
    const f = await fixture(t, runtime);
    const receipt = await f.confirm(await f.upload(ALICE));
    await f.run(
      "UPDATE material_intakes SET payload=json_set(payload,'$.status.modelJob.state','unknown','$.status.modelJob.intent','recall_questions') WHERE intake_id=?",
      receipt.intakeId,
    );
    const operationId = op();
    const response = await f.regenerate(receipt, operationId);
    assert.equal(response.status, 200, await response.clone().text());
    const unknown = await response.json();
    assert.equal(unknown.modelJob.state, "unknown");
    assert.deepEqual(
      await (await f.regenerate(receipt, operationId)).json(),
      unknown,
    );
    assert.deepEqual(await (await f.regenerate(receipt)).json(), unknown);
    assert.equal(f.control.sends, 1);
  });

  test(`${runtime}: post-claim source read failure settles not-sent and permits a later explicit retry`, async (t) => {
    const f = await fixture(t, runtime);
    const receipt = await f.confirm(await f.upload(ALICE));
    f.control.questions = true;
    const prepare = f.DB.prepare;
    let reads = 0;
    f.DB.prepare = (sql) => {
      // Initial question-source selection precedes the two pinned reads;
      // inject only the post-claim read, not the initial eligibility lookup.
      if (sql.startsWith("SELECT\n v.version_id") && ++reads === 3)
        throw new Error("Controlled transient source read failure");
      return prepare(sql);
    };
    const operationId = op();
    let response;
    try {
      response = await f.regenerate(receipt, operationId);
    } finally {
      f.DB.prepare = prepare;
    }
    assert.equal(response.status, 200, await response.clone().text());
    const failed = await response.json();
    assert.ok(reads >= 3);
    assert.equal(failed.modelJob.state, "failed");
    assert.equal(failed.failureDiagnostic, "model_not_sent");
    assert.equal(f.control.sends, 1);
    const row = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(receipt.intakeId)
      .first();
    assert.equal(JSON.parse(row.payload).workDeadline, null);
    const route =
      "/materials/regenerate-questions?" +
      new URLSearchParams({
        contractVersion: "unnc-stage2-v1",
        operationId,
        materialVersionId: receipt.materialVersionId,
      });
    const legacy = await (await f.call(ALICE, route)).json();
    assert.equal(legacy.failureDiagnostic, undefined);
    const checked = await (
      await f.call(ALICE, route, {
        headers: { "X-Workbench-Question-Status": "question-status-v2" },
      })
    ).json();
    assert.equal(checked.failureDiagnostic, "model_not_sent");
    assert.deepEqual(
      await (await f.regenerate(receipt, operationId)).json(),
      failed,
    );
    assert.equal(
      (await (await f.regenerate(receipt)).json()).modelJob.state,
      "complete",
    );
    assert.equal(f.control.sends, 2);
  });

  test(`${runtime}: manual confirmation can generate questions without replacing confirmed content`, async (t) => {
    const f = await fixture(t, runtime);
    f.control.failure = "MODEL_DISABLED";
    const status = await f.upload(ALICE);
    assert.equal(status.draft, null);
    const saved = await f.post(ALICE, "/intake/confirm", {
      contractVersion: "unnc-stage2-v1",
      operationId: op(),
      intakeId: status.intakeId,
      expectedRevision: status.revision,
      draftRevision: status.revision,
      classification: {
        courseId: COURSE_ID,
        academicYear: "2026-2027",
        term: "semester_1",
        officialWeek: null,
        materialType: "lecture",
        title: "My manually confirmed title",
        confidence: "medium",
        evidence: [],
      },
      tasks: [],
    });
    assert.equal(saved.status, 200, await saved.clone().text());
    const receipt = await saved.json();
    const before = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(status.intakeId)
      .first();
    f.control.failure = null;
    f.control.questions = "mixed";
    const operationId = op();
    const response = await f.regenerate(receipt, operationId);
    assert.equal(response.status, 200, await response.clone().text());
    const generated = await response.json();
    assert.equal(generated.modelJob.state, "complete");
    assert.equal(generated.draft, null);
    assert.ok(generated.generatedQuestions.questions.length > 0);
    assert.equal(generated.generatedQuestions.discardedQuestionCount, 1);
    const oldResponse = await f.post(ALICE, "/materials/regenerate-questions", {
      contractVersion: "unnc-stage2-v1",
      operationId,
      materialVersionId: receipt.materialVersionId,
    });
    const oldStatus = await oldResponse.json();
    assert.equal(oldStatus.generatedQuestions, undefined);
    assert.equal(oldStatus.modelJob.state, "complete");
    const oldGet = await f.call(
      ALICE,
      "/materials/regenerate-questions?" +
        new URLSearchParams({
          contractVersion: "unnc-stage2-v1",
          operationId,
          materialVersionId: receipt.materialVersionId,
        }),
    );
    assert.deepEqual(await oldGet.json(), oldStatus);
    assert.equal(f.control.sends, 2);
    assert.deepEqual(
      await (await f.regenerate(receipt, operationId)).json(),
      generated,
    );
    assert.equal(f.control.sends, 2);
    const initial = await f.initial(receipt);
    assert.equal(initial.status, 200);
    assert.ok((await initial.json()).questions.length > 0);
    const after = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(status.intakeId)
      .first();
    assert.equal(JSON.parse(before.payload).draft, null);
    assert.equal(JSON.parse(after.payload).draft, null);
    const version = await f.DB.prepare(
      "SELECT payload FROM material_versions WHERE version_id=?",
    )
      .bind(receipt.materialVersionId)
      .first();
    assert.equal(
      JSON.parse(version.payload).title,
      "My manually confirmed title",
    );
    assert.notEqual((await f.initial(receipt, BOB)).status, 200);
    await f.DB.prepare(
      "UPDATE material_intake_operations SET receipt=json_set(receipt,'$.generatedQuestions.questions[0].prompt','tampered') WHERE operation_id=?",
    )
      .bind(operationId)
      .run();
    assert.notEqual((await f.initial(receipt)).status, 200);
  });

  test(`${runtime}: regeneration keeps grounded questions and reports discarded items`, async (t) => {
    const f = await fixture(t, runtime);
    const original = await f.upload(ALICE);
    const receipt = await f.confirm(original);
    f.control.questions = "mixed";
    const result = await (await f.regenerate(receipt)).json();
    assert.equal(result.modelJob.state, "complete");
    assert.equal(result.draft.value.recallQuestions.length, 1);
    assert.ok(
      result.draft.value.warnings.some((warning) =>
        /1 道题因核对或数量限制未保留/.test(warning),
      ),
    );
    assert.equal((await (await f.initial(receipt)).json()).questions.length, 1);
  });
}
test("provider 403 diagnosis is owner-bound, optional, and hidden from older clients", async (t) => {
  const f = await fixture(t, "SQLite");
  const receipt = await f.confirm(await f.upload(ALICE));
  f.control.failure = "UNAVAILABLE";
  const operationId = op();
  const generated = await f.regenerate(receipt, operationId);
  assert.equal(generated.status, 200);
  const done = await generated.json();
  assert.equal(done.modelJob.state, "failed");
  await f.run(
    "UPDATE material_intakes SET payload=json_remove(json_set(payload,'$.status.modelJob.state','unknown'),'$.status.generatedQuestions') WHERE intake_id=?",
    receipt.intakeId,
  );
  await f.run(
    "UPDATE material_intake_operations SET receipt=json_remove(json_set(receipt,'$.modelJob.state','unknown'),'$.generatedQuestions') WHERE intake_id=? AND operation_id=?",
    receipt.intakeId,
    operationId,
  );
  const key = `stage2-budget:execution.${ALICE}.${operationId}`;
  const entry = {
    state: "unknown",
    failurePhase: "transport",
    result: { providerHttpStatus: 403, billing: "unknown" },
  };
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    key,
    JSON.stringify(entry),
  );
  const route =
    "/materials/regenerate-questions?" +
    new URLSearchParams({
      contractVersion: "unnc-stage2-v1",
      operationId,
      materialVersionId: receipt.materialVersionId,
    });
  const checked = await f.call(ALICE, route, {
    headers: { "X-Workbench-Question-Status": "question-status-v4" },
  });
  assert.equal(checked.status, 200, await checked.clone().text());
  assert.equal((await checked.json()).providerRejection, "access_denied");
  const legacy = await f.call(ALICE, route, {
    headers: { "X-Workbench-Question-Status": "question-status-v3" },
  });
  assert.equal((await legacy.json()).providerRejection, undefined);
  const foreign = await f.call(BOB, route, {
    headers: { "X-Workbench-Question-Status": "question-status-v4" },
  });
  assert.notEqual(foreign.status, 200);
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id=?",
    JSON.stringify({
      ...entry,
      result: { providerHttpStatus: 500, billing: "unknown" },
    }),
    key,
  );
  const other = await f.call(ALICE, route, {
    headers: { "X-Workbench-Question-Status": "question-status-v4" },
  });
  assert.equal((await other.json()).providerRejection, undefined);
  f.control.failure = null;
  f.control.questions = true;
  const blocked = await (await f.regenerate(receipt, op())).json();
  assert.equal(blocked.modelJob.state, "unknown");
  assert.equal(f.control.sends, 2);
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id=?",
    JSON.stringify({ ...entry, receipt: {} }),
    key,
  );
  assert.equal(
    (await (await f.regenerate(receipt, op())).json()).modelJob.state,
    "unknown",
  );
  assert.equal(f.control.sends, 2);
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id=?",
    JSON.stringify(entry),
    key,
  );
  const retryId = op();
  const concurrentId = op();
  const retries = await Promise.all([
    f.regenerate(receipt, retryId),
    f.regenerate(receipt, concurrentId),
  ]);
  const statuses = await Promise.all(
    retries.map(async (response) => (response.ok ? response.json() : null)),
  );
  const completed = statuses.find(
    (status) => status?.modelJob?.state === "complete",
  );
  assert.ok(completed);
  assert.equal(f.control.sends, 3);
  assert.equal(
    (
      await (
        await f.call(ALICE, route, {
          headers: { "X-Workbench-Question-Status": "question-status-v4" },
        })
      ).json()
    ).modelJob.state,
    "unknown",
  );
  assert.deepEqual(
    JSON.parse(
      (
        await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .bind(key)
          .first()
      ).payload,
    ),
    entry,
  );
  await f.regenerate(receipt, completed.modelJob.operationId);
  assert.equal(f.control.sends, 3);
});
