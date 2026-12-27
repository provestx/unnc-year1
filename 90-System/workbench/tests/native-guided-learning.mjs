// Offline integration only: real SQLite, identity, repository and service;
// synthetic material, budget and model ports never contact a provider.
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  code,
  setup,
  aliceId,
  initialSet,
  selection,
  op,
  mutation,
  rejects,
  syntheticGrade,
} from "./stage3-learning-fixture.mjs";

const questionId = "SYN-Q1";
const followupPrompt = "Which condition was missing?";
const keyPoints = [
  "State the synthetic condition and explain its consequence.",
];
const oneQuestion = { ...selection, questionIds: [questionId] };
const clone = (value) => structuredClone(value);

function outputFor(
  request,
  { omitPoints = false, nextPrompt = followupPrompt } = {},
) {
  const output = syntheticGrade(request);
  for (const item of output.items) {
    const answer = request.answers.find((a) => a.answerId === item.answerId);
    const minor = !request.guided && answer.text.includes("MINOR_ERROR");
    const correct = request.guided
      ? answer.text === "COMPLETE_GUIDED_ANSWER" || answer.text === "不会"
      : !minor && !answer.text.includes("CORE_ERROR");
    // Deliberately mislabel "不会": the server must still require correction.
    item.verdict = minor ? "partial" : correct ? "correct" : "incorrect";
    item.errorKind = minor ? "minor" : correct ? "none" : "core";
    item.feedback = correct
      ? "The current synthetic question is correct."
      : "The synthetic condition is missing.";
    item.nextPrompt = nextPrompt;
    if (request.guided && !omitPoints) item.keyPoints = clone(keyPoints);
  }
  return output;
}

async function fixture(t, options = {}) {
  const requests = [];
  const f = await setup(t, {
    async send(request, signal) {
      requests.push(clone(request));
      if (request.guided && options.sendGuided)
        return options.sendGuided(request, signal);
      return {
        output: outputFor(request, options),
        usage: { inputTokens: 10, outputTokens: 20 },
      };
    },
  });
  return { ...f, requests };
}

async function gradeSaved(f, saved, principal = f.alice) {
  const request = mutation(saved);
  const queued = await f.service.requestGrade(principal, request);
  const completed = await f.service.executeGrade(
    principal,
    queued.sessionId,
    request.operationId,
  );
  assert.equal(completed.state, "complete");
  const session = await f.service.readSession(principal, queued.sessionId);
  return { request, queued, completed, session };
}

async function formalBasis(
  f,
  { bothQuestions = false, expectCandidate = true } = {},
) {
  const opened = await f.service.open(f.alice, {
    operationId: op(),
    mode: "recall",
    source: bothQuestions ? selection : oneQuestion,
  });
  let saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened),
    questionId,
    answer: "INDEPENDENT_CORE_ERROR",
  });
  if (bothQuestions)
    saved = await f.service.saveAnswer(f.alice, {
      ...mutation(saved),
      questionId: "SYN-Q2",
      answer: "INDEPENDENT_CORRECT_ANSWER",
    });
  const graded = await gradeSaved(f, saved);
  const [candidate] = await f.service.readFollowups(f.alice);
  if (expectCandidate)
    assert.ok(candidate, "a formal core error supplies a guided candidate");
  return { ...graded, candidate };
}

function masteryRows(f) {
  return f.sql
    .prepare(
      "SELECT owner_id,mastery_key,revision,session_id,payload FROM private_learning_mastery ORDER BY owner_id,mastery_key",
    )
    .all()
    .map((row) => ({ ...row }));
}

async function openGuided(f, candidate) {
  const request = {
    operationId: op(),
    mode: "drill",
    source: clone(candidate.source),
    basis: clone(candidate.basis),
  };
  const receipt = await f.service.open(f.alice, request);
  const session = await f.service.readSession(f.alice, receipt.sessionId);
  assert.equal(session.mode, "drill");
  assert.deepEqual(session.guided, {
    basis: candidate.basis,
    questionId,
    prompt: candidate.prompt,
    state: "answering",
  });
  return { request, receipt, session };
}

test("an exact eligible followup can open beyond the global candidate preview", async (t) => {
  const f = await fixture(t);
  const { candidate, session } = await formalBasis(f);
  const original = f.sql
    .prepare("SELECT * FROM private_learning_sessions WHERE session_id=?")
    .get(session.sessionId);
  const insert = f.sql.prepare(
    "INSERT INTO private_learning_sessions(owner_id,session_id,revision,state,created_at,updated_at,payload) VALUES(?,?,?,?,?,?,?)",
  );
  for (let i = 0; i < 21; i++) {
    const later = structuredClone(session);
    later.sessionId = op();
    later.revision = op();
    later.source.selection.materialVersionId = op();
    later.updatedAt = "2099-01-01T00:00:00.000Z";
    later.answers[0].answerId = op();
    later.answers[0].grade.answerId = later.answers[0].answerId;
    later.job = null;
    insert.run(
      original.owner_id,
      later.sessionId,
      later.revision,
      later.state,
      later.createdAt,
      later.updatedAt,
      JSON.stringify(later),
    );
  }
  const preview = await f.dependencies.repository.followupCandidates(aliceId);
  assert.equal(preview.length, 20);
  assert.equal(
    preview.some((value) => value.answerId === candidate.basis.answerId),
    false,
  );
  const scoped = await f.service.readFollowups(
    f.alice,
    candidate.source.materialVersionId,
  );
  assert.deepEqual(
    scoped.map((value) => value.basis),
    [candidate.basis],
  );
  assert.deepEqual(
    (
      await f.service.readFollowups(
        f.alice,
        candidate.source.materialVersionId,
        undefined,
        session.sessionId,
      )
    ).map((value) => value.basis),
    [candidate.basis],
  );
  assert.deepEqual(
    await f.service.readFollowups(f.bob, candidate.source.materialVersionId),
    [],
  );
  await rejects(
    f.service.readFollowups(f.alice, "invalid-material"),
    "INVALID_INPUT",
    422,
  );
  const opened = await openGuided(f, candidate);
  assert.deepEqual(opened.session.guided.basis, candidate.basis);
  await rejects(
    f.service.open(f.bob, {
      operationId: op(),
      mode: "drill",
      source: candidate.source,
      basis: candidate.basis,
    }),
    ["NOT_FOUND", "FORBIDDEN", "SOURCE_UNAVAILABLE"],
    undefined,
  );
});

