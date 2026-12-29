// Offline real SQLite service/repository checks; metadata and model are synthetic.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  code,
  setup,
  aliceId,
  initialSet,
  selection,
  answered,
  mutation,
  op,
  syntheticGrade,
} from "./stage3-learning-fixture.mjs";
const { Miniflare, Log, LogLevel } = createRequire(import.meta.url)(
  "miniflare",
);

function withMetadata(f, resolve) {
  return new code.PrivateLearningService({
    ...f.dependencies,
    materials: {
      ...f.dependencies.materials,
      learningSourceMetadata:
        resolve ??
        (async (principal, versionId) => ({
          title: "Persisted lecture title",
          availability: await f.dependencies.materials.availability(
            principal,
            versionId,
          ),
          initialQuestions: await f.dependencies.materials.initialQuestions(
            principal,
            versionId,
          ),
          qualificationRevision: null,
        })),
    },
  });
}

test("diagnostic coverage is owner-scoped, active and tied to the current verified question set", async (t) => {
  const f = await setup(t);
  const service = withMetadata(f);
  const read = (actor = f.alice, id = selection.materialVersionId) =>
    service.readQuestionCoverage(actor, id);
  const first = await answered(f, f.alice, "SYN-Q1", selection.questionIds);
  const blank = await service.saveAnswer(f.alice, {
    ...mutation(first),
    questionId: "SYN-Q2",
    answer: " ",
    draft: true,
  });
  await answered(f, f.bob, "SYN-Q2");
  assert.deepEqual(await read(), {
    ownerId: aliceId,
    ...selection,
    questionIds: ["SYN-Q1"],
  });
  assert.deepEqual((await read(f.bob)).questionIds, ["SYN-Q2"]);
  await assert.rejects(read(f.preview));
  await assert.rejects(read(f.alice, op()), { code: "SOURCE_UNAVAILABLE" });
  const unknown = await service.saveAnswer(f.alice, {
    ...mutation(blank),
    questionId: "SYN-Q2",
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  assert.deepEqual((await read()).questionIds, selection.questionIds);
  for (const changed of [{ setId: op() }, { revision: "new-version" }]) {
    f.source({ ...initialSet, ...changed });
    assert.deepEqual((await read()).questionIds, []);
  }
  f.source(initialSet);
  f.eligible(false);
  await assert.rejects(read(), { code: "SOURCE_UNAVAILABLE" });
  f.eligible(true);
  await service.archive(f.alice, mutation(unknown));
  assert.deepEqual((await read()).questionIds, []);
  await f.revoke();
  await assert.rejects(read());
});

test("history counts only the owner's current, confirmed, usable and unpassed followups", async (t) => {
  let verdict = "partial",
    prompt = "Which synthetic condition did you miss?";
  const f = await setup(t, {
    async send(request) {
      const output = syntheticGrade(request);
      for (const item of output.items) {
        if (request.guided) item.keyPoints = ["The synthetic condition"];
        else {
          item.verdict = verdict;
          item.errorKind = verdict === "partial" ? "minor" : "core";
          item.nextPrompt = prompt;
        }
      }
      return { output, usage: { inputTokens: 20, outputTokens: 10 } };
    },
  });
  const service = withMetadata(f);
  const historyWithCounts = () =>
    service.readHistory(f.alice, 50, true, false, undefined, true, true);
  async function grade(saved) {
    const operation = mutation(saved);
    await service.requestGrade(f.alice, operation);
    const result = await service.executeGrade(
      f.alice,
      saved.sessionId,
      operation.operationId,
    );
    assert.equal(result.state, "complete");
  }
  async function compare(id, expected) {
    const history = await historyWithCounts();
    const { summary } = history.find((row) => row.sessionId === id);
    const { candidates } = await service.readFollowupRound(f.alice, id);
    assert.equal(candidates.length, expected);
    assert.equal(summary.availableFollowups, expected);
    for (const candidate of candidates) {
      assert.ok(!JSON.stringify(history).includes(candidate.basis.answerId));
      assert.ok(!JSON.stringify(history).includes(candidate.feedback));
    }
    return candidates;
  }
  const first = await answered(f);
  await grade(first);
  const database = f.repository.db;
  const prepare = database.prepare.bind(database);
  let eligibilityReads = 0;
  database.prepare = (sql) => {
    if (sql.includes("WITH graded AS")) eligibilityReads++;
    return prepare(sql);
  };
  const legacy = await service.readHistory(
    f.alice,
    50,
    true,
    false,
    undefined,
    true,
  );
  assert.equal("availableFollowups" in legacy[0].summary, false);
  assert.equal(eligibilityReads, 0);
  const current = await historyWithCounts();
  assert.equal(current[0].summary.availableFollowups, 1);
  assert.equal(eligibilityReads, 1);
  await compare(first.sessionId, 1);
  verdict = "incorrect";
  const second = await answered(f);
  await grade(second);
  await compare(first.sessionId, 0);
  // The later grade supersedes this answer even if it is on another page.
  const page = (before) =>
    service.readHistory(f.alice, 1, true, false, before, true, true);
  const [one] = await page();
  const [two] = await page({
    updatedAt: one.updatedAt,
    sessionId: one.sessionId,
  });
  assert.deepEqual(
    Object.fromEntries(
      [one, two].map(({ sessionId, summary }) => [
        sessionId,
        summary.availableFollowups,
      ]),
    ),
    { [first.sessionId]: 0, [second.sessionId]: 1 },
  );
  const [candidate] = await compare(second.sessionId, 1);
  const guided = await service.open(f.alice, {
    operationId: op(),
    mode: "drill",
    source: candidate.source,
    basis: candidate.basis,
  });
  const saved = await service.saveAnswer(f.alice, {
    ...mutation(guided),
    questionId: candidate.questionId,
    answer: "The synthetic condition",
  });
  await grade(saved);
  await compare(second.sessionId, 0);
  const unknown = await service.open(f.alice, {
    operationId: op(),
    source: { ...selection, questionIds: ["SYN-Q1"] },
  });
  await service.saveAnswer(f.alice, {
    ...mutation(unknown),
    questionId: "SYN-Q1",
    answerKind: "dont_know",
    answer: "",
  });
  await compare(unknown.sessionId, 0);
  prompt = "This is not a question.";
  const unusable = await answered(f);
  await grade(unusable);
  await compare(unusable.sessionId, 0);
  assert.deepEqual(await service.readHistory(f.bob, 50, true), []);
  f.eligible(false);
  const unavailable = await historyWithCounts();
  assert.ok(
    unavailable.every(
      (entry) => entry.summary.availableFollowups === undefined,
    ),
  );
  assert.equal(f.counters.sends, 4);
});

test("history omits only exactly duplicated grade items and validates reconstructed records", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const operation = mutation(saved);
  await f.service.requestGrade(f.alice, operation);
  await f.service.executeGrade(f.alice, saved.sessionId, operation.operationId);
  const session = await f.repository.session(aliceId, saved.sessionId);
  session.answers[0].grade.feedback = "F".repeat(2000);
  session.answers[0].grade.nextPrompt = "N".repeat(4000);
  session.answers[0].grade.report = {
    missingPoints: Array(12).fill("M".repeat(300)),
    allPoints: Array(12).fill("A".repeat(300)),
  };
  session.job.validatedGrade.items = session.answers
    .filter((a) => a.grade)
    .map((a) => structuredClone(a.grade));
  const write = () =>
    f.sql
      .prepare(
        "UPDATE private_learning_sessions SET payload=? WHERE owner_id=? AND session_id=?",
      )
      .run(JSON.stringify(session), aliceId, session.sessionId);
  write();
  const database = f.repository.db;
  const prepare = database.prepare.bind(database);
  let observed;
  database.prepare = (sql) => {
    const statement = prepare(sql);
    if (!sql.includes("WITH selected AS")) return statement;
    return {
      ...statement,
      bind(...args) {
        const bound = statement.bind(...args);
        return {
          ...bound,
          async all() {
            const result = await bound.all();
            observed = result.results[0];
            return result;
          },
        };
      },
    };
  };
  const compact = await f.repository.historySummaries(aliceId, 50);
  assert.deepEqual(JSON.parse(observed.item_indices), [0]);
  assert.ok(observed.payload.length < JSON.stringify(session).length);
  t.diagnostic(
    `synthetic session: ${JSON.stringify(session).length} to ${observed.payload.length} JSON characters before reconstruction`,
  );
  assert.equal(compact[0].status, "graded");
  session.job.validatedGrade.items[0].feedback = "G".repeat(2000);
  write();
  assert.equal(
    (await f.repository.historySummaries(aliceId, 50))[0].status,
    "graded",
  );
  assert.equal(
    observed.item_indices,
    null,
    "different saved grade uses the full record",
  );
  session.job.validatedGrade.items[0].verdict = "invalid";
  write();
  await assert.rejects(f.repository.historySummaries(aliceId, 50));
});

test("history withholds malformed grades without losing the answer, granting completion or creating a retry", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const operation = mutation(saved);
  await f.service.requestGrade(f.alice, operation);
  await f.service.executeGrade(f.alice, saved.sessionId, operation.operationId);
  const session = await f.repository.session(aliceId, saved.sessionId);
  session.answers[0].grade.formatIssues = [
    { field: "other", raw: "SYNTHETIC_INVALID_FIELD", truncated: false },
  ];
  session.job.validatedGrade.items = [
    structuredClone(session.answers[0].grade),
  ];
  f.sql
    .prepare(
      "UPDATE private_learning_sessions SET payload=? WHERE owner_id=? AND session_id=?",
    )
    .run(JSON.stringify(session), aliceId, saved.sessionId);
  const service = withMetadata(f);
  for (const attempt of [1, 2]) {
    const [entry] = await service.readHistory(f.alice, 50, true);
    assert.equal(entry.summary.answeredQuestions, 1, String(attempt));
    assert.equal(entry.summary.gradedQuestions, 0);
    assert.equal(entry.summary.status, "unknown");
    assert.equal(entry.summary.hasFeedback, false);
    assert.doesNotMatch(JSON.stringify(entry), /SYNTHETIC_INVALID_FIELD/);
  }
  const { facts } = await f.repository.dashboardAnswerFacts(aliceId);
  assert.equal(facts.length, 1);
  assert.equal(facts[0].hasText, true);
  assert.equal(facts[0].verdict, null);
  assert.equal(facts[0].reviewGeneratedAt, null);
  assert.deepEqual(
    await f.repository.session(aliceId, saved.sessionId),
    session,
  );
});

