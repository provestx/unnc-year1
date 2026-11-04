// Real node:sqlite file persistence, with synthetic SQL authorization/source
// guards. This does not claim a production IdentityPort or remote D1 test.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { sqliteD1, aliceId, bobId } from "./stage2-intake-storage-helper.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-stage3-learning-repository-"),
);
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/learning/repository.ts")],
  outfile: path.join(temp, "repository.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
});
const { D1LearningRepository } = await import(
  pathToFileURL(path.join(temp, "repository.mjs"))
);
const schema = fs.readFileSync(
  path.join(app, "cloud/learning/schema-proposal.sql"),
  "utf8",
);
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const id = () => crypto.randomUUID();
const hash = "a".repeat(64);
const now = "2026-10-13T01:00:00.000Z";
const versionId = "33333333-3333-4333-8333-333333333333";
const setId = "44444444-4444-4444-8444-444444444444";
const source = {
  selection: {
    materialVersionId: versionId,
    setId,
    setRevision: "synthetic-set-v1",
    questionIds: ["q1", "q2"],
  },
  fingerprint: "b".repeat(64),
  questions: ["q1", "q2"].map((questionId) => ({
    questionId,
    prompt: `SYNTHETIC_ONLY ${questionId}`,
    sources: [{ page: 1, excerptHash: "c".repeat(64), unit: "page" }],
  })),
};
function setup(t, install = true) {
  const file = path.join(temp, `${id()}.sqlite`);
  const db = new DatabaseSync(file);
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON");
  if (install) {
    db.exec(schema);
    db.exec(
      "CREATE TABLE synthetic_learning_access(owner_id TEXT PRIMARY KEY,session_valid INTEGER NOT NULL,source_valid INTEGER NOT NULL,revision TEXT NOT NULL)",
    );
    for (const ownerId of [aliceId, bobId])
      db.prepare(
        "INSERT INTO synthetic_learning_access VALUES(?,1,1,'synthetic-grant-v1')",
      ).run(ownerId);
  }
  const d1 = sqliteD1(db);
  return { file, db, d1, repository: new D1LearningRepository(d1) };
}
function checks(ownerId) {
  return [
    {
      sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM synthetic_learning_access WHERE owner_id=? AND session_valid=1 AND source_valid=1 AND revision=?) THEN 1 ELSE json('synthetic-learning-permission-revoked') END AS guarded",
      bindings: [ownerId, "synthetic-grant-v1"],
    },
  ];
}
function createPlan(ownerId = aliceId) {
  return {
    ownerId,
    route: "open",
    operationId: id(),
    requestHash: hash,
    expectedRevision: null,
    checks: checks(ownerId),
    session: {
      ownerId,
      sessionId: id(),
      revision: id(),
      source: structuredClone(source),
      answers: [],
      job: null,
      state: "active",
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      retentionUntil: null,
    },
  };
}
function nextPlan(old, route = "save") {
  return {
    ownerId: old.ownerId,
    route,
    operationId: id(),
    requestHash: hash,
    expectedRevision: old.revision,
    checks: checks(old.ownerId),
    session: {
      ...structuredClone(old),
      revision: id(),
      updatedAt: "2026-10-13T01:01:00.000Z",
    },
  };
}
function answerPlan(old, questions = ["q1", "q2"]) {
  const plan = nextPlan(old);
  plan.session.answers.push(
    ...questions.map((questionId) => ({
      answerId: id(),
      questionId,
      text: `SYNTHETIC_ANSWER ${questionId}`,
      savedAt: now,
      grade: null,
    })),
  );
  return plan;
}
function gradePlan(old) {
  const plan = nextPlan(old, "grade.complete");
  for (const answer of plan.session.answers) {
    answer.grade = {
      answerId: answer.answerId,
      questionId: answer.questionId,
      verdict: "correct",
      errorKind: "none",
      feedback: "SYNTHETIC_FEEDBACK",
      nextPrompt: "SYNTHETIC_FOLLOW_UP",
      sources: structuredClone(source.questions[0].sources),
    };
  }
  return plan;
}
async function seeded(t, ownerId = aliceId) {
  const f = setup(t),
    opened = createPlan(ownerId);
  await f.repository.commit(opened);
  const answered = answerPlan(opened.session);
  await f.repository.commit(answered);
  const graded = gradePlan(answered.session);
  await f.repository.commit(graded);
  return { ...f, opened, answered, graded };
}
function snapshot(db) {
  return JSON.stringify([
    db
      .prepare(
        "SELECT * FROM private_learning_sessions ORDER BY owner_id,session_id",
      )
      .all(),
    db
      .prepare(
        "SELECT * FROM private_learning_mastery ORDER BY owner_id,mastery_key",
      )
      .all(),
    db
      .prepare(
        "SELECT * FROM private_learning_operations ORDER BY owner_id,route,operation_id",
      )
      .all(),
  ]);
}
const rejects = (promise, code) =>
  assert.rejects(promise, (error) => error.code === code);

