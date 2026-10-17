import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  acceptanceSql,
  fixedParams,
  guidedAcceptance,
} from "./diagnose-guided-acceptance-20261017.mjs";
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/codex/diagnose-intake-quota-20261017",
  DIAGNOSTIC_MODE: "guided-acceptance",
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
    masteryId = uid(3),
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
    questionId: "synthetic",
    text: "PRIVATE_ORIGINAL_WRONG",
    savedAt: fixedParams[2],
    grade: { verdict: "incorrect" },
  };
  const first = {
    answerId: uid(6),
    questionId: "synthetic",
    text: "不会",
    savedAt: fixedParams[2],
    grade: { verdict: "incorrect", keyPoints: ["PRIVATE_SYNTHETIC_POINT"] },
  };
  const second = {
    answerId: uid(7),
    questionId: "synthetic",
    text: "PRIVATE_CORRECTIVE_TEXT",
    savedAt: fixedParams[2],
    grade: { verdict: "correct", keyPoints: ["PRIVATE_SYNTHETIC_POINT"] },
  };
  if (options.badPoints)
    first.grade.keyPoints = [{ secret: "PRIVATE_BAD_POINT" }];
  const source = { selection: { materialVersionId: versionId } };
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
  return {
    db,
    ownerId,
    master,
    drill,
    putSession,
    row: () => ({ ...db.prepare(acceptanceSql).get(...fixedParams) }),
  };
}
test("fixed single SELECT compiles against actual learning/ledger DDL and proves complete synthetic correction audit", async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  let calls = 0;
  const result = await guidedAcceptance(env, async (url, options) => {
    calls++;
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
  assert.equal(calls, 1);
  assert.equal(result.status, "success");
  assert.equal(result.allPredicatesPass, true);
  assert.equal(result.totals.modelCallCount, 3);
  assert.equal(result.totals.modelDurationMsTotal, 3900);
  assert.equal(result.totals.totalReservedMicros, 3000000);
  assert.equal(result.totals.settledCostMicros, 300);
  assert.deepEqual(result.readOnly, { rowsWritten: 0, changedDb: false });
  const output = JSON.stringify(result);
  for (const secret of [
    "PRIVATE_",
    fixedParams[0],
    fixedParams[1],
    f.ownerId,
    f.master.sessionId,
    f.drill.sessionId,
    acceptanceSql,
  ])
    assert.equal(output.includes(secret), false);
});
test("wrong owner, source, time, duplicate mastery or duplicate drill fails closed without details", async (t) => {
  for (const change of [
    (f) => f.db.prepare("UPDATE auth_users SET username='other'").run(),
    (f) =>
      f.db
        .prepare("UPDATE material_versions SET server_hash=?")
        .run("b".repeat(64)),
    (f) =>
      f.db
        .prepare(
          "UPDATE private_learning_sessions SET created_at='2026-10-17T07:59:00.000Z',payload=json_set(payload,'$.createdAt','2026-10-17T07:59:00.000Z')",
        )
        .run(),
    (f) => f.putSession({ ...f.master, sessionId: uid(90), revision: uid(91) }),
    (f) => f.putSession({ ...f.drill, sessionId: uid(90), revision: uid(91) }),
  ]) {
    const f = fixture();
    try {
      change(f);
      const r = await guidedAcceptance(env, async () => response(f.row()));
      assert.equal(r.code, "TARGET_NOT_UNIQUE_DETAILS_SKIPPED");
      assert.equal(r.allPredicatesPass, false);
      assert.equal(r.totals, undefined);
      assert.equal(r.checks, undefined);
    } finally {
      f.db.close();
    }
  }
});
test("unrelated account, other source and pre-window sessions never change acceptance totals", async (t) => {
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
    createdAt: "2026-10-17T07:59:59.999Z",
  });
  f.putSession({
    ...f.master,
    sessionId: uid(100),
    revision: uid(101),
    source: { selection: { materialVersionId: uid(102) } },
  });
  assert.deepEqual(f.row(), before);
});
test("mastery mutation, drill promotion, malformed points, unknown model result or excessive reserve cannot pass", async () => {
  for (const [options, check] of [
    [{ changedMastery: true }, "originalMasteryUnchanged"],
    [{ drillPromotes: true }, "originalMasteryUnchanged"],
    [{ badPoints: true }, "wontKnowPointsAndCorrectionRetained"],
    [{ unknown: true }, "exactlyThreeSuccessfulCalls"],
    [{ overReserve: true }, "reservationsAndSettlementBounded"],
  ]) {
    const f = fixture(options);
    try {
      const r = await guidedAcceptance(env, async () => response(f.row()));
      assert.equal(r.status, "success");
      assert.equal(r.allPredicatesPass, false);
      assert.equal(r.checks[check], false);
    } finally {
      f.db.close();
    }
  }
});
test("scope failures never use network; permission error stops after one request without body inspection", async () => {
  for (const key of Object.keys(env)) {
    const r = await guidedAcceptance({ ...env, [key]: "" }, () =>
      assert.fail("unexpected network"),
    );
    assert.equal(r.code, "RUNNER_SCOPE_REQUIRED");
    assert.equal(r.queryCount, 0);
  }
  for (const status of [401, 403]) {
    let count = 0;
    const r = await guidedAcceptance(env, async () => {
      count++;
      return {
        status,
        ok: false,
        json() {
          assert.fail("private error body");
        },
      };
    });
    assert.equal(count, 1);
    assert.equal(r.code, "PERMISSION_DENIED");
  }
});
test("unconfirmed writes, unknown columns, unsafe status or leaked body are rejected without serialization", async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  for (const meta of [
    { rows_written: 1, changed_db: true },
    { rows_written: 0 },
    {},
  ]) {
    const r = await guidedAcceptance(env, async () => response(f.row(), meta));
    assert.equal(r.code, "READ_ONLY_UNCONFIRMED");
    assert.equal(r.totals, undefined);
  }
  for (const row of [
    { ...f.row(), privateField: "PRIVATE_DATA" },
    { ...f.row(), guidedState: "PRIVATE_STATUS" },
    { ...f.row(), settledCostMicros: -1 },
  ]) {
    const r = await guidedAcceptance(env, async () => response(row));
    assert.equal(r.code, "STRUCTURE_INVALID");
    assert.equal(JSON.stringify(r).includes("PRIVATE_"), false);
  }
  const r = await guidedAcceptance(env, async () => {
    throw new Error("PRIVATE_NETWORK_BODY");
  });
  assert.equal(r.code, "REQUEST_UNAVAILABLE");
  assert.equal(JSON.stringify(r).includes("PRIVATE_"), false);
});

