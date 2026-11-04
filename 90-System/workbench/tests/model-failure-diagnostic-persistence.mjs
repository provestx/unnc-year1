// Real configured executor, native ledgers and service; provider stays local.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { stage3Fixture, ALICE } from "./fixtures/stage3-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const privateText = "PRIVATE_RESPONSE_AND_ERROR_SENTINEL";
async function fixture(t, runtime, mode) {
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
  const opened = await ok(
    await h.call(ALICE, "/learning/open", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        source: {
          materialVersionId: confirmed.materialVersionId,
          setId: initial.setId,
          setRevision: initial.revision,
          questionIds: initial.questions.map((q) => q.questionId),
        },
      },
    }),
  );
  const saved = await ok(
    await h.call(ALICE, "/learning/answer", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        sessionId: opened.receipt.sessionId,
        expectedRevision: opened.receipt.revision,
        questionId: initial.questions[0].questionId,
        answer: "SYNTHETIC_SAVED_ANSWER_ONLY",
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
  let sends = 0,
    untrustedReads = 0;
  const originalFetch = globalThis.fetch;
  const originalValidate = api.strictGradeValidator.validate;
  t.after(() => {
    globalThis.fetch = originalFetch;
    api.strictGradeValidator.validate = originalValidate;
  });
  globalThis.fetch = async (url) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    sends++;
    if (mode === "outer")
      return new Response('{"private":1,"private":"' + privateText + '"}');
    return Response.json({
      model: "deepseek-flash",
      choices: [
        {
          finish_reason: mode === "envelope" ? "length" : "stop",
          message: {
            role: "assistant",
            content:
              mode === "empty"
                ? ""
                : mode === "invalid_escape"
                  ? '{"a":"' + privateText + '\\zeta"}'
                  : mode === "missing_colon"
                    ? '{"' + privateText + '" 1}'
                    : mode === "unexpected_end"
                      ? '{"a":"' + privateText
                      : mode === "trailing"
                        ? '{"a":"' + privateText + '"}{"other":1}'
                        : JSON.stringify({
                            schemaVersion: "unnc-private-grade-v1",
                            items: privateText,
                          }),
          },
        },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 },
    });
  };
  if (mode === "forged")
    api.strictGradeValidator.validate = async () => {
      const error = Object.assign(new Error(privateText), {
        code: "UNSAFE_OUTPUT",
        billing: "reported",
      });
      for (const field of ["reason", "schemaPath", "schemaIssue"])
        Object.defineProperty(error, field, {
          enumerable: true,
          get() {
            untrustedReads++;
            throw Error(privateText);
          },
        });
      throw error;
    };
  const createPair = () =>
    api.createConfiguredProductionModelDomainPorts(
      { DB: h.DB, GRADER_API_KEY: "SYNTHETIC_ONLY" },
      { identity: () => identity, materials: () => materials },
    );
  const pair = await createPair();
  const read = () =>
    h.DB.prepare(
      "SELECT id,payload FROM workbench_snapshot WHERE id LIKE 'stage2-budget:execution.%'",
    ).first();
  let captured;
  const service = new api.PrivateLearningService({
    identity,
    materials,
    repository: new api.D1LearningRepository(h.DB),
    commitGuard: api.createD1LearningCommitGuard(h.DB, identity, {
      materialLifecycle: true,
    }),
    model: {
      enabled: true,
      async grade(...args) {
        try {
          return await pair.learningModel.grade(...args);
        } catch (error) {
          captured = await read();
          // A fresh real configured executor reads the added optional field.
          await assert.rejects(
            (await createPair()).learningModel.grade(...args),
            (failure) => failure.code === "UNAVAILABLE" && !failure.outcome,
          );
          assert.deepEqual(await read(), captured);
          // Legacy records omit the field and never gain invented diagnostics.
          const legacy = JSON.parse(captured.payload);
          delete legacy.failureDiagnostic;
          await h.run(
            "UPDATE workbench_snapshot SET payload=? WHERE id=?",
            JSON.stringify(legacy),
            captured.id,
          );
          await assert.rejects(
            (await createPair()).learningModel.grade(...args),
            (failure) => failure.code === "UNAVAILABLE" && !failure.outcome,
          );
          assert.deepEqual(JSON.parse((await read()).payload), legacy);
          throw error;
        }
      },
    },
  });
  const queued = await service.requestGrade(actor, {
    operationId: crypto.randomUUID(),
    sessionId: opened.receipt.sessionId,
    expectedRevision: saved.receipt.revision,
  });
  return {
    h,
    service,
    actor,
    queued,
    captured: () => JSON.parse(captured.payload),
    sends: () => sends,
    untrustedReads: () => untrustedReads,
  };
}