test("real SQLite file survives a new connection; only UUID owner's records are returned", async (t) => {
  const f = await seeded(t);
  const db2 = new DatabaseSync(f.file);
  t.after(() => db2.close());
  const recovered = new D1LearningRepository(sqliteD1(db2));
  assert.deepEqual(
    await recovered.session(aliceId, f.opened.session.sessionId),
    f.graded.session,
  );
  const history = await recovered.history(aliceId, 10);
  assert.deepEqual(history, [
    {
      sessionId: f.graded.session.sessionId,
      revision: f.graded.session.revision,
      state: "active",
      createdAt: now,
      updatedAt: f.graded.session.updatedAt,
    },
  ]);
  assert.equal(
    await recovered.session(bobId, f.opened.session.sessionId),
    null,
  );
  assert.equal(
    await recovered.operation(bobId, "open", f.opened.operationId),
    null,
  );
  assert.deepEqual(await recovered.history(bobId, 10), []);
  assert.deepEqual(
    Object.keys(
      await recovered.operation(
        aliceId,
        "grade.complete",
        f.graded.operationId,
      ),
    ).sort(),
    ["operationId", "requestHash", "revision", "sessionId", "status"],
  );
});

test("two users share question keys and operation IDs without sharing private answers or feedback", async (t) => {
  const f = await seeded(t);
  const bob = createPlan(bobId);
  bob.operationId = f.opened.operationId;
  await f.repository.commit(bob);
  const answered = answerPlan(bob.session);
  await f.repository.commit(answered);
  const graded = gradePlan(answered.session);
  await f.repository.commit(graded);
  assert.equal((await f.repository.history(bobId, 100)).length, 1);
  assert.equal(
    await f.repository.session(aliceId, bob.session.sessionId),
    null,
  );
  const forged = nextPlan(f.graded.session);
  forged.ownerId = bobId;
  forged.session.ownerId = bobId;
  forged.checks = checks(bobId);
  const before = snapshot(f.db);
  await rejects(f.repository.commit(forged), "REVISION_CONFLICT");
  assert.equal(snapshot(f.db), before);
});

test("plan/session owner mismatch and legacy username owner fail before writes", async (t) => {
  const f = await seeded(t),
    before = snapshot(f.db);
  const forged = nextPlan(f.graded.session);
  forged.ownerId = bobId;
  await rejects(f.repository.commit(forged), "FORBIDDEN");
  await rejects(
    f.repository.session("admin", f.graded.session.sessionId),
    "FORBIDDEN",
  );
  await rejects(f.repository.history("personal", 50), "FORBIDDEN");
  const username = createPlan("Alice_1");
  await rejects(f.repository.commit(username), "FORBIDDEN");
  assert.equal(snapshot(f.db), before);
});

test("checks cannot be absent, false, empty, or mutation statements", async (t) => {
  const f = setup(t),
    before = snapshot(f.db);
  for (const guards of [
    [],
    [{ sql: "SELECT 0", bindings: [] }],
    [{ sql: "SELECT 1 WHERE 0", bindings: [] }],
    [{ sql: "DELETE FROM private_learning_sessions", bindings: [] }],
    [{ sql: "SELECT 1; SELECT 1", bindings: [] }],
  ]) {
    const plan = createPlan();
    plan.checks = guards;
    await rejects(f.repository.commit(plan), "UNAVAILABLE");
    assert.equal(snapshot(f.db), before);
  }
});

