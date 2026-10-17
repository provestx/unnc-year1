// Local SQLite migrations and synthetic private rows only; fetch is always mocked.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  receiptProofSql,
  fixedReceiptParams,
  receiptTargetBinding,
  fixedReceiptProof,
} from "./diagnose-fixed-receipt-proof-20261017.mjs";

const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/codex/diagnose-intake-quota-20261017",
  DIAGNOSTIC_MODE: "fixed-receipt-proof",
  RUNNER_TEMP: "/tmp/local-only",
  CLOUDFLARE_API_TOKEN: "PRIVATE_LOCAL_ONLY",
};
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ddl = (name) =>
  fs.readFileSync(
    new URL(
      `../../90-System/workbench/cloud/migrations/${name}`,
      import.meta.url,
    ),
    "utf8",
  );
const response = (row, meta = { rows_written: 0, changed_db: false }) => ({
  status: 200,
  ok: true,
  json: async () => ({
    success: true,
    result: [{ success: true, meta, results: [row] }],
  }),
});

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT);
    CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT);
    CREATE TABLE material_versions(version_id TEXT,server_hash TEXT);
    CREATE TABLE material_upload_receipts(version_id TEXT,owner_id TEXT,committed_at TEXT,revoked_at TEXT);`);
  for (const name of ["0009-private-learning.sql", "0012-ai-daily-usage.sql"])
    db.exec(ddl(name));
  const [
    sessionId,
    username,
    versionId,
    sourceHash,
    createdAt,
    fingerprint,
    questionId,
    attemptId,
    operationId,
    oldSince,
    ,
    firstOld,
    secondOld,
    oldVersionId,
    domainRequestHash,
  ] = fixedReceiptParams;
  const ownerId = uid(1);
  db.prepare("INSERT INTO auth_users VALUES(?,?)").run(ownerId, username);
  db.prepare("INSERT INTO material_versions VALUES(?,?)").run(
    versionId,
    sourceHash,
  );
  db.prepare("INSERT INTO material_upload_receipts VALUES(?,?,?,NULL)").run(
    versionId,
    ownerId,
    createdAt,
  );
  const source = {
    selection: { materialVersionId: versionId, questionIds: [questionId] },
    fingerprint,
    questions: [
      {
        questionId,
        prompt: "PRIVATE_QUESTION",
        sourceText: [{ text: "PRIVATE_SOURCE_TEXT" }],
      },
    ],
  };
  const session = {
    ownerId,
    sessionId,
    revision: uid(10),
    state: "active",
    mode: "mastery",
    source,
    createdAt,
    updatedAt: createdAt,
    answers: [
      {
        answerId: uid(11),
        questionId,
        text: "PRIVATE_SAVED_ANSWER",
        grade: null,
      },
    ],
    job: {
      state: "unknown",
      attemptId,
      operationId,
      requestHash: domainRequestHash,
      delivery: "possibly_sent",
    },
  };
  const putSession = (s) =>
    db
      .prepare("INSERT INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)")
      .run(
        s.ownerId,
        s.sessionId,
        s.revision,
        s.state,
        s.createdAt,
        s.updatedAt,
        JSON.stringify(s),
      );
  putSession(session);
  const start = {
    attemptId,
    operationId,
    ownerId,
    resource: { kind: "learning_session", id: sessionId },
    startedAt: createdAt,
    payloadHash: domainRequestHash,
  };
  const result = {
    outcome: "succeeded",
    code: null,
    billing: "reported",
    durationMs: 1000,
    finishedAt: new Date(Date.parse(createdAt) + 1000).toISOString(),
    usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
  };
  db.prepare("INSERT INTO private_learning_model_calls VALUES(?,?,?,?,?)").run(
    attemptId,
    ownerId,
    sessionId,
    "complete",
    JSON.stringify({ version: 1, start, result }),
  );
  db.prepare(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state,reserved_at,sent_at) VALUES(?,'2026-10-17',?,'practice',?,1,1000000,7034,'settled',?,?)",
  ).run(attemptId, `native:${ownerId}`, "a".repeat(64), createdAt, createdAt);
  const execution = {
    attemptId,
    // Prepared transport hash differs from the learning-domain request hash.
    requestHash: "b".repeat(64),
    state: "complete",
    start,
    result,
    receipt: {
      output: { text: "PRIVATE_MODEL_OUTPUT" },
      capture: {
        rawResponse: "PRIVATE_PROVIDER_BODY",
        providerRequestId: "PRIVATE_PROVIDER_ID",
        chargedCostMicros: 7034,
      },
    },
  };
  db.prepare("INSERT INTO workbench_snapshot VALUES(?,?)").run(
    `stage2-budget:execution.${ownerId}.${operationId}`,
    JSON.stringify(execution),
  );
  for (const [index, oldId] of [firstOld, secondOld].entries()) {
    const oldAttempt = uid(100 + index),
      oldOperation = uid(110 + index);
    const old = {
      ...session,
      sessionId: oldId,
      revision: uid(120 + index),
      createdAt: oldSince,
      updatedAt: oldSince,
      source: {
        ...source,
        selection: { ...source.selection, materialVersionId: oldVersionId },
      },
      job: {
        state: "unknown",
        attemptId: oldAttempt,
        operationId: oldOperation,
        delivery: "possibly_sent",
      },
    };
    putSession(old);
    db.prepare(
      "INSERT INTO private_learning_model_calls VALUES(?,?,?,?,?)",
    ).run(
      oldAttempt,
      ownerId,
      oldId,
      "unknown",
      JSON.stringify({
        version: 1,
        start: {
          attemptId: oldAttempt,
          operationId: oldOperation,
          ownerId,
          resource: { kind: "learning_session", id: oldId },
          startedAt: oldSince,
        },
        result: { outcome: "failed", billing: "unknown" },
      }),
    );
    db.prepare(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state,reserved_at,sent_at) VALUES(?,'2026-10-17',?,'practice',?,1,1000000,'unknown',?,?)",
    ).run(oldAttempt, `native:${ownerId}`, "a".repeat(64), oldSince, oldSince);
  }
  let reads = 0;
  return {
    db,
    ownerId,
    session,
    execution,
    saveExecution() {
      db.prepare("UPDATE workbench_snapshot SET payload=? WHERE id=?").run(
        JSON.stringify(execution),
        `stage2-budget:execution.${ownerId}.${operationId}`,
      );
    },
    row() {
      reads++;
      return { ...db.prepare(receiptProofSql).get(...fixedReceiptParams) };
    },
    reads: () => reads,
  };
}

test("fixed receipt SELECT compiles against real DDL, executes once and preserves a settled UNKNOWN session", async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  let calls = 0;
  const r = await fixedReceiptProof(env, async (url, options) => {
    calls++;
    assert.match(
      url,
      /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/[a-f0-9]+\/d1\/database\/[a-f0-9-]+\/query$/,
    );
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), {
      sql: receiptProofSql,
      params: fixedReceiptParams,
    });
    assert.doesNotMatch(
      receiptProofSql,
      /\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|REPLACE|PRAGMA)\b/i,
    );
    return response(f.row());
  });
  assert.equal(calls, 1);
  assert.equal(f.reads(), 1);
  assert.equal(fixedReceiptParams.length, 15);
  assert.equal(
    receiptTargetBinding.sessionId,
    "7ad4be6b-74bd-4d32-9527-a7e87c6e1283",
  );
  assert.equal(
    receiptTargetBinding.attemptId,
    "3811410d-ae3e-431e-85aa-7d1a5ef68006",
  );
  assert.equal(
    receiptTargetBinding.operationId,
    "5af7f130-67ae-455b-b3c6-9cf5304f5ec4",
  );
  assert.equal(r.status, "success");
  assert.equal(r.code, "FIXED_RECEIPT_PROOF_READ");
  assert.deepEqual(r.readOnly, { rowsWritten: 0, changedDb: false });
  assert.equal(r.queryCount, 1);
  assert.equal(r.totals.targetMatchCount, 1);
  assert.equal(r.totals.sessionJobState, "unknown");
  assert.equal(r.totals.sessionGradePresentCount, 0);
  assert.equal(r.totals.executionRecordCount, 1);
  assert.equal(r.totals.executionIdentityMatchCount, 1);
  assert.equal(r.totals.requestHashMatchCount, 1);
  assert.equal(r.totals.failureDiagnosticPresentCount, 0);
  for (const key of [
    "failureDiagnosticStage",
    "failureDiagnosticReason",
    "failureDiagnosticSchemaPath",
    "failureDiagnosticSchemaIssue",
  ])
    assert.equal(r.totals[key], "none");
  assert.equal(r.totals.executionState, "complete");
  assert.equal(r.totals.resultPresentCount, 1);
  assert.equal(r.totals.receiptPresentCount, 1);
  assert.equal(r.totals.capturePresentCount, 1);
  assert.equal(r.totals.resultUsagePresentCount, 1);
  assert.equal(r.totals.modelCallState, "complete");
  assert.equal(r.totals.modelCallBilling, "reported");
  assert.equal(r.totals.usageState, "settled");
  assert.equal(r.totals.usageQuestions, 1);
  assert.equal(r.totals.reservedCostMicros, 1000000);
  assert.equal(r.totals.chargedCostMicros, 7034);
  assert.equal(r.totals.executionDurationMs, 1000);
  assert.equal(r.totals.oldUnknownSessionCount, 2);
  assert.equal(r.totals.oldUnknownUsageCount, 2);
  assert.equal(r.totals.oldUnknownReservedMicros, 2000000);
  assert.equal(r.semantics.diagnosticReadNotBusinessAcceptance, true);
  // No read result may silently claim that this still-UNKNOWN business job passed.
  assert.notEqual(r.allPredicatesPass, true);
  for (const secret of [
    "PRIVATE_",
    ...fixedReceiptParams,
    f.ownerId,
    receiptProofSql,
  ])
    assert.equal(JSON.stringify(r).includes(secret), false);
});

test("response validation reads only the four static diagnostic fields and preserves settlement evidence", async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  f.execution.failurePhase = "response_validation";
  f.execution.failureDiagnostic = {
    validationStage: "business",
    reason: "business_schema",
    schemaPath: "items.[].verdict",
    schemaIssue: "enum",
    privateBody: "PRIVATE_DIAGNOSTIC_BODY",
    actualPath: ["items", 7, "verdict"],
  };
  f.execution.result.outcome = "failed";
  f.execution.result.code = "UNSAFE_OUTPUT";
  delete f.execution.receipt;
  f.saveExecution();
  let calls = 0;
  const r = await fixedReceiptProof(env, async () => {
    calls++;
    return response(f.row());
  });
  assert.equal(calls, 1);
  assert.equal(r.code, "FIXED_RECEIPT_PROOF_READ");
  assert.equal(r.totals.failureDiagnosticPresentCount, 1);
  assert.equal(r.totals.failureDiagnosticStage, "business");
  assert.equal(r.totals.failureDiagnosticReason, "business_schema");
  assert.equal(r.totals.failureDiagnosticSchemaPath, "items.[].verdict");
  assert.equal(r.totals.failureDiagnosticSchemaIssue, "enum");
  assert.equal(r.totals.receiptPresentCount, 0);
  assert.equal(r.totals.usageState, "settled");
  assert.equal(r.totals.chargedCostMicros, 7034);
  assert.equal(r.totals.oldUnknownReservedMicros, 2000000);
  assert.doesNotMatch(JSON.stringify(r), /PRIVATE_|actualPath|privateBody/);
});

test("semantic and parser reasons need no schema details; unknown strings or wrong phases never escape", async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  for (const [diagnostic, expected] of [
    [
      { validationStage: "business", reason: "grade_verdict_relation" },
      ["business", "grade_verdict_relation", "none", "none"],
    ],
    [
      { validationStage: "inner_json", reason: "json_duplicate_key" },
      ["inner_json", "json_duplicate_key", "none", "none"],
    ],
    [
      {
        validationStage: "PRIVATE_STAGE",
        reason: "PRIVATE_REASON",
        schemaPath: "items.7.PRIVATE_FIELD",
        schemaIssue: "PRIVATE_ISSUE",
      },
      ["unrecognized", "unrecognized", "unrecognized", "unrecognized"],
    ],
  ]) {
    f.execution.failurePhase = "response_validation";
    f.execution.failureDiagnostic = diagnostic;
    f.saveExecution();
    const r = await fixedReceiptProof(env, async () => response(f.row()));
    assert.equal(r.code, "FIXED_RECEIPT_PROOF_READ");
    assert.deepEqual(
      [
        r.totals.failureDiagnosticStage,
        r.totals.failureDiagnosticReason,
        r.totals.failureDiagnosticSchemaPath,
        r.totals.failureDiagnosticSchemaIssue,
      ],
      expected,
    );
    assert.doesNotMatch(JSON.stringify(r), /PRIVATE_|items\.7/);
  }
  f.execution.failurePhase = "transport";
  f.saveExecution();
  const row = f.row();
  assert.equal(row.failureDiagnosticPresentCount, 1);
  assert.equal(row.failureDiagnosticReason, "none");
  assert.equal(row.failureDiagnosticStage, "none");
});

test("domain request hash consistency is separate from transport hash and flags mismatched call identity", (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  assert.notEqual(
    f.execution.requestHash,
    f.session.job.requestHash,
    "these hashes have different contracts",
  );
  assert.equal(f.row().requestHashMatchCount, 1);
  f.db
    .prepare(
      "UPDATE private_learning_model_calls SET payload=json_set(payload,'$.start.payloadHash',?)",
    )
    .run("c".repeat(64));
  assert.equal(f.row().requestHashMatchCount, 0);
  f.execution.start.payloadHash = "d".repeat(64);
  f.saveExecution();
  assert.equal(f.row().requestHashMatchCount, 0);
});

test("a different new sample version does not erase the two old UNKNOWN reservations", (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const newVersion = uid(500),
    params = [...fixedReceiptParams];
  params[2] = newVersion;
  f.db.prepare("UPDATE material_versions SET version_id=?").run(newVersion);
  f.db
    .prepare("UPDATE material_upload_receipts SET version_id=?")
    .run(newVersion);
  f.db
    .prepare(
      "UPDATE private_learning_sessions SET payload=json_set(payload,'$.source.selection.materialVersionId',?) WHERE session_id=?",
    )
    .run(newVersion, f.session.sessionId);
  const row = f.db.prepare(receiptProofSql).get(...params);
  assert.equal(row.targetMatchCount, 1);
  assert.equal(row.oldUnknownSessionCount, 2);
  assert.equal(row.oldUnknownUsageCount, 2);
  assert.equal(row.oldUnknownReservedMicros, 2000000);
});

test("wrong fixed identity, job, creation or revoked source hides every detailed receipt field", async () => {
  for (const change of [
    (f) => f.db.prepare("UPDATE auth_users SET username='other'").run(),
    (f) =>
      f.db
        .prepare(
          "UPDATE private_learning_sessions SET payload=json_set(payload,'$.job.attemptId',?) WHERE session_id=?",
        )
        .run(uid(999), f.session.sessionId),
    (f) =>
      f.db
        .prepare(
          "UPDATE private_learning_sessions SET payload=json_set(payload,'$.job.operationId',?) WHERE session_id=?",
        )
        .run(uid(999), f.session.sessionId),
    (f) =>
      f.db
        .prepare(
          "UPDATE private_learning_sessions SET payload=json_set(payload,'$.job.requestHash',?) WHERE session_id=?",
        )
        .run("c".repeat(64), f.session.sessionId),
    (f) =>
      f.db
        .prepare(
          "UPDATE private_learning_sessions SET created_at=?,payload=json_set(payload,'$.createdAt',?) WHERE session_id=?",
        )
        .run(
          "2026-10-17T15:07:42.177Z",
          "2026-10-17T15:07:42.177Z",
          f.session.sessionId,
        ),
    (f) =>
      f.db
        .prepare(
          "UPDATE material_upload_receipts SET revoked_at='2026-10-17T15:08:00.000Z'",
        )
        .run(),
  ]) {
    const f = fixture();
    try {
      change(f);
      const r = await fixedReceiptProof(env, async () => response(f.row()));
      assert.equal(r.status, "success");
      assert.equal(r.code, "TARGET_NOT_UNIQUE_DETAILS_SKIPPED");
      assert.equal(r.targetMatchCount, 0);
      assert.equal(r.totals, undefined);
    } finally {
      f.db.close();
    }
  }
});

test("wrong runner scope does no network and permission denial stops once without reading a body", async () => {
  for (const key of Object.keys(env)) {
    const r = await fixedReceiptProof({ ...env, [key]: "" }, () =>
      assert.fail("network"),
    );
    assert.equal(r.queryCount, 0);
    assert.equal(r.code, "RUNNER_SCOPE_REQUIRED");
  }
  for (const status of [401, 403]) {
    let calls = 0;
    const r = await fixedReceiptProof(env, async () => {
      calls++;
      return {
        status,
        ok: false,
        json() {
          assert.fail("private body");
        },
        text() {
          assert.fail("private body");
        },
      };
    });
    assert.equal(calls, 1);
    assert.equal(r.code, "PERMISSION_DENIED");
  }
});

test("unknown output fields, invalid scalar types, negative or unsafe counts and missing fields are rejected", async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const row = f.row();
  const countKey = Object.keys(row).find((key) => /Count$/.test(key));
  const enumKey = Object.keys(row).find((key) => /State$/.test(key));
  assert.ok(countKey);
  assert.ok(enumKey);
  const missing = { ...row };
  delete missing[countKey];
  for (const corrupt of [
    { ...row, privateField: "PRIVATE_BODY" },
    { ...row, [countKey]: -1 },
    { ...row, [countKey]: Number.MAX_SAFE_INTEGER + 1 },
    { ...row, [countKey]: "1" },
    { ...row, [enumKey]: "PRIVATE_ENUM" },
    missing,
  ]) {
    const r = await fixedReceiptProof(env, async () => response(corrupt));
    assert.equal(r.code, "STRUCTURE_INVALID");
    assert.equal(JSON.stringify(r).includes("PRIVATE_"), false);
    assert.equal(r.totals, undefined);
  }
});

test("unconfirmed write metadata or multiple result rows never yield receipt proof", async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  for (const meta of [
    { rows_written: 1, changed_db: true },
    { rows_written: 0 },
    {},
  ]) {
    const r = await fixedReceiptProof(env, async () => response(f.row(), meta));
    assert.equal(r.code, "READ_ONLY_UNCONFIRMED");
  }
  for (const multiple of ["result", "row"]) {
    const unit = {
      success: true,
      meta: { rows_written: 0, changed_db: false },
      results: [f.row()],
    };
    const r = await fixedReceiptProof(env, async () => ({
      status: 200,
      ok: true,
      json: async () => ({
        success: true,
        result:
          multiple === "result"
            ? [unit, unit]
            : [{ ...unit, results: [f.row(), f.row()] }],
      }),
    }));
    assert.equal(
      r.code,
      multiple === "result" ? "QUERY_REJECTED" : "STRUCTURE_INVALID",
    );
    assert.notEqual(r.status, "success");
  }
});
