// Offline integration: real local SQLite/D1 and production source/repository
// adapters. Every document, answer, provider and object-store byte is synthetic.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import {
  syntheticProvider,
  SOURCE,
  COURSE,
  textPdf,
} from "./fixtures/stage2-dataset.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const code = await stage2Api(
  { after },
  { additionalExports: 'export * from "./cloud/learning/private-source.ts";' },
);
const questionPrompts = [
  "What does the synthetic source tell you to review?",
  "Which synthetic source supports the review?",
];
async function setup(t, runtime, count = 1) {
  let identity, modules;
  const modelRequests = [];
  let gradeVerdict = "incorrect";
  const f = await runtimeFixture(t, {
    runtime,
    api: code,
    provider: {
      ...syntheticProvider,
      async classify(input) {
        const draft = await syntheticProvider.classify(input);
        return {
          ...draft,
          tasks: [],
          recallQuestions: questionPrompts.map((prompt) => ({
            prompt,
            sources: draft.classification.evidence,
          })),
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
        learning: {
          model: {
            enabled: true,
            async grade(request, signal, authorizeExecution) {
              await authorizeExecution(signal);
              modelRequests.push(structuredClone(request));
              return {
                schemaVersion: "unnc-private-grade-v1",
                items: request.answers.map((answer) => ({
                  answerId: answer.answerId,
                  questionId: answer.questionId,
                  verdict: gradeVerdict,
                  errorKind: gradeVerdict === "correct" ? "none" : "core",
                  feedback: "The synthetic source condition is missing.",
                  nextPrompt: "Which synthetic condition was missing?",
                  ...(request.guided
                    ? { keyPoints: ["Synthetic source condition"] }
                    : {}),
                  sources: structuredClone(
                    request.source.questions.find(
                      (q) => q.questionId === answer.questionId,
                    ).sources,
                  ),
                })),
              };
            },
          },
        },
        privateLearningSource: api.createD1PrivateLearningSource(
          DB,
          options.storage,
          { materialLifecycle: true },
        ),
      });
      return modules;
    },
  });
  const receipts = [];
  for (let index = 0; index < count; index++) {
    const ready = await f.upload(
      ALICE,
      textPdf(`${SOURCE} Synthetic material number ${index + 1}.`),
      `synthetic-${index + 1}.pdf`,
    );
    const response = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: { ...f.confirmation(ready), tasks: [] },
    });
    assert.equal(response.status, 200, await response.clone().text());
    receipts.push(await response.json());
  }
  const actor = await identity.resolve(
    await f.request(ALICE, "/learning/history"),
  );
  const other = await identity.resolve(
    await f.request(BOB, "/learning/history"),
  );
  const privateSource = code.createD1PrivateLearningSource(f.DB, f.storage, {
    materialLifecycle: true,
  });
  const initial = await privateSource.initialQuestions(
    actor,
    receipts[0].materialVersionId,
  );
  const selection = {
    materialVersionId: receipts[0].materialVersionId,
    setId: initial.setId,
    setRevision: initial.revision,
    questionIds: initial.questions.map((q) => q.questionId),
  };
  return {
    ...f,
    actor,
    other,
    selection,
    initial,
    receipts,
    privateSource,
    modules,
    modelRequests,
    setGradeVerdict(value) {
      gradeVerdict = value;
    },
  };
}
function trace(f) {
  const counts = {
    library: 0,
    snapshot: 0,
    lifecycle: 0,
    candidate: 0,
    session: 0,
    mastery: 0,
    passed: 0,
    object: 0,
    other: 0,
  };
  const prepare = f.DB.prepare;
  f.DB.prepare = (sql) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    const kind = normalized.startsWith("SELECT r.version_id versionId,")
      ? "library"
      : sql.includes("v.server_hash AS versionHash")
        ? "snapshot"
        : normalized.startsWith(
              "SELECT revision,state FROM material_lifecycle WHERE owner_id=? AND version_id=?",
            )
          ? "lifecycle"
          : normalized.includes("WITH graded AS")
            ? "candidate"
            : normalized.includes("FROM private_learning_sessions") &&
                normalized.includes("guided.state")
              ? "passed"
              : normalized.includes("FROM private_learning_sessions")
                ? "session"
                : normalized.includes("FROM private_learning_mastery")
                  ? "recall"
                  : "other";
    const wrap = (statement) =>
      new Proxy(statement, {
        get(target, key) {
          if (key === "bind") return (...args) => wrap(target.bind(...args));
          if (["first", "all", "run"].includes(key))
            return async (...args) => {
              counts[kind]++;
              return target[key](...args);
            };
          return target[key];
        },
      });
    return wrap(prepare(sql));
  };
  const get = f.storage.get.bind(f.storage);
  f.storage.get = async (key) => {
    counts.object++;
    return get(key);
  };
  return {
    counts,
    reset() {
      for (const key of Object.keys(counts)) counts[key] = 0;
    },
  };
}
const sourceCodes = ["SOURCE_UNAVAILABLE", "UPLOAD_REQUIRED", "NOT_FOUND"];
const rejectsSource = (promise) =>
  assert.rejects(promise, (error) => sourceCodes.includes(error.code));