test("followup pages skip stale candidates before the visible limit and keep owner/material cursors isolated", async (t) => {
  const f = await fixture(t);
  const { candidate, session } = await formalBasis(f);
  const original = f.sql
    .prepare("SELECT * FROM private_learning_sessions WHERE session_id=?")
    .get(session.sessionId);
  const insert = f.sql.prepare(
    "INSERT INTO private_learning_sessions(owner_id,session_id,revision,state,created_at,updated_at,payload) VALUES(?,?,?,?,?,?,?)",
  );
  const expanded = structuredClone(initialSet);
  for (let i = 0; i < 25; i++)
    expanded.questions.push({
      ...structuredClone(initialSet.questions[0]),
      questionId: `PAGE-Q${i}`,
      prompt: `Synthetic question ${i}?`,
    });
  f.source(expanded);
  const add = (question, stale) => {
    const value = structuredClone(session);
    value.sessionId = op();
    value.revision = op();
    value.updatedAt = stale
      ? "2099-01-01T00:00:00.000Z"
      : "2098-01-01T00:00:00.000Z";
    value.source.questions = [question];
    value.source.selection.questionIds = [question.questionId];
    if (stale) value.source.selection.setId = op();
    value.answers[0].answerId = op();
    value.answers[0].questionId = question.questionId;
    value.answers[0].grade.answerId = value.answers[0].answerId;
    value.answers[0].grade.questionId = question.questionId;
    value.job = null;
    insert.run(
      original.owner_id,
      value.sessionId,
      value.revision,
      value.state,
      value.createdAt,
      value.updatedAt,
      JSON.stringify(value),
    );
  };
  for (const question of expanded.questions.slice(2)) add(question, false);
  for (let i = 0; i < 21; i++) add(expanded.questions[2], true);
  assert.deepEqual(
    (
      await f.service.readFollowups(
        f.alice,
        candidate.source.materialVersionId,
        undefined,
        session.sessionId,
      )
    ).map((value) => value.basis),
    [candidate.basis],
  );
  const first = await f.service.readFollowupsPage(
    f.alice,
    candidate.source.materialVersionId,
  );
  assert.equal(first.candidates.length, 20);
  assert.ok(first.nextCursor);
  const second = await f.service.readFollowupsPage(
    f.alice,
    candidate.source.materialVersionId,
    first.nextCursor,
  );
  assert.equal(second.candidates.length, 6);
  assert.equal(second.nextCursor, null);
  const keys = [...first.candidates, ...second.candidates].map(
    (item) => `${item.basis.sessionId}:${item.basis.answerId}`,
  );
  assert.equal(new Set(keys).size, 26);
  await rejects(
    f.service.readFollowupsPage(
      f.bob,
      candidate.source.materialVersionId,
      first.nextCursor,
    ),
    "INVALID_INPUT",
    422,
  );
  await rejects(
    f.service.readFollowupsPage(f.alice, op(), first.nextCursor),
    "INVALID_INPUT",
    422,
  );
});

test("followup history filters mode, owner and material before stable pagination", async (t) => {
  const f = await fixture(t);
  const { candidate, session } = await formalBasis(f);
  const guided = await openGuided(f, candidate);
  // Historical duplicate sessions may predate the guard against new duplicates.
  const historical = f.sql
    .prepare("SELECT * FROM private_learning_sessions WHERE session_id=?")
    .get(guided.session.sessionId);
  const insertHistorical = f.sql.prepare(
    "INSERT INTO private_learning_sessions(owner_id,session_id,revision,state,created_at,updated_at,payload) VALUES(?,?,?,?,?,?,?)",
  );
  for (let i = 0; i < 24; i++) {
    const value = structuredClone(guided.session);
    value.sessionId = op();
    value.revision = op();
    insertHistorical.run(
      historical.owner_id,
      value.sessionId,
      value.revision,
      value.state,
      value.createdAt,
      value.updatedAt,
      JSON.stringify(value),
    );
  }
  await f.service.archive(f.alice, mutation(guided.receipt));
  const original = f.sql
    .prepare("SELECT * FROM private_learning_sessions WHERE session_id=?")
    .get(session.sessionId);
  const insert = f.sql.prepare(
    "INSERT INTO private_learning_sessions(owner_id,session_id,revision,state,created_at,updated_at,payload) VALUES(?,?,?,?,?,?,?)",
  );
  for (let i = 0; i < 51; i++) {
    const value = structuredClone(session);
    value.sessionId = op();
    value.revision = op();
    value.updatedAt = "2099-01-01T00:00:00.000Z";
    value.job = null;
    insert.run(
      original.owner_id,
      value.sessionId,
      value.revision,
      value.state,
      value.createdAt,
      value.updatedAt,
      JSON.stringify(value),
    );
  }
  const first = await f.service.readFollowupHistoryPage(
    f.alice,
    candidate.source.materialVersionId,
  );
  assert.equal(first.history.length, 20);
  assert.ok(first.nextCursor);
  const second = await f.service.readFollowupHistoryPage(
    f.alice,
    candidate.source.materialVersionId,
    first.nextCursor,
  );
  assert.equal(second.history.length, 4);
  assert.equal(second.nextCursor, null);
  assert.equal(
    new Set(
      [...first.history, ...second.history].map((entry) => entry.sessionId),
    ).size,
    24,
  );
  assert.ok(
    [...first.history, ...second.history].every(
      (entry) =>
        entry.mode === "drill" &&
        entry.state === "active" &&
        entry.summary.followupPrompt === followupPrompt,
    ),
  );
  await rejects(
    f.service.readFollowupHistoryPage(
      f.bob,
      candidate.source.materialVersionId,
      first.nextCursor,
    ),
    "INVALID_INPUT",
    422,
  );
  await rejects(
    f.service.readFollowupHistoryPage(f.alice, op(), first.nextCursor),
    "INVALID_INPUT",
    422,
  );
});

test("guided candidates require an owned graded error and current non-mastered state", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.service.readFollowups(f.alice), []);
  const pending = await f.service.open(f.alice, {
    operationId: op(),
    source: oneQuestion,
  });
  await f.service.saveAnswer(f.alice, {
    ...mutation(pending),
    questionId,
    answer: "UNGRADED_CORE_ERROR",
  });
  assert.deepEqual(await f.service.readFollowups(f.alice), []);

  const { session, candidate } = await formalBasis(f, { bothQuestions: true });
  const candidates = await f.service.readFollowups(f.alice);
  assert.equal(candidates.length, 1, "the correct second answer is excluded");
  assert.equal(candidate.questionId, questionId);
  assert.equal(candidate.prompt, followupPrompt);
  assert.equal(candidate.feedback, session.answers[0].grade.feedback);
  assert.deepEqual(candidate.source, oneQuestion);
  assert.deepEqual(candidate.basis, {
    sessionId: session.sessionId,
    answerId: session.answers[0].answerId,
  });
  assert.deepEqual(await f.service.readFollowups(f.bob), []);

  const later = await f.service.open(f.alice, {
    operationId: op(),
    source: oneQuestion,
  });
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(later),
    questionId,
    answer: "INDEPENDENT_CORRECT_ANSWER",
  });
  await gradeSaved(f, saved);
  assert.deepEqual(
    await f.service.readFollowups(f.alice),
    [],
    "a historical error cannot override the current independent mastery",
  );
  assert.deepEqual(
    await f.service.readFollowups(
      f.alice,
      candidate.source.materialVersionId,
      undefined,
      session.sessionId,
    ),
    [],
    "session-scoped report lookup must not revive superseded feedback",
  );
  await rejects(
    f.service.open(f.alice, {
      operationId: op(),
      mode: "drill",
      source: candidate.source,
      basis: candidate.basis,
    }),
    ["SOURCE_UNAVAILABLE", "INVALID_INPUT", "REVISION_CONFLICT"],
  );
});

test("guided creation fences newer feedback committed after eligibility was checked", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const commit = f.repository.commit.bind(f.repository);
  let intervened = false;
  f.repository.commit = async (plan) => {
    if (!intervened && plan.route === "open" && plan.session.guided) {
      intervened = true;
      const later = await f.service.open(f.alice, {
        operationId: op(),
        source: oneQuestion,
      });
      const saved = await f.service.saveAnswer(f.alice, {
        ...mutation(later),
        questionId,
        answer: "INDEPENDENT_CORRECT_ANSWER",
      });
      await gradeSaved(f, saved);
    }
    return commit(plan);
  };
  const request = {
    operationId: op(),
    mode: "drill",
    source: candidate.source,
    basis: candidate.basis,
  };
  await rejects(f.service.open(f.alice, request), "REVISION_CONFLICT", 409);
  const rows = f.sql
    .prepare(
      "SELECT COUNT(*) AS n FROM private_learning_sessions WHERE owner_id=? AND json_extract(payload,'$.guided.basis.answerId')=?",
    )
    .get(aliceId, candidate.basis.answerId);
  assert.equal(rows.n, 0);
});

