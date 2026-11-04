import { test } from "node:test";
import assert from "node:assert/strict";
import {
  code,
  setup,
  answered,
  mutation,
  selection,
  op,
} from "./stage3-learning-fixture.mjs";

// Counter assertions remain exact; the new source projection must also add up
// to those counters and contain only this verified material's session ids.
async function readCalendar(service, ...args) {
  const result = await service.readCalendarActivity(...args);
  return {
    ...result,
    activity: Object.fromEntries(
      Object.entries(result.activity).map(([date, day]) => {
        const { sources, ...counts } = day;
        assert.ok(Array.isArray(sources) && sources.length > 0);
        const totals = {
          answered: 0,
          dontKnow: 0,
          pending: 0,
          guidedAnswered: 0,
          guidedPending: 0,
        };
        for (const source of sources) {
          assert.equal(source.materialVersionId, selection.materialVersionId);
          assert.match(source.sessionId, /^[a-f0-9-]{36}$/);
          for (const key of Object.keys(totals)) totals[key] += source[key];
        }
        assert.deepEqual(totals, counts);
        return [date, counts];
      }),
    ),
  };
}

test("calendar aggregates persisted responses, deduplicates sessions and keeps uncertainty visible", async (t) => {
  const f = await setup(t);
  const first = await answered(f, f.alice, "SYN-Q1", selection.questionIds);
  let next = await f.service.saveAnswer(f.alice, {
    ...mutation(first),
    questionId: "SYN-Q2",
    answer: "",
    answerKind: "dont_know",
  });
  let result = await readCalendar(
    f.service,
    f.alice,
    "2026-10-01",
    "2026-10-31",
  );
  assert.equal(result.coverage, "partial");
  assert.deepEqual(result.activity["2026-10-13"], {
    answered: 1,
    dontKnow: 1,
    pending: 1,
    guidedAnswered: 0,
    guidedPending: 0,
  });
  await answered(f, f.alice, "SYN-Q1");
  result = await readCalendar(f.service, f.alice, "2026-10-01", "2026-10-31");
  assert.deepEqual(result.activity["2026-10-13"], {
    answered: 1,
    dontKnow: 1,
    pending: 1,
    guidedAnswered: 0,
    guidedPending: 0,
  });
  const grade = mutation(next);
  await f.service.requestGrade(f.alice, grade);
  await f.service.executeGrade(f.alice, next.sessionId, grade.operationId);
  result = await readCalendar(f.service, f.alice, "2026-10-01", "2026-10-31");
  // The later session is ungraded, so it remains the current displayed evidence.
  assert.equal(result.activity["2026-10-13"].pending, 1);
  assert.deepEqual(
    (await readCalendar(f.service, f.bob, "2026-10-01", "2026-10-31")).activity,
    {},
  );
  assert.equal(JSON.stringify(result).includes("SYNTHETIC_ANSWER_ONLY"), false);
});

test("cleared draft does not count, retry cannot add a second answer; date inputs are bounded", async (t) => {
  const f = await setup(t);
  let opened = await f.service.open(f.alice, {
    operationId: op(),
    source: { ...selection, questionIds: ["SYN-Q1"] },
  });
  const request = {
    ...mutation(opened),
    questionId: "SYN-Q1",
    answer: "x",
    draft: true,
  };
  let saved = await f.service.saveAnswer(f.alice, request);
  assert.deepEqual(await f.service.saveAnswer(f.alice, request), saved);
  assert.deepEqual(
    (await readCalendar(f.service, f.alice, "2026-10-13", "2026-10-13"))
      .activity["2026-10-13"],
    {
      answered: 1,
      dontKnow: 0,
      pending: 1,
      guidedAnswered: 0,
      guidedPending: 0,
    },
  );
  await f.service.saveAnswer(f.alice, {
    ...mutation(saved),
    questionId: "SYN-Q1",
    answer: "",
    draft: true,
  });
  assert.deepEqual(
    (await readCalendar(f.service, f.alice, "2026-10-13", "2026-10-13"))
      .activity,
    {},
  );
  const latest = await f.repository.session(
    f.alice.accountId,
    opened.sessionId,
  );
  await f.service.saveAnswer(f.alice, {
    operationId: op(),
    sessionId: latest.sessionId,
    expectedRevision: latest.revision,
    questionId: "SYN-Q1",
    answer: "\u3000\u00a0",
    draft: true,
  });
  assert.deepEqual(
    (await readCalendar(f.service, f.alice, "2026-10-13", "2026-10-13"))
      .activity,
    {},
  );
  await assert.rejects(
    readCalendar(f.service, f.alice, "2026-02-30", "2026-03-01"),
    (e) => e.code === "INVALID_INPUT",
  );
  await assert.rejects(
    readCalendar(f.service, f.alice, "2026-01-01", "2026-04-01"),
    (e) => e.code === "INVALID_INPUT",
  );
  await assert.rejects(
    readCalendar(f.service, f.preview, "2026-10-01", "2026-10-31"),
    (e) => e.code === "FORBIDDEN",
  );
});