test("large compacted history executes on isolated D1", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const operation = mutation(saved);
  await f.service.requestGrade(f.alice, operation);
  await f.service.executeGrade(f.alice, saved.sessionId, operation.operationId);
  const session = await f.repository.session(aliceId, saved.sessionId);
  session.answers[0].grade.feedback = "F".repeat(2000);
  session.answers[0].grade.nextPrompt = "N".repeat(4000);
  session.answers[0].grade.report = {
    missingPoints: Array(12).fill("M".repeat(300)),
    allPoints: Array(12).fill("A".repeat(300)),
  };
  session.job.validatedGrade.items = [
    structuredClone(session.answers[0].grade),
  ];
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new Log(LogLevel.ERROR),
    d1Databases: ["DB"],
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await db
    .prepare(
      "CREATE TABLE private_learning_sessions(owner_id TEXT,session_id TEXT,revision TEXT,state TEXT,created_at TEXT,updated_at TEXT,payload TEXT)",
    )
    .run();
  await db
    .prepare("INSERT INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)")
    .bind(
      aliceId,
      session.sessionId,
      session.revision,
      session.state,
      session.createdAt,
      session.updatedAt,
      JSON.stringify(session),
    )
    .run();
  const repository = new code.D1LearningRepository(db);
  const result = await repository.historySummaries(aliceId, 50);
  assert.equal(result[0].status, "graded");
  assert.equal(result[0].gradedQuestions, 1);
  assert.deepEqual(
    (await repository.session(aliceId, session.sessionId)).job.validatedGrade
      .items,
    session.job.validatedGrade.items,
  );
});