test("revoked authentication or source after planning rolls back every write including operation", async (t) => {
  const f = setup(t);
  for (const field of ["session_valid", "source_valid"]) {
    f.db
      .prepare(
        `UPDATE synthetic_learning_access SET ${field}=0 WHERE owner_id=?`,
      )
      .run(aliceId);
    const before = snapshot(f.db),
      plan = createPlan();
    await rejects(f.repository.commit(plan), "UNAVAILABLE");
    assert.equal(snapshot(f.db), before);
    f.db
      .prepare(
        `UPDATE synthetic_learning_access SET ${field}=1 WHERE owner_id=?`,
      )
      .run(aliceId);
  }
});

test("a SQL guard placed after a write aborts the whole real SQLite batch", async (t) => {
  const f = setup(t),
    before = snapshot(f.db),
    plan = createPlan();
  const failed = {
    ...f.d1,
    async batch(statements) {
      // Inject a post-session assertion; zero-row UPDATE alone is not failure.
      const afterSession =
        statements.findIndex((s) =>
          /^INSERT INTO private_learning_sessions/.test(s.sql),
        ) + 1;
      return f.d1.batch([
        ...statements.slice(0, afterSession),
        f.d1.prepare(
          "SELECT CASE WHEN 0 THEN 1 ELSE json('synthetic-post-write-guard-failed') END",
        ),
        ...statements.slice(afterSession),
      ]);
    },
  };
  await rejects(new D1LearningRepository(failed).commit(plan), "UNAVAILABLE");
  assert.equal(snapshot(f.db), before);
});