test("concurrent guided opens with different operation IDs cannot both pass one qualification fence", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const request = () => ({
    operationId: op(),
    mode: "drill",
    source: candidate.source,
    basis: candidate.basis,
  });
  const attempts = await Promise.allSettled([
    f.service.open(f.alice, request()),
    f.service.open(f.alice, request()),
  ]);
  assert.equal(
    attempts.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const denied = attempts.find(
    (result) =>
      result.status === "rejected" &&
      result.reason.code === "REVISION_CONFLICT",
  );
  assert.equal(
    attempts.filter((result) => result.status === "rejected").length,
    1,
  );
  assert.ok(denied && denied.status === "rejected");
  assert.equal(denied.reason.reason, "active-followup");
  assert.equal(
    denied.reason.conflictSessionId,
    attempts.find((result) => result.status === "fulfilled")?.value.sessionId,
  );
});

test("a second guided open for the same basis names the active session without creating another", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const first = await openGuided(f, candidate);
  await f.service
    .open(f.alice, {
      operationId: op(),
      mode: "drill",
      source: candidate.source,
      basis: candidate.basis,
    })
    .then(
      () => {
        throw new Error("expected conflict");
      },
      (error) => {
        assert.equal(error.code, "REVISION_CONFLICT");
        assert.equal(error.status, 409);
        assert.equal(error.reason, "active-followup");
        assert.equal(error.conflictSessionId, first.session.sessionId);
      },
    );
  const rows = f.sql
    .prepare(
      "SELECT COUNT(*) AS n FROM private_learning_sessions WHERE owner_id=? AND json_extract(payload,'$.mode')='drill'",
    )
    .get(aliceId);
  assert.equal(rows.n, 1);
});

test("concurrent guided opens with one operation ID recover the same receipt", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const request = {
    operationId: op(),
    mode: "drill",
    source: candidate.source,
    basis: candidate.basis,
  };
  const [first, second] = await Promise.all([
    f.service.open(f.alice, request),
    f.service.open(f.alice, request),
  ]);
  assert.deepEqual(first, second);
});

for (const recoveredState of ["running", "failed"])
  test(`explicit recovery uses the recovery-only port for the original ${recoveredState} operation`, async (t) => {
    const f = await fixture(t);
    const { candidate } = await formalBasis(f);
    const opened = await openGuided(f, candidate);
    const saved = await f.service.saveAnswer(f.alice, {
      ...mutation(opened.receipt),
      questionId,
      answer: "SYNTHETIC_RECOVERY_ANSWER",
    });
    const request = mutation(saved);
    await f.service.requestGrade(f.alice, request, true);
    const row = f.sql
      .prepare(
        "SELECT payload FROM private_learning_sessions WHERE owner_id=? AND session_id=?",
      )
      .get(aliceId, saved.sessionId);
    const payload = JSON.parse(row.payload);
    payload.job.state = recoveredState;
    payload.job.delivery =
      recoveredState === "running" ? "possibly_sent" : "returned";
    f.sql
      .prepare(
        "UPDATE private_learning_sessions SET payload=? WHERE owner_id=? AND session_id=?",
      )
      .run(JSON.stringify(payload), aliceId, saved.sessionId);
    let sends = 0,
      recoveries = 0;
    const service = new code.PrivateLearningService({
      ...f.dependencies,
      model: {
        enabled: true,
        async grade() {
          sends++;
          throw Error("must not send");
        },
        async recover(input, _signal, authorize) {
          recoveries++;
          await authorize();
          return outputFor(input);
        },
      },
    });
    const adapters = {
      identity: {
        ...f.identity,
        resolve: (request) =>
          f.principal(
            request.headers.get("Cookie")?.includes("v2.1")
              ? aliceId
              : "22222222-2222-4222-8222-222222222222",
            request,
          ),
      },
      learning: service,
      mutationGuard: async (_request, actor) => f.identity.revalidate(actor),
    };
    const invoke = async (digit) =>
      code.stage2Request(
        new Request(
          "https://synthetic.invalid/api/local/v2/learning/recover-grade",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: "https://synthetic.invalid",
              "X-Guided-Answer-Contract": "2",
              "X-Workbench-CSRF": await code.tokenHash(
                "csrf:v2." + digit.repeat(64),
              ),
              Cookie: "__Host-workbench=v2." + digit.repeat(64),
            },
            body: JSON.stringify({
              contractVersion: "unnc-stage2-v1",
              sessionId: saved.sessionId,
              operationId: request.operationId,
            }),
          },
        ),
        adapters,
      );
    const foreign = await invoke("2");
    assert.notEqual(foreign.status, 200);
    const response = await invoke("1");
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json()).session.job.state, "complete");
    assert.equal(sends, 0);
    assert.equal(recoveries, 1);
    assert.equal(
      (await service.readSession(f.alice, saved.sessionId)).job.operationId,
      request.operationId,
    );
  });

test("an active guided followup is not created twice in sequential opens", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const opened = await openGuided(f, candidate);
  assert.deepEqual(
    await f.service.open(f.alice, opened.request),
    opened.receipt,
  );
  await rejects(
    f.service.open(f.alice, { ...opened.request, operationId: op() }),
    "REVISION_CONFLICT",
    409,
  );
  await f.service.archive(f.alice, mutation(opened.receipt));
  const reopened = await f.service.open(f.alice, {
    ...opened.request,
    operationId: op(),
  });
  assert.notEqual(reopened.sessionId, opened.receipt.sessionId);
});

test("a committed guided open receipt remains recoverable after source withdrawal", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const opened = await openGuided(f, candidate);
  f.eligible(false);
  assert.deepEqual(
    await f.service.open(f.alice, opened.request),
    opened.receipt,
  );
  await rejects(
    f.service.open(f.alice, { ...opened.request, operationId: op() }),
    "SOURCE_UNAVAILABLE",
  );
  await f.revoke();
  await assert.rejects(f.service.open(f.alice, opened.request));
});

test("a formal partial answer with a minor gap also supplies a non-mastered candidate", async (t) => {
  const f = await fixture(t);
  const opened = await f.service.open(f.alice, {
    operationId: op(),
    source: oneQuestion,
  });
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened),
    questionId,
    answer: "INDEPENDENT_MINOR_ERROR",
  });
  const { session } = await gradeSaved(f, saved);
  assert.equal(session.answers[0].grade.verdict, "partial");
  const candidates = await f.service.readFollowups(f.alice);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].questionId, questionId);
  assert.equal(candidates[0].prompt, followupPrompt);
  assert.deepEqual(candidates[0].basis, {
    sessionId: session.sessionId,
    answerId: session.answers[0].answerId,
  });
});

