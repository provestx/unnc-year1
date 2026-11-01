import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  setup,
  answered,
  mutation,
  selection,
  code,
} from "./stage3-learning-fixture.mjs";
const opId = (owner, basis) => {
  const digest = createHash("sha256")
    .update(`unnc-review-open-v1:${owner}:${basis.sessionId}:${basis.answerId}`)
    .digest("hex");
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-${((parseInt(digest[16], 16) & 3) | 8).toString(16)}${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
};
async function fixture(t, options = {}) {
  const f = await setup(t, options);
  const initial = await answered(f);
  const old = await f.service.readSession(f.alice, initial.sessionId);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(old),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  const basisSession = await f.service.readSession(f.alice, saved.sessionId);
  const basis = {
    sessionId: basisSession.sessionId,
    answerId: basisSession.answers.at(-1).answerId,
  };
  const source = { ...selection, questionIds: ["SYN-Q1"] };
  const link = {
    version: 1,
    materialVersionId: source.materialVersionId,
    setId: source.setId,
    setRevision: source.setRevision,
    questionId: "SYN-Q1",
    ...basis,
  };
  const data = { tasks: [], courses: [] };
  const scope = { ownerId: f.alice.accountId, source: "provided" };
  const taskInput = {
    opId: crypto.randomUUID(),
    kind: "create",
    patch: {
      title: "Synthetic review",
      due: "2026-10-14",
      courseIds: [],
      type: "事务",
      optional: false,
    },
  };
  const task = await code.saveSiteTask({ DB: f.DB }, data, taskInput, scope, {
    reviewLink: link,
    checks: [{ sql: "SELECT 1", bindings: [] }],
  });
  const opened = await f.service.open(f.alice, {
    operationId: opId(f.alice.accountId, basis),
    source,
    mode: "recall",
    reviewBasis: basis,
  });
  const session = await f.service.readSession(f.alice, opened.sessionId);
  assert.deepEqual(session.reviewBasis, basis);
  const taskState = () =>
    JSON.parse(
      f.sql
        .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
        .get("site-tasks:" + f.alice.accountId).payload,
    ).tasks.find((t) => t.id === task.task.id);
  return { f, basis, source, task, data, scope, session, taskState };
}
test("explicit dont-know atomically completes only its linked task and replays receipt", async (t) => {
  const x = await fixture(t);
  const request = {
    ...mutation(x.session),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  };
  const receipt = await x.f.service.saveAnswer(x.f.alice, request);
  assert.equal(x.taskState().completed, true);
  assert.deepEqual(await x.f.service.saveAnswer(x.f.alice, request), receipt);
  const taskReceipt = x.f.sql
    .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
    .get(`site-task-op:${x.f.alice.accountId}:${request.operationId}`);
  assert.equal(JSON.parse(taskReceipt.payload).task.completed, true);
  const next = await x.f.service.readSession(x.f.alice, receipt.sessionId);
  assert.equal(next.answers.at(-1).kind, "dont_know");
});
test("review attempt lookup is owner scoped and verifies the exact basis", async (t) => {
  const x = await fixture(t);
  assert.deepEqual(
    await x.f.service.readReviewAttempt(
      x.f.alice,
      x.basis.sessionId,
      x.basis.answerId,
    ),
    { sessionId: x.session.sessionId },
  );
  await assert.rejects(
    x.f.service.readReviewAttempt(x.f.bob, x.basis.sessionId, x.basis.answerId),
    (e) => e.code === "NOT_FOUND",
  );
  await assert.rejects(
    x.f.service.readReviewAttempt(
      x.f.alice,
      x.basis.sessionId,
      crypto.randomUUID(),
    ),
    (e) => e.code === "NOT_FOUND",
  );
});
test("text autosave does not complete; queued grade commits task and original answer together", async (t) => {
  const x = await fixture(t);
  const saved = await x.f.service.saveAnswer(x.f.alice, {
    ...mutation(x.session),
    questionId: "SYN-Q1",
    answer: "synthetic response",
    draft: true,
  });
  assert.equal(x.taskState().completed, false);
  const gradeInput = mutation(saved);
  const receipt = await x.f.service.requestGrade(x.f.alice, gradeInput);
  assert.equal(x.taskState().completed, true);
  const current = await x.f.service.readSession(x.f.alice, receipt.sessionId);
  assert.equal(current.job.state, "queued");
  assert.equal(current.answers.at(-1).grade, null);
  assert.deepEqual(
    await x.f.service.requestGrade(x.f.alice, gradeInput),
    receipt,
  );
});
test("failed or uncertain feedback keeps the attempt and never invents a grade", async (t) => {
  for (const outcome of ["failed", "unknown"]) {
    await t.test(outcome, async (t) => {
      const x = await fixture(
        t,
        outcome === "unknown"
          ? {
              send: async () => {
                throw new Error("synthetic uncertain transport");
              },
            }
          : {},
      );
      const saved = await x.f.service.saveAnswer(x.f.alice, {
        ...mutation(x.session),
        questionId: "SYN-Q1",
        answer: "synthetic response",
        draft: true,
      });
      const input = mutation(saved);
      const receipt = await x.f.service.requestGrade(x.f.alice, input);
      if (outcome === "failed") {
        assert.equal(
          await x.f.service.rejectQueuedGrade(
            x.f.alice,
            receipt.sessionId,
            input.operationId,
            "SYNTHETIC_FAILURE",
          ),
          true,
        );
      } else {
        await assert.rejects(
          x.f.service.executeGrade(
            x.f.alice,
            receipt.sessionId,
            input.operationId,
          ),
          (e) => e.code === "GRADE_UNCERTAIN",
        );
      }
      const current = await x.f.service.readSession(
        x.f.alice,
        receipt.sessionId,
      );
      assert.equal(current.job.state, outcome);
      assert.equal(
        current.job.delivery,
        outcome === "failed" ? "not_sent" : "possibly_sent",
      );
      assert.equal(current.answers.at(-1).text, "synthetic response");
      assert.equal(current.answers.at(-1).grade, null);
      assert.equal(x.taskState().completed, true);
      assert.deepEqual(
        await x.f.service.requestGrade(x.f.alice, input),
        receipt,
      );
    });
  }
});
test("replay preserves a subsequent manual task edit and rejects another account", async (t) => {
  const x = await fixture(t);
  const input = {
    ...mutation(x.session),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  };
  await assert.rejects(x.f.service.saveAnswer(x.f.bob, input));
  assert.equal(x.taskState().completed, false);
  const receipt = await x.f.service.saveAnswer(x.f.alice, input);
  const completed = x.taskState();
  await code.saveSiteTask(
    { DB: x.f.DB },
    x.data,
    {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: completed.pageId,
      baseVersion: completed.version,
      patch: { due: "2026-10-20", completed: false },
    },
    x.scope,
  );
  const edited = x.taskState();
  assert.deepEqual(await x.f.service.saveAnswer(x.f.alice, input), receipt);
  assert.deepEqual(x.taskState(), edited);
});
test("concurrent task modification rolls back answer and completion; same operation safely retries", async (t) => {
  const x = await fixture(t);
  const guard = x.f.dependencies.commitGuard,
    original = guard.checks.bind(guard);
  let inject = true;
  guard.checks = async (...args) => {
    if (inject) {
      inject = false;
      await code.saveSiteTask(
        { DB: x.f.DB },
        x.data,
        {
          opId: crypto.randomUUID(),
          kind: "update",
          pageId: x.task.task.pageId,
          baseVersion: x.task.task.version,
          patch: { due: "2026-10-15" },
        },
        x.scope,
      );
    }
    return original(...args);
  };
  const request = {
    ...mutation(x.session),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  };
  await assert.rejects(
    x.f.service.saveAnswer(x.f.alice, request),
    (e) => e.code === "REVISION_CONFLICT",
  );
  assert.equal(
    (await x.f.service.readSession(x.f.alice, x.session.sessionId)).answers
      .length,
    0,
  );
  assert.equal(x.taskState().due, "2026-10-15");
  assert.equal(x.taskState().completed, false);
  const saved = await x.f.service.saveAnswer(x.f.alice, request);
  assert.equal(x.taskState().completed, true);
  assert.equal(x.taskState().due, "2026-10-15");
  assert.deepEqual(await x.f.service.saveAnswer(x.f.alice, request), saved);
});

test("task receipt failure rolls back task and saved answer, then identical retry succeeds", async (t) => {
  const x = await fixture(t);
  x.f.sql.exec(
    `CREATE TRIGGER reject_review_task_receipt BEFORE INSERT ON workbench_snapshot WHEN NEW.id LIKE 'site-task-op:%' BEGIN SELECT RAISE(ABORT,'synthetic task receipt failure'); END`,
  );
  const input = {
    ...mutation(x.session),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  };
  await assert.rejects(x.f.service.saveAnswer(x.f.alice, input));
  assert.equal(x.taskState().completed, false);
  assert.equal(
    (await x.f.service.readSession(x.f.alice, x.session.sessionId)).answers
      .length,
    0,
  );
  assert.equal(
    x.f.sql
      .prepare(
        "SELECT 1 FROM private_learning_operations WHERE owner_id=? AND route='save' AND operation_id=?",
      )
      .get(x.f.alice.accountId, input.operationId),
    undefined,
  );
  x.f.sql.exec("DROP TRIGGER reject_review_task_receipt");
  await x.f.service.saveAnswer(x.f.alice, input);
  assert.equal(x.taskState().completed, true);
});
test("an archived linked task is not restored or modified by a saved attempt", async (t) => {
  const x = await fixture(t);
  const archived = await code.saveSiteTask(
    { DB: x.f.DB },
    x.data,
    {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: x.task.task.pageId,
      baseVersion: x.task.task.version,
      patch: { archived: true },
    },
    x.scope,
  );
  const input = {
    ...mutation(x.session),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  };
  await x.f.service.saveAnswer(x.f.alice, input);
  assert.equal(x.taskState().archived, true);
  assert.equal(x.taskState().completed, false);
  assert.equal(x.taskState().version, archived.task.version);
});
test("concurrent identical dont-know saves commit only one completion and one receipt", async (t) => {
  const x = await fixture(t);
  const input = {
    ...mutation(x.session),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  };
  const results = await Promise.all([
    x.f.service.saveAnswer(x.f.alice, input),
    x.f.service.saveAnswer(x.f.alice, input),
  ]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(x.taskState().completed, true);
  assert.equal(
    x.f.sql
      .prepare(
        "SELECT COUNT(*) AS n FROM private_learning_operations WHERE owner_id=? AND route='save' AND operation_id=?",
      )
      .get(x.f.alice.accountId, input.operationId).n,
    1,
  );
});

test("native D1 runs the real learning repository task+answer batch atomically", async (t) => {
  const { Miniflare, NoOpLog } = await import("miniflare");
  const x = await fixture(t);
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('fixture')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "review-task-atomic" },
    d1Persist: false,
    outboundService: () => {
      throw Error("external calls forbidden");
    },
  });
  t.after(() => mf.dispose());
  const remote = await mf.getD1Database("DB");
  const db = {
    prepare: remote.prepare.bind(remote),
    batch: remote.batch.bind(remote),
    exec: remote.exec.bind(remote),
  };
  // Recreate this synthetic fixture's schema and rows in disposable real D1.
  const definitions = x.f.sql
    .prepare(
      "SELECT type,name,sql FROM sqlite_master WHERE type IN ('table','index','trigger') AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END,rowid",
    )
    .all();
  for (const row of definitions.filter((r) => r.type === "table"))
    await db.prepare(row.sql).run();
  for (const row of definitions.filter((r) => r.type === "table")) {
    const safe = row.name.replaceAll('"', '""');
    const values = x.f.sql.prepare(`SELECT * FROM "${safe}"`).all();
    for (const record of values) {
      const keys = Object.keys(record);
      const columns = keys
        .map((k) => '"' + k.replaceAll('"', '""') + '"')
        .join(",");
      await db
        .prepare(
          `INSERT INTO "${safe}"(${columns}) VALUES(${keys.map(() => "?").join(",")})`,
        )
        .bind(...keys.map((k) => record[k]))
        .run();
    }
  }
  for (const row of definitions.filter((r) => r.type !== "table"))
    await db.prepare(row.sql).run();
  const repo = new code.D1LearningRepository(db);
  const service = new code.PrivateLearningService({
    ...x.f.dependencies,
    repository: repo,
    async reviewTasks(principal) {
      const payload =
        (
          await db
            .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
            .bind("site-tasks:" + principal.accountId)
            .first()
        )?.payload ?? null;
      return {
        payload,
        state: payload
          ? JSON.parse(payload)
          : {
              version: 1,
              ownerId: principal.accountId,
              tasks: [],
              legacyPending: 0,
              updatedAt: null,
            },
      };
    },
  });
  const state = async () =>
    JSON.parse(
      (
        await db
          .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .bind("site-tasks:" + x.f.alice.accountId)
          .first()
      ).payload,
    ).tasks.find((task) => task.id === x.task.task.id);
  await db
    .prepare(
      "CREATE TRIGGER reject_task_receipt BEFORE INSERT ON workbench_snapshot WHEN NEW.id LIKE 'site-task-op:%' BEGIN SELECT RAISE(ABORT,'synthetic task receipt failure'); END",
    )
    .run();
  const input = {
    ...mutation(x.session),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  };
  await assert.rejects(service.saveAnswer(x.f.alice, input));
  assert.equal((await state()).completed, false);
  assert.equal(
    (await service.readSession(x.f.alice, x.session.sessionId)).answers.length,
    0,
  );
  assert.equal(
    await db
      .prepare(
        "SELECT operation_id FROM private_learning_operations WHERE owner_id=? AND route='save' AND operation_id=?",
      )
      .bind(x.f.alice.accountId, input.operationId)
      .first(),
    null,
  );
  await db.prepare("DROP TRIGGER reject_task_receipt").run();
  const receipt = await service.saveAnswer(x.f.alice, input);
  assert.equal((await state()).completed, true);
  assert.equal(
    (await service.readSession(x.f.alice, receipt.sessionId)).answers.at(-1)
      .kind,
    "dont_know",
  );
  assert.deepEqual(await service.saveAnswer(x.f.alice, input), receipt);
});