test("replaced draft on a later day does not falsely become graded", async (t) => {
  const f = await setup(t);
  const opened = await f.service.open(f.alice, {
    operationId: op(),
    source: { ...selection, questionIds: ["SYN-Q1"] },
  });
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened),
    questionId: "SYN-Q1",
    answer: "first draft",
    draft: true,
  });
  f.advance(1);
  await f.service.saveAnswer(f.alice, {
    ...mutation(saved),
    questionId: "SYN-Q1",
    answer: "second draft",
    draft: true,
  });
  const result = await readCalendar(
    f.service,
    f.alice,
    "2026-10-13",
    "2026-10-14",
  );
  assert.deepEqual(result.activity["2026-10-13"], {
    answered: 1,
    dontKnow: 0,
    pending: 1,
    guidedAnswered: 0,
    guidedPending: 0,
  });
  assert.deepEqual(result.activity["2026-10-14"], {
    answered: 1,
    dontKnow: 0,
    pending: 1,
    guidedAnswered: 0,
    guidedPending: 0,
  });
});

test("review plan uses verified version and actual evidence, hides withdrawn sources and isolates owners", async (t) => {
  const f = await setup(t);
  const opened = await f.service.open(f.alice, {
    operationId: op(),
    source: { ...selection, questionIds: ["SYN-Q1"] },
  });
  let saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
  });
  let plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-01",
    "2026-10-31",
  );
  assert.equal(plan.coverage, "partial");
  assert.equal(plan.reviews.length, 1);
  assert.equal(plan.reviews[0].date, "2026-10-14");
  assert.equal(
    plan.reviews[0].answerId,
    (await f.repository.session(f.alice.accountId, saved.sessionId)).answers[0]
      .answerId,
  );
  assert.equal(plan.reviews[0].questionId, "SYN-Q1");
  assert.equal(plan.reviews[0].setRevision, selection.setRevision);
  assert.deepEqual(
    (await f.service.readReviewPlan(f.bob, "2026-10-01", "2026-10-31")).reviews,
    [],
  );
  await f.eligible(false);
  plan = await f.service.readReviewPlan(f.alice, "2026-10-01", "2026-10-31");
  assert.deepEqual(plan.reviews, []);
});

test("old answers with unknown hint conditions do not advance independent review", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const grade = mutation(saved);
  await f.service.requestGrade(f.alice, grade);
  await f.service.executeGrade(f.alice, saved.sessionId, grade.operationId);
  assert.deepEqual(
    (await f.service.readReviewPlan(f.alice, "2026-10-01", "2026-10-31"))
      .reviews,
    [],
  );
});

test("overdue recommendations carry to today, apply daily load cap, and retain original date", async (t) => {
  const f = await setup(t);
  const rows = Array.from({ length: 12 }, (_, i) => ({
    order: i + 1,
    route: "save",
    sessionId: op(),
    selection: { ...selection, questionIds: ["Q" + i] },
    fingerprint: "1".repeat(64),
    questionId: "Q" + i,
    answerId: op(),
    day: "2026-10-01",
    result: "dont_know",
    condition: "unknown",
  }));
  f.repository.reviewEvidence = async () => rows;
  f.service.source = async (_principal, sel) => ({
    selection: sel,
    fingerprint: "1".repeat(64),
    questions: [
      {
        questionId: sel.questionIds[0],
        prompt: "Question " + sel.questionIds[0],
      },
    ],
  });
  const plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-01",
    "2026-10-31",
  );
  assert.equal(plan.reviews.filter((x) => x.date === "2026-10-13").length, 10);
  assert.equal(plan.reviews.filter((x) => x.date === "2026-10-14").length, 2);
  assert.ok(
    plan.reviews.every((x) => x.originalDate === "2026-10-02" && x.deferred),
  );
  assert.equal(plan.reviews.filter((x) => x.date < "2026-10-13").length, 0);
});

