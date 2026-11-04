// Synthetic opaque authority and fault ports; executor, budget and ledgers run
// inside native workerd against disposable D1. Every outbound request is local.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { Miniflare, NoOpLog } = require("miniflare");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const learningMigration = fs.readFileSync(
  path.join(app, "cloud/migrations/stage3-drafts/0009-private-learning.sql"),
  "utf8",
);
const learningTables = [
  "private_learning_sessions",
  "private_learning_model_calls",
].map(
  (name) =>
    learningMigration.match(
      new RegExp(`CREATE TABLE ${name} \\([\\s\\S]*?\\n\\);`),
    )[0],
);
const { outputFiles } = await build({
  stdin: {
    resolveDir: app,
    loader: "js",
    contents: `
      import {
        createSyntheticModelProofAuthority, prepareModelRequest,
        quoteModelRequest, issueModelExecutionPermit,
      } from "./cloud/model-request-proof.ts";
      import { createSyntheticModelExecutor } from "./cloud/model-execution.ts";
      import {
        APPROVED_PLATFORM_AI_LIMITS, D1BudgetStateStore, FiniteBudgetGuard,
      } from "./cloud/intake/budget.ts";
      import { D1DraftAttemptLedger } from "./cloud/intake/ledger.ts";
      import { createReviewedLearningModelLedger } from "./cloud/learning/model-ledger.ts";
      import { createProductionDeepSeekTransport } from "./cloud/production-deepseek.ts";
      import { withLearningTiming } from "./cloud/learning/timing.ts";

      export default { async fetch(request, env) {
        const phase = new URL(request.url).pathname.slice(1);
        const learning = phase.startsWith("learning-");
        let unavailable = false, faultedCalls = 0;
        // Successful statements use native D1; the outage is a synthetic port fault.
        const database = { prepare(sql) {
          function statement(native) {
            return {
              native,
              bind(...values) { return statement(native.bind(...values)); },
              async first(...args) {
                if (unavailable) { faultedCalls++; throw Error("SYNTHETIC_D1_FAILURE"); }
                return native.first(...args);
              },
              async run() {
                if (unavailable) { faultedCalls++; throw Error("SYNTHETIC_D1_FAILURE"); }
                return native.run();
              },
            };
          }
          return statement(env.DB.prepare(sql));
        }, async batch(statements) { return env.DB.batch(statements.map(s => s.native)); }};
        const now = Date.parse("2026-10-14T12:00:00Z");
        const accountId = crypto.randomUUID();
        const raw = {
          actor: {
            kind: "account", accountId, dataOwner: accountId,
            username: "SyntheticNativeUser", role: "user",
            capabilities: ["own:uploads:write", "own:learning:grade"],
            grantRevision: "synthetic-1",
          },
          purpose: learning ? "private_learning_grade" : "intake_draft", operationId: crypto.randomUUID(),
          attemptId: crypto.randomUUID(),
          resource: { kind: learning ? "learning_session" : "intake", id: crypto.randomUUID() },
          templateId: learning ? "learning" : "intake", maxOutputTokens: 64,
          source: { kind: "text", text: "Synthetic source only.", originalSha256: "c".repeat(64) },
        };
        const authority = createSyntheticModelProofAuthority({
          evidenceRef: "synthetic-native-not-production",
          modelVersion: "SYNTHETIC", priceVersion: "SYNTHETIC",
          checkedAt: "2026-10-14T11:00:00Z", expiresAt: "2026-10-14T14:00:00Z",
          purposes: ["intake_draft", "private_learning_grade"],
          bound: { kind: "hosted_complete_input", inputTokens: 1000,
            completeAcceptedBillableInput: true, evidenceSha256: "a".repeat(64) },
          settlement: {
            currency: "CNY", peakUncachedInputMicrosPerMillion: 2000000,
            peakOutputMicrosPerMillion: 8000000, outputIncludesReasoning: true,
            roundingQuantumMicros: 1, minimumChargeMicros: 0,
            fixedRequestChargeMicros: 0, noOtherChargesInSupportedScope: true,
            evidenceSha256: "b".repeat(64),
          }, maxOutputTokens: 64,
        }, [{ id: raw.templateId, purpose: raw.purpose, text: "SYNTHETIC: return JSON." }]);
        const prepared = await prepareModelRequest(authority, raw, now);
        const quote = quoteModelRequest(prepared, now);
        const permit = issueModelExecutionPermit(quote, new Date(now + 60000).toISOString(), now);
        if (learning) {
          await env.DB.prepare("INSERT INTO auth_users VALUES(?)").bind(accountId).run();
          const revision = crypto.randomUUID(), time = new Date(now).toISOString();
          await env.DB.prepare("INSERT INTO private_learning_sessions VALUES(?,?,?,'active',?,?,?)")
            .bind(accountId, raw.resource.id, revision, time, time, JSON.stringify({
              ownerId: accountId, sessionId: raw.resource.id, revision, state: "active",
              createdAt: time, updatedAt: time, source: { fingerprint: prepared.sourceSha256 },
              job: { state: "running", attemptId: raw.attemptId, operationId: raw.operationId,
                requestHash: prepared.requestHash },
            })).run();
        } else await env.DB.prepare("INSERT INTO material_intakes VALUES(?,'awaiting_confirmation',?)")
          .bind(raw.resource.id, JSON.stringify({ workDeadline: "2030-01-01T00:00:00Z",
            status: { modelJob: { operationId: raw.operationId } } })).run();
        const store = new D1BudgetStateStore(database);
        const { timeZone, ...limits } = APPROVED_PLATFORM_AI_LIMITS;
        const guard = new FiniteBudgetGuard({
          store, now: () => new Date(now), policy: {
            ...limits, model: "deepseek-flash", intakeIds: learning ? [] : [raw.resource.id],
            ...(learning ? { resourceScopes: [raw.resource] } : {}),
            expiresAt: "2026-10-14T14:00:00Z", maxCalls: 10,
            perCallCostMicros: 1000000, maxInputBytes: 256000, maxOutputTokens: 64,
          },
        });
        const nativeLedger = learning ? createReviewedLearningModelLedger({
          database, transactionChecks: async start => [{
            sql: "SELECT COUNT(*)=1 FROM auth_users WHERE id=?", bindings: [start.ownerId],
          }],
        }) : new D1DraftAttemptLedger(database);
        let release, entered = false, lateFinished = false;
        const stalled = new Promise((resolve) => { release = resolve; });
        const stall = async () => { entered = true; await stalled; lateFinished = true; };
        let identityChecks = 0, sends = 0, refunds = 0, slowBeforeSendMs = 0;
        const confirmNotSent = guard.confirmNotSent.bind(guard);
        guard.confirmNotSent = async (...args) => { refunds++; return confirmNotSent(...args); };
        const logs = [];
        const originalError = console.error, originalInfo = console.info;
        const log = (line) => {
          const entry = JSON.parse(line);
          if (entry.step === "model_execution") logs.push(entry);
        };
        console.error = log;
        console.info = log;
        const transport = createProductionDeepSeekTransport({ GRADER_API_KEY: "SYNTHETIC_ONLY" });
        const auditLedger = {
            begin: (start) => nativeLedger.begin(start),
            async beforeSend(start) {
              if (["before-send", "learning-preflight-timeout"].includes(phase)) await stall();
              if (phase === "learning-slow-before-send") {
                const begin = Date.now();
                await new Promise(resolve => setTimeout(resolve, 220));
                slowBeforeSendMs = Date.now() - begin;
              }
              if (learning) await nativeLedger.beforeSend(start);
            },
            finish: (result) => nativeLedger.finish(result),
        };
        const executor = createSyntheticModelExecutor({
          store, guard, timeoutMs: 150, now: () => now,
          ...(learning ? { learningLedger: auditLedger,
            learningPreflightTimeoutMs: phase === "learning-preflight-timeout" ? 150 : 1200,
          } : { intakeLedger: auditLedger }),
          revalidate: async () => {
            if (identityChecks === 3 && phase === "receipt-identity") await stall();
            if (++identityChecks === 3) {
              if (phase === "identity") await stall();
              if (phase === "d1-outage") {
                unavailable = true;
                await database.prepare("SELECT COUNT(*) AS count FROM workbench_snapshot").first();
              }
            }
          },
          validateOutput: async (output) => output,
          verifySettlement: async () => ({ currency: "CNY", chargedCostMicros: 2016,
            settlementRef: "synthetic-settlement" }),
          transport: async (body, signal, beforeSend) => {
            sends++;
            if (phase === "learning-ignored-transport") return new Promise(() => {});
            if (phase === "learning-late-transport") { await stall(); beforeSend(); }
            return transport(body, signal, beforeSend);
          },
        });
        const observations = [];
        const execute = async () => {
          let outcome;
          await withLearningTiming("/api/local/v2/learning/grade", crypto.randomUUID(), async () => {
            outcome = await executor.execute(prepared, quote, permit).then(
              () => ({ success: true }), (error) => ({ code: error.code ?? null }),
            );
            return Response.json(outcome, {status: outcome.success ? 200 : 503});
          }, {log: entry => observations.push(entry)});
          return outcome;
        };
        let watchdog;
        const running = execute();
        const result = await Promise.race([
          running,
          new Promise((resolve) => { watchdog = setTimeout(() => resolve({ pending: true }), 1000); }),
        ]);
        clearTimeout(watchdog);
        const outageObserved = unavailable;
        unavailable = false;
        release();
        await running;
        await new Promise((resolve) => setTimeout(resolve, 5));
        const replay = await execute();
        console.error = originalError;
        console.info = originalInfo;
        const persisted = JSON.parse(await store.read("execution." + accountId + "." + raw.operationId));
        const pool = JSON.parse(await store.read("platform-ai-budget"));
        const call = await env.DB.prepare("SELECT state,payload FROM " + (learning ? "private_learning_model_calls" : "material_model_calls") + " WHERE attempt_id=?")
          .bind(raw.attemptId).first();
        return Response.json({ phase, result, replay, entered, lateFinished,
          sends, refunds, outageObserved, faultedCalls, logs, slowBeforeSendMs, observations,
          execution: { state: persisted.state, billing: persisted.result?.billing ?? null,
            failurePhase: persisted.failurePhase ?? null },
          reservation: { state: pool.reservations[0].state,
            reservedCostMicros: pool.reservations[0].reservedCostMicros,
            chargedCostMicros: pool.reservations[0].chargedCostMicros ?? null },
          call: { state: call.state, billing: (learning ? JSON.parse(call.payload).result?.billing : JSON.parse(call.payload).billing) ?? null },
        });
      }};
    `,
  },
  bundle: true,
  write: false,
  platform: "browser",
  external: ["node:*"],
  format: "esm",
});

