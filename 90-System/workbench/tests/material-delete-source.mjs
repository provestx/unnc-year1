// Disposable SQLite/Miniflare D1, real routes and source guards. No live AI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { syntheticProvider, textPdf } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const op = () => crypto.randomUUID();
test("compact delete confirms eligibility with a second-scale preview read", () => {
  const app = path.resolve(import.meta.dirname, "..");
  const panel = fs.readFileSync(
    path.join(app, "app/materials/MaterialLifecyclePanel.tsx"),
    "utf8",
  );
  const service = fs.readFileSync(
    path.join(app, "cloud/materials/lifecycle.ts"),
    "utf8",
  );
  assert.match(panel, /COMPACT_LIFECYCLE_READ_MS = 4000/);
  assert.match(panel, /preview: true/);
  assert.match(panel, /资料状态确认超时，请重试/);
  assert.match(service, /committedReceiptIds/);
  assert.match(service, /options\?\.preview/);
  assert.match(
    service.slice(
      service.indexOf("private async committedReceiptIds"),
      service.indexOf("async read("),
    ),
    /WHERE owner_id=\? AND version_id=\?/,
  );
  assert.doesNotMatch(
    service.slice(
      service.indexOf("async read("),
      service.indexOf("private async readyQuestionCount"),
    ),
    /this\.snapshot\(/,
  );
  const mutate = service.slice(service.indexOf("private async mutate("));
  assert.match(mutate, /const snapshot = await this\.snapshot\(/);
  assert.match(mutate, /this\.validated\(/);
  assert.match(panel, /disabled=\{!canDelete\}/);
  assert.doesNotMatch(panel, /setDeleting\(true\).*TIMEOUT/s);
});
async function fixture(t, runtime) {
  const api = await stage2Api(t, {
    additionalExports: 'export * from "./cloud/learning/private-source.ts";',
  });
  let modules;
  const f = await runtimeFixture(t, {
    api,
    runtime,
    runtimeOptions: { requestDrivenIntake: true },
    provider: {
      ...syntheticProvider,
      async classify(input) {
        const draft = await syntheticProvider.classify(input);
        return {
          ...draft,
          recallQuestions: [
            {
              prompt: "What does the source instruct?",
              sources: draft.classification.evidence,
            },
            {
              prompt: "Explain the synthetic source.",
              sources: draft.classification.evidence,
            },
          ],
        };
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
    extendModules(ports, options, { DB }) {
      modules = api.createStage2Modules(DB, ports, {
        ...options,
        requestDrivenIntake: true,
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
  const body = async (response) => {
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const post = (actor, route, input) =>
    f.call(actor, route, {
      method: "POST",
      input: { contractVersion: "unnc-stage2-v1", ...input },
    });
  async function ready(actor = ALICE, bytes = textPdf()) {
    const staged = await f.stage(actor, bytes);
    const parsed = await body(
      await post(actor, "/intake/draft", {
        operationId: op(),
        intakeId: staged.intakeId,
        expectedRevision: staged.revision,
      }),
    );
    assert.equal(parsed.modelJob.state, "queued");
    return body(
      await post(actor, "/intake/draft", {
        operationId: parsed.modelJob.operationId,
        intakeId: parsed.intakeId,
        expectedRevision: parsed.revision,
      }),
    );
  }
  const confirm = (actor, status) =>
    post(actor, "/intake/confirm", { ...f.confirmation(status), tasks: [] });
  const impact = async (actor, version) =>
    (
      await body(
        await f.call(
          actor,
          "/materials/lifecycle?materialVersionId=" + version,
        ),
      )
    ).lifecycle;
  const mutation = (version, expectedRevision = null) => ({
    operationId: op(),
    materialVersionId: version,
    expectedRevision,
  });
  const actor = async (owner) =>
    f.instance.access.identity.resolve(await f.request(owner, "/me"));
  return { ...f, modules, body, post, ready, confirm, impact, mutation, actor };
}

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: exact source soft deletion hides questions, preserves other sources and history, and restores`, async (t) => {
    const f = await fixture(t, runtime);
    const a = await f.body(await f.confirm(ALICE, await f.ready()));
    const b = await f.body(await f.confirm(BOB, await f.ready(BOB)));
    const other = await f.body(
      await f.confirm(
        ALICE,
        await f.ready(ALICE, textPdf("SYNTHETIC_SOURCE_ONLY Other version")),
      ),
    );
    assert.notEqual(a.materialVersionId, b.materialVersionId);
    assert.notEqual(a.materialVersionId, other.materialVersionId);
    const principal = await f.actor(ALICE);
    const initial = await f.modules.materials.initialQuestions(
      principal,
      a.materialVersionId,
    );
    const selection = {
      materialVersionId: a.materialVersionId,
      setId: initial.setId,
      setRevision: initial.revision,
      questionIds: initial.questions.map((q) => q.questionId),
    };
    const opened = await f.modules.learning.open(principal, {
      operationId: op(),
      source: selection,
    });
    await f.modules.learning.saveAnswer(principal, {
      operationId: op(),
      sessionId: opened.sessionId,
      expectedRevision: opened.revision,
      questionId: selection.questionIds[0],
      answer: "My synthetic saved answer",
    });
    const history = (
      await f.DB.prepare(
        "SELECT * FROM private_learning_sessions ORDER BY session_id",
      ).all()
    ).results;
    assert.equal(
      (await f.impact(ALICE, a.materialVersionId)).affectedQuestionCount,
      2,
    );
    assert.equal(
      (await f.impact(BOB, b.materialVersionId)).affectedQuestionCount,
      2,
    );
    const input = f.mutation(a.materialVersionId);
    const deleted = await f.body(
      await f.post(ALICE, "/materials/withdraw", input),
    );
    assert.equal(deleted.material.state, "withdrawn");
    assert.equal(deleted.material.canRestore, true);
    assert.equal(
      deleted.material.affectedQuestionCount,
      undefined,
      "historic mutation receipt format remains unchanged",
    );
    assert.deepEqual(
      await f.body(await f.post(ALICE, "/materials/withdraw", input)),
      deleted,
    );
    const current = await f.impact(ALICE, a.materialVersionId);
    assert.equal(current.affectedQuestionCount, null);
    await assert.rejects(
      f.modules.materials.initialQuestions(principal, a.materialVersionId),
    );
    const readonlySession = await f.modules.learning.readSession(
      principal,
      opened.sessionId,
    );
    assert.equal(readonlySession.readOnly, true);
    assert.equal(readonlySession.answers[0].text, "My synthetic saved answer");
    await assert.rejects(
      f.modules.learning.saveAnswer(principal, {
        operationId: op(),
        sessionId: opened.sessionId,
        expectedRevision: readonlySession.revision,
        questionId: selection.questionIds[0],
        answer: "Synthetic edit after withdrawal",
      }),
      { code: "SOURCE_UNAVAILABLE" },
    );
    assert.equal((await f.modules.learning.readHistory(principal)).length, 1);
    assert.deepEqual(
      (
        await f.DB.prepare(
          "SELECT * FROM private_learning_sessions ORDER BY session_id",
        ).all()
      ).results,
      history,
    );
    assert.equal(
      (await f.impact(ALICE, other.materialVersionId)).affectedQuestionCount,
      2,
    );
    assert.equal(
      (await f.impact(BOB, b.materialVersionId)).affectedQuestionCount,
      2,
    );
    assert.equal(
      (
        await f.post(
          BOB,
          "/materials/restore",
          f.mutation(a.materialVersionId, deleted.material.revision),
        )
      ).status,
      409,
    );
    const restored = await f.body(
      await f.post(
        ALICE,
        "/materials/restore",
        f.mutation(a.materialVersionId, deleted.material.revision),
      ),
    );
    assert.equal(restored.material.state, "active");
    assert.equal(
      (await f.impact(ALICE, a.materialVersionId)).affectedQuestionCount,
      2,
    );
    assert.deepEqual(
      await f.modules.materials.initialQuestions(
        principal,
        a.materialVersionId,
      ),
      initial,
    );
    const session = await f.modules.learning.readSession(
      principal,
      opened.sessionId,
    );
    assert.equal(session.answers[0].text, "My synthetic saved answer");
    assert.deepEqual(
      (
        await f.DB.prepare(
          "SELECT * FROM private_learning_sessions ORDER BY session_id",
        ).all()
      ).results,
      history,
    );
  });

  test(`${runtime}: withdrawal racing another upload cannot revoke or merge that independent upload`, async (t) => {
    const f = await fixture(t, runtime);
    const saved = await f.body(await f.confirm(ALICE, await f.ready()));
    const pending = await f.ready();
    const before = (
      await f.DB.prepare(
        "SELECT * FROM material_upload_receipts WHERE version_id=?",
      )
        .bind(saved.materialVersionId)
        .all()
    ).results;
    const batch = f.DB.batch;
    let raced = false;
    f.DB.batch = async (statements) => {
      if (!raced) {
        raced = true;
        await f.body(
          await f.post(
            ALICE,
            "/materials/withdraw",
            f.mutation(saved.materialVersionId),
          ),
        );
      }
      return batch(statements);
    };
    assert.equal(
      (await f.confirm(ALICE, pending)).status,
      200,
      "independent upload commits without recreating the withdrawn source",
    );
    assert.equal(raced, true);
    const after = (
      await f.DB.prepare(
        "SELECT * FROM material_upload_receipts WHERE version_id=?",
      )
        .bind(saved.materialVersionId)
        .all()
    ).results;
    assert.equal(after.length, before.length);
    assert.equal(after.filter((r) => r.revoked_at === null).length, 0);
    const fresh = await f.ready();
    assert.equal(
      (await f.confirm(ALICE, fresh)).status,
      200,
      "fresh upload remains independent of the withdrawn material",
    );
    assert.equal(
      (await f.impact(ALICE, saved.materialVersionId)).state,
      "withdrawn",
    );
  });
}