test("late grading of an older answer cannot replace a newer dont-know", async (t) => {
  const f = await setup(t);
  const src = { ...selection, questionIds: ["SYN-Q1"] };
  let a = await f.service.open(f.alice, { operationId: op(), source: src });
  a = await f.service.saveAnswer(f.alice, {
    ...mutation(a),
    questionId: "SYN-Q1",
    answer: "old answer",
    condition: "independent",
  });
  const grade = mutation(a);
  await f.service.requestGrade(f.alice, grade);
  f.advance(1);
  let b = await f.service.open(f.alice, { operationId: op(), source: src });
  b = await f.service.saveAnswer(f.alice, {
    ...mutation(b),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
  });
  await f.service.executeGrade(f.alice, a.sessionId, grade.operationId);
  const plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-01",
    "2026-10-31",
  );
  assert.equal(plan.reviews.length, 1);
  assert.equal(plan.reviews[0].reason, "上次标记了不会");
  assert.equal(plan.reviews[0].date, "2026-10-15");
  assert.equal(plan.reviews[0].sessionId, b.sessionId);
});

test("independence increments by attempt day, anchored to confirmed grade day", async (t) => {
  const f = await setup(t);
  const src = { ...selection, questionIds: ["SYN-Q1"] };
  async function saveAndQueue() {
    let a = await f.service.open(f.alice, { operationId: op(), source: src });
    a = await f.service.saveAnswer(f.alice, {
      ...mutation(a),
      questionId: "SYN-Q1",
      answer: "answer",
      condition: "independent",
    });
    const grade = mutation(a);
    await f.service.requestGrade(f.alice, grade);
    return { a, grade };
  }
  const first = await saveAndQueue();
  const second = await saveAndQueue();
  f.advance(1);
  await f.service.executeGrade(
    f.alice,
    first.a.sessionId,
    first.grade.operationId,
  );
  await f.service.executeGrade(
    f.alice,
    second.a.sessionId,
    second.grade.operationId,
  );
  let plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-01",
    "2026-10-31",
  );
  assert.equal(
    plan.reviews[0].date,
    "2026-10-17",
    "same-day attempts remain stage 1; feedback Oct 14 + 3 days",
  );
  const third = await saveAndQueue();
  f.advance(1);
  await f.service.executeGrade(
    f.alice,
    third.a.sessionId,
    third.grade.operationId,
  );
  plan = await f.service.readReviewPlan(f.alice, "2026-10-01", "2026-10-31");
  assert.equal(
    plan.reviews[0].date,
    "2026-10-22",
    "cross-day attempt advances to 7 days from feedback Oct 15",
  );
});

test("new pending attempt does not replace previous valid feedback or infer a wrong result", async (t) => {
  const f = await setup(t);
  const src = { ...selection, questionIds: ["SYN-Q1"] };
  let a = await f.service.open(f.alice, { operationId: op(), source: src });
  a = await f.service.saveAnswer(f.alice, {
    ...mutation(a),
    questionId: "SYN-Q1",
    answer: "first",
    condition: "independent",
  });
  const grade = mutation(a);
  await f.service.requestGrade(f.alice, grade);
  await f.service.executeGrade(f.alice, a.sessionId, grade.operationId);
  f.advance(1);
  let b = await f.service.open(f.alice, { operationId: op(), source: src });
  await f.service.saveAnswer(f.alice, {
    ...mutation(b),
    questionId: "SYN-Q1",
    answer: "awaiting feedback",
    condition: "independent",
  });
  const plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-01",
    "2026-10-31",
  );
  assert.equal(plan.reviews[0].originalDate, "2026-10-16");
  assert.equal(plan.reviews[0].reason, "到了建议复习时间");
  const activity = await readCalendar(
    f.service,
    f.alice,
    "2026-10-14",
    "2026-10-14",
  );
  assert.equal(activity.activity["2026-10-14"].pending, 1);
});