const cases = {
  empty: { validationStage: "inner_json", reason: "json_empty" },
  invalid_escape: {
    validationStage: "inner_json",
    reason: "json_invalid_escape",
  },
  missing_colon: {
    validationStage: "inner_json",
    reason: "json_expected_colon",
  },
  unexpected_end: {
    validationStage: "inner_json",
    reason: "json_unexpected_end",
  },
  trailing: { validationStage: "inner_json", reason: "json_trailing_text" },
  schema: {
    validationStage: "business",
    reason: "business_schema",
    schemaPath: "items",
    schemaIssue: "type",
  },
  envelope: { validationStage: "envelope", reason: "envelope_finish" },
  outer: { validationStage: "outer_json", reason: "json_duplicate_key" },
  forged: undefined,
};
for (const runtime of ["SQLite", "D1"])
  for (const [mode, diagnostic] of Object.entries(cases))
    test(
      runtime +
        ": configured failure persists only private safe metadata, replays new/legacy snapshots without resend (" +
        mode +
        ")",
      async (t) => {
        const f = await fixture(t, runtime, mode);
        const logs = [];
        const originalError = console.error,
          originalInfo = console.info;
        console.error = console.info = (line) => logs.push(JSON.parse(line));
        t.after(() => {
          console.error = originalError;
          console.info = originalInfo;
        });
        if (
          [
            "empty",
            "invalid_escape",
            "missing_colon",
            "unexpected_end",
            "trailing",
            "schema",
          ].includes(mode)
        ) {
          const result = await f.service.executeGrade(
            f.actor,
            f.queued.sessionId,
            f.queued.operationId,
          );
          assert.equal(result.state, "complete");
          const row = await f.h.DB.prepare(
            "SELECT payload FROM private_learning_sessions WHERE owner_id=? AND session_id=?",
          )
            .bind(ALICE, f.queued.sessionId)
            .first();
          const session = JSON.parse(row.payload);
          assert.equal(session.job.state, "complete");
          assert.equal(session.job.delivery, "returned");
          assert.equal(session.answers[0].text, "SYNTHETIC_SAVED_ANSWER_ONLY");
          assert.equal(session.answers[0].grade, null);
          assert.equal(session.job.validatedGrade.items.length, 0);
          assert.equal(session.job.validatedGrade.failures.length, 1);
          assert.equal(
            session.job.validatedGrade.failures[0].reason,
            "missing",
          );
          assert.equal(
            typeof session.job.validatedGrade.formatUnmatched.raw,
            "string",
          );
          assert.ok(
            session.job.validatedGrade.formatUnmatched.raw.length <= 4000,
          );
          const usage = await f.h.DB.prepare(
            "SELECT state,charged_cost_micros FROM ai_daily_usage WHERE attempt_id=?",
          )
            .bind(session.job.attemptId)
            .first();
          assert.equal(usage.state, "settled");
          assert.equal(usage.charged_cost_micros, 2080);
          await f.service.executeGrade(
            f.actor,
            f.queued.sessionId,
            f.queued.operationId,
          );
          assert.equal(f.sends(), 1);
          assert.equal(JSON.stringify(logs).includes(privateText), false);
          assert.equal(JSON.stringify(logs).includes(ALICE), false);
          return;
        }
        await assert.rejects(
          f.service.executeGrade(
            f.actor,
            f.queued.sessionId,
            f.queued.operationId,
          ),
          (error) => {
            assert.equal(
              error.code,
              mode === "forged"
                ? "UNAVAILABLE"
                : mode === "outer"
                  ? "UNAVAILABLE"
                  : "UNSAFE_OUTPUT",
            );
            assert.equal(
              error.outcome,
              mode === "outer" ? undefined : "reported",
            );
            return true;
          },
        );
        const record = f.captured();
        assert.deepEqual(record.failureDiagnostic, diagnostic);
        assert.equal(Object.hasOwn(record, "failureDiagnostic"), !!diagnostic);
        assert.equal(record.failurePhase, "response_validation");
        assert.equal(record.state, "unknown");
        assert.equal(
          record.result.billing,
          mode === "outer" ? "unknown" : "reported",
        );
        assert.equal(record.receipt, undefined);
        if (diagnostic)
          assert.ok(
            Object.values(record.failureDiagnostic).every(
              (value) => typeof value === "string",
            ),
          );
        assert.equal(f.sends(), 1);
        assert.equal(f.untrustedReads(), 0);
        const session = JSON.parse(
          (
            await f.h.DB.prepare(
              "SELECT payload FROM private_learning_sessions WHERE owner_id=? AND session_id=?",
            )
              .bind(ALICE, f.queued.sessionId)
              .first()
          ).payload,
        );
        assert.equal(session.answers[0].text, "SYNTHETIC_SAVED_ANSWER_ONLY");
        assert.equal(session.answers[0].grade, null);
        assert.equal(
          session.job.state,
          mode === "outer" ? "unknown" : "failed",
        );
        const usage = await f.h.DB.prepare(
          "SELECT state,charged_cost_micros FROM ai_daily_usage WHERE attempt_id=?",
        )
          .bind(session.job.attemptId)
          .first();
        assert.equal(usage.state, mode === "outer" ? "unknown" : "settled");
        assert.equal(usage.charged_cost_micros, mode === "outer" ? null : 2080);
        const validation = logs.find(
          (entry) => entry.phase === "response_validation",
        );
        assert.ok(validation);
        for (const key of ["reason", "schemaPath", "schemaIssue"])
          assert.equal(validation[key], diagnostic?.[key]);
        for (const entry of logs) {
          assert.ok(
            Object.keys(entry).every((key) =>
              [
                "step",
                "phase",
                "code",
                "status",
                "validationStage",
                "reason",
                "schemaPath",
                "schemaIssue",
                "operationId",
              ].includes(key),
            ),
          );
          if (entry.operationId !== undefined)
            assert.match(entry.operationId, /^[a-f0-9-]{36}$/);
        }
        assert.equal(JSON.stringify(logs).includes(privateText), false);
        assert.equal(JSON.stringify(logs).includes(ALICE), false);
        const { returnedLearningCapture, ...safeRecord } = record;
        assert.equal(JSON.stringify(safeRecord).includes(privateText), false);
        if (returnedLearningCapture)
          assert.ok(returnedLearningCapture.rawResponse.length <= 256000);
      },
    );
