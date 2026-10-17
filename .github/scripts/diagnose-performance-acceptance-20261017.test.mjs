import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  acceptanceSql,
  fixedParams,
  targetBinding,
  performanceAcceptance,
} from "./diagnose-performance-acceptance-20261017.mjs";
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/codex/diagnose-intake-quota-20261017",
  DIAGNOSTIC_MODE: "performance-acceptance",
  RUNNER_TEMP: "/tmp/local-only",
  CLOUDFLARE_API_TOKEN: "PRIVATE_LOCAL_ONLY",
};
const ddl = (name) =>
  fs.readFileSync(
    new URL(
      `../../90-System/workbench/cloud/migrations/${name}`,
      import.meta.url,
    ),
    "utf8",
  );
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const response = (row, meta = { rows_written: 0, changed_db: false }) => ({
  status: 200,
  ok: true,
  json: async () => ({
    success: true,
    result: [{ success: true, meta, results: [row] }],
  }),
});
function fixture(options = {}) {
  let selectCount = 0;
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT);
    CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT);
    CREATE TABLE material_versions(version_id TEXT,server_hash TEXT);
    CREATE TABLE material_upload_receipts(version_id TEXT,owner_id TEXT,committed_at TEXT,revoked_at TEXT);`);
  db.exec(ddl("0009-private-learning.sql"));
  db.exec(ddl("0012-ai-daily-usage.sql"));
  const ownerId = uid(1),
    versionId = fixedParams[11],
    masteryId = targetBinding.sessionId,
    drillId = uid(4),
    answerId = uid(5);
  db.prepare("INSERT INTO auth_users VALUES (?,?)").run(ownerId, "provestx");
  db.prepare("INSERT INTO material_versions VALUES (?,?)").run(
    versionId,
    fixedParams[1],
  );
  db.prepare("INSERT INTO material_upload_receipts VALUES (?,?,?,NULL)").run(
    versionId,
    ownerId,
    fixedParams[2],
  );
  const originalAnswer = {
    answerId,
    questionId: targetBinding.questionId,
    text: "PRIVATE_ORIGINAL_WRONG",
    savedAt: fixedParams[2],
    grade: { verdict: "incorrect" },
  };
  const first = {
    answerId: uid(6),
    questionId: targetBinding.questionId,
    text: "不会",
    savedAt: fixedParams[2],
    grade: { verdict: "incorrect", keyPoints: ["PRIVATE_SYNTHETIC_POINT"] },
  };
  const second = {
    answerId: uid(7),
    questionId: targetBinding.questionId,
    text: "PRIVATE_CORRECTIVE_TEXT",
    savedAt: fixedParams[2],
    grade: { verdict: "correct", keyPoints: ["PRIVATE_SYNTHETIC_POINT"] },
  };
  if (options.badPoints)
    first.grade.keyPoints = [{ secret: "PRIVATE_BAD_POINT" }];
  const source = {
    selection: {
      materialVersionId: versionId,
      questionIds: [targetBinding.questionId],
    },
    questions: [{ questionId: targetBinding.questionId }],
    fingerprint: fixedParams[10],
  };
  const master = {
    ownerId,
    sessionId: masteryId,
    revision: uid(30),
    source,
    mode: "mastery",
    answers: [originalAnswer],
    job: { state: "complete", attemptId: uid(50), operationId: uid(40) },
    state: "active",
    createdAt: fixedParams[12],
    updatedAt: fixedParams[2],
  };
  const drill = {
    ...master,
    sessionId: drillId,
    revision: uid(31),
    mode: "drill",
    job: { state: "complete", attemptId: uid(52), operationId: uid(42) },
    answers: [first, second],
    guided: { basis: { sessionId: masteryId, answerId }, state: "passed" },
  };
  const baseline = {
    ownerId,
    key: "PRIVATE_MASTERY_KEY",
    revision: uid(32),
    sessionId: masteryId,
    mastery: "未掌握",
    streak: 0,
    errors: 1,
    last: "2026-10-17",
    next: "2026-10-18",
  };
  const sessionInsert = db.prepare(
    "INSERT INTO private_learning_sessions VALUES (?,?,?,?,?,?,?)",
  );
  const putSession = (s) =>
    sessionInsert.run(
      s.ownerId,
      s.sessionId,
      s.revision,
      s.state,
      s.createdAt,
      s.updatedAt,
      JSON.stringify(s),
    );
  if (options.masteryOnly) {
    master.answers[0].grade = null;
    master.job = {
      state: "unknown",
      delivery: options.notSent ? "not_sent" : "possibly_sent",
      attemptId: uid(50),
      operationId: uid(160),
    };
  }
  putSession(master);
  if (!options.masteryOnly) putSession(drill);
  if (!options.masteryOnly)
    db.prepare("INSERT INTO private_learning_mastery VALUES (?,?,?,?,?)").run(
      ownerId,
      baseline.key,
      baseline.revision,
      masteryId,
      JSON.stringify({
        ...baseline,
        ...(options.changedMastery ? { next: "2026-11-17" } : {}),
      }),
    );
  const audit = db.prepare(
    "INSERT INTO private_learning_operations VALUES (?,?,?,?,?,?,?,?)",
  );
  function putAudit(s, n, values) {
    const receipt = {
      status: "saved",
      operationId: uid(n),
      requestHash: "a".repeat(64),
      sessionId: s.sessionId,
      revision: s.revision,
    };
    audit.run(
      ownerId,
      "grade.complete",
      uid(n),
      "a".repeat(64),
      s.sessionId,
      s.revision,
      JSON.stringify(receipt),
      JSON.stringify({ version: 1, session: s, mastery: values }),
    );
  }
  if (!options.masteryOnly) {
    putAudit(master, 40, [baseline]);
    putAudit(
      {
        ...drill,
        revision: uid(33),
        job: {
          state: "complete",
          attemptId: uid(options.badCallAttempt ? 999 : 51),
          operationId: uid(41),
        },
        source: options.badAuditSource
          ? { ...source, fingerprint: "f".repeat(64) }
          : source,
        answers: [first],
        guided: { ...drill.guided, state: "needs_correction" },
      },
      41,
      options.drillPromotes ? [baseline] : [],
    );
    putAudit(drill, 42, []);
  }
  for (let n = 0; n < (options.masteryOnly ? 1 : 3); n++) {
    const sessionId = n === 0 ? masteryId : drillId,
      attemptId = uid(50 + n),
      state = options.masteryOnly
        ? options.notSent
          ? "complete"
          : "unknown"
        : options.unknown && n === 2
          ? "unknown"
          : "complete";
    const start = {
      attemptId,
      operationId: uid(options.badCallOperation && n === 1 ? 999 : 40 + n),
      startedAt: fixedParams[2],
      ownerId,
      resource: { kind: "learning_session", id: sessionId },
    };
    const result = options.masteryOnly
      ? {
          outcome: "timeout",
          durationMs: 185700,
          billing: options.notSent ? "not_sent" : "unknown",
        }
      : {
          outcome: "succeeded",
          durationMs: 1200 + n * 100,
          billing: "reported",
          usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
        };
    if (!options.noModelRow)
      db.prepare(
        "INSERT INTO private_learning_model_calls VALUES (?,?,?,?,?)",
      ).run(
        attemptId,
        ownerId,
        sessionId,
        state,
        JSON.stringify({ version: 1, start, result }),
      );
    db.prepare(
      `INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state,sent_at,reserved_at)
      VALUES (?,'2026-10-17',?,'practice',?,?, ?,?,?,?,?)`,
    ).run(
      attemptId,
      `native:${ownerId}`,
      "a".repeat(64),
      options.extraQuestion && n === 2 ? 2 : 1,
      options.overReserve && n === 2 ? 1000001 : 1000000,
      state === "unknown" || options.notSent || options.noModelRow ? null : 100,
      options.notSent
        ? "not_sent"
        : options.noModelRow
          ? "reserved"
          : state === "unknown"
            ? "unknown"
            : "settled",
      options.notSent || options.noModelRow ? null : fixedParams[2],
      fixedParams[2],
    );
  }
  for (let oldIndex = 0; oldIndex < 2; oldIndex++) {
    const attemptId = uid(150 + oldIndex * 100);
    const oldSession = {
      ...master,
      sessionId: fixedParams[8 + oldIndex],
      revision: uid(140 + oldIndex),
      createdAt: fixedParams[4],
      updatedAt: fixedParams[4],
      answers: [{ ...originalAnswer, grade: null }],
      job: {
        state: "unknown",
        delivery: "possibly_sent",
        attemptId,
        operationId: uid(151 + oldIndex * 100),
      },
    };
    putSession(oldSession);
    db.prepare(
      "INSERT INTO private_learning_model_calls VALUES (?,?,?,?,?)",
    ).run(
      attemptId,
      ownerId,
      oldSession.sessionId,
      "unknown",
      JSON.stringify({
        version: 1,
        start: {
          attemptId,
          ownerId,
          resource: { kind: "learning_session", id: oldSession.sessionId },
        },
        result: { outcome: "timeout", billing: "unknown", durationMs: 185700 },
      }),
    );
    db.prepare(
      `INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state,sent_at)
      VALUES (?,'2026-10-17',?,'practice',?,1,1000000,NULL,'unknown',?)`,
    ).run(attemptId, `native:${ownerId}`, "a".repeat(64), fixedParams[4]);
  }
  return {
    db,
    ownerId,
    master,
    drill,
    putSession,
    row: () => {
      selectCount++;
      return { ...db.prepare(acceptanceSql).get(...fixedParams) };
    },
    selectCount: () => selectCount,
  };
}

test("fixed performance SELECT executes once against real DDL and reports three current native calls by step", async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  let count = 0;
  const r = await performanceAcceptance(env, async (url, options) => {
    count++;
    assert.match(
      url,
      /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/[a-f0-9]+\/d1\/database\/[a-f0-9-]+\/query$/,
    );
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), {
      sql: acceptanceSql,
      params: fixedParams,
    });
    assert.match(acceptanceSql, /^WITH boundary/);
    assert.doesNotMatch(
      acceptanceSql,
      /\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|REPLACE|PRAGMA)\b/i,
    );
    return response(f.row());
  });
  assert.equal(count, 1);
  assert.equal(f.selectCount(), 1);
  assert.equal(r.queryCount, 1);
  assert.equal(r.status, "success");
  assert.equal(r.code, "FIXED_PERFORMANCE_ACCEPTANCE_READ");
  assert.equal(r.scope, "fixed-performance-acceptance-20261017");
  assert.equal(r.allPredicatesPass, true);
  assert.equal(fixedParams.length, 13);
  assert.equal(fixedParams[2], "2026-10-17T15:07:00.000Z");
  assert.equal(fixedParams[3], "2026-10-17T16:00:00.000Z");
  assert.equal(fixedParams[6], "326387be-51ef-4ef5-a262-8a22db602366");
  assert.equal(fixedParams[7], "PRIVATE-aedcf7eb0b302556-2");
  assert.equal(fixedParams[11], "f6038179-5cec-4837-838f-7de83f891f53");
  assert.equal(fixedParams[12], "2026-10-17T15:07:42.176Z");
  assert.equal(r.totals.modelCallCount, 3);
  assert.equal(r.totals.masteryModelCallCount, 1);
  assert.equal(r.totals.drillModelCallCount, 2);
  assert.equal(r.totals.dontKnowModelCallCount, 1);
  assert.equal(r.totals.supplementModelCallCount, 1);
  assert.equal(r.totals.reportedCallCount, 3);
  assert.equal(r.totals.newWindowModelCallCount, 3);
  assert.equal(r.totals.newWindowUsageCount, 3);
  assert.equal(r.totals.usageQuestionCount, 3);
  assert.equal(r.totals.nonSingleQuestionUsageCount, 0);
  assert.equal(r.totals.foreignWindowCallCount, 0);
  assert.equal(r.totals.foreignWindowUsageCount, 0);
  assert.equal(r.totals.modelDurationMsTotal, 3900);
  for (const [step, duration] of [
    ["mastery", 1200],
    ["dontKnow", 1300],
    ["supplement", 1400],
  ]) {
    assert.equal(r.totals[step + "DurationMs"], duration);
    assert.equal(r.totals[step + "SettledCostMicros"], 100);
  }
  assert.equal(r.totals.totalReservedMicros, 3000000);
  assert.equal(r.totals.settledCostMicros, 300);
  assert.equal(r.totals.oldUnknownCallCount, 2);
  assert.equal(r.totals.oldUnknownReservedMicros, 2000000);
  for (const check of [
    "currentNativeCallsByStep",
    "exactNewQuestionAndSource",
    "questionsAndPerCallBounded",
    "noUnfamiliarOwnerCalls",
    "oldUnknownPreserved",
    "temporaryCumulativeWaiver",
  ])
    assert.equal(r.checks[check], true, check);
  assert.equal(r.checks.platformLimitsPreserved, undefined);
  assert.deepEqual(r.readOnly, { rowsWritten: 0, changedDb: false });
  for (const secret of [
    "PRIVATE_",
    ...fixedParams,
    f.ownerId,
    f.master.sessionId,
    f.drill.sessionId,
    acceptanceSql,
    env.CLOUDFLARE_API_TOKEN,
  ])
    assert.equal(JSON.stringify(r).includes(secret), false);
});

test("wrong exact owner/source/session/question/fingerprint/version/creation and duplicate targets cannot pass", async () => {
  for (const change of [
    (f) => f.db.prepare("UPDATE auth_users SET username='other'").run(),
    (f) =>
      f.db
        .prepare("UPDATE material_versions SET server_hash=?")
        .run("b".repeat(64)),
    (f) =>
      f.db
        .prepare(
          "UPDATE private_learning_sessions SET created_at=?,payload=json_set(payload,'$.createdAt',?) WHERE session_id=?",
        )
        .run(
          "2026-10-17T15:07:42.177Z",
          "2026-10-17T15:07:42.177Z",
          f.master.sessionId,
        ),
    (f) =>
      f.db
        .prepare(
          "UPDATE private_learning_sessions SET payload=json_set(payload,'$.source.fingerprint',?) WHERE session_id=?",
        )
        .run("f".repeat(64), f.master.sessionId),
    (f) =>
      f.db
        .prepare(
          "UPDATE private_learning_sessions SET payload=json_set(payload,'$.source.selection.materialVersionId',?) WHERE session_id=?",
        )
        .run(uid(999), f.master.sessionId),
    (f) =>
      f.db
        .prepare(
          "UPDATE private_learning_sessions SET payload=json_set(payload,'$.source.selection.questionIds[0]','WRONG') WHERE session_id=?",
        )
        .run(f.master.sessionId),
    (f) => f.putSession({ ...f.master, sessionId: uid(90), revision: uid(91) }),
    (f) => f.putSession({ ...f.drill, sessionId: uid(90), revision: uid(91) }),
  ]) {
    const f = fixture();
    try {
      change(f);
      const r = await performanceAcceptance(env, async () => response(f.row()));
      assert.equal(r.allPredicatesPass, false);
      assert.equal(r.code, "TARGET_NOT_UNIQUE_DETAILS_SKIPPED");
      assert.equal(r.totals, undefined);
      assert.equal(r.checks, undefined);
    } finally {
      f.db.close();
    }
  }
});

test("unknown calls, serial-number substitution, extra questions, excess reserve and altered audit source fail acceptance", async () => {
  for (const [options, check] of [
    [{ unknown: true }, "currentNativeCallsByStep"],
    [{ badCallAttempt: true }, "currentNativeCallsByStep"],
    [{ badCallOperation: true }, "currentNativeCallsByStep"],
    [{ extraQuestion: true }, "questionsAndPerCallBounded"],
    [{ overReserve: true }, "reservationsAndSettlementBounded"],
    [{ badAuditSource: true }, "exactNewQuestionAndSource"],
    [{ changedMastery: true }, "originalMasteryUnchanged"],
    [{ drillPromotes: true }, "originalMasteryUnchanged"],
    [{ badPoints: true }, "wontKnowPointsAndCorrectionRetained"],
  ]) {
    const f = fixture(options);
    try {
      const r = await performanceAcceptance(env, async () => response(f.row()));
      assert.equal(r.status, "success");
      assert.equal(r.allPredicatesPass, false);
      assert.equal(r.checks[check], false, check);
    } finally {
      f.db.close();
    }
  }
});

test("changing guided basis cannot borrow a matching unrelated grade", async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  f.db
    .prepare(
      "UPDATE private_learning_sessions SET payload=json_set(payload,'$.guided.basis.answerId',?) WHERE session_id=?",
    )
    .run(uid(999), f.drill.sessionId);
  const r = await performanceAcceptance(env, async () => response(f.row()));
  assert.equal(r.allPredicatesPass, false);
  assert.equal(r.checks.sourceAndBasisExact, false);
});

test("old UNKNOWN deletion, refund, settlement, reduced reservation or changed delivery cannot pass preservation", async () => {
  for (const change of [
    (f) =>
      f.db
        .prepare("DELETE FROM ai_daily_usage WHERE attempt_id=?")
        .run(uid(150)),
    (f) =>
      f.db
        .prepare(
          "UPDATE ai_daily_usage SET state='not_sent' WHERE attempt_id=?",
        )
        .run(uid(150)),
    (f) =>
      f.db
        .prepare(
          "UPDATE ai_daily_usage SET state='settled',charged_cost_micros=100 WHERE attempt_id=?",
        )
        .run(uid(150)),
    (f) =>
      f.db
        .prepare(
          "UPDATE ai_daily_usage SET reserved_cost_micros=999999 WHERE attempt_id=?",
        )
        .run(uid(150)),
    (f) =>
      f.db
        .prepare(
          "UPDATE private_learning_sessions SET payload=json_set(payload,'$.job.delivery','not_sent') WHERE session_id=?",
        )
        .run(fixedParams[8]),
  ]) {
    const f = fixture();
    try {
      change(f);
      const r = await performanceAcceptance(env, async () => response(f.row()));
      assert.equal(r.allPredicatesPass, false);
      assert.equal(r.checks.oldUnknownPreserved, false);
    } finally {
      f.db.close();
    }
  }
});

test("unfamiliar owner calls or usage inside the fixed window are visible even outside the selected source", async () => {
  for (const kind of ["call", "usage"]) {
    const f = fixture();
    try {
      const session = {
        ...f.master,
        sessionId: uid(700),
        revision: uid(701),
        source: {
          ...f.master.source,
          selection: {
            ...f.master.source.selection,
            materialVersionId: uid(702),
          },
        },
      };
      f.putSession(session);
      if (kind === "call")
        f.db
          .prepare("INSERT INTO private_learning_model_calls VALUES(?,?,?,?,?)")
          .run(
            uid(703),
            f.ownerId,
            session.sessionId,
            "unknown",
            JSON.stringify({
              version: 1,
              start: {
                attemptId: uid(703),
                operationId: uid(704),
                ownerId: f.ownerId,
                resource: { kind: "learning_session", id: session.sessionId },
                startedAt: fixedParams[2],
              },
              result: { outcome: "failed", billing: "unknown" },
            }),
          );
      else
        f.db
          .prepare(
            "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state,reserved_at) VALUES(?,'2026-10-17',?,'practice',?,1,1000000,'unknown',?)",
          )
          .run(uid(703), `native:${f.ownerId}`, "a".repeat(64), fixedParams[2]);
      const r = await performanceAcceptance(env, async () => response(f.row()));
      assert.equal(r.allPredicatesPass, false);
      assert.equal(r.checks.noUnfamiliarOwnerCalls, false);
      assert.equal(
        r.totals[
          kind === "call" ? "foreignWindowCallCount" : "foreignWindowUsageCount"
        ],
        1,
      );
    } finally {
      f.db.close();
    }
  }
});

test("one failed mastery call is a successful read, never a completed three-step acceptance", async (t) => {
  const f = fixture({ masteryOnly: true });
  t.after(() => f.db.close());
  const r = await performanceAcceptance(env, async () => response(f.row()));
  assert.equal(r.status, "success");
  assert.equal(r.allPredicatesPass, false);
  assert.equal(r.totals.modelCallCount, 1);
  assert.equal(r.totals.unknownCallCount, 1);
  assert.equal(r.totals.totalReservedMicros, 1000000);
  assert.equal(r.totals.settledCostMicros, null);
  assert.equal(r.checks.oldUnknownPreserved, true);
});

test("a failed business result can have reported settlement without an unknown money hold", async (t) => {
  const f = fixture({ masteryOnly: true });
  t.after(() => f.db.close());
  f.db
    .prepare(
      "UPDATE ai_daily_usage SET state='settled',charged_cost_micros=7034 WHERE attempt_id=?",
    )
    .run(uid(50));
  f.db
    .prepare(
      "UPDATE private_learning_model_calls SET state='complete',payload=json_set(payload,'$.result.outcome','failed','$.result.billing','reported','$.result.usage',json(?)) WHERE attempt_id=?",
    )
    .run(
      JSON.stringify({
        promptTokens: 10,
        completionTokens: 10,
        totalTokens: 20,
      }),
      uid(50),
    );
  const r = await performanceAcceptance(env, async () => response(f.row()));
  assert.equal(r.status, "success");
  assert.equal(r.allPredicatesPass, false);
  assert.equal(r.totals.masteryJobState, "unknown");
  assert.equal(r.totals.modelCallCount, 1);
  assert.equal(r.totals.failedCallCount, 1);
  assert.equal(r.totals.reportedCallCount, 1);
  assert.equal(r.totals.settledCostMicros, 7034);
  assert.equal(r.totals.unknownUsageCount, 0);
  assert.equal(r.totals.heldUsageCount, 0);
  assert.equal(r.totals.oldUnknownReservedMicros, 2000000);
  assert.equal(r.checks.oldUnknownPreserved, true);
});

test("scope mismatch causes zero network; permission refusal stops after one request without reading its body", async () => {
  for (const key of Object.keys(env)) {
    const r = await performanceAcceptance({ ...env, [key]: "" }, () =>
      assert.fail("network"),
    );
    assert.equal(r.code, "RUNNER_SCOPE_REQUIRED");
    assert.equal(r.queryCount, 0);
  }
  for (const status of [401, 403, 500]) {
    let count = 0;
    const r = await performanceAcceptance(env, async () => {
      count++;
      return {
        status,
        ok: false,
        json() {
          assert.fail("private body");
        },
      };
    });
    assert.equal(count, 1);
    assert.equal(r.code, status === 500 ? "HTTP_ERROR" : "PERMISSION_DENIED");
  }
});

test("HTTP 400 exposes only numeric codes and fixed classification buckets without retry or private error text", async () => {
  const messages = [
    ["bind", "Wrong number of bindings: PRIVATE_TOKEN SELECT PRIVATE_SQL"],
    ["schema", "no such table: PRIVATE_BODY"],
    ["syntax", "near PRIVATE_SQL: syntax error"],
    ["complexity", "too many references to PRIVATE_SQL"],
    ["permission", "not authorized PRIVATE_TOKEN"],
    ["other", "PRIVATE_UNRECOGNIZED_ERROR"],
  ];
  for (const [bucket, message] of messages) {
    let calls = 0,
      bodyReads = 0;
    const r = await performanceAcceptance(env, async () => {
      calls++;
      return {
        status: 400,
        ok: false,
        json: async () => {
          bodyReads++;
          return {
            success: false,
            errors: [{ code: 7500, message, privateBody: "PRIVATE_BODY" }],
            headers: { Authorization: "PRIVATE_TOKEN" },
            sql: acceptanceSql,
          };
        },
      };
    });
    assert.equal(calls, 1);
    assert.equal(bodyReads, 1);
    assert.equal(r.queryCount, 1);
    assert.equal(r.code, "HTTP_ERROR");
    assert.equal(r.httpStatus, 400);
    assert.deepEqual(r.queryError, {
      bodyState: "parsed",
      numericCodes: [7500],
      buckets: { [bucket]: 1 },
    });
    for (const secret of [
      "PRIVATE_",
      acceptanceSql,
      env.CLOUDFLARE_API_TOKEN,
      ...fixedParams,
    ])
      assert.equal(JSON.stringify(r).includes(secret), false);
  }
});

test("HTTP 400 malformed error bodies cannot add strings, unsafe codes or unbounded buckets", async () => {
  for (const errors of [
    [{ code: "PRIVATE_CODE", message: "PRIVATE_MESSAGE" }],
    [
      { code: -1 },
      { code: 1.5 },
      { code: Number.MAX_SAFE_INTEGER },
      { code: 7500, message: "X".repeat(8193) },
    ],
    [],
    Array.from({ length: 21 }, () => ({
      code: 7500,
      message: "PRIVATE_MESSAGE",
    })),
  ]) {
    const r = await performanceAcceptance(env, async () => ({
      status: 400,
      ok: false,
      json: async () => ({ errors, PRIVATE_FIELD: "PRIVATE_BODY" }),
    }));
    assert.equal(r.code, "HTTP_ERROR");
    assert.equal(r.queryError.numericCodes.every(Number.isSafeInteger), true);
    assert.equal(
      Object.keys(r.queryError.buckets).every((k) =>
        [
          "bind",
          "schema",
          "syntax",
          "complexity",
          "permission",
          "other",
        ].includes(k),
      ),
      true,
    );
    assert.equal(JSON.stringify(r).includes("PRIVATE_"), false);
  }
  const r = await performanceAcceptance(env, async () => ({
    status: 400,
    ok: false,
    json: async () => {
      throw Error("PRIVATE_TOKEN");
    },
  }));
  assert.deepEqual(r.queryError, {
    bodyState: "unavailable",
    numericCodes: [],
    buckets: { other: 1 },
  });
  assert.equal(JSON.stringify(r).includes("PRIVATE_"), false);
});

test("strict output rejects unfamiliar columns, missing/new unsafe counters and unconfirmed writes", async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const withoutKey = f.row();
  delete withoutKey.masteryModelCallCount;
  for (const row of [
    { ...f.row(), privateField: "PRIVATE_BODY" },
    { ...f.row(), oldUnknownReservedMicros: -1 },
    { ...f.row(), executionState: "PRIVATE_STATE" },
    { ...f.row(), foreignWindowCallCount: Number.MAX_SAFE_INTEGER + 1 },
    { ...f.row(), masteryDurationMs: -1 },
    withoutKey,
  ]) {
    const r = await performanceAcceptance(env, async () => response(row));
    assert.equal(r.code, "STRUCTURE_INVALID");
    assert.equal(JSON.stringify(r).includes("PRIVATE_"), false);
  }
  for (const meta of [
    { rows_written: 1, changed_db: true },
    { rows_written: 0 },
    {},
  ]) {
    const r = await performanceAcceptance(env, async () =>
      response(f.row(), meta),
    );
    assert.equal(r.code, "READ_ONLY_UNCONFIRMED");
  }
  for (const variant of ["results", "row"]) {
    const r = await performanceAcceptance(env, async () => ({
      status: 200,
      ok: true,
      json: async () => ({
        success: true,
        result:
          variant === "results"
            ? [
                {
                  success: true,
                  meta: { rows_written: 0, changed_db: false },
                  results: [f.row()],
                },
                {
                  success: true,
                  meta: { rows_written: 0, changed_db: false },
                  results: [{ secret: "PRIVATE_BODY" }],
                },
              ]
            : [
                {
                  success: true,
                  meta: { rows_written: 0, changed_db: false },
                  results: [f.row(), { secret: "PRIVATE_BODY" }],
                },
              ],
      }),
    }));
    assert.equal(
      r.code,
      variant === "results" ? "QUERY_REJECTED" : "STRUCTURE_INVALID",
    );
    assert.equal(r.totals, undefined);
    assert.equal(JSON.stringify(r).includes("PRIVATE_"), false);
  }
});

test("large unrelated cumulative totals remain reported without resurrecting superseded global caps", async () => {
  for (const [day, purpose] of [
    ["2026-10-17", "upload"],
    ["2026-10-17", "practice"],
    ["2026-10-16", "upload"],
  ]) {
    const f = fixture();
    try {
      f.db
        .prepare(
          "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state) VALUES (?,?,'legacy:admin',?,?,0,200000000,'unknown')",
        )
        .run(uid(800), day, purpose, "d".repeat(64));
      const r = await performanceAcceptance(env, async () => response(f.row()));
      assert.equal(r.allPredicatesPass, true);
      assert.equal(r.checks.temporaryCumulativeWaiver, true);
      assert.equal(r.totals.monthlyCommittedMicros, 202000300);
      assert.equal(r.totals.totalReservedMicros, 3000000);
      assert.equal(r.totals.oldUnknownReservedMicros, 2000000);
    } finally {
      f.db.close();
    }
  }
});
