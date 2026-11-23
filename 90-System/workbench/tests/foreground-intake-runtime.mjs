// Actual public routes and D1 statements; all files, sessions and models are
// explicitly synthetic. Miniflare supplies isolated D1; the app runs in Node.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  ALICE,
  BOB,
  OWNER,
  runtimeFixture,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { syntheticProvider, textPdf } from "./fixtures/stage2-dataset.mjs";

const operation = (status, operationId = crypto.randomUUID()) => ({
  contractVersion: "unnc-stage2-v1",
  operationId,
  intakeId: status.intakeId,
  expectedRevision: status.revision,
});
const job = (status) => ({
  kind: status.modelJob ? "draft" : "parse",
  intakeId: status.intakeId,
  revision: status.revision,
  attempt: status.attempt,
  ...(status.modelJob ? { operationId: status.modelJob.operationId } : {}),
});
async function successful(response) {
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}
async function record(f, intakeId) {
  return JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(intakeId)
        .first()
    ).payload,
  );
}
async function saveRecord(f, value) {
  await f.run(
    "UPDATE material_intakes SET state=?,revision=?,attempt=?,retention_until=?,payload=? WHERE intake_id=?",
    value.status.state,
    value.status.revision,
    value.status.attempt,
    value.status.retentionUntil,
    JSON.stringify(value),
    value.status.intakeId,
  );
}
async function snapshot(f) {
  // D1 forbids reading its own _cf_METADATA table. Compare every application
  // table and object; no application query errors are caught or ignored here.
  const tables = (
    await f.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name!='_cf_METADATA' ORDER BY name",
    ).all()
  ).results;
  return JSON.stringify({
    tables: await Promise.all(
      tables.map(async ({ name }) => {
        assert.match(name, /^[a-z_]+$/i);
        const rows = (await f.DB.prepare(`SELECT * FROM ${name}`).all())
          .results;
        return [name, rows.map((row) => JSON.stringify(row)).sort()];
      }),
    ),
    originals: await Promise.all(
      [...f.objects.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(async ([key, bytes]) => [key, await f.api.bytesHash(bytes)]),
    ),
  });
}
async function fixture(t, runtime, { parse, classify, scheduler } = {}) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {bindSiteMaintenance,withSiteMaintenanceRequest} from "./cloud/access/site-maintenance.ts";export {sessionRole} from "./cloud/handler.ts";export {IntakeError} from "./lib/intake/errors.ts";export {draftValidator} from "./lib/intake/validation.ts";export {readPrivateOriginalSnapshot,privateOriginalQuestionSet} from "./cloud/learning/private-source.ts";',
  });
  const parser = api.createIntakeDocumentParser();
  const counts = { parse: 0, model: 0 };
  let modules;
  const f = await runtimeFixture(t, {
    api,
    runtime,
    ownerPreview: true,
    runtimeOptions: { requestDrivenIntake: true },
    parser: {
      async parse(...args) {
        counts.parse++;
        return parse ? parse(parser, ...args) : parser.parse(...args);
      },
    },
    provider: {
      ...syntheticProvider,
      async classify(input) {
        counts.model++;
        return classify ? classify(input) : syntheticProvider.classify(input);
      },
    },
    extendModules(ports, options, { DB, api }) {
      modules = api.createStage2Modules(DB, ports, {
        ...options,
        requestDrivenIntake: true,
      });
      return modules;
    },
    async beforeRuntime({ env }) {
      if (!scheduler) return;
      env.ROUTINE_FIRE = {
        idFromName: (name) => name,
        get() {
          return { async scheduleAutomaticUploads() {} };
        },
      };
    },
  });
  const pending = [];
  const send = async (actor, route, options) => {
    const request = await f.request(actor, route, options);
    return api.withSiteMaintenanceRequest(request, f.env, api.sessionRole, () =>
      api.cloudRequest(request, f.env, (work) => pending.push(work)),
    );
  };
  const stage = async (actor = ALICE) => {
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", "synthetic.pdf");
    form.set("file", new Blob([textPdf()]), "synthetic.pdf");
    return successful(
      await send(actor, "/intake/upload", { method: "POST", form }),
    );
  };
  const advance = async (actor, input) =>
    successful(await send(actor, "/intake/draft", { method: "POST", input }));
  const status = async (actor, intakeId) =>
    successful(await send(actor, "/intake/status?intakeId=" + intakeId));
  return { ...f, modules, counts, pending, send, stage, advance, status };
}

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: cancelling an already unknown result overrides its old completed recognition receipt`, async (t) => {
    const f = await fixture(t, runtime, {
      async classify() {
        throw new f.api.IntakeError("UNAVAILABLE", 503, true);
      },
    });
    const ready = await f.advance(ALICE, operation(await f.stage()));
    const input = operation(ready, ready.modelJob.operationId);
    await f.advance(ALICE, input);
    const unknown = await record(f, ready.intakeId);
    unknown.status.modelJob.state = "unknown";
    await saveRecord(f, unknown);
    await f.run(
      "UPDATE material_intake_operations SET receipt=? WHERE actor_id=? AND route='/intake/draft' AND operation_id=?",
      JSON.stringify(unknown.status),
      ALICE,
      input.operationId,
    );
    const cancel = operation(unknown.status);
    const cancelled = await successful(
      await f.send(ALICE, "/intake/cancel", { method: "POST", input: cancel }),
    );
    assert.equal(cancelled.state, "cancelled");
    assert.equal(cancelled.modelJob.state, "unknown");
    assert.deepEqual(
      await f.advance(ALICE, input),
      cancelled,
      "old completed receipt cannot resurrect the removed record",
    );
    assert.deepEqual(await f.status(ALICE, ready.intakeId), cancelled);
    assert.equal(f.counts.model, 1);
  });
  test(`${runtime}: settled unsafe response is failed rather than unknown, with one model attempt`, async (t) => {
    const f = await fixture(t, runtime, {
      async classify(input) {
        const draft = await syntheticProvider.classify(input);
        draft.classification.evidence = [
          { page: 1, excerpt: "Invented required evidence", unit: "page" },
        ];
        return draft;
      },
    });
    const ready = await f.advance(ALICE, operation(await f.stage()));
    const input = operation(ready, ready.modelJob.operationId);
    const failed = await f.advance(ALICE, input);
    assert.equal(failed.state, "awaiting_confirmation");
    assert.equal(failed.modelJob.state, "failed");
    assert.deepEqual(failed.failure, {
      code: "UNSAFE_OUTPUT",
      retryable: false,
    });
    assert.equal(failed.draft, null);
    assert.deepEqual(await f.advance(ALICE, input), failed);
    assert.equal(f.counts.model, 1);
    const persisted = await record(f, ready.intakeId);
    assert.equal(
      persisted.pages.length,
      1,
      "failed recognition retains the parsed source",
    );
    assert.match(persisted.pages[0].text, /SYNTHETIC_SOURCE_ONLY/);
    assert.equal(
      persisted.original.serverSha256,
      await f.api.bytesHash(textPdf()),
    );
  });
  test(`${runtime}: unverified exercise references keep a reviewable material draft without resending`, async (t) => {
    const f = await fixture(t, runtime, {
      async classify(input) {
        const draft = await syntheticProvider.classify(input);
        draft.recallQuestions = [
          {
            prompt: "Synthetic question?",
            sources: [{ page: 1, excerpt: "x".repeat(501) }],
          },
        ];
        return f.api.draftValidator.validate(draft, input);
      },
    });
    const ready = await f.advance(ALICE, operation(await f.stage()));
    const input = operation(ready, ready.modelJob.operationId);
    const completed = await f.advance(ALICE, input);
    assert.equal(completed.modelJob.state, "complete");
    assert.equal(completed.failure, null);
    assert.equal(completed.draft.value.recallQuestions, undefined);
    assert.ok(completed.draft.value.classification);
    assert.equal(
      completed.draft.value.warnings.some((warning) =>
        /练习或引用未通过核对/.test(warning),
      ),
      true,
    );
    assert.equal(
      completed.draft.value.warnings.includes(
        "本次生成有 1 道题因核对或数量限制未保留。",
      ),
      true,
    );
    assert.deepEqual(await f.advance(ALICE, input), completed);
    assert.equal(f.counts.model, 1);
  });
  test(`${runtime}: equivalent evidence and isolated bad questions persist through confirmation and private-source reads`, async (t) => {
    let literal;
    const f = await fixture(t, runtime, {
      async classify(input) {
        const draft = await syntheticProvider.classify(input);
        literal = input.extractedPages[0].text;
        const source = {
          page: 1,
          excerpt: literal.replace(/ /g, "\n"),
          unit: "page",
        };
        draft.classification.evidence = [source];
        draft.tasks[0].evidence = [source];
        draft.recallQuestions = [
          { prompt: "What should be reviewed?", sources: [source] },
          {
            prompt: "Unsupported question?",
            sources: [{ page: 1, excerpt: "Invented quotation", unit: "page" }],
          },
        ];
        return f.api.draftValidator.validate(draft, input);
      },
    });
    const ready = await f.advance(ALICE, operation(await f.stage()));
    const request = operation(ready, ready.modelJob.operationId);
    const originals = [...f.objects.entries()].map(([key, bytes]) => [
      key,
      Array.from(bytes),
    ]);
    const completed = await f.advance(ALICE, request);
    assert.equal(completed.modelJob.state, "complete");
    assert.equal(completed.failure, null);
    const draft = completed.draft.value;
    assert.equal(draft.classification.evidence[0].excerpt, literal);
    assert.equal(draft.tasks[0].evidence[0].excerpt, literal);
    assert.equal(draft.recallQuestions.length, 1);
    assert.equal(draft.recallQuestions[0].sources[0].excerpt, literal);
    assert.match(draft.warnings.at(-1), /未保留/);
    assert.deepEqual(await f.advance(ALICE, request), completed);
    assert.deepEqual(await f.status(ALICE, ready.intakeId), completed);
    const receipt = await successful(
      await f.send(ALICE, "/intake/confirm", {
        method: "POST",
        input: { ...f.confirmation(completed), tasks: [] },
      }),
    );
    const snapshot = await f.api.readPrivateOriginalSnapshot(
      f.DB,
      ALICE,
      receipt.materialVersionId,
    );
    const questions = await f.api.privateOriginalQuestionSet(snapshot);
    assert.equal(questions.questions.length, 1);
    assert.equal(questions.questions[0].sourceText[0].text, literal);
    assert.equal(
      questions.questions[0].sources[0].excerptHash,
      await f.api.bytesHash(new TextEncoder().encode(literal)),
    );
    assert.deepEqual(
      [...f.objects.entries()].map(([key, bytes]) => [key, Array.from(bytes)]),
      originals,
    );
    assert.deepEqual(f.counts, { parse: 1, model: 1 });
  });
  test(`${runtime}: unknown cancellation fences late model success and preserves held usage and originals`, async (t) => {
    let enter, release;
    const entered = new Promise((resolve) => {
      enter = resolve;
    });
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    t.after(() => release());
    const f = await fixture(t, runtime, {
      async classify(input) {
        enter();
        await gate;
        return syntheticProvider.classify(input);
      },
    });
    for (const sql of stage3SchemaPlan("0012-ai-daily-usage.sql").statements)
      await f.run(sql);
    const ready = await f.advance(ALICE, operation(await f.stage()));
    const request = operation(ready, ready.modelJob.operationId);
    const work = f.send(ALICE, "/intake/draft", {
      method: "POST",
      input: request,
    });
    await entered;
    const running = await f.status(ALICE, ready.intakeId);
    // A disconnected worker may already have been classified as uncertain.
    // Preserve that delivery/fee fence even when its local work returns late.
    const uncertain = await record(f, ready.intakeId);
    uncertain.status.modelJob.state = "unknown";
    await saveRecord(f, uncertain);
    const heldId = crypto.randomUUID();
    await f.run(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,'2026-10-27',?,'upload',?,0,1000000,NULL,'unknown')",
      heldId,
      "native:" + ALICE,
      "a".repeat(64),
    );
    const held = await f.DB.prepare(
      "SELECT * FROM ai_daily_usage WHERE attempt_id=?",
    )
      .bind(heldId)
      .first();
    const originals = [...f.objects.entries()].map(([key, value]) => [
      key,
      Array.from(value),
    ]);
    const cancel = operation(running);
    assert.equal(
      (await f.send(BOB, "/intake/cancel", { method: "POST", input: cancel }))
        .status,
      404,
    );
    const cancelled = await successful(
      await f.send(ALICE, "/intake/cancel", { method: "POST", input: cancel }),
    );
    assert.equal(cancelled.state, "cancelled");
    assert.equal(cancelled.modelJob.state, "unknown");
    assert.deepEqual(
      await successful(
        await f.send(ALICE, "/intake/cancel", {
          method: "POST",
          input: cancel,
        }),
      ),
      cancelled,
    );
    assert.equal(
      (
        await f.send(ALICE, "/intake/cancel", {
          method: "POST",
          input: operation(running),
        })
      ).status,
      409,
    );
    release();
    assert.equal(
      (await work).status,
      409,
      "late success cannot replace cancellation",
    );
    assert.deepEqual(await f.status(ALICE, ready.intakeId), cancelled);
    assert.equal(
      (
        await f.send(ALICE, "/intake/resume", {
          method: "POST",
          input: operation(cancelled),
        })
      ).status,
      409,
      "possibly billed attempt cannot be retried by resume",
    );
    assert.deepEqual(
      await f.DB.prepare("SELECT * FROM ai_daily_usage WHERE attempt_id=?")
        .bind(heldId)
        .first(),
      held,
    );
    assert.deepEqual(
      [...f.objects.entries()].map(([key, value]) => [key, Array.from(value)]),
      originals,
    );
    assert.equal(f.counts.model, 1);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      0,
    );
  });
  test(`${runtime}: ordinary and owner use separate foreground parse and exact queued draft requests`, async (t) => {
    let barrier;
    const f = await fixture(t, runtime, {
      scheduler: true,
      async classify(input) {
        barrier.enter();
        await barrier.gate;
        return syntheticProvider.classify(input);
      },
    });
    for (const actor of [ALICE, OWNER]) {
      const before = { ...f.counts };
      const staged = await f.stage(actor);
      assert.equal(staged.state, "staged");
      assert.equal(staged.attempt, 0);
      assert.deepEqual(f.counts, before);
      assert.ok(
        f.pending.length >= 1,
        "request-driven upload waitUntil scheduler wake requires ROUTINE_FIRE",
      );
      const wake = f.pending.splice(0);
      await Promise.all(wake);
      assert.equal(f.jobs.length, 0, "upload must not enqueue a parse");

      const parseInput = operation(staged);
      // Deliberately discard the HTTP response, as a disconnected client does.
      await successful(
        await f.send(actor, "/intake/draft", {
          method: "POST",
          input: parseInput,
        }),
      );
      const parsed = await f.status(actor, staged.intakeId);
      assert.equal(parsed.state, "awaiting_confirmation");
      assert.equal(parsed.attempt, 1);
      assert.equal(parsed.modelJob.state, "queued");
      assert.equal(parsed.modelJob.revision, parsed.revision);
      assert.equal(parsed.modelJob.attempt, parsed.attempt);
      assert.equal(parsed.draft, null);
      assert.equal(parsed.receipt.accountId, actor);
      assert.equal(
        parsed.receipt.serverSha256,
        await f.api.bytesHash(textPdf()),
      );
      assert.equal(f.counts.parse, before.parse + 1);
      assert.equal(f.counts.model, before.model);
      assert.deepEqual(await f.advance(actor, parseInput), parsed);
      assert.equal(f.counts.parse, before.parse + 1);
      assert.equal(
        (
          await f.send(actor, "/intake/draft", {
            method: "POST",
            input: operation(parsed),
          })
        ).status,
        409,
        "a new client operation cannot replace the queued job",
      );

      const draftInput = operation(parsed, parsed.modelJob.operationId);
      let entered;
      let release;
      const started = new Promise((resolve) => {
        entered = resolve;
      });
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      barrier = { enter: entered, gate };
      const first = f.advance(actor, draftInput);
      await Promise.race([
        started,
        first.then(() => {
          throw new Error("Draft completed before the synthetic provider gate");
        }),
      ]);
      try {
        const duplicate = await f.advance(actor, draftInput);
        assert.equal(duplicate.modelJob.state, "running");
        assert.equal(duplicate.modelJob.operationId, draftInput.operationId);
        assert.equal(f.counts.model, before.model + 1);
      } finally {
        release();
      }
      const completed = await first;
      assert.equal(completed.modelJob.state, "complete");
      assert.equal(completed.modelJob.operationId, draftInput.operationId);
      assert.equal(completed.attempt, 2);
      assert.ok(completed.draft);
      assert.deepEqual(await f.advance(actor, draftInput), completed);
      assert.equal(f.counts.model, before.model + 1);
      assert.equal(f.counts.parse, before.parse + 1);
      await Promise.all(f.pending.splice(0));
      assert.equal(f.jobs.length, 0, "waitUntil is scheduler wake, not parse");
    }
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM account_task_content",
        ).first()
      ).n,
      0,
    );
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      0,
    );
  });

  test(`${runtime}: explicit failed retry and pre-existing parsed uploads remain supported`, async (t) => {
    let fail = true;
    const f = await fixture(t, runtime, {
      async classify(input) {
        if (fail) throw new Error("Synthetic provider failed before a result");
        return syntheticProvider.classify(input);
      },
    });
    const queued = await f.advance(ALICE, operation(await f.stage()));
    const input = operation(queued, queued.modelJob.operationId);
    const failed = await f.advance(ALICE, input);
    assert.equal(failed.modelJob.state, "failed");
    assert.equal(failed.draft, null);
    assert.deepEqual(await f.advance(ALICE, input), failed);
    assert.equal(
      f.counts.model,
      1,
      "failure receipt replay must not send again",
    );
    await f.instance.reconcile(false);
    assert.equal(f.counts.model, 1, "background cannot retry a failed model");
    fail = false;
    const retried = await f.advance(ALICE, operation(failed));
    assert.equal(retried.modelJob.state, "complete");
    assert.ok(retried.draft);
    assert.equal(f.counts.model, 2);
    const legacy = await record(
      f,
      (await f.advance(BOB, operation(await f.stage(BOB)))).intakeId,
    );
    delete legacy.status.modelJob;
    await saveRecord(f, legacy);
    assert.equal(
      (await f.advance(BOB, operation(legacy.status))).modelJob.state,
      "complete",
    );
    assert.deepEqual(f.counts, { parse: 2, model: 3 });
  });

  test(`${runtime}: GET and every background entry leave staged and old queued uploads untouched`, async (t) => {
    const f = await fixture(t, runtime);
    const staged = await f.stage();
    const old = await f.advance(BOB, operation(await f.stage(BOB)));
    const oldRecord = await record(f, old.intakeId);
    oldRecord.touchedAt = new Date(Date.now() - 86400000).toISOString();
    await saveRecord(f, oldRecord);
    const before = await snapshot(f);
    for (const status of [staged, old]) {
      assert.deepEqual(
        await f.status(status === staged ? ALICE : BOB, status.intakeId),
        status,
      );
      assert.deepEqual(
        await f.modules.background.pendingJobs(status.intakeId),
        [],
      );
      assert.equal(await f.instance.process(job(status)), false);
      assert.equal(await f.modules.background.process(job(status)), false);
      await f.modules.background.enqueue(job(status));
    }
    assert.deepEqual(await f.modules.background.pendingJobs(), []);
    assert.deepEqual(await f.modules.background.recoverExpiredWork(false), []);
    assert.deepEqual(await f.modules.background.reclaim(false), []);
    assert.deepEqual(await f.instance.reconcile(false), []);
    assert.deepEqual(await f.instance.reconcile(true), []);
    assert.equal(await snapshot(f), before);
    assert.deepEqual(f.counts, { parse: 1, model: 0 });
    assert.equal(f.pending.length, 0);
    assert.equal(f.jobs.length, 0);
  });

  test(`${runtime}: resume waits idle for POST, and active validation or parsing cannot be claimed twice`, async (t) => {
    let entered;
    let release;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const f = await fixture(t, runtime, {
      async parse(parser, ...args) {
        entered();
        await gate;
        return parser.parse(...args);
      },
    });
    t.after(() => release());
    const staged = await f.stage();
    const cancelled = await successful(
      await f.send(ALICE, "/intake/cancel", {
        method: "POST",
        input: operation(staged),
      }),
    );
    const resumeInput = operation(cancelled);
    const resumed = await successful(
      await f.send(ALICE, "/intake/resume", {
        method: "POST",
        input: resumeInput,
      }),
    );
    assert.equal(resumed.state, "validating");
    assert.equal((await record(f, staged.intakeId)).workDeadline, null);
    assert.equal(f.pending.length, 0);
    assert.equal(f.jobs.length, 0);
    assert.deepEqual(f.counts, { parse: 0, model: 0 });
    assert.deepEqual(
      await successful(
        await f.send(ALICE, "/intake/resume", {
          method: "POST",
          input: resumeInput,
        }),
      ),
      resumed,
    );
    const parsing = f.advance(ALICE, operation(resumed));
    await Promise.race([
      started,
      parsing.then(() => {
        throw new Error("Parse completed before the synthetic parser gate");
      }),
    ]);
    const active = await f.status(ALICE, staged.intakeId);
    assert.equal(active.state, "parsing");
    assert.deepEqual(await f.advance(ALICE, operation(active)), active);
    assert.equal(f.counts.parse, 1);
    release();
    const ready = await parsing;
    assert.equal(ready.modelJob.state, "queued");
    assert.equal(
      ready.attempt,
      resumed.attempt,
      "resume already incremented the parse attempt",
    );

    const validating = await record(f, (await f.stage(BOB)).intakeId);
    validating.status.state = "validating";
    validating.status.attempt = 1;
    validating.workDeadline = new Date(Date.now() + 60000).toISOString();
    await saveRecord(f, validating);
    const before = await snapshot(f);
    assert.deepEqual(
      await f.advance(BOB, operation(validating.status)),
      validating.status,
    );
    assert.equal(await snapshot(f), before);
    assert.deepEqual(f.counts, { parse: 1, model: 0 });
  });

  test(`${runtime}: running, unknown and expired attempts never resend or refund during foreground recovery`, async (t) => {
    const f = await fixture(t, runtime);
    for (const sql of stage3SchemaPlan("0012-ai-daily-usage.sql").statements)
      await f.run(sql);
    for (const kind of ["running", "unknown", "expired"]) {
      const ready = await f.advance(ALICE, operation(await f.stage()));
      const value = await record(f, ready.intakeId);
      value.status.modelJob.state = "running";
      value.workDeadline = new Date(Date.now() + 60000).toISOString();
      await saveRecord(f, value);
      const attemptId = crypto.randomUUID();
      await new f.api.D1DraftAttemptLedger(f.DB).begin({
        attemptId,
        intakeId: ready.intakeId,
        operationId: ready.modelJob.operationId,
        provider: "deepseek",
        model: "deepseek-flash",
        startedAt: new Date().toISOString(),
        approvalId: "synthetic_held_attempt_only",
        reservedCostMicros: 1000000,
      });
      await f.run(
        "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,'2026-10-17',?,'upload',?,0,1000000,NULL,'reserved')",
        attemptId,
        "native:" + ALICE,
        "a".repeat(64),
      );
      if (kind === "unknown") {
        value.status.modelJob.state = "unknown";
        value.workDeadline = null;
      } else if (kind === "expired") {
        value.workDeadline = new Date(Date.now() - 60000).toISOString();
      }
      await saveRecord(f, value);
      const before = await snapshot(f);
      const projected = await f.status(ALICE, ready.intakeId);
      assert.equal(
        projected.modelJob.state,
        kind === "running" ? "running" : "unknown",
      );
      for (const id of [ready.modelJob.operationId, crypto.randomUUID()]) {
        const response = await f.send(ALICE, "/intake/draft", {
          method: "POST",
          input: operation(value.status, id),
        });
        assert.equal(response.status, 409, await response.clone().text());
      }
      assert.equal(await f.instance.process(job(ready)), false);
      assert.deepEqual(await f.instance.reconcile(false), []);
      assert.deepEqual(
        await f.modules.background.recoverExpiredWork(false),
        [],
      );
      assert.equal(
        await snapshot(f),
        before,
        "uncertain work and reservation must remain exact",
      );
      assert.equal(f.counts.model, 0);
    }
    const expired = await record(f, (await f.stage()).intakeId);
    expired.status.retentionUntil = new Date(Date.now() - 60000).toISOString();
    await saveRecord(f, expired);
    const before = await snapshot(f);
    assert.equal(
      (
        await f.send(ALICE, "/intake/draft", {
          method: "POST",
          input: operation(expired.status),
        })
      ).status,
      409,
    );
    assert.equal(await snapshot(f), before);
    assert.deepEqual(f.counts, { parse: 3, model: 0 });
  });

  test(`${runtime}: foreground requests retain session, CSRF, ownership and maintenance checks`, async (t) => {
    const f = await fixture(t, runtime);
    const staged = await f.stage();
    const input = operation(staged);
    for (const [actor, headers, expected] of [
      [ALICE, { "X-Workbench-CSRF": "" }, 403],
      [ALICE, { Origin: "https://untrusted.invalid" }, 403],
      [undefined, {}, 401],
      [BOB, {}, 404],
      [OWNER, {}, 404],
    ]) {
      const before = await snapshot(f);
      assert.equal(
        (
          await f.send(actor, "/intake/draft", {
            method: "POST",
            input,
            headers,
          })
        ).status,
        expected,
      );
      assert.equal(await snapshot(f), before);
    }
    f.api.bindSiteMaintenance(f.DB);
    await f.run(
      "INSERT INTO task_sync_state VALUES('site:maintenance',?)",
      JSON.stringify({
        enabled: true,
        message: "Synthetic maintenance",
        estimatedRestoreAt: "稍后",
        retryAfter: 60,
      }),
    );
    const before = await snapshot(f);
    const blocked = await f.send(ALICE, "/intake/draft", {
      method: "POST",
      input,
    });
    assert.equal(blocked.status, 503);
    assert.equal(blocked.headers.get("X-Workbench-Maintenance"), "1");
    assert.equal(await snapshot(f), before);
    await f.run(
      "UPDATE task_sync_state SET payload=json_set(payload,'$.enabled',json('false')) WHERE id='site:maintenance'",
    );
    const ready = await f.advance(ALICE, input);
    await f.run(
      "UPDATE task_sync_state SET payload=json_set(payload,'$.enabled',json('true')) WHERE id='site:maintenance'",
    );
    const queued = await snapshot(f);
    assert.equal(
      (
        await f.send(ALICE, "/intake/draft", {
          method: "POST",
          input: operation(ready, ready.modelJob.operationId),
        })
      ).status,
      503,
    );
    assert.equal(await snapshot(f), queued);
    assert.equal(f.counts.model, 0);
    const ownerReady = await f.advance(OWNER, operation(await f.stage(OWNER)));
    assert.equal(ownerReady.modelJob.state, "queued");
    assert.equal(
      (
        await f.advance(
          OWNER,
          operation(ownerReady, ownerReady.modelJob.operationId),
        )
      ).modelJob.state,
      "complete",
    );
    await f.run(
      "UPDATE task_sync_state SET payload=json_set(payload,'$.enabled',json('false')) WHERE id='site:maintenance'",
    );
    await f.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
    const revoked = await snapshot(f);
    assert.equal(
      (
        await f.send(ALICE, "/intake/draft", {
          method: "POST",
          input: operation(ready, ready.modelJob.operationId),
        })
      ).status,
      401,
    );
    assert.equal(await snapshot(f), revoked);
    assert.deepEqual(f.counts, { parse: 2, model: 1 });
  });
}

test("SQLite: foreground responses revalidate the session after both parse and model await", async (t) => {
  for (const phase of ["parse", "model"]) {
    let entered;
    let release;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    t.after(() => release());
    const f = await fixture(
      t,
      "SQLite",
      phase === "parse"
        ? {
            async parse(parser, ...args) {
              entered();
              await gate;
              return parser.parse(...args);
            },
          }
        : {
            async classify(input) {
              entered();
              await gate;
              return syntheticProvider.classify(input);
            },
          },
    );
    let status = await f.stage();
    if (phase === "model") status = await f.advance(ALICE, operation(status));
    const pending = f.send(ALICE, "/intake/draft", {
      method: "POST",
      input: operation(status, status.modelJob?.operationId),
    });
    await Promise.race([
      started,
      pending.then(() => {
        throw new Error(
          "Response completed before the synthetic " + phase + " gate",
        );
      }),
    ]);
    await f.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
    release();
    const response = await pending;
    assert.ok(
      [401, 403].includes(response.status),
      await response.clone().text(),
    );
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), ["contractVersion", "error"]);
    assert.ok(["AUTH_REQUIRED", "FORBIDDEN"].includes(body.error.code));
    assert.deepEqual(f.counts, { parse: 1, model: phase === "model" ? 1 : 0 });
  }
});

test("SQLite: explicit reclamation keeps the existing temporary and orphan cleanup without automatic reconciliation or refund", async (t) => {
  const f = await fixture(t, "SQLite");
  const due = await record(f, (await f.stage()).intakeId);
  due.status.retentionUntil = new Date(Date.now() - 60000).toISOString();
  await saveRecord(f, due);
  const unknown = await record(
    f,
    (await f.advance(BOB, operation(await f.stage(BOB)))).intakeId,
  );
  unknown.status.modelJob.state = "unknown";
  await saveRecord(f, unknown);
  const active = await record(f, (await f.stage(OWNER)).intakeId);
  for (const sql of stage3SchemaPlan("0012-ai-daily-usage.sql").statements)
    await f.run(sql);
  await f.run(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,'2026-10-17',?,'upload',?,0,1000000,NULL,'unknown')",
    crypto.randomUUID(),
    "native:" + BOB,
    "b".repeat(64),
  );
  const held = JSON.stringify(
    (await f.DB.prepare("SELECT * FROM ai_daily_usage").all()).results,
  );
  const orphanId = crypto.randomUUID();
  const orphanRef = `original/${ALICE}/${orphanId}`;
  await f.storage.put(orphanRef, textPdf());
  await f.run(
    "INSERT INTO material_intake_artifacts(artifact_id,intake_id,owner_id,private_ref,retention_until,state,formal_ref) VALUES(?,NULL,?,?,?,'pending',NULL)",
    orphanId,
    ALICE,
    orphanRef,
    due.status.retentionUntil,
  );
  const before = await snapshot(f);
  const counts = { ...f.counts };
  assert.deepEqual(await f.instance.reconcile(false), []);
  assert.equal(await snapshot(f), before);
  const expected = [due.status.intakeId, orphanId].sort();
  assert.deepEqual((await f.modules.background.reclaim(true)).sort(), expected);
  assert.equal(
    await snapshot(f),
    before,
    "explicit dry-run must not delete or write",
  );
  assert.deepEqual(
    (await f.modules.background.reclaim(false)).sort(),
    expected,
  );
  assert.equal(
    (await record(f, due.status.intakeId)).status.state,
    "reclaimed",
  );
  assert.equal(f.objects.has(due.original.privateStorageKey), false);
  assert.equal(f.objects.has(orphanRef), false);
  for (const value of [unknown, active]) {
    assert.deepEqual(await record(f, value.status.intakeId), value);
    assert.equal(f.objects.has(value.original.privateStorageKey), true);
  }
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM material_intake_artifacts WHERE state='reclaimed'",
      ).first()
    ).n,
    2,
  );
  assert.equal(
    JSON.stringify(
      (await f.DB.prepare("SELECT * FROM ai_daily_usage").all()).results,
    ),
    held,
  );
  assert.deepEqual(f.counts, counts);
  assert.equal(f.jobs.length, 0);
  assert.equal(f.pending.length, 0);
});
