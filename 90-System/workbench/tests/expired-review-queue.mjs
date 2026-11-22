// Real SQLite/native D1 intake routes with synthetic classification only.
// Expiration is projected read-only; this test never reclaims originals or retries AI.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import {
  COURSE_ID,
  textPdf,
  syntheticProvider,
} from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: expired review drafts stop offering archive without changing originals or uncertain work`, async (t) => {
    const api = await stage2Api(t, {
      additionalExports:
        'export {IntakeRepository} from "./cloud/intake/repository.ts";export * from "./cloud/intake/automatic-processing.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
    });
    let calls = 0;
    const f = await runtimeFixture(t, {
      api,
      runtime,
      runtimeOptions: { requestDrivenIntake: true },
      provider: {
        provider: "deepseek",
        mode: "synthetic",
        async classify(input) {
          calls++;
          assert.equal(input.generateExercises, false);
          const value = await syntheticProvider.classify(input);
          value.tasks = [];
          value.warnings = [];
          value.classification.confidence = "medium";
          return value;
        },
      },
      async beforeRuntime({ DB, run }) {
        for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
          .statements)
          await run(sql);
        api.bindAccountLifecycle(DB, []);
        api.bindSiteMaintenance(DB);
      },
      extendModules(ports, options, { DB }) {
        return api.createStage2Modules(DB, ports, {
          ...options,
          requestDrivenIntake: true,
          materialLifecycle: true,
        });
      },
    });
    const repository = new api.IntakeRepository(f.DB, {
      materialLifecycle: true,
    });
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", "Synthetic review.pdf");
    form.set("file", new Blob([textPdf()]), "Synthetic review.pdf");
    form.set("processingMode", "automatic");
    form.set("courseId", COURSE_ID);
    form.set("generateExercises", "false");
    const uploaded = await f.call(ALICE, "/intake/upload", {
      method: "POST",
      form,
    });
    assert.equal(uploaded.status, 200);
    const { intakeId } = await uploaded.json();
    await f.instance.automatic(false);
    const record = await repository.load(intakeId);
    assert.equal(record.status.state, "awaiting_confirmation");
    assert.equal(record.status.modelJob, undefined);
    assert.equal(record.autoProcess.state, "needs_review");
    assert.equal(record.draft.value.recallQuestions?.length ?? 0, 0);
    assert.equal(calls, 0);
    const now = new Date();
    assert.equal(api.automaticQueueItem(record, now).state, "needs_review");
    const boundary = structuredClone(record);
    boundary.status.retentionUntil = now.toISOString();
    const copy = structuredClone(boundary);
    const expired = api.automaticQueueItem(boundary, now);
    assert.equal(
      expired.state,
      "failed",
      "expired review has no possible successful confirmation",
    );
    assert.equal(expired.errorCode, "RECLAIMED");
    assert.equal(expired.stage, null);
    assert.deepEqual(expired.reviewReasons, []);
    assert.deepEqual(
      boundary,
      copy,
      "projection preserves the draft and original record",
    );
    for (const state of ["running", "unknown"]) {
      const uncertain = structuredClone(boundary);
      uncertain.status.modelJob = {
        operationId: crypto.randomUUID(),
        state,
        revision: uncertain.status.revision,
        attempt: uncertain.status.attempt ?? 1,
      };
      uncertain.workDeadline = now.toISOString();
      const saved = structuredClone(uncertain);
      assert.equal(
        api.automaticQueueItem(uncertain, now).state,
        "unknown",
        "expiry must not turn provider uncertainty into a definite failure",
      );
      assert.deepEqual(uncertain, saved);
      assert.equal(api.automaticClaim(uncertain, now), null);
    }
    const cancelled = structuredClone(boundary);
    cancelled.status.state = "cancelled";
    assert.equal(api.automaticQueueItem(cancelled, now).state, "cancelled");
    const archived = structuredClone(boundary);
    archived.status.state = "committed";
    archived.status.receipt.materialVersionId =
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    archived.status.receipt.committedAt = now.toISOString();
    assert.equal(api.automaticQueueItem(archived, now).state, "archived");

    record.status.retentionUntil = "2020-01-01T00:00:00Z";
    await f.run(
      "UPDATE material_intakes SET retention_until=?,payload=? WHERE intake_id=?",
      record.status.retentionUntil,
      JSON.stringify(record),
      intakeId,
    );
    const originalObjects = [...f.objects.entries()];
    const queue = await f.call(ALICE, "/intake/queue");
    assert.equal(queue.status, 200);
    const item = (await queue.json()).items.find(
      (row) => row.intakeId === intakeId,
    );
    assert.equal(item.state, "failed");
    assert.equal(item.errorCode, "RECLAIMED");
    const confirmation = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(record.status),
    });
    assert.equal(confirmation.status, 409);
    assert.equal((await confirmation.json()).error.code, "RECLAIMED");
    assert.deepEqual(await repository.load(intakeId), record);
    assert.deepEqual([...f.objects.entries()], originalObjects);
    assert.deepEqual(await f.instance.automatic(false), []);
    assert.equal(
      calls,
      0,
      "queue reads and expiry never redispatch classification",
    );
    assert.equal(f.jobs.length, 0);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      0,
    );
  });
}