test("saving another question on a later day does not postpone earlier dont-know", async (t) => {
  const f = await setup(t);
  const opened = await f.service.open(f.alice, {
    operationId: op(),
    source: selection,
  });
  const first = await f.service.saveAnswer(f.alice, {
    ...mutation(opened),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
  });
  f.advance(1);
  await f.service.saveAnswer(f.alice, {
    ...mutation(first),
    questionId: "SYN-Q2",
    answer: "second question",
  });
  const plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-01",
    "2026-10-31",
  );
  assert.equal(plan.reviews.length, 1);
  assert.equal(plan.reviews[0].originalDate, "2026-10-14");
  assert.equal(plan.reviews[0].date, "2026-10-14");
});

test("calendar and review-plan route validate and enforce authenticated account access", async (t) => {
  const f = await setup(t);
  const saved = await answered(f);
  const adapters = {
    identity: f.identity,
    learning: f.service,
    calendarProvenance: async (principal) => ({
      ownerId: principal.accountId,
      materials: [
        {
          materialVersionId: selection.materialVersionId,
          title: "Synthetic owned source",
          courseId: null,
        },
      ],
      activeSessionIds: [saved.sessionId],
      taskSources: [],
    }),
    mutationGuard: async (_request, principal) =>
      f.identity.revalidate(principal),
  };
  const origin = "https://synthetic.invalid";
  const headers = { Cookie: "__Host-workbench=v2." + "1".repeat(64) };
  for (const route of ["calendar", "review-plan"]) {
    const response = await code.stage2Request(
      new Request(
        `${origin}/api/local/v2/learning/${route}?from=2026-10-01&to=2026-10-31`,
        { headers },
      ),
      adapters,
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    const value = await response.json();
    assert.equal(
      value[route === "calendar" ? "calendar" : "reviewPlan"].coverage,
      "partial",
    );
    const bad = await code.stage2Request(
      new Request(
        `${origin}/api/local/v2/learning/${route}?from=2026-02-30&to=2026-03-01`,
        { headers },
      ),
      adapters,
    );
    assert.equal(bad.status, 422);
    const unauthorized = await code.stage2Request(
      new Request(
        `${origin}/api/local/v2/learning/${route}?from=2026-10-01&to=2026-10-31`,
      ),
      adapters,
    );
    assert.equal(unauthorized.status, 401);
  }
  const source = await code.stage2Request(
    new Request(`${origin}/api/local/v2/learning/calendar-provenance`, {
      headers,
    }),
    adapters,
  );
  assert.equal(source.status, 200);
  assert.equal((await source.json()).provenance.ownerId, f.alice.accountId);
  const deniedSource = await code.stage2Request(
    new Request(`${origin}/api/local/v2/learning/calendar-provenance`),
    adapters,
  );
  assert.equal(deniedSource.status, 401);
  const separate = await code.stage2Request(
    new Request(
      `${origin}/api/local/v2/learning/calendar?from=2026-10-01&to=2026-10-31`,
      {
        headers: {
          ...headers,
          "X-Calendar-Activity": "separate-provenance-v1",
        },
      },
    ),
    adapters,
  );
  assert.equal(separate.status, 200);
  assert.equal(
    (await separate.json()).calendar.provenance.ownerId,
    f.alice.accountId,
  );
});

test("calendar activity and source provenance start independently", async (t) => {
  const f = await setup(t);
  let releaseActivity;
  let provenanceStarted;
  const gate = new Promise((resolve) => {
    releaseActivity = resolve;
  });
  const started = new Promise((resolve) => {
    provenanceStarted = resolve;
  });
  const learning = Object.create(f.service);
  learning.readCalendarActivity = async (...args) => {
    await gate;
    return f.service.readCalendarActivity(...args);
  };
  const request = code.stage2Request(
    new Request(
      "https://synthetic.invalid/api/local/v2/learning/calendar?from=2026-10-01&to=2026-10-31",
      { headers: { Cookie: "__Host-workbench=v2." + "1".repeat(64) } },
    ),
    {
      identity: f.identity,
      learning,
      calendarProvenance: async (principal) => {
        provenanceStarted();
        return {
          ownerId: principal.accountId,
          materials: [],
          activeSessionIds: [],
          taskSources: [],
        };
      },
    },
  );
  try {
    await Promise.race([
      started,
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("provenance waited for activity")),
          3000,
        ),
      ),
    ]);
  } finally {
    releaseActivity();
  }
  assert.equal((await request).status, 200);
});