test("the real followups router returns only the cookie owner's candidates with private caching and rejects extra query fields", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const origin = "https://synthetic.invalid";
  const adapters = {
    identity: f.identity,
    learning: f.service,
    mutationGuard: async (_request, principal) =>
      f.identity.revalidate(principal),
  };
  for (const [cookieDigit, expected] of [
    ["1", [candidate]],
    ["2", []],
  ]) {
    const response = await code.stage2Request(
      new Request(origin + "/api/local/v2/learning/followups", {
        headers: { Cookie: "__Host-workbench=v2." + cookieDigit.repeat(64) },
      }),
      adapters,
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    const body = await response.json();
    assert.equal(body.contractVersion, "unnc-stage2-v1");
    assert.deepEqual(body.candidates, expected);
    const scoped = await code.stage2Request(
      new Request(
        origin +
          "/api/local/v2/learning/followups?materialVersionId=" +
          candidate.source.materialVersionId,
        {
          headers: { Cookie: "__Host-workbench=v2." + cookieDigit.repeat(64) },
        },
      ),
      adapters,
    );
    assert.equal(scoped.status, 200);
    assert.deepEqual((await scoped.json()).candidates, expected);
    const forSession = await code.stage2Request(
      new Request(
        origin +
          "/api/local/v2/learning/followups?sourceSessionId=" +
          candidate.basis.sessionId,
        {
          headers: { Cookie: "__Host-workbench=v2." + cookieDigit.repeat(64) },
        },
      ),
      adapters,
    );
    assert.equal(forSession.status, 200);
    assert.deepEqual((await forSession.json()).candidates, expected);
    const paged = await code.stage2Request(
      new Request(
        origin +
          "/api/local/v2/learning/followups?page=1&materialVersionId=" +
          candidate.source.materialVersionId,
        {
          headers: { Cookie: "__Host-workbench=v2." + cookieDigit.repeat(64) },
        },
      ),
      adapters,
    );
    assert.equal(paged.status, 200);
    const page = await paged.json();
    assert.deepEqual(page.candidates, expected);
    assert.equal(page.nextCursor, null);
    const historyPage = await code.stage2Request(
      new Request(
        origin +
          "/api/local/v2/learning/history?followupPage=1&materialVersionId=" +
          candidate.source.materialVersionId,
        {
          headers: { Cookie: "__Host-workbench=v2." + cookieDigit.repeat(64) },
        },
      ),
      adapters,
    );
    assert.equal(historyPage.status, 200);
    assert.deepEqual((await historyPage.json()).history, []);
  }
  const extra = await code.stage2Request(
    new Request(
      origin + "/api/local/v2/learning/followups?ownerId=" + aliceId,
      { headers: { Cookie: "__Host-workbench=v2." + "2".repeat(64) } },
    ),
    adapters,
  );
  assert.equal(extra.status, 422);
  assert.equal(extra.headers.get("Cache-Control"), "private, no-store");
  const rejected = await extra.json();
  assert.equal(rejected.error.code, "INVALID_INPUT");
  assert.equal(rejected.candidates, undefined);
  assert.equal(f.counters.sends, 1, "candidate reads never generate questions");
});

test("unusable historical nextPrompt values stay recorded without candidates or invented small questions", async (t) => {
  const rejectedPrompts = [
    initialSet.questions[0].prompt,
    "1. Which condition was missing?",
    "Which condition was missing? Why does it matter?",
    "Hint: use the synthetic condition. Which condition was missing?",
    "Which condition was missing?\nExplain its consequence.",
    "Which condition was missing.",
    "x".repeat(600) + "?",
  ];
  for (const nextPrompt of rejectedPrompts) {
    const f = await fixture(t, { nextPrompt });
    const { session } = await formalBasis(f, { expectCandidate: false });
    assert.equal(session.answers[0].grade.nextPrompt, nextPrompt);
    assert.deepEqual(await f.service.readFollowups(f.alice), [], nextPrompt);
    await rejects(
      f.service.open(f.alice, {
        operationId: op(),
        mode: "drill",
        source: oneQuestion,
        basis: {
          sessionId: session.sessionId,
          answerId: session.answers[0].answerId,
        },
      }),
      ["SOURCE_UNAVAILABLE", "INVALID_INPUT"],
    );
    assert.equal(f.counters.sends, 1, nextPrompt);
    assert.equal((await f.service.readHistory(f.alice)).length, 1);
  }
});

for (const nextPrompt of [
  "你的答案中哪个假设尚未成立？",
  "对于下式：\nx² ≥ 0，为什么它对实数成立？",
  "单价为 1.5 时，为什么不能忽略边际变化？",
])
  test(`normal teaching wording stays eligible through stored feedback and guided open: ${nextPrompt}`, async (t) => {
    const f = await fixture(t, { nextPrompt });
    const { session, candidate } = await formalBasis(f);
    assert.equal(session.answers[0].grade.nextPrompt, nextPrompt);
    assert.equal(candidate.prompt, nextPrompt);
    const guided = await openGuided(f, candidate);
    assert.equal(guided.session.guided.prompt, nextPrompt);
    assert.equal(
      f.counters.sends,
      1,
      "candidate discovery/open never calls the model",
    );
  });

test("another account, forged answer, mismatched question and caller prompt cannot supply guided basis", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const request = {
    operationId: op(),
    mode: "drill",
    source: candidate.source,
    basis: candidate.basis,
  };
  await rejects(f.service.open(f.bob, request), [
    "NOT_FOUND",
    "FORBIDDEN",
    "SOURCE_UNAVAILABLE",
  ]);
  await rejects(
    f.service.open(f.alice, {
      ...request,
      operationId: op(),
      basis: { ...candidate.basis, answerId: op() },
    }),
    ["NOT_FOUND", "SOURCE_UNAVAILABLE", "INVALID_INPUT"],
  );
  await rejects(
    f.service.open(f.alice, {
      ...request,
      operationId: op(),
      source: { ...selection, questionIds: ["SYN-Q2"] },
    }),
    ["SOURCE_UNAVAILABLE", "INVALID_INPUT", "NOT_FOUND"],
  );
  await rejects(
    f.service.open(f.alice, {
      ...request,
      operationId: op(),
      prompt: "Caller-supplied answer-revealing prompt.",
    }),
    "INVALID_INPUT",
  );
  assert.deepEqual(await f.service.readHistory(f.bob), []);
  assert.equal(f.counters.sends, 1, "rejected opens never enter the model");
});

test("guided incorrect and don't-know answers require correction; passed feedback preserves every answer and all mastery rows", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const before = clone(masteryRows(f));
  const opened = await openGuided(f, candidate);
  assert.deepEqual(
    await f.service.open(f.alice, opened.request),
    opened.receipt,
  );
  let current = opened.session;
  const originalAnswers = [
    "INCOMPLETE_GUIDED_ANSWER",
    "不会",
    "COMPLETE_GUIDED_ANSWER",
  ];
  for (const [index, answer] of originalAnswers.entries()) {
    const saveRequest = { ...mutation(current), questionId, answer };
    const saved = await f.service.saveAnswer(f.alice, saveRequest);
    assert.deepEqual(await f.service.saveAnswer(f.alice, saveRequest), saved);
    const graded = await gradeSaved(f, saved);
    current = graded.session;
    const latest = current.answers.at(-1);
    assert.equal(latest.text, answer);
    assert.deepEqual(latest.grade.keyPoints, keyPoints);
    assert.ok(latest.grade.feedback);
    assert.equal(
      current.guided.state,
      index < 2 ? "needs_correction" : "passed",
    );
    assert.equal(latest.grade.verdict, index < 2 ? "incorrect" : "correct");
    const sent = f.requests.at(-1);
    assert.equal(
      sent.answers.length,
      1,
      "only the current saved answer is checked",
    );
    assert.deepEqual(sent.guided.basis, candidate.basis);
    assert.equal(sent.guided.prompt, followupPrompt);
    const sends = f.counters.sends;
    assert.deepEqual(
      await f.service.requestGrade(f.alice, graded.request),
      graded.queued,
    );
    const replay = await f.service.executeGrade(
      f.alice,
      current.sessionId,
      graded.request.operationId,
    );
    assert.equal(replay.state, "complete");
    assert.equal(
      f.counters.sends,
      sends,
      "receipt and completion replays never send again",
    );
    assert.deepEqual(masteryRows(f), before);
    f.advance(1);
  }
  assert.deepEqual(
    current.answers.map((a) => a.text),
    originalAnswers,
  );
  assert.equal(new Set(current.answers.map((a) => a.answerId)).size, 3);
  assert.deepEqual(
    (await f.reopenRepository().session(aliceId, current.sessionId)).answers,
    current.answers,
    "original and corrective answers survive a fresh SQLite connection",
  );
  await rejects(
    f.service.saveAnswer(f.alice, {
      ...mutation(current),
      questionId,
      answer: "MUST_NOT_APPEND_AFTER_PASS",
    }),
    ["REVISION_CONFLICT", "INVALID_INPUT"],
  );
  assert.equal(
    (await f.service.readSession(f.alice, current.sessionId)).answers.length,
    3,
  );
  assert.deepEqual(masteryRows(f), before);
  assert.equal(f.counters.sends, 4);
});