test("history summaries use one session list and one distinct-version metadata read, without bodies or detail reads", async (t) => {
  const f = await setup(t);
  const first = await answered(f, f.alice, "SYN-Q1", selection.questionIds);
  await f.service.saveAnswer(f.alice, {
    ...mutation(first),
    questionId: "SYN-Q2",
    answer: "  ",
    draft: true,
  });
  const second = await answered(f);
  const grade = mutation(second);
  await f.service.requestGrade(f.alice, grade);
  await f.service.executeGrade(f.alice, second.sessionId, grade.operationId);
  let lists = 0,
    metadataReads = 0;
  const summaries = f.repository.historySummaries.bind(f.repository);
  f.repository.historySummaries = async (...args) => {
    lists++;
    return summaries(...args);
  };
  f.repository.session = async () => {
    throw Error("PER_SESSION_DETAIL_READ_FORBIDDEN");
  };
  const service = withMetadata(f, async (principal, versionId) => {
    metadataReads++;
    assert.equal(principal.accountId, aliceId);
    return {
      title: "Persisted lecture title",
      availability: await f.dependencies.materials.availability(
        principal,
        versionId,
      ),
      initialQuestions: await f.dependencies.materials.initialQuestions(
        principal,
        versionId,
      ),
      qualificationRevision: null,
    };
  });
  const history = await service.readHistory(f.alice, 50, true);
  assert.equal(lists, 1);
  assert.equal(metadataReads, 1);
  const draft = history.find(
    (entry) => entry.sessionId === first.sessionId,
  ).summary;
  assert.deepEqual(draft, {
    materialVersionId: selection.materialVersionId,
    materialTitle: "Persisted lecture title",
    answeredQuestions: 1,
    dontKnowQuestions: 0,
    gradedQuestions: 0,
    totalQuestions: 2,
    hasFeedback: false,
    status: "awaiting_answers",
    sourceAvailable: true,
    readOnly: false,
  });
  assert.equal(
    history.find((entry) => entry.sessionId === second.sessionId).summary
      .hasFeedback,
    true,
  );
  assert.equal(
    history.find((entry) => entry.sessionId === second.sessionId).summary
      .status,
    "graded",
  );
  for (const secret of [
    "SYNTHETIC_ANSWER_ONLY",
    '"answers":',
    "sourceText",
    "Explain the synthetic concept.",
    "feedback",
  ])
    assert.equal(JSON.stringify(history).includes(secret), false, secret);
  assert.deepEqual(await service.readHistory(f.bob, 50, true), []);
  assert.equal(metadataReads, 1);
});