test("repeated saves do not displace a different day from bounded calendar activity", async (t) => {
  const f = await setup(t);
  let old = await f.service.open(f.alice, {
    operationId: op(),
    source: { ...selection, questionIds: ["SYN-Q1"] },
  });
  await f.service.saveAnswer(f.alice, {
    ...mutation(old),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
  });
  f.advance(1);
  let newer = await f.service.open(f.alice, {
    operationId: op(),
    source: { ...selection, questionIds: ["SYN-Q2"] },
  });
  newer = await f.service.saveAnswer(f.alice, {
    ...mutation(newer),
    questionId: "SYN-Q2",
    answer: "latest",
  });
  const row = f.sql
    .prepare(
      "SELECT * FROM private_learning_operations WHERE owner_id=? AND session_id=? AND route='save' ORDER BY rowid DESC LIMIT 1",
    )
    .get(f.alice.accountId, newer.sessionId);
  const insert = f.sql.prepare(
    "INSERT INTO private_learning_operations(owner_id,route,operation_id,request_hash,session_id,revision,receipt,evidence) VALUES(?,?,?,?,?,?,?,?)",
  );
  f.sql.exec("BEGIN");
  for (let i = 0; i < 1000; i++) {
    const operation = op(),
      revision = op(),
      receipt = JSON.parse(row.receipt),
      evidence = JSON.parse(row.evidence);
    receipt.operationId = operation;
    receipt.revision = revision;
    evidence.session.revision = revision;
    insert.run(
      row.owner_id,
      row.route,
      operation,
      row.request_hash,
      row.session_id,
      revision,
      JSON.stringify(receipt),
      JSON.stringify(evidence),
    );
  }
  f.sql.exec("COMMIT");
  const activity = await readCalendar(
    f.service,
    f.alice,
    "2026-10-13",
    "2026-10-14",
  );
  assert.equal(activity.coverage, "partial");
  assert.deepEqual(activity.activity["2026-10-13"], {
    answered: 0,
    dontKnow: 1,
    pending: 0,
    guidedAnswered: 0,
    guidedPending: 0,
  });
  assert.deepEqual(activity.activity["2026-10-14"], {
    answered: 1,
    dontKnow: 0,
    pending: 1,
    guidedAnswered: 0,
    guidedPending: 0,
  });
  const plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-13",
    "2026-10-31",
  );
  assert.equal(plan.coverage, "partial");
  assert.equal(plan.reviews.length, 1);
  assert.equal(plan.reviews[0].questionId, "SYN-Q1");
});

test("review title is bounded even when real question prompt is long", async (t) => {
  const f = await setup(t);
  const row = {
    order: 1,
    route: "save",
    sessionId: op(),
    selection: { ...selection, questionIds: ["SYN-Q1"] },
    fingerprint: "1".repeat(64),
    questionId: "SYN-Q1",
    answerId: op(),
    day: "2026-10-13",
    anchorDay: "2026-10-13",
    result: "dont_know",
    condition: "unknown",
  };
  f.repository.reviewEvidence = async () => [row];
  f.service.source = async () => ({
    selection: row.selection,
    fingerprint: row.fingerprint,
    questions: [{ questionId: row.questionId, prompt: "题".repeat(4000) }],
  });
  const result = await f.service.readReviewPlan(
    f.alice,
    "2026-10-13",
    "2026-10-31",
  );
  assert.equal(Array.from(result.reviews[0].title).length, 180);
});