test("partial mastery-only possibly-sent timeout remains visible and never passes acceptance", async (t) => {
  const f = fixture({ masteryOnly: true });
  t.after(() => f.db.close());
  const r = await guidedAcceptance(env, async () => response(f.row()));
  assert.equal(r.status, "success");
  assert.equal(r.code, "FIXED_GUIDED_ACCEPTANCE_READ");
  assert.equal(r.allPredicatesPass, false);
  assert.equal(r.totals.masterySessionCount, 1);
  assert.equal(r.totals.drillSessionCount, 0);
  assert.equal(r.totals.masteryJobState, "unknown");
  assert.equal(r.totals.masteryJobDelivery, "possibly_sent");
  assert.equal(r.totals.modelCallCount, 1);
  assert.equal(r.totals.unknownCallCount, 1);
  assert.equal(r.totals.unknownBillingCallCount, 1);
  assert.equal(r.totals.timeoutCallCount, 1);
  assert.equal(r.totals.modelDurationMsTotal, 185700);
  assert.equal(r.totals.sentUsageCount, 1);
  assert.equal(r.totals.unknownUsageCount, 1);
  assert.equal(r.totals.totalReservedMicros, 1000000);
  assert.equal(r.totals.settledCostMicros, null);
  assert.equal(r.totals.originalGradeAuditCount, 0);
  assert.equal(r.totals.originalIncorrectCount, 0);
  assert.equal(JSON.stringify(r).includes("PRIVATE_"), false);
});
test("partial confirmed not-sent differs from unknown and reservation without model ledger is retained", async () => {
  for (const options of [
    { masteryOnly: true, notSent: true },
    { masteryOnly: true, noModelRow: true },
  ]) {
    const f = fixture(options);
    try {
      const r = await guidedAcceptance(env, async () => response(f.row()));
      assert.equal(r.status, "success");
      assert.equal(r.allPredicatesPass, false);
      assert.equal(r.totals.usageRecordCount, 1);
      assert.equal(r.totals.sentUsageCount, 0);
      assert.equal(r.totals.totalReservedMicros, 1000000);
      assert.equal(r.totals.settledCostMicros, null);
      if (options.notSent) {
        assert.equal(r.totals.notSentCallCount, 1);
        assert.equal(r.totals.notSentUsageCount, 1);
        assert.equal(r.totals.masteryJobDelivery, "not_sent");
      } else {
        assert.equal(r.totals.modelCallCount, 0);
        assert.equal(r.totals.reservedUsageCount, 1);
        assert.equal(r.totals.heldUsageCount, 1);
        assert.equal(r.totals.modelDurationMsTotal, null);
      }
    } finally {
      f.db.close();
    }
  }
});
test("CLI read success is distinct from final acceptance predicates", () => {
  const source = fs.readFileSync(
    new URL("./diagnose-guided-acceptance-20261017.mjs", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /if \(report.status !== "success"\) process.exitCode = 1;/,
  );
  assert.doesNotMatch(
    source,
    /if \(report.status !== "success" \|\| !report.allPredicatesPass\)/,
  );
});

function putExecution(f, overrides = {}) {
  const startedAt = "2026-10-17T08:00:30.000Z",
    finishedAt = "2026-10-17T08:01:29.316Z",
    updatedAt = "2026-10-17T08:01:55.216Z";
  const value = {
    state: "unknown",
    attemptId: uid(50),
    failurePhase: "send_authorization",
    start: {
      attemptId: uid(50),
      operationId: uid(160),
      ownerId: f.ownerId,
      resource: { kind: "learning_session", id: f.master.sessionId },
      startedAt,
    },
    result: {
      finishedAt,
      durationMs: 59316,
      outcome: "failed",
      code: "UNAVAILABLE",
      billing: "unknown",
      usage: null,
      providerRequestId: null,
    },
    ...overrides,
  };
  f.db
    .prepare("INSERT INTO workbench_snapshot VALUES (?,?)")
    .run(
      `stage2-budget:execution.${f.ownerId}.${uid(160)}`,
      JSON.stringify(value),
    );
  f.db.prepare("UPDATE ai_daily_usage SET reserved_at=?").run(fixedParams[2]);
  f.db
    .prepare(
      "UPDATE private_learning_sessions SET updated_at=?,payload=json_set(payload,'$.updatedAt',?) WHERE session_id=?",
    )
    .run(updatedAt, updatedAt, f.master.sessionId);
}
test("fixed exact execution key exposes pre-send failure phase and timing without provider contents", async (t) => {
  const f = fixture({ masteryOnly: true });
  t.after(() => f.db.close());
  putExecution(f);
  const r = await guidedAcceptance(env, async () => response(f.row()));
  assert.equal(r.status, "success");
  assert.equal(r.allPredicatesPass, false);
  const v = r.totals;
  assert.equal(v.executionRecordCount, 1);
  assert.equal(v.executionIdentityMatchCount, 1);
  assert.equal(v.executionState, "unknown");
  assert.equal(v.executionFailurePhase, "send_authorization");
  assert.equal(v.executionOutcome, "failed");
  assert.equal(v.executionCode, "UNAVAILABLE");
  assert.equal(v.executionBilling, "unknown");
  assert.equal(v.executionDurationMs, 59316);
  assert.equal(v.executionFinishAfterStartMs, 59316);
  assert.equal(v.executionStartAfterReserveMs, 30000);
  assert.equal(v.sessionUpdatedAfterExecutionMs, 25900);
  assert.equal(v.executionReceiptPresentCount, 0);
  assert.equal(v.executionCapturePresentCount, 0);
  assert.equal(v.executionUsagePresentCount, 0);
  assert.equal(v.executionProviderRequestIdPresentCount, 0);
  assert.equal(v.executionProviderHttpStatus, null);
  assert.equal(JSON.stringify(r).includes(f.ownerId), false);
  assert.equal(JSON.stringify(r).includes("2026-10-17T08:"), false);
});
test("bounded provider metadata and presence flags redact receipt, usage, request IDs and unknown phase/code", async (t) => {
  const f = fixture({ masteryOnly: true });
  t.after(() => f.db.close());
  putExecution(f, {
    failurePhase: "PRIVATE_UNRECOGNIZED_PHASE",
    receipt: {
      capture: {
        rawResponse: "PRIVATE_PROVIDER_BODY",
        providerRequestId: "PRIVATE_RECEIPT_ID",
      },
    },
    result: {
      finishedAt: "2026-10-17T08:01:29.316Z",
      durationMs: 59316,
      outcome: "failed",
      code: "PRIVATE_CODE",
      billing: "unknown",
      usage: { privateTokens: "PRIVATE_USAGE" },
      providerRequestId: "PRIVATE_REQUEST_ID",
      providerHttpStatus: 503,
    },
  });
  const r = await guidedAcceptance(env, async () => response(f.row()));
  const v = r.totals;
  assert.equal(v.executionFailurePhase, "unrecognized");
  assert.equal(v.executionCode, "unrecognized");
  assert.equal(v.executionProviderHttpStatus, 503);
  for (const k of [
    "executionReceiptPresentCount",
    "executionCapturePresentCount",
    "executionUsagePresentCount",
    "executionProviderRequestIdPresentCount",
  ])
    assert.equal(v[k], 1);
  assert.equal(JSON.stringify(r).includes("PRIVATE_"), false);
  f.db
    .prepare("UPDATE workbench_snapshot SET id=?")
    .run(`stage2-budget:execution.${uid(900)}.${uid(160)}`);
  const other = await guidedAcceptance(env, async () => response(f.row()));
  assert.equal(other.totals.executionRecordCount, 0);
  assert.equal(other.totals.executionState, "none");
});