test("old history callers pay no metadata cost; missing title is explicit; source revocation and changed content cannot return a name", async (t) => {
  const f = await setup(t);
  await answered(f);
  let reads = 0;
  const service = withMetadata(f, async (principal, versionId) => {
    reads++;
    return {
      availability: await f.dependencies.materials.availability(
        principal,
        versionId,
      ),
      initialQuestions: await f.dependencies.materials.initialQuestions(
        principal,
        versionId,
      ),
      qualificationRevision: null,
    };
  });
  assert.equal((await service.readHistory(f.alice))[0].summary, undefined);
  assert.equal(reads, 0);
  assert.equal(
    (await service.readHistory(f.alice, 50, true))[0].summary.materialTitle,
    null,
  );
  await f.eligible(false);
  const unavailable = (await service.readHistory(f.alice, 50, true))[0].summary;
  assert.equal(unavailable.sourceAvailable, false);
  assert.equal(unavailable.readOnly, true);
  assert.equal(unavailable.materialTitle, null);
  await f.eligible(true);
  const changed = structuredClone(initialSet);
  changed.questions[0].prompt = "Changed persisted prompt";
  await f.source(changed);
  assert.equal(
    (await withMetadata(f).readHistory(f.alice, 50, true))[0].summary
      .sourceAvailable,
    false,
  );
});