for (const phase of [
  "before-send",
  "identity",
  "d1-outage",
  "receipt-identity",
  "success",
  "learning-slow-before-send",
  "learning-preflight-timeout",
  "learning-provider-timeout",
  "learning-ignored-transport",
  "learning-late-transport",
]) {
  test(
    `native executor: ${phase} preserves send and billing boundaries`,
    { timeout: 20000 },
    async () => {
      let outbound = 0;
      const mf = new Miniflare({
        modules: true,
        script: outputFiles[0].text,
        compatibilityDate: "2026-05-15",
        compatibilityFlags: ["nodejs_compat"],
        host: "127.0.0.1",
        port: 0,
        inspectorPort: 0,
        cf: false,
        log: new NoOpLog(),
        d1Databases: { DB: "synthetic-native-execution" },
        d1Persist: false,
        async outboundService(request) {
          outbound++;
          assert.equal(
            request.url,
            "https://api.deepseek.com/chat/completions",
          );
          assert.equal(request.method, "POST");
          if (phase === "learning-provider-timeout")
            await new Promise((resolve) => setTimeout(resolve, 350));
          return Response.json(
            {
              model: "deepseek-flash",
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content: JSON.stringify({
                      text: "Synthetic verified output.",
                    }),
                  },
                },
              ],
              usage: {
                prompt_tokens: 1000,
                completion_tokens: 2,
                total_tokens: 1002,
              },
            },
            { headers: { "x-request-id": "synthetic-native-response" } },
          );
        },
      });
      try {
        const db = await mf.getD1Database("DB");
        for (const ddl of [
          "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
          "CREATE TABLE material_intakes(intake_id TEXT PRIMARY KEY,state TEXT NOT NULL,payload TEXT NOT NULL)",
          "CREATE TABLE material_model_calls(attempt_id TEXT PRIMARY KEY,intake_id TEXT NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL)",
          "CREATE TABLE auth_users(id TEXT PRIMARY KEY)",
          ...learningTables,
        ])
          await db.prepare(ddl).run();
        const result = await (
          await mf.dispatchFetch(`http://localhost/${phase}`)
        ).json();
        assert.equal(result.refunds, 0);
        assert.equal(result.reservation.reservedCostMicros, 1000000);
        assert.equal(result.observations.length, 2);
        for (const [index, observation] of result.observations.entries()) {
          assert.equal(observation.step, "learning_timing");
          assert.equal(observation.route, "grade");
          assert.equal(
            observation.status,
            (index ? result.replay : result.result).success ? 200 : 503,
          );
          assert.ok(
            Object.values(observation.timingsMs).every(
              (ms) => Number.isFinite(ms) && ms >= 0,
            ),
          );
        }
        assert.equal(result.observations[1].counts.provider_headers, undefined);
        assert.ok(
          !JSON.stringify(result.observations).includes("SYNTHETIC_ONLY"),
        );
        for (const entry of result.logs) {
          assert.ok(
            Object.keys(entry).every((key) =>
              ["step", "phase", "code", "status", "operationId"].includes(key),
            ),
          );
          if ("operationId" in entry)
            assert.match(entry.operationId, /^[a-f0-9-]{36}$/);
          assert.ok(
            [
              "send_authorization",
              "identity_revalidation",
              "preflight_timeout",
              "permit_expiry",
              "image_policy",
              "transport",
              "response_read",
              "response_validation",
              "capture_persist",
              "ledger_finish",
              "receipt_identity",
              "fetch_enter",
              "fetch_response",
            ].includes(entry.phase),
          );
          if ("code" in entry) assert.equal(entry.code, "UNAVAILABLE");
          if ("status" in entry)
            assert.ok(
              Number.isInteger(entry.status) &&
                entry.status >= 100 &&
                entry.status <= 599,
            );
        }
        if (
          ["success", "receipt-identity", "learning-slow-before-send"].includes(
            phase,
          )
        ) {
          assert.deepEqual(
            result.result,
            phase === "receipt-identity"
              ? { code: "UNAVAILABLE" }
              : { success: true },
          );
          assert.deepEqual(result.replay, { success: true });
          assert.equal(outbound, 1);
          assert.equal(result.sends, 1);
          assert.equal(result.execution.state, "complete");
          assert.equal(result.reservation.state, "consumed");
          assert.equal(result.reservation.chargedCostMicros, 2016);
          if (phase === "learning-slow-before-send")
            assert.ok(result.slowBeforeSendMs > 150);
          const logs = [
            { step: "model_execution", phase: "fetch_enter" },
            { step: "model_execution", phase: "fetch_response", status: 200 },
          ];
          if (phase === "receipt-identity") {
            assert.equal(result.entered, true);
            assert.equal(result.lateFinished, true);
            assert.equal(result.execution.billing, "reported");
            assert.deepEqual(result.call, {
              state: "complete",
              billing: "reported",
            });
            logs.push({
              step: "model_execution",
              phase: "receipt_identity",
              code: "UNAVAILABLE",
              status: 503,
            });
          }
          assert.deepEqual(result.logs, logs);
          return;
        }
        assert.deepEqual(result.result, { code: "UNAVAILABLE" });
        assert.deepEqual(result.replay, { code: "UNAVAILABLE" });
        if (phase.startsWith("learning-")) {
          assert.equal(outbound, phase === "learning-provider-timeout" ? 1 : 0);
          assert.equal(
            result.sends,
            phase === "learning-preflight-timeout" ? 0 : 1,
          );
          assert.equal(result.execution.state, "unknown");
          assert.equal(result.execution.billing, "unknown");
          assert.equal(
            result.execution.failurePhase,
            phase === "learning-preflight-timeout"
              ? "preflight_timeout"
              : "transport",
          );
          assert.equal(result.reservation.state, "unknown");
          assert.equal(result.reservation.chargedCostMicros, null);
          assert.deepEqual(result.call, {
            state: "unknown",
            billing: "unknown",
          });
          if (phase === "learning-preflight-timeout") {
            assert.equal(result.entered, true);
            assert.equal(result.lateFinished, true);
            assert.ok(
              !result.logs.some((entry) => entry.phase.startsWith("fetch_")),
            );
          }
          return;
        }
        assert.equal(outbound, 0);
        assert.equal(result.sends, 0);
        assert.equal(result.reservation.chargedCostMicros, null);
        assert.ok(
          !result.logs.some((entry) => entry.phase.startsWith("fetch_")),
        );
        if (phase === "d1-outage") {
          assert.equal(result.outageObserved, true);
          assert.ok(result.faultedCalls > 0);
          assert.deepEqual(result.execution, {
            state: "dispatch_intent",
            billing: null,
            failurePhase: null,
          });
          assert.equal(result.reservation.state, "reserved");
          assert.deepEqual(result.call, { state: "pending", billing: null });
          assert.ok(
            result.logs.some(
              (entry) =>
                entry.phase === "identity_revalidation" &&
                entry.code === "UNAVAILABLE",
            ),
          );
          assert.ok(
            result.logs.some(
              (entry) =>
                entry.phase === "capture_persist" &&
                entry.code === "UNAVAILABLE",
            ),
          );
        } else {
          assert.equal(result.entered, true);
          assert.equal(result.lateFinished, true);
          assert.deepEqual(result.execution, {
            state: "unknown",
            billing: "unknown",
            failurePhase:
              phase === "before-send"
                ? "send_authorization"
                : "identity_revalidation",
          });
          assert.equal(result.reservation.state, "unknown");
          assert.deepEqual(result.call, {
            state: "complete",
            billing: "unknown",
          });
        }
      } finally {
        await mf.dispose();
      }
    },
  );
}