test("guided draft edits replace only the draft and never an already submitted answer", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const opened = await openGuided(f, candidate);
  let saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened.receipt),
    questionId,
    answer: "FIRST_DRAFT",
    draft: true,
  });
  saved = await f.service.saveAnswer(f.alice, {
    ...mutation(saved),
    questionId,
    answer: "SECOND_DRAFT",
    draft: true,
  });
  let session = await f.service.readSession(f.alice, saved.sessionId);
  assert.equal(session.answers.length, 0);
  assert.equal(session.guidedDraft.text, "SECOND_DRAFT");
  assert.deepEqual(session.guidedDraft.target, { mode: "full" });
  session = (await gradeSaved(f, saved)).session;
  assert.equal(session.guidedDraft, undefined);
  assert.equal(session.answers.length, 1);
  assert.equal(session.answers[0].text, "SECOND_DRAFT");
  const gradedId = session.answers[0].answerId;
  saved = await f.service.saveAnswer(f.alice, {
    ...mutation(session),
    questionId,
    answer: "CORRECTION_DRAFT",
    draft: true,
  });
  session = await f.service.readSession(f.alice, saved.sessionId);
  assert.equal(session.answers.length, 1);
  assert.equal(session.answers[0].text, "SECOND_DRAFT");
  assert.equal(session.guidedDraft.text, "CORRECTION_DRAFT");
  assert.equal(session.answers[0].answerId, gradedId);
  assert.ok(session.answers[0].grade);
});

test("guided unknown preserves old-readable state and only a restored answer can be checked", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const opened = await openGuided(f, candidate);
  let saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened.receipt),
    questionId,
    answer: "SAVED_DRAFT",
    draft: true,
  });
  saved = await f.service.saveAnswer(f.alice, {
    ...mutation(saved),
    questionId,
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  let session = await f.service.readSession(f.alice, saved.sessionId);
  assert.deepEqual(
    session.answers.map((answer) => answer.text),
    [""],
  );
  assert.equal(session.guidedDraft.text, "SAVED_DRAFT");
  assert.equal(session.guidedDraft.paused, true);
  assert.deepEqual(
    (await f.reopenRepository().session(aliceId, session.sessionId)).guidedDraft,
    session.guidedDraft,
  );
  assert.equal(session.answers.at(-1).kind, "text");
  assert.equal(session.answers.at(-1).condition, "unknown");
  assert.equal(
    code
      .validatedLearningSession(
        { contractVersion: "unnc-stage2-v1", session },
        aliceId,
        session.sessionId,
      )
      .answers.at(-1).condition,
    "unknown",
  );
  const day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.equal(day.dontKnow, 0);
  assert.deepEqual(
    (await f.reopenRepository().session(aliceId, session.sessionId)).answers,
    session.answers,
  );
  await rejects(
    f.service.requestGrade(f.alice, mutation(saved)),
    "INVALID_INPUT",
  );
  saved = await f.service.saveAnswer(f.alice, {
    ...mutation(saved),
    questionId,
    answer: "SAVED_DRAFT",
    draft: true,
  });
  const request = mutation(saved);
  const queued = await f.service.requestGrade(f.alice, request);
  await rejects(
    f.service.saveAnswer(f.alice, {
      ...mutation(queued),
      questionId,
      answer: "",
      answerKind: "dont_know",
    }),
    "REVISION_CONFLICT",
  );
  await f.service.executeGrade(f.alice, queued.sessionId, request.operationId);
  assert.deepEqual(
    f.requests.at(-1).answers.map((answer) => answer.text),
    ["SAVED_DRAFT"],
  );
  session = await f.service.readSession(f.alice, saved.sessionId);
  assert.deepEqual(
    session.answers.map((answer) => answer.text),
    ["", "SAVED_DRAFT"],
  );
  const typed = await f.service.saveAnswer(f.alice, {
    ...mutation(session),
    questionId,
    answer: "不会",
    draft: true,
  });
  const typedSession = await f.service.readSession(f.alice, typed.sessionId);
  assert.equal(typedSession.guidedDraft.text, "不会");
  assert.deepEqual(typedSession.answers, session.answers);
  await f.service.requestGrade(f.alice, mutation(typed));
  const submitted = await f.service.readSession(f.alice, typed.sessionId);
  assert.equal(submitted.answers.at(-1).text, "不会");
  assert.notEqual(submitted.answers.at(-1).condition, "unknown");
});

test("repeating don't know pauses an edited draft without duplicating the event or losing history", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const { receipt } = await openGuided(f, candidate);
  const draft = (row, answer) =>
    f.service.saveAnswer(f.alice, {
      ...mutation(row),
      questionId,
      answer,
      draft: true,
      guidedSubmission: { mode: "full" },
    });
  const skip = (row) => ({
    ...mutation(row),
    questionId,
    answer: "",
    answerKind: "dont_know",
  });
  const { session } = await gradeSaved(f, await draft(receipt, "FIRST_TRY"));
  const first = await f.service.saveAnswer(
    f.alice,
    skip(await draft(session, "DRAFT_A")),
  );
  const previous = await f.service.readSession(f.alice, first.sessionId);
  const edited = await draft(first, "DRAFT_B");
  const request = skip(edited);
  const second = await f.service.saveAnswer(f.alice, request);
  assert.deepEqual(await f.service.saveAnswer(f.alice, request), second);
  const repository = f.reopenRepository();
  const saved = await repository.session(aliceId, first.sessionId);
  assert.equal(saved.guidedDraft.paused, true);
  assert.equal(saved.guidedDraft.text, "DRAFT_B");
  assert.deepEqual(saved.guidedDraft.target, { mode: "full" });
  assert.deepEqual(saved.answers, previous.answers);
  assert.deepEqual(saved.job, previous.job);
  const original = await repository.operationSnapshot(
    aliceId,
    "save",
    first.operationId,
  );
  assert.equal(original.guidedDraft.text, "DRAFT_A");
  assert.equal(original.guidedDraft.paused, true);
  await rejects(
    f.service.requestGrade(f.alice, mutation(second)),
    "INVALID_INPUT",
  );
  assert.equal(f.counters.sends, 2);
  assert.equal(f.counters.reserves, 2);
  const restored = await draft(saved, saved.guidedDraft.text);
  const { session: completed } = await gradeSaved(f, restored);
  assert.deepEqual(completed.answers.slice(0, -1), previous.answers);
  assert.equal(completed.answers.at(-1).text, "DRAFT_B");
  assert.equal(f.counters.sends, 3);
});

