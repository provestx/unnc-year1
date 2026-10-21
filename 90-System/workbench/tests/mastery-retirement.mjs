// Real local SQLite and service; synthetic grading only, no network or production data.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  code,
  setup,
  selection,
  op,
  mutation,
  answered,
  aliceId,
  syntheticGrade,
} from "./stage3-learning-fixture.mjs";
import {
  projectSnapshot,
  projectReview,
} from "../lib/learning/retired-projection.mjs";
import { readLocation, locationHref } from "../lib/workbench-state.mjs";

test("retired metrics never participate in grade, followup, receipt replay or archive; historical rows remain byte-identical", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const session = await f.repository.session(aliceId, saved.sessionId);
  const historic = {
    ownerId: aliceId,
    key: "historical-only",
    revision: op(),
    sessionId: session.sessionId,
    mastery: "掌握",
    streak: 17,
  };
  f.sql
    .prepare("INSERT INTO private_learning_mastery VALUES(?,?,?,?,?)")
    .run(
      aliceId,
      historic.key,
      historic.revision,
      session.sessionId,
      JSON.stringify(historic),
    );
  const before = f.sql.prepare("SELECT * FROM private_learning_mastery").all();
  const prepare = f.DB.prepare;
  const statements = [];
  f.DB.prepare = (sql) => {
    statements.push(sql);
    assert.doesNotMatch(sql, /private_learning_mastery/);
    return prepare(sql);
  };
  const request = mutation(saved);
  await f.service.requestGrade(f.alice, request);
  const result = await f.service.executeGrade(
    f.alice,
    saved.sessionId,
    request.operationId,
  );
  assert.equal(result.state, "complete");
  const graded = await f.service.readSession(f.alice, saved.sessionId);
  assert.equal(graded.answers[0].grade.verdict, "correct");
  assert.equal(typeof f.service.readMastery, "undefined");
  assert.equal(typeof f.repository.mastery, "undefined");
  assert.deepEqual(await f.service.readFollowups(f.alice), []);
  assert.deepEqual(
    await f.service.requestGrade(f.alice, request),
    await f.service.requestGrade(f.alice, request),
  );
  const archived = await f.service.archive(f.alice, mutation(graded));
  await f.service.restore(f.alice, mutation(archived));
  assert.equal((await f.service.readHistory(f.alice)).length, 1);
  assert.deepEqual(
    f.sql.prepare("SELECT * FROM private_learning_mastery").all(),
    before,
  );
  const evidence = f.sql
    .prepare("SELECT evidence FROM private_learning_operations")
    .all();
  assert.ok(
    evidence.every(
      (row) => !Object.hasOwn(JSON.parse(row.evidence), "mastery"),
    ),
  );
  assert.ok(statements.length > 0);
  assert.equal(f.counters.sends, 1);
});

test("pre-retirement v1 immutable receipts and session mode still read without touching retired projection", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const session = await f.repository.session(aliceId, saved.sessionId);
  const old = { ...session, sessionId: op(), revision: op(), mode: "mastery" };
  const receipt = {
    status: "saved",
    operationId: op(),
    requestHash: "a".repeat(64),
    sessionId: old.sessionId,
    revision: old.revision,
  };
  f.sql
    .prepare("INSERT INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)")
    .run(
      aliceId,
      old.sessionId,
      old.revision,
      old.state,
      old.createdAt,
      old.updatedAt,
      JSON.stringify(old),
    );
  const raw = JSON.stringify({
    version: 1,
    session: old,
    mastery: [{ historic: "retired projection, intentionally unread" }],
  });
  f.sql
    .prepare("INSERT INTO private_learning_operations VALUES(?,?,?,?,?,?,?,?)")
    .run(
      aliceId,
      "save",
      receipt.operationId,
      receipt.requestHash,
      old.sessionId,
      old.revision,
      JSON.stringify(receipt),
      raw,
    );
  const prepare = f.DB.prepare;
  f.DB.prepare = (sql) => {
    assert.doesNotMatch(sql, /private_learning_mastery/);
    return prepare(sql);
  };
  assert.equal(
    (await f.repository.session(aliceId, old.sessionId)).mode,
    "recall",
  );
  assert.deepEqual(
    await f.repository.operation(aliceId, "save", receipt.operationId),
    receipt,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT evidence FROM private_learning_operations WHERE operation_id=?",
      )
      .get(receipt.operationId).evidence,
    raw,
  );
});