test("opt-in continuation summary preserves the saved position without disclosing answers", async (t) => {
  const f = await setup(t);
  const first = await answered(f, f.alice, "SYN-Q1", selection.questionIds);
  const service = withMetadata(f);
  const old = await service.readHistory(f.alice, 50, true);
  assert.equal(old[0].summary.continuation, undefined);
  const history = await service.readHistory(
    f.alice,
    50,
    true,
    false,
    undefined,
    true,
  );
  const entry = history.find((item) => item.sessionId === first.sessionId);
  assert.equal(entry.revision, first.revision);
  assert.equal(entry.summary.continuation.position, "第 2/2 题");
  assert.equal(entry.summary.continuation.action, "resume");
  assert.equal(entry.summary.jobOperationId, null);
  assert.equal(
    JSON.stringify(history).includes("SYNTHETIC_ANSWER_ONLY"),
    false,
  );
  await f.eligible(false);
  const revoked = await service.readHistory(
    f.alice,
    50,
    true,
    false,
    undefined,
    true,
  );
  assert.equal(revoked[0].summary.sourceAvailable, false);
  assert.equal(revoked[0].summary.continuation.action, "history");
  assert.deepEqual(
    await service.readHistory(f.bob, 50, true, false, undefined, true),
    [],
  );
});

test("display-only title never changes an existing verified source fingerprint", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const before = await f.service.readSession(f.alice, saved.sessionId);
  const service = withMetadata(f);
  assert.equal(
    (await service.readHistory(f.alice, 50, true))[0].summary.sourceAvailable,
    true,
  );
  const after = await service.readSession(f.alice, saved.sessionId);
  assert.deepEqual(after.source, before.source);
});

test("history metadata fan-out is capped at six, deduplicated, and identity is checked after every result", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const stored = await f.repository.session(aliceId, saved.sessionId);
  const versions = Array.from({ length: 14 }, () => op());
  const rows = [];
  for (const id of versions) {
    const source = await code.resolveLearningSource(
      {
        availability: async () => ({
          materialVersionId: id,
          available: true,
          initialQuestions: "ready",
        }),
        initialQuestions: async () => ({
          ...initialSet,
          materialVersionId: id,
        }),
      },
      f.alice,
      { ...stored.source.selection, materialVersionId: id },
    );
    rows.push({
      entry: {
        sessionId: op(),
        revision: op(),
        state: "active",
        createdAt: stored.createdAt,
        updatedAt: stored.updatedAt,
      },
      source,
      answeredQuestions: 0,
      totalQuestions: 1,
      hasFeedback: false,
    });
  }
  let active = 0,
    peak = 0,
    reads = 0;
  const service = new code.PrivateLearningService({
    ...f.dependencies,
    repository: {
      ...f.repository,
      historySummaries: async () => [
        ...rows,
        { ...rows[0], entry: { ...rows[0].entry, sessionId: op() } },
      ],
    },
    materials: {
      ...f.dependencies.materials,
      learningSourceMetadata: async (_principal, id) => {
        reads++;
        active++;
        peak = Math.max(peak, active);
        await new Promise(setImmediate);
        active--;
        return {
          title: "Verified saved title",
          availability: {
            materialVersionId: id,
            available: true,
            initialQuestions: "ready",
          },
          initialQuestions: { ...initialSet, materialVersionId: id },
          qualificationRevision: null,
        };
      },
    },
  });
  const history = await service.readHistory(f.alice, 50, true);
  assert.equal(history.length, 15);
  assert.equal(reads, 14);
  assert.equal(peak, 6);
  assert.ok(history.every((entry) => entry.summary.sourceAvailable));
  const revoked = withMetadata(f, async () => {
    await f.revoke();
    return null;
  });
  await assert.rejects(
    revoked.readHistory(f.alice, 50, true),
    (error) => error.code === "AUTH_REQUIRED",
  );
});