async function deniedLibrary(f) {
  try {
    assert.deepEqual(await f.modules.materialLibrary(f.actor), []);
  } catch (error) {
    assert.ok(sourceCodes.includes(error.code), error);
  }
}
async function revoke(f) {
  const stamp = new Date().toISOString();
  await f.run(
    "UPDATE material_upload_receipts SET revoked_at=?,payload=json_set(payload,'$.revokedAt',?) WHERE owner_id=? AND version_id=?",
    stamp,
    stamp,
    ALICE,
    f.selection.materialVersionId,
  );
}
async function withdraw(f) {
  const value = {
    ownerId: ALICE,
    materialVersionId: f.selection.materialVersionId,
    revision: crypto.randomUUID(),
    state: "withdrawn",
    withdrawnAt: new Date().toISOString(),
    retentionUntil: new Date(Date.now() + 86400000).toISOString(),
  };
  await f.run(
    "INSERT INTO material_lifecycle(owner_id,version_id,revision,state,withdrawn_at,retention_until,payload) VALUES(?,?,?,'withdrawn',?,?,?)",
    ALICE,
    f.selection.materialVersionId,
    value.revision,
    value.withdrawnAt,
    value.retentionUntil,
    JSON.stringify(value),
  );
}
const mutation = (receipt) => ({
  operationId: crypto.randomUUID(),
  sessionId: receipt.sessionId,
  expectedRevision: receipt.revision,
});
async function formalBasis(f) {
  const service = f.modules.learning;
  let saved = await service.open(f.actor, {
    operationId: crypto.randomUUID(),
    mode: "recall",
    source: f.selection,
  });
  for (const questionId of f.selection.questionIds)
    saved = await service.saveAnswer(f.actor, {
      ...mutation(saved),
      questionId,
      answer: "SYNTHETIC_CORE_ERROR",
    });
  const request = mutation(saved);
  const queued = await service.requestGrade(f.actor, request);
  assert.equal(
    (await service.executeGrade(f.actor, queued.sessionId, request.operationId))
      .state,
    "complete",
  );
  assert.equal(f.modelRequests.length, 1);
  return service.readFollowups(f.actor);
}