test("a guided result without current key points cannot unlock passed state", async (t) => {
  const f = await fixture(t, { omitPoints: true });
  const { candidate } = await formalBasis(f);
  const before = clone(masteryRows(f));
  const opened = await openGuided(f, candidate);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened.receipt),
    questionId,
    answer: "COMPLETE_GUIDED_ANSWER",
  });
  const request = mutation(saved);
  await f.service.requestGrade(f.alice, request);
  await rejects(
    f.service.executeGrade(f.alice, saved.sessionId, request.operationId),
    "UNSAFE_OUTPUT",
  );
  const session = await f.service.readSession(f.alice, saved.sessionId);
  assert.notEqual(session.guided.state, "passed");
  assert.equal(session.answers[0].grade, null);
  assert.equal(session.answers[0].text, "COMPLETE_GUIDED_ANSWER");
  assert.deepEqual(masteryRows(f), before);
});

test("ambiguous guided delivery persists unknown across service restart and never sends on replay", async (t) => {
  const f = await fixture(t, {
    async sendGuided() {
      throw new Error("Synthetic ambiguous guided delivery.");
    },
  });
  const { candidate } = await formalBasis(f);
  const before = clone(masteryRows(f));
  const opened = await openGuided(f, candidate);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened.receipt),
    questionId,
    answer: "SAVED_BEFORE_UNCERTAIN_SEND",
  });
  const request = mutation(saved);
  const queued = await f.service.requestGrade(f.alice, request);
  await rejects(
    f.service.executeGrade(f.alice, saved.sessionId, request.operationId),
    "GRADE_UNCERTAIN",
    503,
  );
  const current = await f.service.readSession(f.alice, saved.sessionId);
  assert.equal(current.job.state, "unknown");
  assert.equal(current.job.delivery, "possibly_sent");
  assert.equal(current.answers[0].text, "SAVED_BEFORE_UNCERTAIN_SEND");
  assert.equal(current.answers[0].grade, null);
  assert.notEqual(current.guided.state, "passed");
  await rejects(
    f.service.saveAnswer(f.alice, {
      ...mutation(current),
      questionId,
      answer: "",
      answerKind: "dont_know",
    }),
    "REVISION_CONFLICT",
  );

  const restarted = new code.PrivateLearningService({
    ...f.dependencies,
    repository: f.reopenRepository(),
  });
  assert.deepEqual(await restarted.requestGrade(f.alice, request), queued);
  assert.equal(
    (
      await restarted.executeGrade(
        f.alice,
        saved.sessionId,
        request.operationId,
      )
    ).state,
    "unknown",
  );
  await rejects(
    restarted.requestGrade(f.alice, mutation(current)),
    "GRADE_UNCERTAIN",
    409,
  );
  assert.equal(
    f.counters.sends,
    2,
    "one independent send and one uncertain guided send",
  );
  assert.equal(f.counters.reserves, 2);
  assert.equal(f.counters.settlements.at(-1).state, "unknown");
  assert.deepEqual(masteryRows(f), before);
});

test("daily activity counts saved guided practice separately and deduplicates edits", async (t) => {
  const f = await fixture(t);
  const basis = await formalBasis(f);
  const { candidate } = basis;
  const opened = await openGuided(f, candidate);
  let saved = await f.service.saveAnswer(f.alice, {
    ...mutation(opened.session),
    questionId,
    answer: "INCOMPLETE_GUIDED_ANSWER",
  });
  let day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.deepEqual(day, {
    answered: 1,
    dontKnow: 0,
    pending: 0,
    guidedAnswered: 1,
    guidedPending: 1,
    sources: [
      {
        materialVersionId: selection.materialVersionId,
        sessionId: opened.session.sessionId,
        answered: 0,
        dontKnow: 0,
        pending: 0,
        guidedAnswered: 1,
        guidedPending: 1,
      },
      {
        materialVersionId: selection.materialVersionId,
        sessionId: basis.session.sessionId,
        answered: 1,
        dontKnow: 0,
        pending: 0,
        guidedAnswered: 0,
        guidedPending: 0,
      },
    ],
  });
  const first = await gradeSaved(f, saved);
  day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.equal(day.guidedPending, 0);
  saved = await f.service.saveAnswer(f.alice, {
    ...mutation(first.session),
    questionId,
    answer: "COMPLETE_GUIDED_ANSWER",
  });
  day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.equal(day.guidedAnswered, 1);
  assert.equal(day.guidedPending, 1);
  const graded = await gradeSaved(f, saved);
  day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.equal(day.guidedAnswered, 1);
  assert.equal(day.guidedPending, 0);
  let hinted = await f.service.open(f.alice, {
    operationId: op(),
    source: oneQuestion,
    mode: "recall",
  });
  await f.service.saveAnswer(f.alice, {
    ...mutation(hinted),
    questionId,
    answer: "used hint",
    condition: "hinted",
  });
  day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.equal(day.answered, 1);
  assert.equal(day.guidedAnswered, 2);
  assert.equal(day.guidedPending, 1);
  await f.service.archive(f.alice, mutation(graded.session));
  day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.equal(day.guidedAnswered, 1);
  assert.equal(day.guidedPending, 1);
});

test("dont-know after feedback remains counted when assistance condition is hinted", async (t) => {
  const f = await fixture(t);
  const { session } = await formalBasis(f);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(session),
    questionId,
    answer: "",
    answerKind: "dont_know",
    condition: "hinted",
  });
  const latest = await f.service.readSession(f.alice, saved.sessionId);
  assert.equal(latest.answers.at(-1).condition, "hinted");
  const day = (
    await f.service.readCalendarActivity(f.alice, "2026-10-13", "2026-10-13")
  ).activity["2026-10-13"];
  assert.equal(day.dontKnow, 1);
  assert.equal(day.answered, 0);
  assert.equal(day.guidedAnswered, 0);
});

test("specified followup context is a small owned session read without source, quota or model", async (t) => {
  const f = await fixture(t);
  const { session, candidate } = await formalBasis(f);
  const sends = f.counters.sends;
  const reserves = f.counters.reserves;
  const sendPermissions = f.counters.sendPermissions;
  let sourceReads = 0;
  const availability = f.dependencies.materials.availability.bind(
    f.dependencies.materials,
  );
  const initialQuestions = f.dependencies.materials.initialQuestions.bind(
    f.dependencies.materials,
  );
  f.dependencies.materials.availability = async (...args) => {
    sourceReads++;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return availability(...args);
  };
  f.dependencies.materials.initialQuestions = async (...args) => {
    sourceReads++;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return initialQuestions(...args);
  };
  let remainingReads = 0;
  const remaining = f.service.remaining.bind(f.service);
  f.service.remaining = async (...args) => {
    remainingReads++;
    return remaining(...args);
  };
  const started = Date.now();
  const context = await f.service.readFollowupContext(
    f.alice,
    candidate.basis.sessionId,
    candidate.basis.answerId,
  );
  const elapsed = Date.now() - started;
  assert.ok(
    elapsed < 1000,
    `followup context took ${elapsed}ms with a delayed source`,
  );
  assert.equal(sourceReads, 0);
  assert.equal(remainingReads, 0);
  assert.equal(f.counters.sends, sends);
  assert.equal(f.counters.reserves, reserves);
  assert.equal(f.counters.sendPermissions, sendPermissions);
  assert.equal(context.question, initialSet.questions[0].prompt);
  assert.equal(context.answer, "INDEPENDENT_CORE_ERROR");
  assert.equal(context.feedback, "The synthetic condition is missing.");
  assert.equal(context.prompt, followupPrompt);
  assert.deepEqual(context.basis, candidate.basis);
  assert.equal(context.candidate.questionId, candidate.questionId);
  const sessionStarted = Date.now();
  await f.service.readSession(f.alice, session.sessionId);
  assert.ok(
    Date.now() - sessionStarted >= 1400,
    "full session read still waits on source verification",
  );
  assert.ok(sourceReads > 0);
  await rejects(
    f.service.readFollowupContext(
      f.bob,
      candidate.basis.sessionId,
      candidate.basis.answerId,
    ),
    "NOT_FOUND",
    404,
  );
  assert.equal(
    await f.service.readFollowupContext(
      f.alice,
      candidate.basis.sessionId,
      crypto.randomUUID(),
    ),
    null,
  );
  const bobOpened = await f.service.open(f.bob, {
    operationId: op(),
    mode: "recall",
    source: oneQuestion,
  });
  const bobGraded = await gradeSaved(
    f,
    await f.service.saveAnswer(f.bob, {
      ...mutation(bobOpened),
      questionId,
      answer: "INDEPENDENT_CORE_ERROR",
    }),
    f.bob,
  );
  const bobAnswerId = bobGraded.session.answers[0].answerId;
  await rejects(
    f.service.readFollowupContext(
      f.alice,
      bobGraded.session.sessionId,
      bobAnswerId,
    ),
    "NOT_FOUND",
    404,
  );
  assert.equal(
    await f.service.readFollowupContext(
      f.alice,
      candidate.basis.sessionId,
      bobAnswerId,
    ),
    null,
  );
  assert.equal(remainingReads, 0);
});