test("history status uses latest answers and durable job state, never just active or existing feedback", async (t) => {
  const f = await setup(t);
  const first = await answered(f, f.alice, "SYN-Q1", selection.questionIds);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(first),
    questionId: "SYN-Q2",
    answer: "Second synthetic answer",
  });
  const service = withMetadata(f);
  assert.equal(
    (await service.readHistory(f.alice, 50, true))[0].summary.status,
    "awaiting_grade",
  );
  const operation = mutation(saved);
  await f.service.requestGrade(f.alice, operation);
  assert.equal(
    (await service.readHistory(f.alice, 50, true))[0].summary.status,
    "queued",
  );
  await f.service.executeGrade(f.alice, saved.sessionId, operation.operationId);
  const completed = await f.repository.session(aliceId, saved.sessionId);
  const write = (value) =>
    f.sql
      .prepare(
        "UPDATE private_learning_sessions SET payload=? WHERE owner_id=? AND session_id=?",
      )
      .run(JSON.stringify(value), aliceId, saved.sessionId);
  for (const [state, expected] of [
    ["queued", "queued"],
    ["running", "grading"],
    ["validated", "grading"],
    ["failed", "failed"],
    ["unknown", "unknown"],
    ["cancelled", "cancelled"],
    ["complete", "graded"],
  ]) {
    const value = structuredClone(completed);
    value.job.state = state;
    write(value);
    const summary = (await service.readHistory(f.alice, 50, true))[0].summary;
    assert.equal(
      summary.hasFeedback,
      true,
      "existing feedback alone does not establish completion",
    );
    assert.equal(summary.status, expected, state);
    value.job.delivery = "possibly_sent";
    write(value);
    assert.equal(
      (await service.readHistory(f.alice, 50, true))[0].summary.status,
      ["queued", "running", "validated"].includes(state) ? expected : "unknown",
      `${state}: in-flight work remains processing; terminal uncertain delivery cannot complete`,
    );
  }
  const partial = structuredClone(completed);
  for (const answer of partial.answers) {
    answer.grade.verdict = "partial";
    answer.grade.errorKind = "minor";
  }
  write(partial);
  assert.equal(
    (await service.readHistory(f.alice, 50, true))[0].summary.status,
    "graded",
    "a partially correct verdict is still a complete grading result",
  );
  partial.answers.at(-1).grade = null;
  write(partial);
  assert.equal(
    (await service.readHistory(f.alice, 50, true))[0].summary.status,
    "partial",
  );
  const newer = structuredClone(completed);
  newer.answers.push({
    ...newer.answers[0],
    answerId: op(),
    text: "New ungraded draft",
    grade: null,
  });
  write(newer);
  const changed = (await service.readHistory(f.alice, 50, true))[0].summary;
  assert.equal(changed.hasFeedback, false);
  assert.equal(
    changed.status,
    "partial",
    "old graded answers cannot hide a newer draft",
  );
  const blank = structuredClone(newer);
  blank.answers = blank.answers.map((a) => ({ ...a, text: "  ", grade: null }));
  blank.job = null;
  write(blank);
  const unanswered = (await service.readHistory(f.alice, 50, true))[0].summary;
  assert.equal(unanswered.answeredQuestions, 0);
  assert.equal(unanswered.status, "awaiting_answers");
  const missingJob = structuredClone(completed);
  missingJob.job = null;
  write(missingJob);
  assert.equal(
    (await service.readHistory(f.alice, 50, true))[0].summary.status,
    "unknown",
  );
  const drill = structuredClone(completed);
  drill.mode = "drill";
  drill.source.questions = drill.source.questions.slice(0, 1);
  drill.source.selection.questionIds = drill.source.selection.questionIds.slice(
    0,
    1,
  );
  drill.answers = drill.answers.slice(0, 1);
  drill.job.answerIds = drill.answers.map((a) => a.answerId);
  delete drill.job.validatedGrade;
  drill.guided = {
    basis: { sessionId: op(), answerId: op() },
    questionId: drill.answers[0].questionId,
    prompt: "Synthetic follow-up?",
    state: "needs_correction",
  };
  write(drill);
  assert.equal(
    (await f.repository.historySummaries(aliceId, 50))[0].status,
    "needs_correction",
  );
  drill.guided.state = "passed";
  write(drill);
  assert.equal(
    (await f.repository.historySummaries(aliceId, 50))[0].status,
    "graded",
  );
  assert.deepEqual(await service.readHistory(f.bob, 50, true), []);
});
