// Actual configured executor, native ledgers and service; only provider is fake.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { stage3Fixture, ALICE } from "./fixtures/stage3-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

async function fixture(t, fault, runtime) {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/production-model-ports.ts";export {createD1PrivateLearningSource} from "./cloud/learning/private-source.ts";export {PrivateLearningService} from "./cloud/learning/service.ts";export {D1LearningRepository} from "./cloud/learning/repository.ts";export {createD1LearningCommitGuard} from "./cloud/learning/commit-guard.ts";',
  });
  const h = await stage3Fixture(t, { runtime, modelMode: "disabled" });
  for (const name of [
    "0010-owner-material-lifecycle.sql",
    "0012-ai-daily-usage.sql",
  ])
    for (const sql of stage3SchemaPlan(name).statements) await h.run(sql);
  const ok = async (response) => {
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  };
  const upload = await h.upload();
  const confirmed = await ok(
    await h.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: h.confirmation(upload),
    }),
  );
  const initial = await ok(
    await h.call(
      ALICE,
      "/materials/initial-questions?materialVersionId=" +
        confirmed.materialVersionId,
    ),
  );
  const source = {
    materialVersionId: confirmed.materialVersionId,
    setId: initial.setId,
    setRevision: initial.revision,
    questionIds: initial.questions.map((q) => q.questionId),
  };
  const opened = await ok(
    await h.call(ALICE, "/learning/open", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        source,
      },
    }),
  );
  const answer = "SYNTHETIC_SAVED_ANSWER_ONLY";
  const saved = await ok(
    await h.call(ALICE, "/learning/answer", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        sessionId: opened.receipt.sessionId,
        expectedRevision: opened.receipt.revision,
        questionId: source.questionIds[0],
        answer,
      },
    }),
  );
  const identity = h.instance.access.identity;
  const actor = await identity.resolve(
    await h.request(ALICE, "/learning/history"),
  );
  const materials = api.createD1PrivateLearningSource(h.DB, h.storage, {
    materialLifecycle: true,
  });
  const monetary = { ...api.RUNTIME_PLATFORM_BUDGET_POLICY };
  delete monetary.intakeIds;
  delete monetary.resourceScopes;
  await h.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    "stage2-budget:platform-ai-budget",
    JSON.stringify({
      schemaVersion: "platform-ai-budget-v2",
      policyHash: await api.requestHash(monetary),
      revision: 0,
      reservations: [],
    }),
  );
  const oldUnknown = [crypto.randomUUID(), crypto.randomUUID()];
  for (const id of oldUnknown)
    await h.run(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,?,?,?,?,0,1000000,NULL,'unknown')",
      id,
      new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10),
      `native:${ALICE}`,
      "upload",
      "b".repeat(64),
    );
  const nativePrepare = h.DB.prepare.bind(h.DB);
  const oldRows = await Promise.all(
    oldUnknown.map((id) =>
      nativePrepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
        .bind(id)
        .first(),
    ),
  );
  let lost = false,
    ledgerAckLost = false;
  const wrap = (statement, sql, values = []) =>
    new Proxy(statement, {
      get(target, key) {
        if (key === "bind")
          return (...next) => wrap(target.bind(...next), sql, next);
        if (key === "first")
          return async (...args) => {
            if (
              ledgerAckLost &&
              sql.includes(
                "FROM private_learning_model_calls WHERE attempt_id=?",
              )
            )
              throw Error("SYNTHETIC_LEDGER_READ_ACK_LOST");
            return target.first(...args);
          };
        if (key === "run")
          return async (...args) => {
            const result = await target.run(...args);
            if (
              !lost &&
              fault === "persist_ack" &&
              sql.startsWith("UPDATE workbench_snapshot SET payload=?") &&
              String(values[1]).startsWith("stage2-budget:execution.")
            ) {
              const next = JSON.parse(values[0]);
              if (
                next.state === "unknown" &&
                next.result?.billing === "reported"
              ) {
                lost = true;
                throw Error("SYNTHETIC_EXECUTION_ACK_LOST");
              }
            }
            if (
              !lost &&
              fault === "ledger_ack" &&
              sql.startsWith("UPDATE private_learning_model_calls SET state=?")
            ) {
              lost = true;
              ledgerAckLost = true;
            }
            return result;
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  h.DB.prepare = (sql) => wrap(nativePrepare(sql), sql);
  let sends = 0;
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = async (url) => {
    assert.equal(
      url,
      "https://api.deepseek.com/chat/completions",
      "external network forbidden",
    );
    sends++;
    return Response.json({
      model: "deepseek-flash",
      choices: [
        {
          finish_reason: "stop",
          message: {
            role: "assistant",
            // A non-text envelope is rejected after usage is reported. Ordinary
            // recall's malformed text now remains visible as an ungraded item.
            content:
              fault === "malformed_content"
                ? '```json\n{"schemaVersion":"unnc-private-grade-v1","items":'
                : null,
          },
        },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 },
    });
  };
  const pair = await api.createConfiguredProductionModelDomainPorts(
    { DB: h.DB, GRADER_API_KEY: "SYNTHETIC_ONLY" },
    { identity: () => identity, materials: () => materials },
  );
  const service = new api.PrivateLearningService({
    identity,
    materials,
    repository: new api.D1LearningRepository(h.DB),
    commitGuard: api.createD1LearningCommitGuard(h.DB, identity, {
      materialLifecycle: true,
    }),
    model: pair.learningModel,
  });
  const queued = await service.requestGrade(actor, {
    operationId: crypto.randomUUID(),
    sessionId: opened.receipt.sessionId,
    expectedRevision: saved.receipt.revision,
  });
  return {
    api,
    h,
    actor,
    service,
    queued,
    nativePrepare,
    answer,
    oldUnknown,
    oldRows,
    sends: () => sends,
    lost: () => lost,
  };
}

for (const runtime of ["SQLite", "D1"])
  for (const fault of ["none", "persist_ack", "ledger_ack"])
    test(`${runtime}: reported invalid envelope reaches service only after acknowledged execution and actual learning ledger settlement (${fault})`, async (t) => {
      const f = await fixture(t, fault, runtime);
      const reported = fault === "none";
      await assert.rejects(
        f.service.executeGrade(
          f.actor,
          f.queued.sessionId,
          f.queued.operationId,
        ),
        (error) => {
          assert.equal(error.code, reported ? "UNSAFE_OUTPUT" : "UNAVAILABLE");
          assert.equal(error.outcome, reported ? "reported" : undefined);
          assert.equal(String(error).includes("SYNTHETIC_SAVED"), false);
          return true;
        },
      );
      assert.equal(f.lost(), !reported);
      assert.equal(f.sends(), 1);
      const read = async () => ({
        session: await f
          .nativePrepare(
            "SELECT payload FROM private_learning_sessions WHERE owner_id=? AND session_id=?",
          )
          .bind(ALICE, f.queued.sessionId)
          .first(),
        usage: await f
          .nativePrepare(
            "SELECT * FROM ai_daily_usage WHERE attempt_id NOT IN (?,?) AND state!='imported'",
          )
          .bind(...f.oldUnknown)
          .first(),
        model: await f
          .nativePrepare(
            "SELECT state,payload FROM private_learning_model_calls",
          )
          .first(),
        execution: await f
          .nativePrepare(
            "SELECT payload FROM workbench_snapshot WHERE id LIKE 'stage2-budget:execution.%'",
          )
          .first(),
      });
      const beforeReplay = await read(),
        session = JSON.parse(beforeReplay.session.payload);
      assert.equal(session.job.state, reported ? "failed" : "unknown");
      assert.equal(
        session.job.delivery,
        reported ? "returned" : "possibly_sent",
      );
      assert.equal(session.answers[0].text, f.answer);
      assert.equal(session.answers[0].grade, null);
      assert.equal(session.job.validatedGrade, undefined);
      const execution = JSON.parse(beforeReplay.execution.payload);
      assert.equal(execution.state, "unknown");
      assert.equal(execution.failurePhase, "response_validation");
      assert.deepEqual(execution.failureDiagnostic, {
        validationStage: "envelope",
        reason: "envelope_content",
        finishReason: "stop",
      });
      assert.equal(execution.result.billing, "reported");
      assert.equal(execution.receipt, undefined);
      assert.equal(beforeReplay.usage.state, reported ? "settled" : "sent");
      // The configured runtime records external accounting. Inspect the bound
      // attempt and question units independently of local monetary charges.
      const binding = JSON.parse(beforeReplay.usage.budget_binding);
      assert.equal(binding.accounting, "external");
      assert.equal(binding.request.operationId, f.queued.operationId);
      assert.equal(beforeReplay.usage.questions, 1);
      assert.equal(beforeReplay.usage.reserved_cost_micros, 0);
      const usage = await new f.api.D1LearningRepository(f.h.DB).gradeDelivery(
        ALICE,
        f.queued.sessionId,
        f.queued.operationId,
        {
          attemptId: session.job.attemptId,
          requestHash: session.job.requestHash,
          fingerprint: session.source.fingerprint,
        },
      );
      assert.deepEqual(
        usage,
        reported
          ? { delivery: "answered", accounting: "external", questions: 1 }
          : { delivery: "unknown", accounting: "unknown", questions: null },
      );
      assert.equal(beforeReplay.usage.charged_cost_micros, reported ? 0 : null);
      assert.equal(
        beforeReplay.model.state,
        fault === "persist_ack" ? "pending" : "complete",
      );
      if (fault !== "persist_ack") {
        const record = JSON.parse(beforeReplay.model.payload);
        assert.equal(record.result.outcome, "failed");
        assert.equal(record.result.billing, "reported");
      }
      assert.deepEqual(
        await f.service.executeGrade(
          f.actor,
          f.queued.sessionId,
          f.queued.operationId,
        ),
        { state: reported ? "failed" : "unknown" },
      );
      assert.equal(f.sends(), 1);
      assert.deepEqual(await read(), beforeReplay);
      assert.deepEqual(
        await Promise.all(
          f.oldUnknown.map((id) =>
            f
              .nativePrepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
              .bind(id)
              .first(),
          ),
        ),
        f.oldRows,
      );
    });

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: malformed recall text preserves failure and reported usage without a second send`, async (t) => {
    const f = await fixture(t, "malformed_content", runtime);
    const first = await f.service.executeGrade(
      f.actor,
      f.queued.sessionId,
      f.queued.operationId,
    );
    assert.equal(first.state, "complete");
    const row = await f
      .nativePrepare(
        "SELECT payload FROM private_learning_sessions WHERE owner_id=? AND session_id=?",
      )
      .bind(ALICE, f.queued.sessionId)
      .first();
    const session = JSON.parse(row.payload);
    assert.equal(session.job.state, "complete");
    assert.equal(session.job.delivery, "returned");
    assert.equal(session.answers[0].text, f.answer);
    assert.equal(session.answers[0].grade, null);
    assert.equal(session.job.validatedGrade.items.length, 0);
    assert.equal(session.job.validatedGrade.failures.length, 1);
    assert.equal(session.job.validatedGrade.failures[0].reason, "missing");
    assert.equal(
      typeof session.job.validatedGrade.formatUnmatched.raw,
      "string",
    );
    const usage = await f
      .nativePrepare(
        "SELECT state,charged_cost_micros,questions,budget_binding FROM ai_daily_usage WHERE attempt_id NOT IN (?,?) AND state!='imported'",
      )
      .bind(...f.oldUnknown)
      .first();
    assert.equal(JSON.parse(usage.budget_binding).accounting, "external");
    assert.equal(
      JSON.parse(usage.budget_binding).request.operationId,
      f.queued.operationId,
    );
    assert.equal(usage.questions, 1);
    assert.deepEqual(
      { state: usage.state, charged: usage.charged_cost_micros },
      { state: "settled", charged: 0 },
    );
    const replay = await f.service.executeGrade(
      f.actor,
      f.queued.sessionId,
      f.queued.operationId,
    );
    assert.equal(replay.state, "complete");
    assert.equal(f.sends(), 1);
    assert.deepEqual(
      await f
        .nativePrepare(
          "SELECT state,charged_cost_micros,questions,budget_binding FROM ai_daily_usage WHERE attempt_id NOT IN (?,?) AND state!='imported'",
        )
        .bind(...f.oldUnknown)
        .first(),
      usage,
    );
    assert.deepEqual(
      await Promise.all(
        f.oldUnknown.map((id) =>
          f
            .nativePrepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
            .bind(id)
            .first(),
        ),
      ),
      f.oldRows,
    );
  });