for (const runtime of ["SQLite", "D1"]) {
  for (const count of [1, 3, 5])
    test(`${runtime}: ${count} owned library items use one metadata query and no original reads`, async (t) => {
      const f = await setup(t, runtime, count),
        { counts } = trace(f);
      const items = await f.modules.materialLibrary(f.actor);
      assert.equal(items.length, count);
      assert.deepEqual(
        new Set(items.map((item) => item.materialVersionId)),
        new Set(f.receipts.map((receipt) => receipt.materialVersionId)),
      );
      assert.equal(counts.object, 0);
      assert.equal(counts.library, 1);
      assert.equal(counts.snapshot, 0);
      assert.equal(
        counts.lifecycle,
        0,
        "lifecycle is included in the list query",
      );
      for (const item of items)
        assert.deepEqual(Object.keys(item).sort(), [
          "committedAt",
          "courseId",
          "displayName",
          "filename",
          "materialVersionId",
          "nameRevision",
          "originalId",
          "sourceReady",
          "uploadedAt",
        ]);
      assert.ok(items.every((item) => item.courseId === COURSE.courseId));
      for (const item of items) {
        assert.equal(item.displayName, item.filename);
        assert.equal(item.nameRevision, null);
        assert.equal(item.sourceReady, "questions");
      }
      const serialized = JSON.stringify(items);
      assert.ok(!serialized.includes("SYNTHETIC_SOURCE_ONLY"));
      assert.ok(!serialized.includes(questionPrompts[0]));
      assert.ok(!serialized.includes("privateStorageKey"));
    });
  test(`${runtime}: each public initial-question read verifies one original and preserves question IDs/content`, async (t) => {
    const f = await setup(t, runtime),
      measurement = trace(f);
    for (let attempt = 0; attempt < 2; attempt++) {
      measurement.reset();
      assert.deepEqual(
        await f.modules.materials.initialQuestions(
          f.actor,
          f.selection.materialVersionId,
        ),
        f.initial,
      );
      assert.equal(measurement.counts.object, 1);
      assert.equal(measurement.counts.snapshot, 2);
      assert.equal(measurement.counts.lifecycle, 2);
    }
  });
  test(`${runtime}: metadata and full reads remain owner scoped`, async (t) => {
    const f = await setup(t, runtime),
      { counts } = trace(f);
    assert.deepEqual(await f.modules.materialLibrary(f.other), []);
    assert.equal(
      await f.privateSource.learningSourceMetadata(
        f.other,
        f.selection.materialVersionId,
      ),
      null,
    );
    await rejectsSource(
      f.modules.materials.initialQuestions(
        f.other,
        f.selection.materialVersionId,
      ),
    );
    assert.equal(
      counts.object,
      0,
      "another owner cannot touch Alice's original",
    );
  });
  for (const [label, change] of [
    ["receipt revocation", revoke],
    ["material withdrawal", withdraw],
    [
      "corrupt storage-key metadata",
      (f) =>
        f.run(
          "UPDATE material_originals SET payload=json_set(payload,'$.original.privateStorageKey',?) WHERE owner_id=?",
          `original/${BOB}/${crypto.randomUUID()}`,
          ALICE,
        ),
    ],
    [
      "malformed metadata",
      (f) =>
        f.run(
          "UPDATE material_originals SET payload=json_set(payload,'$.mediaType',42) WHERE owner_id=?",
          ALICE,
        ),
    ],
  ])
    test(`${runtime}: ${label} invalidates a subsequent metadata list and initial read`, async (t) => {
      const f = await setup(t, runtime);
      assert.equal((await f.modules.materialLibrary(f.actor)).length, 1);
      await change(f);
      const { counts } = trace(f);
      await deniedLibrary(f);
      await rejectsSource(
        f.modules.materials.initialQuestions(
          f.actor,
          f.selection.materialVersionId,
        ),
      );
      assert.equal(counts.object, 0);
    });
  test(`${runtime}: byte tampering keeps metadata separate but prevents public initial-question authorization`, async (t) => {
    const f = await setup(t, runtime);
    for (const [key, bytes] of f.objects) {
      if (!key.startsWith(`original/${ALICE}/`)) continue;
      const tampered = Uint8Array.from(bytes);
      tampered[tampered.length - 1] ^= 1;
      f.objects.set(key, tampered);
    }
    const { counts } = trace(f);
    assert.equal((await f.modules.materialLibrary(f.actor)).length, 1);
    assert.equal(counts.object, 0);
    await rejectsSource(
      f.modules.materials.initialQuestions(
        f.actor,
        f.selection.materialVersionId,
      ),
    );
    assert.equal(counts.object, 1);
  });
  test(`${runtime}: two same-source followups use one candidate query and one metadata resolution per request`, async (t) => {
    const f = await setup(t, runtime);
    const expected = await formalBasis(f),
      measurement = trace(f);
    assert.equal(expected.length, 2);
    for (let attempt = 0; attempt < 2; attempt++) {
      measurement.reset();
      assert.deepEqual(
        await f.modules.learning.readFollowups(f.actor),
        expected,
      );
      assert.equal(measurement.counts.object, 0);
      assert.equal(measurement.counts.candidate, 1);
      assert.equal(measurement.counts.snapshot, 1);
      assert.equal(measurement.counts.lifecycle, 1);
      assert.equal(measurement.counts.session, 0);
      assert.equal(measurement.counts.passed, 0);
    }
    assert.deepEqual(await f.modules.learning.readFollowups(f.other), []);
    assert.equal(f.modelRequests.length, 1, "listing never sends to the model");
    await revoke(f);
    assert.deepEqual(await f.modules.learning.readFollowups(f.actor), []);
    await rejectsSource(
      f.modules.learning.open(f.actor, {
        operationId: crypto.randomUUID(),
        mode: "drill",
        source: expected[0].source,
        basis: expected[0].basis,
      }),
    );
    assert.equal(f.modelRequests.length, 1);
  });
}

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: archived feedback is hidden and restoration reveals the same followups`, async (t) => {
    const f = await setup(t, runtime);
    const before = await formalBasis(f);
    assert.equal(before.length, 2);
    const id = before[0].basis.sessionId;
    const current = await f.modules.learning.readSession(f.actor, id);
    const archived = await f.modules.learning.archive(
      f.actor,
      mutation(current),
    );
    assert.deepEqual(await f.modules.learning.readFollowups(f.actor), []);
    await f.modules.learning.restore(f.actor, mutation(archived));
    assert.deepEqual(await f.modules.learning.readFollowups(f.actor), before);
    assert.equal(f.modelRequests.length, 1);
  });

test("material list cursor continues in order and cannot use another owner's receipt", async (t) => {
  const f = await setup(t, "SQLite", 3);
  const headers = { "X-Workbench-Material-Details": "1" };
  const first = await (
    await f.call(ALICE, "/materials/mine", { headers })
  ).json();
  assert.equal(first.materials.length, 3);
  const cursor = first.materials[1].materialVersionId;
  const next = await f.call(ALICE, `/materials/mine?before=${cursor}`, {
    headers,
  });
  assert.equal(next.status, 200);
  assert.deepEqual((await next.json()).materials, first.materials.slice(2));
  assert.notEqual(
    (await f.call(BOB, `/materials/mine?before=${cursor}`, { headers })).status,
    200,
  );
  await withdraw(f);
  const visible = await (
    await f.call(ALICE, "/materials/mine", { headers })
  ).json();
  assert.deepEqual(
    visible.materials,
    first.materials.filter(
      (item) => item.materialVersionId !== f.selection.materialVersionId,
    ),
  );
});

test("material list course metadata requires explicit client opt-in; cached strict clients keep the old shape", async (t) => {
  const f = await setup(t, "SQLite");
  const legacy = await f.call(ALICE, "/materials/mine");
  assert.equal(legacy.status, 200);
  const previous = await legacy.json();
  assert.equal("courseId" in previous.materials[0], false);
  const updated = await f.call(ALICE, "/materials/mine", {
    headers: { "X-Workbench-Material-Course": "1" },
  });
  assert.equal(updated.status, 200);
  const current = await updated.json();
  assert.equal(current.materials[0].courseId, COURSE.courseId);
  const { courseId: _courseId, ...item } = current.materials[0];
  void _courseId;
  assert.deepEqual(item, previous.materials[0]);
  const details = await f.call(ALICE, "/materials/mine", {
    headers: { "X-Workbench-Material-Details": "1" },
  });
  assert.equal(details.status, 200);
  const detailed = (await details.json()).materials[0];
  assert.equal(detailed.courseId, COURSE.courseId);
  const descriptor = await f.modules.materialPreview(
    f.actor,
    detailed.materialVersionId,
  );
  assert.equal(detailed.originalId, descriptor.originalId);
  assert.ok(detailed.uploadedAt);
});

test("SQLite: recovery summaries read one session list and one verified metadata chain, with no answer text or object reads", async (t) => {
  const f = await setup(t, "SQLite", 1);
  const service = f.modules.learning;
  const snapshot = await code.readPrivateOriginalSnapshot(
    f.DB,
    ALICE,
    f.selection.materialVersionId,
    { materialLifecycle: true, preferQuestions: true },
  );
  const saved = [];
  for (let index = 0; index < 3; index++) {
    const opened = await service.open(f.actor, {
      operationId: crypto.randomUUID(),
      source: f.selection,
    });
    saved.push(
      await service.saveAnswer(f.actor, {
        ...mutation(opened),
        questionId: f.selection.questionIds[0],
        answer: "SYNTHETIC_RECOVERY_BODY",
        draft: true,
      }),
    );
  }
  const { counts, reset } = trace(f);
  const history = await service.readHistory(f.actor, 50, true);
  assert.equal(history.length, 3);
  assert.equal(counts.session, 1);
  assert.equal(counts.snapshot, 1);
  assert.equal(counts.lifecycle, 1);
  assert.equal(counts.object, 0);
  assert.ok(
    history.every(
      (entry) =>
        entry.summary.materialTitle === snapshot.title &&
        entry.summary.sourceAvailable &&
        !entry.summary.readOnly &&
        entry.summary.answeredQuestions === 1 &&
        entry.summary.totalQuestions === 2,
    ),
  );
  assert.equal(
    JSON.stringify(history).includes("SYNTHETIC_RECOVERY_BODY"),
    false,
  );
  t.diagnostic(
    JSON.stringify({
      scope: "recovery-history-summary",
      entries: history.length,
      distinctMaterials: 1,
      ...counts,
    }),
  );
  reset();
  await service.readHistory(f.actor);
  assert.equal(counts.session, 1);
  assert.equal(counts.snapshot, 0);
  assert.equal(counts.object, 0);
  assert.deepEqual(await service.readHistory(f.other, 50, true), []);
  await revoke(f);
  const unavailable = await service.readHistory(f.actor, 50, true);
  assert.ok(
    unavailable.every(
      (entry) =>
        !entry.summary.sourceAvailable &&
        entry.summary.materialTitle === null &&
        entry.summary.readOnly,
    ),
  );
});

test("upgraded list includes material 51 while cached clients retain their 50-item contract", async (t) => {
  const f = await setup(t, "SQLite", 51);
  const previous = await (await f.call(ALICE, "/materials/mine")).json();
  assert.equal(previous.materials.length, 50);
  const current = await (
    await f.call(ALICE, "/materials/mine", {
      headers: { "X-Workbench-Material-Details": "1" },
    })
  ).json();
  assert.equal(current.materials.length, 51);
  assert.equal(
    new Set(current.materials.map((item) => item.materialVersionId)).size,
    51,
  );
  assert.ok(
    current.materials.every(
      (item) =>
        item.originalId && item.uploadedAt && item.courseId === COURSE.courseId,
    ),
  );
});

test("SQLite: answer capacity has a specific pre-commit recovery marker", async (t) => {
  const f = await setup(t, "SQLite");
  const version = "unnc-stage2-v1";
  const openedResponse = await f.call(ALICE, "/learning/open", {
    method: "POST",
    input: {
      contractVersion: version,
      operationId: crypto.randomUUID(),
      source: f.selection,
    },
  });
  assert.equal(openedResponse.status, 200, await openedResponse.clone().text());
  const opened = (await openedResponse.json()).receipt;
  const stored = await f.DB.prepare(
    "SELECT payload FROM private_learning_sessions WHERE owner_id=? AND session_id=?",
  )
    .bind(ALICE, opened.sessionId)
    .first();
  const session = JSON.parse(stored.payload);
  session.answers = Array.from({ length: 100 }, () => ({
    answerId: crypto.randomUUID(),
    questionId: f.selection.questionIds[0],
    text: "synthetic",
    savedAt: session.createdAt,
    grade: null,
  }));
  await f.DB.prepare(
    "UPDATE private_learning_sessions SET payload=? WHERE owner_id=? AND session_id=?",
  )
    .bind(JSON.stringify(session), ALICE, opened.sessionId)
    .run();
  const operationId = crypto.randomUUID();
  const response = await f.call(ALICE, "/learning/answer", {
    method: "POST",
    input: {
      contractVersion: version,
      operationId,
      sessionId: opened.sessionId,
      expectedRevision: opened.revision,
      questionId: f.selection.questionIds[0],
      answer: "synthetic new answer",
    },
  });
  assert.equal(response.status, 422);
  assert.equal(response.headers.get("X-Learning-Answer-Limit"), "1");
  assert.equal((await response.json()).error.code, "INVALID_INPUT");
  const operation = await f.DB.prepare(
    "SELECT 1 AS found FROM private_learning_operations WHERE owner_id=? AND operation_id=?",
  )
    .bind(ALICE, operationId)
    .first();
  assert.equal(operation, null);
});

test("SQLite: a withdrawn source keeps only the owner's exact operation receipt accessible", async (t) => {
  const f = await setup(t, "SQLite");
  const opened = await f.modules.learning.open(f.actor, {
    operationId: crypto.randomUUID(),
    source: f.selection,
  });
  const request = {
    ...mutation(opened),
    questionId: f.selection.questionIds[0],
    answer: "SYNTHETIC_PRIVATE_ANSWER",
  };
  const saved = await f.modules.learning.saveAnswer(f.actor, request);
  await withdraw(f);
  const endpoint = `/learning/operation-receipt?route=answer&operationId=${request.operationId}`;
  const ownResponse = await f.call(ALICE, endpoint);
  assert.equal(ownResponse.status, 200);
  const ownText = await ownResponse.text();
  assert.equal(ownText.includes("SYNTHETIC_PRIVATE_ANSWER"), false);
  assert.deepEqual(JSON.parse(ownText).receipt, saved);
  const foreignResponse = await f.call(BOB, endpoint);
  assert.equal(foreignResponse.status, 200);
  assert.equal((await foreignResponse.json()).receipt, null);
  await assert.rejects(
    f.modules.learning.saveAnswer(f.actor, request),
    (error) => error.code === "SOURCE_UNAVAILABLE",
  );
  assert.equal(f.modelRequests.length, 0);
});

test("SQLite: archiving a passed followup restores its original suggestion", async (t) => {
  const f = await setup(t, "SQLite");
  const candidates = await formalBasis(f);
  const target = candidates[0];
  const opened = await f.modules.learning.open(f.actor, {
    operationId: crypto.randomUUID(),
    mode: "drill",
    source: target.source,
    basis: target.basis,
  });
  const saved = await f.modules.learning.saveAnswer(f.actor, {
    ...mutation(opened),
    questionId: target.questionId,
    answer: "A synthetic answer",
  });
  f.setGradeVerdict("correct");
  const grade = mutation(saved);
  const queued = await f.modules.learning.requestGrade(f.actor, grade);
  assert.equal(
    (
      await f.modules.learning.executeGrade(
        f.actor,
        queued.sessionId,
        grade.operationId,
      )
    ).state,
    "complete",
  );
  const current = await f.modules.learning.readSession(
    f.actor,
    opened.sessionId,
  );
  assert.equal(current.guided.state, "passed");
  assert.equal(
    (await f.modules.learning.readFollowups(f.actor)).some(
      (item) => item.basis.answerId === target.basis.answerId,
    ),
    false,
  );
  const archived = await f.modules.learning.archive(f.actor, mutation(current));
  assert.equal(
    (await f.modules.learning.readFollowups(f.actor)).some(
      (item) => item.basis.answerId === target.basis.answerId,
    ),
    true,
  );
  await f.modules.learning.restore(f.actor, mutation(archived));
  assert.equal(
    (await f.modules.learning.readFollowups(f.actor)).some(
      (item) => item.basis.answerId === target.basis.answerId,
    ),
    false,
  );
  assert.equal(f.modelRequests.length, 2);
});

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: trash pages keep tied timestamps stable and remain owner scoped`, async (t) => {
    const f = await setup(t, runtime, 3);
    const index = fs.readFileSync(
      new URL(
        "../cloud/migrations/stage3-drafts/lifecycle-trash-page-index.sql",
        import.meta.url,
      ),
      "utf8",
    );
    await f.run(index);
    await f.run(index);
    const plan = await f.DB.prepare(
      "EXPLAIN QUERY PLAN SELECT version_id FROM material_lifecycle WHERE owner_id=? AND state='withdrawn' ORDER BY withdrawn_at DESC,version_id LIMIT 3",
    )
      .bind(ALICE)
      .all();
    assert.ok(
      plan.results.some((row) =>
        row.detail.includes("material_lifecycle_trash_cursor"),
      ),
    );
    for (const receipt of f.receipts) {
      const response = await f.call(ALICE, "/materials/withdraw", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          materialVersionId: receipt.materialVersionId,
          expectedRevision: null,
        },
      });
      assert.equal(response.status, 200, await response.clone().text());
    }
    const stamp = "2026-10-01T00:00:00.000Z",
      retention = "2026-10-31T00:00:00.000Z";
    await f.run(
      "UPDATE material_lifecycle SET withdrawn_at=?,retention_until=?,payload=json_set(payload,'$.withdrawnAt',?,'$.retentionUntil',?) WHERE owner_id=?",
      stamp,
      retention,
      stamp,
      retention,
      ALICE,
    );
    const firstResponse = await f.call(
      ALICE,
      "/materials/trash?page=1&limit=2",
    );
    assert.equal(firstResponse.status, 200, await firstResponse.clone().text());
    const first = await firstResponse.json();
    assert.equal(first.materials.length, 2);
    assert.ok(first.nextCursor);
    const query = new URLSearchParams({
      page: "1",
      limit: "2",
      afterAt: first.nextCursor.withdrawnAt,
      afterId: first.nextCursor.materialVersionId,
    });
    const secondResponse = await f.call(ALICE, "/materials/trash?" + query);
    assert.equal(
      secondResponse.status,
      200,
      await secondResponse.clone().text(),
    );
    const second = await secondResponse.json();
    assert.equal(second.materials.length, 1);
    assert.equal(second.nextCursor, null);
    assert.deepEqual(
      [...first.materials, ...second.materials].map((v) => v.materialVersionId),
      f.receipts.map((v) => v.materialVersionId).sort(),
    );
    const foreign = await f.call(BOB, "/materials/trash?page=1&limit=2");
    assert.deepEqual((await foreign.json()).materials, []);
    const legacy = await f.call(ALICE, "/materials/trash");
    assert.equal(legacy.status, 200);
    assert.deepEqual(Object.keys(await legacy.json()).sort(), [
      "contractVersion",
      "materials",
    ]);
  });

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: old grading report reads exact owned immutable evidence after a later grade`, async (t) => {
    const f = await setup(t, runtime);
    const service = f.modules.learning;
    const opened = await service.open(f.actor, {
      operationId: crypto.randomUUID(),
      source: f.selection,
    });
    const firstAnswer = await service.saveAnswer(f.actor, {
      ...mutation(opened),
      questionId: f.selection.questionIds[0],
      answer: "SYNTHETIC_FIRST_ANSWER",
    });
    const otherChoice = await service.saveAnswer(f.actor, {
      ...mutation(firstAnswer),
      questionId: f.selection.questionIds[1],
      answer: "",
      answerKind: "dont_know",
    });
    const firstRequest = mutation(otherChoice);
    const firstQueued = await service.requestGrade(f.actor, firstRequest);
    assert.equal(
      (
        await service.executeGrade(
          f.actor,
          firstQueued.sessionId,
          firstRequest.operationId,
        )
      ).state,
      "complete",
    );
    const firstComplete = await service.readSession(f.actor, opened.sessionId);
    const secondAnswer = await service.saveAnswer(f.actor, {
      ...mutation(firstComplete),
      questionId: f.selection.questionIds[0],
      answer: "SYNTHETIC_SECOND_ANSWER",
    });
    const secondRequest = mutation(secondAnswer);
    const secondQueued = await service.requestGrade(f.actor, secondRequest);
    assert.equal(
      (
        await service.executeGrade(
          f.actor,
          secondQueued.sessionId,
          secondRequest.operationId,
        )
      ).state,
      "complete",
    );
    const url = `/learning/grade-report?sessionId=${opened.sessionId}&operationId=${firstRequest.operationId}`;
    const own = await f.call(ALICE, url);
    assert.equal(own.status, 200, await own.clone().text());
    const snapshot = (await own.json()).session;
    assert.equal(snapshot.job.operationId, firstRequest.operationId);
    assert.equal(snapshot.readOnly, true);
    assert.equal(snapshot.answers.length, 1);
    assert.equal(snapshot.answers.at(-1).text, "SYNTHETIC_FIRST_ANSWER");
    assert.ok(snapshot.answers.at(-1).grade);
    assert.equal(
      (await service.readSession(f.actor, opened.sessionId)).job.operationId,
      secondRequest.operationId,
    );
    assert.equal((await f.call(BOB, url)).status, 404);
    await withdraw(f);
    assert.equal(
      (await (await f.call(ALICE, url)).json()).session.job.operationId,
      firstRequest.operationId,
    );
    assert.equal(f.modelRequests.length, 2);
  });

test("material listing scans past an inaccessible course page without exposing it", async (t) => {
  const f = await setup(t, "SQLite");
  const expected = await f.privateSource.library(f.actor);
  const prepare = f.DB.prepare.bind(f.DB);
  let queries = 0;
  f.DB.prepare = (sql) => {
    const statement = prepare(sql);
    if (!sql.includes("SELECT r.version_id versionId,")) return statement;
    return new Proxy(statement, {
      get(target, key) {
        if (key !== "bind") return Reflect.get(target, key, target);
        return (...args) => {
          const bound = target.bind(...args);
          return new Proxy(bound, {
            get(inner, method) {
              if (method !== "all") return Reflect.get(inner, method, inner);
              return async () => {
                const rows = await inner.all();
                if (++queries !== 1) return rows;
                const hidden = {
                  ...rows.results[0],
                  scopePayload: "{}",
                  committedAt: "9999-01-01T00:00:00.000Z",
                };
                return {
                  ...rows,
                  results: Array.from({ length: 1000 }, () => hidden),
                };
              };
            },
          });
        };
      },
    });
  };
  assert.deepEqual(await f.privateSource.library(f.actor), expected);
  assert.equal(queries, 2);
  f.DB.prepare = prepare;
});