test("two connections racing session CAS preserve one winner and reject the stale writer", async (t) => {
  const f = setup(t),
    opened = createPlan();
  await f.repository.commit(opened);
  const db2 = new DatabaseSync(f.file);
  t.after(() => db2.close());
  db2.exec("PRAGMA foreign_keys=ON");
  const second = new D1LearningRepository(sqliteD1(db2));
  const a = answerPlan(opened.session, ["q1"]),
    b = answerPlan(opened.session, ["q2"]);
  const results = await Promise.allSettled([
    f.repository.commit(a),
    second.commit(b),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    results.find((r) => r.status === "rejected").reason.code,
    "REVISION_CONFLICT",
  );
  assert.equal(
    (await f.repository.session(aliceId, opened.session.sessionId)).answers
      .length,
    1,
  );
  assert.equal(
    f.db.prepare("SELECT count(*) AS n FROM private_learning_operations").get()
      .n,
    2,
  );
});

test("same operation and hash concurrent clicks apply exactly once and replay the same receipt", async (t) => {
  const f = await seeded(t);
  const plan = gradePlan(f.graded.session);
  const results = await Promise.all([
    f.repository.commit(plan),
    f.repository.commit(structuredClone(plan)),
  ]);
  assert.deepEqual(results[0].receipt, results[1].receipt);
  assert.deepEqual(results.map((r) => r.applied).sort(), [false, true]);
  assert.equal((await f.repository.commit(plan)).applied, false);
});

test("same operation with another request hash conflicts without changing persistent records", async (t) => {
  const f = await seeded(t),
    before = snapshot(f.db);
  const conflict = structuredClone(f.graded);
  conflict.requestHash = "d".repeat(64);
  await rejects(f.repository.commit(conflict), "IDEMPOTENCY_CONFLICT");
  assert.equal(snapshot(f.db), before);
  const a = answerPlan(f.graded.session, ["q1"]),
    b = structuredClone(a);
  b.requestHash = "e".repeat(64);
  b.session.revision = id();
  const results = await Promise.allSettled([
    f.repository.commit(a),
    f.repository.commit(b),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    results.find((r) => r.status === "rejected").reason.code,
    "IDEMPOTENCY_CONFLICT",
  );
});

test("commit succeeds on disk but interrupted receipt read cannot return saved; retry recovers", async (t) => {
  const f = setup(t),
    plan = createPlan();
  let committed = false,
    interrupted = false;
  const wrap = (statement) => ({
    ...statement,
    bind(...args) {
      return wrap(statement.bind(...args));
    },
    async first() {
      if (
        committed &&
        !interrupted &&
        statement.sql.includes("FROM private_learning_operations")
      ) {
        interrupted = true;
        throw new Error("SYNTHETIC_READBACK_INTERRUPTION");
      }
      return statement.first();
    },
  });
  const flaky = {
    ...f.d1,
    prepare(sql) {
      return wrap(f.d1.prepare(sql));
    },
    async batch(statements) {
      const result = await f.d1.batch(statements);
      committed = true;
      return result;
    },
  };
  await rejects(new D1LearningRepository(flaky).commit(plan), "UNAVAILABLE");
  assert.equal(
    f.db.prepare("SELECT count(*) AS n FROM private_learning_sessions").get().n,
    1,
  );
  const retry = await f.repository.commit(plan);
  assert.equal(retry.applied, false);
  assert.equal(retry.receipt.revision, plan.session.revision);
});

test("save confirms the operation and session in one read, and recovers an interrupted confirmation", async (t) => {
  const f = setup(t),
    opened = createPlan();
  await f.repository.commit(opened);
  const plan = answerPlan(opened.session);
  let committed = false,
    interrupted = false;
  const reads = [];
  const wrapped = {
    ...f.d1,
    prepare(sql) {
      if (committed) reads.push(sql);
      const statement = f.d1.prepare(sql);
      if (!committed || !sql.includes("JOIN private_learning_sessions"))
        return statement;
      const bind = statement.bind.bind(statement);
      statement.bind = (...args) => {
        const bound = bind(...args);
        const first = bound.first.bind(bound);
        bound.first = async () => {
          if (!interrupted) {
            interrupted = true;
            throw new Error("SYNTHETIC_READBACK_INTERRUPTION");
          }
          return first();
        };
        return bound;
      };
      return statement;
    },
    async batch(statements) {
      const result = await f.d1.batch(statements);
      committed = true;
      return result;
    },
  };
  await rejects(new D1LearningRepository(wrapped).commit(plan), "UNAVAILABLE");
  assert.equal(reads.length, 1);
  assert.match(reads[0], /JOIN private_learning_sessions/);
  const retry = await f.repository.commit(plan);
  assert.equal(retry.applied, false);
  assert.equal(retry.receipt.revision, plan.session.revision);
  assert.equal(
    (await f.repository.session(plan.ownerId, plan.session.sessionId)).answers
      .length,
    2,
  );
});

test("save refuses confirmation if either persisted session or operation changes after the write", async (t) => {
  for (const column of ["payload", "receipt", "evidence"]) {
    await t.test(column, async (t) => {
      const f = setup(t),
        opened = createPlan();
      await f.repository.commit(opened);
      const plan = answerPlan(opened.session);
      // Model corruption despite the production immutability trigger so this
      // test exercises the confirmation read, not the trigger itself.
      f.db.exec("DROP TRIGGER private_learning_operations_immutable_update");
      let corrupted = false;
      const altered = {
        ...f.d1,
        async batch(statements) {
          const result = await f.d1.batch(statements);
          if (column === "payload") {
            f.db
              .prepare(
                "UPDATE private_learning_sessions SET payload=? WHERE owner_id=? AND session_id=?",
              )
              .run(
                JSON.stringify({ ...plan.session, answers: [] }),
                plan.ownerId,
                plan.session.sessionId,
              );
          } else {
            f.db
              .prepare(
                `UPDATE private_learning_operations SET ${column}=json_set(${column}, '$.corrupt', 1) WHERE owner_id=? AND operation_id=?`,
              )
              .run(plan.ownerId, plan.operationId);
          }
          corrupted = true;
          return result;
        },
      };
      await rejects(
        new D1LearningRepository(altered).commit(plan),
        "UNAVAILABLE",
      );
      assert.equal(corrupted, true);
    });
  }
});

test("grading state writes confirm once and recover without reapplying after a lost confirmation", async (t) => {
  for (const route of [
    "grade",
    "grade.claim",
    "grade.validated",
    "grade.complete",
  ]) {
    await t.test(route, async (t) => {
      const f = setup(t),
        opened = createPlan();
      await f.repository.commit(opened);
      const plan = nextPlan(opened.session, route);
      let committed = false,
        interrupted = false;
      const reads = [];
      const wrapped = {
        ...f.d1,
        prepare(sql) {
          if (committed) reads.push(sql);
          const statement = f.d1.prepare(sql);
          if (!committed || !sql.includes("JOIN private_learning_sessions"))
            return statement;
          const bind = statement.bind.bind(statement);
          statement.bind = (...args) => {
            const bound = bind(...args);
            bound.first = async () => {
              interrupted = true;
              throw new Error("SYNTHETIC_READBACK_INTERRUPTION");
            };
            return bound;
          };
          return statement;
        },
        async batch(statements) {
          const result = await f.d1.batch(statements);
          committed = true;
          return result;
        },
      };
      await rejects(
        new D1LearningRepository(wrapped).commit(plan),
        "UNAVAILABLE",
      );
      assert.equal(interrupted, true);
      assert.equal(reads.length, 1);
      const recovered = await f.repository.commit(plan);
      assert.equal(recovered.applied, false);
      assert.equal(recovered.receipt.revision, plan.session.revision);
      assert.equal(
        f.db
          .prepare(
            "SELECT count(*) n FROM private_learning_operations WHERE owner_id=? AND route=? AND operation_id=?",
          )
          .get(plan.ownerId, route, plan.operationId).n,
        1,
      );
    });
  }
});

test("lost batch response recovers its durable receipt and never reapplies a graded answer", async (t) => {
  const f = await seeded(t),
    plan = gradePlan(f.graded.session);
  const lost = {
    ...f.d1,
    async batch(statements) {
      await f.d1.batch(statements);
      throw new Error("SYNTHETIC_LOST_BATCH_RESPONSE");
    },
  };
  // Both write and replay guards commit; the missing acknowledgement means
  // this call cannot report success until a later ordinary retry reads back.
  await rejects(new D1LearningRepository(lost).commit(plan), "UNAVAILABLE");
  const retry = await f.repository.commit(plan);
  assert.equal(retry.applied, false);
});

test("historical replay after newer revisions returns its receipt and validates superseding evidence", async (t) => {
  const f = await seeded(t);
  const oldReceipt = await f.repository.operation(
    aliceId,
    f.graded.route,
    f.graded.operationId,
  );
  const next = gradePlan(f.graded.session);
  await f.repository.commit(next);
  assert.deepEqual(
    await f.repository.operation(aliceId, f.graded.route, f.graded.operationId),
    oldReceipt,
  );
  assert.deepEqual((await f.repository.commit(f.graded)).receipt, oldReceipt);
  assert.equal(
    (await f.repository.session(aliceId, f.graded.session.sessionId)).revision,
    next.session.revision,
  );
  // A row advanced without any operation's immutable proof cannot authorize
  // replay of an older saved receipt.
  const arbitrary = structuredClone(next.session);
  arbitrary.revision = id();
  f.db
    .prepare(
      "UPDATE private_learning_sessions SET revision=?,payload=? WHERE owner_id=? AND session_id=?",
    )
    .run(
      arbitrary.revision,
      JSON.stringify(arbitrary),
      aliceId,
      arbitrary.sessionId,
    );
  await rejects(
    f.repository.operation(aliceId, f.graded.route, f.graded.operationId),
    "UNAVAILABLE",
  );
});

test("replay commit checks remain fenced after session or source revocation", async (t) => {
  const f = await seeded(t),
    before = snapshot(f.db);
  f.db
    .prepare(
      "UPDATE synthetic_learning_access SET session_valid=0 WHERE owner_id=?",
    )
    .run(aliceId);
  await rejects(f.repository.commit(f.graded), "UNAVAILABLE");
  assert.equal(snapshot(f.db), before);
});

test("missing projection, corrupt owner payload, extra receipt fields and missing schema fail closed", async (t) => {
  const g = await seeded(t);
  g.db.exec("PRAGMA ignore_check_constraints=ON");
  g.db
    .prepare(
      "UPDATE private_learning_sessions SET payload=json_set(payload,'$.ownerId',?) WHERE owner_id=?",
    )
    .run(bobId, aliceId);
  await rejects(
    g.repository.session(aliceId, g.graded.session.sessionId),
    "UNAVAILABLE",
  );
  assert.equal(
    await g.repository.session(bobId, g.graded.session.sessionId),
    null,
  );
  const h = await seeded(t);
  // Deliberately bypass proposal immutability to simulate damaged storage.
  h.db.exec("DROP TRIGGER private_learning_operations_immutable_update");
  h.db
    .prepare(
      "UPDATE private_learning_operations SET receipt=json_set(receipt,'$.answer','SYNTHETIC_FORGED_FIELD') WHERE owner_id=? AND route=? AND operation_id=?",
    )
    .run(aliceId, h.graded.route, h.graded.operationId);
  await rejects(
    h.repository.operation(aliceId, h.graded.route, h.graded.operationId),
    "UNAVAILABLE",
  );
  const missing = setup(t, false);
  await rejects(missing.repository.commit(createPlan()), "UNAVAILABLE");
  await rejects(missing.repository.session(aliceId, id()), "UNAVAILABLE");
  await rejects(missing.repository.history(aliceId, 10), "UNAVAILABLE");
  await rejects(
    missing.repository.operation(aliceId, "open", id()),
    "UNAVAILABLE",
  );
});

test("cancelled grading session CAS fences a late result and prevents late answer projection", async (t) => {
  const f = setup(t),
    opened = createPlan();
  await f.repository.commit(opened);
  const answered = answerPlan(opened.session);
  await f.repository.commit(answered);
  const running = nextPlan(answered.session, "grade.claim");
  running.session.job = {
    operationId: id(),
    attemptId: id(),
    requestHash: hash,
    state: "running",
    answerIds: running.session.answers.map((a) => a.answerId),
  };
  await f.repository.commit(running);
  const cancelled = nextPlan(running.session, "cancel");
  cancelled.session.job.state = "cancelled";
  await f.repository.commit(cancelled);
  const late = gradePlan(running.session);
  late.session.job.state = "complete";
  const before = snapshot(f.db);
  await rejects(f.repository.commit(late), "REVISION_CONFLICT");
  assert.equal(snapshot(f.db), before);
});

test("new revision UUID and unchanged revision checks cannot be skipped", async (t) => {
  const f = await seeded(t),
    before = snapshot(f.db);
  const nonUuid = nextPlan(f.graded.session);
  nonUuid.session.revision = "revision-from-client";
  await rejects(f.repository.commit(nonUuid), "INVALID_INPUT");
  const unchanged = nextPlan(f.graded.session);
  unchanged.session.revision = unchanged.expectedRevision;
  await rejects(f.repository.commit(unchanged), "INVALID_INPUT");
  assert.equal(snapshot(f.db), before);
});

test("immutable operation evidence cannot be updated or deleted", async (t) => {
  const f = await seeded(t),
    before = snapshot(f.db);
  assert.throws(
    () =>
      f.db
        .prepare(
          "UPDATE private_learning_operations SET evidence=evidence WHERE owner_id=?",
        )
        .run(aliceId),
    /immutable/,
  );
  assert.throws(
    () =>
      f.db
        .prepare("DELETE FROM private_learning_operations WHERE owner_id=?")
        .run(aliceId),
    /immutable/,
  );
  f.db.exec("PRAGMA recursive_triggers=OFF");
  assert.throws(
    () =>
      f.db
        .prepare(
          "INSERT OR REPLACE INTO private_learning_operations SELECT * FROM private_learning_operations WHERE owner_id=?",
        )
        .run(aliceId),
    /immutable/,
  );
  assert.equal(snapshot(f.db), before);
});