test("the followup-context router returns only the cookie owner's saved Q/A/feedback", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const origin = "https://synthetic.invalid";
  const adapters = {
    identity: f.identity,
    learning: f.service,
    mutationGuard: async (_request, principal) =>
      f.identity.revalidate(principal),
  };
  const query =
    "?sessionId=" +
    candidate.basis.sessionId +
    "&answerId=" +
    candidate.basis.answerId;
  const own = await code.stage2Request(
    new Request(origin + "/api/local/v2/learning/followup-context" + query, {
      headers: { Cookie: "__Host-workbench=v2." + "1".repeat(64) },
    }),
    adapters,
  );
  assert.equal(own.status, 200);
  assert.equal(own.headers.get("Cache-Control"), "private, no-store");
  const body = await own.json();
  assert.equal(body.contractVersion, "unnc-stage2-v1");
  assert.equal(body.context.question, initialSet.questions[0].prompt);
  assert.equal(body.context.answer, "INDEPENDENT_CORE_ERROR");
  assert.equal(body.session, undefined);
  assert.equal(body.remaining, undefined);
  const foreign = await code.stage2Request(
    new Request(origin + "/api/local/v2/learning/followup-context" + query, {
      headers: { Cookie: "__Host-workbench=v2." + "2".repeat(64) },
    }),
    adapters,
  );
  assert.equal(foreign.status, 404);
  const foreignBody = await foreign.json();
  assert.equal(foreignBody.context, undefined);
  assert.equal(foreignBody.session, undefined);
  assert.equal(foreignBody.error.code, "NOT_FOUND");
  assert.equal(
    JSON.stringify(foreignBody).includes("INDEPENDENT_CORE_ERROR"),
    false,
  );
  assert.equal(
    JSON.stringify(foreignBody).includes(initialSet.questions[0].prompt),
    false,
  );
  const anonymous = await code.stage2Request(
    new Request(origin + "/api/local/v2/learning/followup-context" + query),
    adapters,
  );
  assert.equal(anonymous.status, 401);
  const anonymousBody = await anonymous.json();
  assert.equal(anonymousBody.context, undefined);
  assert.equal(anonymousBody.error.code, "AUTH_REQUIRED");
  assert.equal(
    JSON.stringify(anonymousBody).includes("INDEPENDENT_CORE_ERROR"),
    false,
  );
  const extra = await code.stage2Request(
    new Request(
      origin +
        "/api/local/v2/learning/followup-context" +
        query +
        "&ownerId=" +
        aliceId,
      { headers: { Cookie: "__Host-workbench=v2." + "1".repeat(64) } },
    ),
    adapters,
  );
  assert.equal(extra.status, 422);
  assert.equal((await extra.json()).context, undefined);
});