test("daily latest question state follows its own save, not a later snapshot for another question", async (t) => {
  const f = await setup(t);
  let a = await f.service.open(f.alice, {
    operationId: op(),
    source: selection,
  });
  a = await f.service.saveAnswer(f.alice, {
    ...mutation(a),
    questionId: "SYN-Q1",
    answer: "",
    answerKind: "dont_know",
  });
  let b = await f.service.open(f.alice, {
    operationId: op(),
    source: { ...selection, questionIds: ["SYN-Q1"] },
  });
  await f.service.saveAnswer(f.alice, {
    ...mutation(b),
    questionId: "SYN-Q1",
    answer: "later saved response",
  });
  await f.service.saveAnswer(f.alice, {
    ...mutation(a),
    questionId: "SYN-Q2",
    answer: "another question",
  });
  const day = (
    await readCalendar(f.service, f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.deepEqual(day, {
    answered: 2,
    dontKnow: 0,
    pending: 2,
    guidedAnswered: 0,
    guidedPending: 0,
  });
});

test("review ranking considers an older due group before applying the 200 group work limit", async (t) => {
  const f = await setup(t);
  const rows = Array.from({ length: 201 }, (_, i) => ({
    order: 1000 - i,
    route: "save",
    sessionId: op(),
    selection: { ...selection, questionIds: ["rank-" + i] },
    fingerprint: "1".repeat(64),
    questionId: "rank-" + i,
    answerId: op(),
    day: i === 200 ? "2026-10-01" : "2026-10-20",
    result: "dont_know",
    condition: "unknown",
  }));
  f.repository.reviewEvidence = async () => rows;
  f.service.source = async (_principal, sel) => ({
    selection: sel,
    fingerprint: "1".repeat(64),
    questions: [
      { questionId: sel.questionIds[0], prompt: "Synthetic question" },
    ],
  });
  const plan = await f.service.readReviewPlan(
    f.alice,
    "2026-10-13",
    "2026-10-31",
  );
  const earlier = plan.reviews.find((item) => item.questionId === "rank-200");
  assert.ok(earlier);
  assert.equal(earlier.originalDate, "2026-10-02");
});

test("practice history keyset returns older same-time records without crossing owners", async (t) => {
  const f = await setup(t);
  const opened = await f.service.open(f.alice, {
    operationId: op(),
    source: { ...selection, questionIds: ["SYN-Q1"] },
  });
  const original = await f.repository.session(
    f.alice.accountId,
    opened.sessionId,
  );
  const insert = f.sql.prepare(
    "INSERT INTO private_learning_sessions(owner_id,session_id,revision,state,created_at,updated_at,payload) VALUES(?,?,?,?,?,?,?)",
  );
  for (let i = 0; i < 55; i++) {
    const record = structuredClone(original);
    record.sessionId = op();
    record.revision = op();
    record.updatedAt = "2026-10-14T00:00:00.000Z";
    insert.run(
      record.ownerId,
      record.sessionId,
      record.revision,
      record.state,
      record.createdAt,
      record.updatedAt,
      JSON.stringify(record),
    );
  }
  const foreign = structuredClone(original);
  foreign.ownerId = f.bob.accountId;
  foreign.sessionId = op();
  foreign.revision = op();
  foreign.updatedAt = "2026-10-14T00:00:00.000Z";
  insert.run(
    foreign.ownerId,
    foreign.sessionId,
    foreign.revision,
    foreign.state,
    foreign.createdAt,
    foreign.updatedAt,
    JSON.stringify(foreign),
  );
  const first = await f.service.readHistory(f.alice, 50, false, false);
  const last = first.at(-1);
  const second = await f.service.readHistory(f.alice, 50, false, false, {
    updatedAt: last.updatedAt,
    sessionId: last.sessionId,
  });
  assert.equal(first.length, 50);
  assert.equal(second.length, 6);
  assert.equal(
    new Set([...first, ...second].map((entry) => entry.sessionId)).size,
    56,
  );
  assert.ok(
    [...first, ...second].every(
      (entry) => entry.sessionId !== foreign.sessionId,
    ),
  );
  const query = new URLSearchParams({
    beforeUpdatedAt: last.updatedAt,
    beforeSessionId: last.sessionId,
  });
  const request = new Request(
    "https://synthetic.invalid/api/local/v2/learning/history?" + query,
    {
      headers: {
        Cookie: "__Host-workbench=v2." + "1".repeat(64),
        "X-Learning-History": "summary",
      },
    },
  );
  const response = await code.stage2Request(request, {
    identity: f.identity,
    learning: f.service,
    mutationGuard: async (_request, principal) =>
      f.identity.revalidate(principal),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.history.length, 6);
  assert.equal(new Set(body.history.map((entry) => entry.sessionId)).size, 6);
});
