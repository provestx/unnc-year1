import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  acceptanceSql,
  fixedParams,
  targetBinding,
  guidedRetest,
} from "./diagnose-guided-retest-20261017.mjs";
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/codex/diagnose-intake-quota-20261017",
  DIAGNOSTIC_MODE: "guided-retest",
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
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT);
    CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT);
    CREATE TABLE material_versions(version_id TEXT,server_hash TEXT);
    CREATE TABLE material_upload_receipts(version_id TEXT,owner_id TEXT,committed_at TEXT,revoked_at TEXT);`);
  db.exec(ddl("0009-private-learning.sql"));
  db.exec(ddl("0012-ai-daily-usage.sql"));
  const ownerId = uid(1),
    versionId = uid(2),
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
    job: { state: "complete" },
    state: "active",
    createdAt: fixedParams[2],
    updatedAt: fixedParams[2],
  };
  const drill = {
    ...master,
    sessionId: drillId,
    revision: uid(31),
    mode: "drill",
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
      ownerId,
      resource: { kind: "learning_session", id: sessionId },
    };
    const result = options.masteryOnly
      ? {
          outcome: "timeout",
          durationMs: 185700,
          billing: options.notSent ? "not_sent" : "unknown",
        }
      : { outcome: "succeeded", durationMs: 1200 + n * 100 };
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
      `INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state,sent_at)
      VALUES (?,'2026-10-17',?,'practice',?,1,?,?,?,?)`,
    ).run(
      attemptId,
      `native:${ownerId}`,
      "a".repeat(64),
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
    row: () => ({ ...db.prepare(acceptanceSql).get(...fixedParams) }),
  };
}

test("new fixed window/session/question SELECT compiles against real DDL and excludes the preserved old unknown", async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  let count = 0;
  const r = await guidedRetest(env, async (url, options) => {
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
  assert.equal(r.status, "success");
  assert.equal(r.code, "FIXED_GUIDED_TEMP13_ACCEPTANCE_READ");
  assert.equal(r.allPredicatesPass, true);
  assert.equal(r.totals.modelCallCount, 3);
  assert.equal(r.totals.modelDurationMsTotal, 3900);
  assert.equal(r.totals.totalReservedMicros, 3000000);
  assert.equal(r.totals.settledCostMicros, 300);
  assert.equal(r.totals.oldUnknownCallCount, 2);
  assert.equal(r.totals.oldUnknownReservedMicros, 2000000);
  assert.equal(r.totals.dailyCommittedMicros, 2000300);
  assert.deepEqual(r.readOnly, { rowsWritten: 0, changedDb: false });
  for (const secret of [
    "PRIVATE_",
    ...fixedParams,
    f.ownerId,
    f.master.sessionId,
    f.drill.sessionId,
    acceptanceSql,
  ])
    assert.equal(JSON.stringify(r).includes(secret), false);
});
test("missing/wrong owner source time, duplicate mastery/drill or wrong exact target fails closed", async () => {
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
          "2026-10-17T13:09:59.999Z",
          "2026-10-17T13:09:59.999Z",
          f.master.sessionId,
        ),
    (f) =>
      f.db
        .prepare(
          "UPDATE private_learning_sessions SET payload=json_set(payload,'$.source.fingerprint',?) WHERE session_id=?",
        )
        .run("f".repeat(64), f.master.sessionId),
    (f) => f.putSession({ ...f.master, sessionId: uid(90), revision: uid(91) }),
    (f) => f.putSession({ ...f.drill, sessionId: uid(90), revision: uid(91) }),
    (f) =>
      f.db
        .prepare(
          "UPDATE private_learning_sessions SET payload=json_set(payload,'$.source.selection.questionIds[0]','WRONG') WHERE session_id=?",
        )
        .run(f.master.sessionId),
  ]) {
    const f = fixture();
    try {
      change(f);
      const r = await guidedRetest(env, async () => response(f.row()));
      assert.equal(r.code, "TARGET_NOT_UNIQUE_DETAILS_SKIPPED");
      assert.equal(r.allPredicatesPass, false);
      assert.equal(r.totals, undefined);
      assert.equal(r.checks, undefined);
    } finally {
      f.db.close();
    }
  }
});
test("new and old boundary instants stay separate; unrelated account/source never enters either aggregate", async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const before = f.row();
  f.db.prepare("INSERT INTO auth_users VALUES (?,?)").run(uid(95), "other");
  f.putSession({
    ...f.master,
    ownerId: uid(95),
    sessionId: uid(96),
    revision: uid(97),
  });
  f.putSession({
    ...f.master,
    sessionId: uid(98),
    revision: uid(99),
    createdAt: "2026-10-17T13:09:59.999Z",
  });
  f.putSession({
    ...f.master,
    sessionId: uid(100),
    revision: uid(101),
    source: { selection: { materialVersionId: uid(102) } },
  });
  assert.deepEqual(f.row(), before);
  assert.equal(fixedParams[2], "2026-10-17T13:10:00.000Z");
  assert.equal(fixedParams[5], fixedParams[2]);
});
test("unknown result, excess reserve, guided mastery mutation or malformed points cannot pass", async () => {
  for (const [options, check] of [
    [{ unknown: true }, "exactlyThreeSuccessfulCalls"],
    [{ overReserve: true }, "reservationsAndSettlementBounded"],
    [{ changedMastery: true }, "originalMasteryUnchanged"],
    [{ drillPromotes: true }, "originalMasteryUnchanged"],
    [{ badPoints: true }, "wontKnowPointsAndCorrectionRetained"],
  ]) {
    const f = fixture(options);
    try {
      const r = await guidedRetest(env, async () => response(f.row()));
      assert.equal(r.status, "success");
      assert.equal(r.allPredicatesPass, false);
      assert.equal(r.checks[check], false);
    } finally {
      f.db.close();
    }
  }
});
test("old unknown deletion/refund/settlement or identity mismatch is visible and cannot pass preservation", async () => {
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
      const r = await guidedRetest(env, async () => response(f.row()));
      assert.equal(r.allPredicatesPass, false);
      assert.equal(r.checks.oldUnknownPreserved, false);
    } finally {
      f.db.close();
    }
  }
});
test("one new mastery timeout remains diagnostic success, fails acceptance and retains separate reservations", async (t) => {
  const f = fixture({ masteryOnly: true });
  t.after(() => f.db.close());
  const r = await guidedRetest(env, async () => response(f.row()));
  assert.equal(r.status, "success");
  assert.equal(r.allPredicatesPass, false);
  assert.equal(r.totals.masterySessionCount, 1);
  assert.equal(r.totals.drillSessionCount, 0);
  assert.equal(r.totals.modelCallCount, 1);
  assert.equal(r.totals.unknownCallCount, 1);
  assert.equal(r.totals.totalReservedMicros, 1000000);
  assert.equal(r.totals.settledCostMicros, null);
  assert.equal(r.totals.oldUnknownReservedMicros, 2000000);
  assert.equal(r.checks.oldUnknownPreserved, true);
});
test("scope failures avoid network; permission error stops once without body; no retry", async () => {
  for (const key of Object.keys(env)) {
    const r = await guidedRetest({ ...env, [key]: "" }, () =>
      assert.fail("network"),
    );
    assert.equal(r.code, "RUNNER_SCOPE_REQUIRED");
    assert.equal(r.queryCount, 0);
  }
  for (const status of [401, 403]) {
    let count = 0;
    const r = await guidedRetest(env, async () => {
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
    assert.equal(r.code, "PERMISSION_DENIED");
  }
});
test("unknown columns, unsafe counters, unconfirmed writes and multiple results are rejected", async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  for (const row of [
    { ...f.row(), privateField: "PRIVATE_BODY" },
    { ...f.row(), oldUnknownReservedMicros: -1 },
    { ...f.row(), executionState: "PRIVATE_STATE" },
  ]) {
    const r = await guidedRetest(env, async () => response(row));
    assert.equal(r.code, "STRUCTURE_INVALID");
    assert.equal(JSON.stringify(r).includes("PRIVATE_"), false);
  }
  for (const meta of [
    { rows_written: 1, changed_db: true },
    { rows_written: 0 },
    {},
  ]) {
    const r = await guidedRetest(env, async () => response(f.row(), meta));
    assert.equal(r.code, "READ_ONLY_UNCONFIRMED");
  }
  const r = await guidedRetest(env, async () => ({
    status: 200,
    ok: true,
    json: async () => ({
      success: true,
      result: [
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
      ],
    }),
  }));
  assert.equal(r.code, "QUERY_REJECTED");
  assert.equal(r.totals, undefined);
});

test("temporary 13 ceiling applies only to this historical acceptance cohort and keeps month/practice bounds", async () => {
  for (const [additional, day, purpose, expected] of [
    [10000000, "2026-10-17", "upload", true],
    [11000000, "2026-10-17", "upload", false],
    [5000000, "2026-10-17", "practice", false],
    [100000000, "2026-10-16", "upload", false],
  ]) {
    const f = fixture();
    try {
      f.db
        .prepare(
          `INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state)
        VALUES (?,?,'legacy:admin',?,?,0,?,NULL,'unknown')`,
        )
        .run(uid(700), day, purpose, "d".repeat(64), additional);
      const r = await guidedRetest(env, async () => response(f.row()));
      assert.equal(r.scope, "fixed-guided-temp13-acceptance-20261017");
      assert.equal(r.checks.platformLimitsPreserved, expected);
      assert.equal(r.allPredicatesPass, expected);
      assert.equal(r.checks.oldUnknownPreserved, true);
      assert.equal(
        r.semantics.currentConfiguredLimitMustBeReadSeparately,
        true,
      );
      assert.equal(
        r.semantics.temporary13CeilingIsHistoricalAcceptanceBoundary,
        true,
      );
    } finally {
      f.db.close();
    }
  }
});
test("preflight timeout and permit expiry remain distinct safe phases; unknown phases cannot leak", async () => {
  for (const phase of [
    "preflight_timeout",
    "permit_expiry",
    "PRIVATE_UNKNOWN_PHASE",
  ]) {
    const f = fixture({ masteryOnly: true });
    try {
      f.db
        .prepare("INSERT INTO workbench_snapshot VALUES (?,?)")
        .run(
          `stage2-budget:execution.${f.ownerId}.${uid(160)}`,
          JSON.stringify({
            state: "unknown",
            attemptId: uid(50),
            failurePhase: phase,
            start: {
              attemptId: uid(50),
              operationId: uid(160),
              ownerId: f.ownerId,
              resource: { kind: "learning_session", id: f.master.sessionId },
            },
            result: {
              outcome: "failed",
              code: "UNAVAILABLE",
              billing: "unknown",
              durationMs: 75000,
            },
          }),
        );
      const r = await guidedRetest(env, async () => response(f.row()));
      assert.equal(r.status, "success");
      assert.equal(
        r.totals.executionFailurePhase,
        phase.startsWith("PRIVATE_") ? "unrecognized" : phase,
      );
      assert.equal(r.allPredicatesPass, false);
      assert.equal(r.totals.oldUnknownReservedMicros, 2000000);
      assert.equal(JSON.stringify(r).includes("PRIVATE_"), false);
    } finally {
      f.db.close();
    }
  }
});