test("guided pause, end, reopening and recycle-bin restoration keep the same saved answers and separate counts", async (t) => {
  const f = await fixture(t);
  const { candidate } = await formalBasis(f);
  const opened = await openGuided(f, candidate);
  const { sessionId } = opened.receipt;
  const read = () => f.service.readSession(f.alice, sessionId);
  const summary = async () =>
    (
      await f.service.readHistory(f.alice, 50, true, false, undefined, true)
    ).find((x) => x.sessionId === sessionId).summary;
  const counts = async (expected) => {
    const row = await summary();
    assert.deepEqual(
      [
        row.answeredQuestions,
        row.dontKnowQuestions,
        row.incorrectQuestions ?? 0,
        row.totalQuestions - row.answeredQuestions - row.dontKnowQuestions,
      ],
      expected,
    );
  };
  await counts([0, 0, 0, 1]);
  const skip = (receipt) =>
    f.service.saveAnswer(f.alice, {
      ...mutation(receipt),
      questionId,
      answer: "",
      answerKind: "dont_know",
      draft: true,
    });
  const skipped = await skip(await skip(opened.receipt));
  const original = (await read()).answers;
  assert.equal(original.length, 1);
  await counts([0, 1, 0, 0]);
  const pause = mutation(skipped);
  await rejects(
    f.service.setFollowupState(f.bob, pause, "pause"),
    "NOT_FOUND",
    404,
  );
  const viaRoute = async (route, payload) => {
    const response = await code.stage2Request(
      new Request("https://synthetic.invalid/api/local/v2/learning/" + route, {
        method: "POST",
        headers: {
          Cookie: "__Host-workbench=v2." + "1".repeat(64),
          Origin: "https://synthetic.invalid",
          "Content-Type": "application/json",
          "X-Learning-Readback": "session",
          "X-Guided-Answer-Contract": "2",
          "X-Workbench-CSRF": await code.tokenHash("csrf:v2." + "1".repeat(64)),
        },
        body: JSON.stringify({ contractVersion: "unnc-stage2-v1", ...payload }),
      }),
      {
        identity: {
          ...f.identity,
          resolve: (request) => f.principal(aliceId, request),
        },
        learning: f.service,
        mutationGuard: async (_r, p) => f.identity.revalidate(p),
      },
    );
    assert.equal(response.status, 200);
    const { session, receipt } = await response.json();
    assert.equal(session.revision, receipt.revision);
    assert.deepEqual(session.answers, original);
    return receipt;
  };
  const paused = await viaRoute("pause", pause);
  assert.deepEqual(
    await f.service.setFollowupState(f.alice, pause, "pause"),
    paused,
  );
  assert.equal((await summary()).followupState, "paused");
  assert.equal((await summary()).status, "not_known");
  await rejects(skip(paused), "REVISION_CONFLICT");
  await rejects(
    f.service.setFollowupState(f.alice, mutation(skipped), "resume"),
    "REVISION_CONFLICT",
  );
  const resumed = await viaRoute("resume", mutation(paused));
  const ended = await viaRoute("end", mutation(resumed));
  const report = code.gradingReport(await read());
  assert.equal(report.followupState, "ended");
  assert.equal(code.reportOverview(report).rows[0].answer.kind, "dont_know");
  assert.equal(
    (await read()).answers[0].kind,
    "text",
    "report rendering must not overwrite stored evidence",
  );
  assert.equal((await read()).state, "active");
  assert.equal((await summary()).followupState, "ended");
  const archived = await f.service.archive(f.alice, mutation(ended));
  assert.equal((await read()).state, "archived");
  const restored = await f.service.restore(f.alice, mutation(archived));
  assert.equal((await summary()).followupState, "ended");
  const reopened = await f.service.setFollowupState(
    f.alice,
    mutation(restored),
    "resume",
  );
  assert.deepEqual((await read()).answers, original);
  assert.equal(f.counters.sends, 1);
  await counts([0, 1, 0, 0]);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(reopened),
    questionId,
    answer: "INCOMPLETE_SYNTHETIC_ANSWER",
  });
  await gradeSaved(f, saved);
  await counts([1, 0, 1, 0]);
});
function installUsageTables(f) {
  const migration = (name) =>
    readFileSync(
      new URL("../cloud/migrations/" + name, import.meta.url),
      "utf8",
    );
  f.sql.exec(migration("0012-ai-daily-usage.sql"));
  f.sql.exec(
    migration("0009-private-learning.sql").match(
      /CREATE TABLE private_learning_model_calls [\s\S]*?\n\);/,
    )[0],
  );
}
test("guided lookup is owner-only, binds original text and attempt across days and versions, and never resends", async (t) => {
  let first = true;
  const f = await fixture(t, {
    async sendGuided(request) {
      if (first) {
        first = false;
        throw new Error("synthetic dropped response");
      }
      return {
        output: outputFor(request),
        usage: { inputTokens: 10, outputTokens: 20 },
      };
    },
  });
  installUsageTables(f);
  const { candidate } = await formalBasis(f);
  const { receipt } = await openGuided(f, candidate);
  const { sessionId } = receipt;
  const save = (row, answer) =>
    f.service.saveAnswer(f.alice, {
      ...mutation(row),
      questionId,
      answer,
      draft: true,
    });
  const saved = await save(receipt, "SYNTHETIC_VERSION_ONE");
  const request = mutation(saved);
  await f.service.requestGrade(f.alice, request);
  await rejects(
    f.service.executeGrade(f.alice, sessionId, request.operationId),
    "GRADE_UNCERTAIN",
    503,
  );
  const old = await f.service.readSession(f.alice, sessionId);
  const { attemptId, operationId, requestHash: payloadHash } = old.job;
  const original = old.answers[0];
  const query = { sessionId, operationId, answerId: original.answerId };
  const lookup = async (input = query, actor = "1") => {
    const response = await code.stage2Request(
      new Request(
        "https://synthetic.invalid/api/local/v2/learning/followup-check?" +
          new URLSearchParams(input),
        { headers: { Cookie: "__Host-workbench=v2." + actor.repeat(64) } },
      ),
      {
        identity: f.identity,
        learning: f.service,
        mutationGuard: async (_r, p) => f.identity.revalidate(p),
      },
    );
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(response.status, actor === "1" ? 200 : 404);
    const body = await response.json();
    if (actor !== "1") assert.ok(!JSON.stringify(body).includes(original.text));
    return body.check;
  };
  await lookup(query, "2");
  assert.equal(await lookup({ ...query, operationId: op() }), null);
  assert.deepEqual((await lookup()).usage, {
    delivery: "unknown",
    accounting: "unknown",
    questions: null,
  });
  const start = {
    attemptId,
    operationId,
    payloadHash,
    ownerId: aliceId,
    sourceFingerprint: old.source.fingerprint,
    resource: { kind: "learning_session", id: sessionId },
  };
  const result = { attemptId, operationId, payloadHash, billing: "reported" };
  f.sql
    .prepare("INSERT INTO private_learning_model_calls VALUES(?,?,?,?,?)")
    .run(
      attemptId,
      aliceId,
      sessionId,
      "complete",
      JSON.stringify({
        version: 1,
        start,
        result,
        resultHash: await code.requestHash(result),
      }),
    );
  const binding = (hash) =>
    JSON.stringify({
      request: { ...start, payloadHash: hash },
      accounting: "external",
    });
  const dailyHash = await code.requestHash({
    principalKey: "native:" + aliceId,
    attemptId,
    requestHash: await code.requestHash(start),
    purpose: "practice",
    questions: 1,
    reservedCostMicros: 0,
    budgetBinding: binding(payloadHash),
  });
  f.sql
    .prepare(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state,budget_binding,sent_at,settled_at) VALUES(?,?,?,?,?,1,0,0,'settled',?,?,?)",
    )
    .run(
      attemptId,
      "2026-10-12",
      "native:" + aliceId,
      "practice",
      dailyHash,
      binding("wrong"),
      "2026-10-12T13:00:00Z",
      "2026-10-12T13:01:00Z",
    );
  assert.equal((await lookup()).usage.delivery, "unknown");
  f.sql
    .prepare("UPDATE ai_daily_usage SET budget_binding=? WHERE attempt_id=?")
    .run(binding(payloadHash), attemptId);
  const proof = await lookup();
  f.sql
    .prepare("UPDATE ai_daily_usage SET request_hash=? WHERE attempt_id=?")
    .run("f".repeat(64), attemptId);
  assert.equal((await lookup()).usage.delivery, "unknown");
  f.sql
    .prepare("UPDATE ai_daily_usage SET request_hash=? WHERE attempt_id=?")
    .run(dailyHash, attemptId);
  assert.equal(proof.text, original.text);
  assert.equal(proof.answerId, original.answerId);
  assert.deepEqual(proof.usage, {
    delivery: "answered",
    accounting: "external",
    questions: 1,
  });
  await rejects(
    f.service.requestGrade(f.alice, mutation(old)),
    "GRADE_UNCERTAIN",
  );
  const next = await save(old, "SYNTHETIC_VERSION_TWO");
  assert.equal(f.counters.sends, 2);
  const second = await gradeSaved(f, next);
  assert.equal(second.session.answers.length, 2);
  assert.deepEqual(
    await lookup({ sessionId, answerId: original.answerId }),
    proof,
  );
  assert.equal(
    await lookup({ ...query, operationId: second.request.operationId }),
    null,
  );
  const duplicate = await save(second.session, "SYNTHETIC_VERSION_ONE");
  await rejects(
    f.service.requestGrade(f.alice, mutation(duplicate)),
    "GRADE_UNCERTAIN",
  );
  assert.equal(f.counters.sends, 3);
  assert.equal(f.counters.reserves, 3);
});
test("a guided version can retry only after a bound pre-send rejection", async (t) => {
  const f = await fixture(t);
  installUsageTables(f);
  const { candidate } = await formalBasis(f);
  const { receipt } = await openGuided(f, candidate);
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(receipt),
    questionId,
    answer: "SYNTHETIC_NOT_SENT",
  });
  const request = mutation(saved);
  const { sessionId, operationId } = request;
  const queued = await f.service.requestGrade(f.alice, request);
  const answerId = (await f.service.readSession(f.alice, sessionId)).answers[0]
    .answerId;
  const check = () =>
    f.service.readFollowupCheck(f.alice, { sessionId, operationId, answerId });
  assert.equal((await check()).usage.delivery, "unknown");
  await rejects(
    f.service.setFollowupState(f.alice, mutation(queued), "pause"),
    "REVISION_CONFLICT",
  );
  assert.equal(
    await f.service.rejectQueuedGrade(
      f.alice,
      sessionId,
      operationId,
      "UNAVAILABLE",
    ),
    true,
  );
  assert.deepEqual((await check()).usage, {
    delivery: "not_sent",
    accounting: "none",
    questions: 0,
  });
  assert.equal(f.counters.sends, 1);
  const retried = await gradeSaved(
    f,
    await f.service.readSession(f.alice, sessionId),
  );
  assert.notEqual(retried.request.operationId, operationId);
  assert.equal(retried.session.answers.length, 1);
  assert.equal(retried.session.answers[0].answerId, answerId);
  assert.equal(f.counters.sends, 2);
});