test("old snapshot and review projections omit metrics but preserve answer, verdict, score and existing progress dates", () => {
  const original = {
    courses: [{ id: "CALC", mastery: { 掌握: 4 }, due: 2 }],
    questions: [
      {
        id: "q",
        mastery: "掌握",
        streak: 4,
        next: "2026-10-01",
        last: "2026-09-01",
      },
    ],
    sessions: [
      {
        mode: "mastery",
        items: [{ answer: "original answer" }],
        review: {
          items: [
            {
              verdict: "正确",
              mastery: "掌握",
              masteryBefore: "模糊",
              streak: 1,
              score: 7,
              cloudOriginal: { verdict: "部分正确", mastery: "模糊" },
            },
          ],
        },
      },
    ],
  };
  const bytes = JSON.stringify(original),
    projected = projectSnapshot(original);
  assert.doesNotMatch(JSON.stringify(projected), /mastery|streak/);
  assert.equal(projected.sessions[0].items[0].answer, "original answer");
  assert.equal(projected.sessions[0].review.items[0].score, 7);
  assert.equal(projected.questions[0].next, "2026-10-01");
  assert.equal(JSON.stringify(original), bytes);
  assert.deepEqual(projectReview(null), null);
  const id = op();
  assert.equal(
    locationHref(readLocation("?psid=" + id, "/practice/mastery")),
    "/practice/recall?psid=" + id,
  );
});

test("retired read endpoint is absent from current route contract and has no runtime handler", async (t) => {
  const f = await setup(t);
  const response = await code.stage2Request(
    new Request("https://synthetic.invalid/api/local/v2/learning/mastery", {
      method: "POST",
      headers: {
        Cookie: "__Host-workbench=v2." + "1".repeat(64),
        Origin: "https://synthetic.invalid",
      },
      body: JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        source: selection,
      }),
    }),
    {
      identity: f.identity,
      learning: f.service,
      mutationGuard: async (_r, p) => f.identity.revalidate(p),
    },
  );
  assert.ok(response === null || response.status >= 400);
  const contract = fs.readFileSync(
    new URL("../lib/stage2-contracts.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(contract, /learning\/mastery/);
  assert.equal(f.counters.sends, 0);
});

test("validated paid result survives answer projection conflict and recovers without another model send", async (t) => {
  const f = await setup(t),
    saved = await answered(f),
    request = mutation(saved);
  await f.service.requestGrade(f.alice, request);
  const commit = f.repository.commit.bind(f.repository);
  let fail = true;
  f.repository.commit = async (plan) => {
    if (plan.route === "grade.complete" && fail) {
      fail = false;
      throw new code.LearningError("REVISION_CONFLICT", 409);
    }
    return commit(plan);
  };
  await assert.rejects(
    f.service.executeGrade(f.alice, saved.sessionId, request.operationId),
    (e) => e.code === "REVISION_CONFLICT",
  );
  const validated = await f.repository.session(aliceId, saved.sessionId);
  assert.equal(validated.job.state, "validated");
  assert.ok(validated.job.validatedGrade);
  assert.equal(validated.answers[0].grade, null);
  assert.equal(validated.job.delivery, "returned");
  assert.equal(f.counters.sends, 1);
  await f.service.applyValidatedGrade(
    f.alice,
    saved.sessionId,
    request.operationId,
  );
  const completed = await f.repository.session(aliceId, saved.sessionId);
  assert.equal(completed.job.state, "complete");
  assert.equal(completed.answers[0].grade.verdict, "correct");
  await f.service.executeGrade(f.alice, saved.sessionId, request.operationId);
  assert.equal(f.counters.sends, 1);
  assert.equal(f.counters.reserves, 1);
});

test("restoring an older error never revives a followup superseded by later correct feedback", async (t) => {
  const f = await setup(t, {
    send: async (request) => {
      const output = syntheticGrade(request);
      for (const item of output.items) {
        const text = request.answers.find(
          (a) => a.answerId === item.answerId,
        ).text;
        if (text === "ERROR")
          Object.assign(item, {
            verdict: "incorrect",
            errorKind: "core",
            nextPrompt: "Which condition is missing?",
          });
      }
      return { output, usage: { inputTokens: 10, outputTokens: 20 } };
    },
  });
  async function round(answer) {
    const opened = await f.service.open(f.alice, {
      operationId: op(),
      mode: "recall",
      source: { ...selection, questionIds: [selection.questionIds[0]] },
    });
    const saved = await f.service.saveAnswer(f.alice, {
      ...mutation(opened),
      questionId: selection.questionIds[0],
      answer,
    });
    const request = mutation(saved);
    await f.service.requestGrade(f.alice, request);
    await f.service.executeGrade(f.alice, saved.sessionId, request.operationId);
    return f.service.readSession(f.alice, saved.sessionId);
  }
  const old = await round("ERROR");
  assert.equal((await f.service.readFollowups(f.alice)).length, 1);
  await round("CORRECT");
  assert.deepEqual(await f.service.readFollowups(f.alice), []);
  const archived = await f.service.archive(f.alice, mutation(old));
  await f.service.restore(f.alice, mutation(archived));
  assert.deepEqual(await f.service.readFollowups(f.alice), []);
});
