// Actual public handler, A+B services, generated PDF, isolated storage and D1.
// The only model is an explicitly synthetic provider; no external paid calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import {
  syntheticProvider,
  officeSample,
  screenshotPng,
} from "./fixtures/stage2-dataset.mjs";

const operation = (status) => ({
  contractVersion: "unnc-stage2-v1",
  operationId: crypto.randomUUID(),
  intakeId: status.intakeId,
  expectedRevision: status.revision,
});
const statusOf = async (f, id) =>
  (await f.call(ALICE, "/intake/status?intakeId=" + id)).json();

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: simultaneous confirmation retries and duplicate uploader yield one version and first contributor`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    const status = await f.upload();
    const input = f.confirmation(status);
    const replies = await Promise.all(
      [1, 2].map(() =>
        f.call(ALICE, "/intake/confirm", { method: "POST", input }),
      ),
    );
    assert.ok(replies.some((r) => r.status === 200));
    assert.ok(
      replies.every((r) => [200, 409].includes(r.status)),
      await Promise.all(replies.map((r) => r.clone().text())),
    );
    const receipt = await (
      await f.call(ALICE, "/intake/confirm", { method: "POST", input })
    ).json();
    const conflict = structuredClone(input);
    conflict.tasks[0].title = "Changed after receipt";
    assert.equal(
      (
        await f.call(ALICE, "/intake/confirm", {
          method: "POST",
          input: conflict,
        })
      ).status,
      409,
    );
    const duplicate = await f.upload(BOB);
    const other = await f.call(BOB, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(duplicate),
    });
    assert.equal(other.status, 200, await other.clone().text());
    const second = await other.json();
    assert.equal(second.materialVersionId, receipt.materialVersionId);
    assert.deepEqual(second.contributor, {
      accountId: ALICE,
      displayName: "Alice_Demo",
    });
    for (const [table, n] of [
      ["material_versions", 1],
      ["material_contributors", 1],
      ["material_task_links", 2],
    ])
      assert.equal(
        (await f.DB.prepare("SELECT count(*) n FROM " + table).first()).n,
        n,
      );
    assert.equal(
      (
        await f.call(
          BOB,
          "/materials/original?originalId=" + status.receipt.originalId,
        )
      ).status,
      404,
    );
    assert.equal(
      (await (await f.call(BOB, "/api/local/data")).json()).tasks.length,
      1,
    );
  });
  test(`${runtime}: cancel fences stale queue, replay stays idempotent, resume reparses and queues draft`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    const staged = await f.stage();
    const oldJob = f.jobs.shift();
    const input = operation(staged);
    const response = await f.call(ALICE, "/intake/cancel", {
      method: "POST",
      input,
    });
    assert.equal(response.status, 200);
    const cancelled = await response.json();
    assert.equal(cancelled.state, "cancelled");
    assert.deepEqual(
      await (
        await f.call(ALICE, "/intake/cancel", { method: "POST", input })
      ).json(),
      cancelled,
    );
    assert.equal(await f.instance.process(oldJob), false);
    const resume = await f.call(ALICE, "/intake/resume", {
      method: "POST",
      input: operation(cancelled),
    });
    assert.equal(resume.status, 200);
    await f.flush();
    const status = await statusOf(f, staged.intakeId);
    assert.equal(status.state, "awaiting_confirmation");
    assert.equal(status.modelJob.state, "complete");
    assert.ok(status.draft);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      0,
    );
  });
  test(`${runtime}: durable outbox recovers lost parse and draft delivery without creating formal tasks`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    const staged = await f.stage();
    f.jobs.length = 0;
    await f.instance.reconcile();
    assert.equal(f.jobs[0].kind, "parse");
    await f.instance.process(f.jobs.shift());
    assert.equal(f.jobs[0].kind, "draft");
    f.jobs.length = 0;
    await f.instance.reconcile();
    assert.equal(f.jobs[0].kind, "draft");
    await f.flush();
    const status = await statusOf(f, staged.intakeId);
    assert.ok(status.draft);
    assert.equal(status.modelJob.state, "complete");
    await f.instance.reconcile();
    assert.equal(f.jobs.length, 0);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM account_task_content",
        ).first()
      ).n,
      0,
    );
  });
  test(`${runtime}: public upload -> queue -> edited draft -> atomic confirmation -> own projection`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    const status = await f.upload();
    assert.equal(status.state, "awaiting_confirmation");
    assert.equal(status.modelJob.state, "complete");
    assert.ok(status.draft);
    const input = f.confirmation(status);
    input.tasks[0].title = "Edited synthetic task";
    const response = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input,
    });
    assert.equal(response.status, 200, await response.clone().text());
    const receipt = await response.json();
    assert.equal(receipt.saved, true);
    assert.match(receipt.taskIds[0], /^site_/);
    const replay = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input,
    });
    assert.deepEqual(await replay.json(), receipt);
    const own = await (await f.call(ALICE, "/api/local/data")).json();
    assert.equal(own.tasks[0].title, "Edited synthetic task");
    assert.equal(
      (await (await f.call(BOB, "/api/local/data")).json()).tasks.length,
      0,
    );
    assert.equal(
      (await f.call(BOB, "/intake/status?intakeId=" + status.intakeId)).status,
      404,
    );
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_task_links").first())
        .n,
      1,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_contributors",
        ).first()
      ).n,
      1,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT payload FROM workbench_snapshot WHERE id='personal'",
        ).first()
      ).payload,
      '{"marker":"SYNTHETIC_LEGACY_UNCHANGED"}',
    );
    const eligibility = await (
      await f.call(ALICE, "/materials/eligibility", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          materialVersionId: receipt.materialVersionId,
        },
      })
    ).json();
    assert.equal(eligibility.eligible, true);
    assert.equal(eligibility.availablePages.length, 0);
    assert.equal(
      (
        await f.call(
          ALICE,
          "/materials/clean-page?materialVersionId=" +
            receipt.materialVersionId +
            "&page=1",
        )
      ).status,
      503,
    );
  });
  test(`${runtime}: ignored A task write rolls back B version/receipt/contribution as one batch`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    const status = await f.upload();
    await f.run(
      `CREATE TRIGGER synthetic_ignore_task BEFORE INSERT ON workbench_snapshot WHEN NEW.id='site-tasks:${ALICE}' BEGIN SELECT RAISE(IGNORE); END`,
    );
    const response = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(status),
    });
    assert.equal(response.status, 503);
    for (const table of [
      "material_versions",
      "material_contributors",
      "material_task_links",
      "account_task_content",
      "account_access_operations",
    ])
      assert.equal(
        (await f.DB.prepare("SELECT count(*) n FROM " + table).first()).n,
        0,
      );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT version_id FROM material_upload_receipts",
        ).first()
      ).version_id,
      null,
    );
    assert.equal(
      (await f.DB.prepare("SELECT state FROM material_intakes").first()).state,
      "awaiting_confirmation",
    );
  });
}

test("in-flight draft receives abort, late result cannot overwrite cancellation or populate tasks", async (t) => {
  let start;
  const started = new Promise((r) => {
    start = r;
  });
  let abort = false;
  const provider = {
    ...syntheticProvider,
    async classify(input) {
      start();
      await new Promise((resolve, reject) => {
        input.signal.addEventListener(
          "abort",
          () => {
            abort = true;
            reject(new Error("synthetic aborted"));
          },
          { once: true },
        );
      });
    },
  };
  const f = await runtimeFixture(t, { provider, parseTimeoutMs: 1000 });
  const staged = await f.stage();
  await f.instance.process(f.jobs.shift());
  const processing = f.instance.process(f.jobs.shift()).catch((e) => e);
  await started;
  const running = await statusOf(f, staged.intakeId);
  assert.equal(running.modelJob.state, "running");
  const response = await f.call(ALICE, "/intake/cancel", {
    method: "POST",
    input: operation(running),
  });
  assert.equal(response.status, 200);
  await processing;
  assert.equal(abort, true);
  const cancelled = await statusOf(f, staged.intakeId);
  assert.equal(cancelled.state, "cancelled");
  assert.equal(cancelled.modelJob.state, "cancelled");
  assert.equal(cancelled.draft, null);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM account_task_content").first())
      .n,
    0,
  );
});

test("default model remains disabled and public routes fail closed without explicitly registered runtime", async (t) => {
  const f = await runtimeFixture(t, { provider: undefined, enabled: false });
  assert.equal((await f.call(ALICE, "/me")).status, 503);
  const disabled = {
    provider: "deepseek",
    mode: "disabled",
    async classify() {
      throw new Error("must not send");
    },
  };
  const on = await runtimeFixture(t, { provider: disabled });
  const status = await on.upload();
  assert.equal(status.modelJob, undefined);
  assert.equal(status.draft, null);
  const response = await on.call(ALICE, "/intake/draft", {
    method: "POST",
    input: operation(status),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).failure.code, "MODEL_DISABLED");
});

test("public Office uploads produce exact document/slide evidence; screenshots fail closed without OCR", async (t) => {
  const f = await runtimeFixture(t);
  for (const [format, unit] of [
    ["docx", "document"],
    ["pptx", "slide"],
  ]) {
    const status = await f.upload(
      ALICE,
      officeSample(format),
      "synthetic." + format,
    );
    assert.equal(status.state, "awaiting_confirmation", JSON.stringify(status));
    assert.equal(status.document.sourceUnit, unit);
    assert.equal(status.document.unitCount, 1);
    assert.equal(status.draft.value.tasks[0].evidence[0].unit, unit);
    const result = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(status),
    });
    assert.equal(result.status, 200, await result.clone().text());
  }
  const image = await f.upload(ALICE, screenshotPng(), "synthetic.png");
  assert.equal(image.state, "failed");
  assert.equal(image.failure.code, "MODEL_DISABLED");
  assert.equal(image.draft, null);
  assert.equal(image.receipt, null);
});

test("model attempt recovery preserves unknown billing/reservation, refuses wrong operation and accepts one late verified settlement", async (t) => {
  const f = await runtimeFixture(t);
  const status = await f.upload();
  const row = await f.DB.prepare(
    "SELECT payload FROM material_intakes WHERE intake_id=?",
  )
    .bind(status.intakeId)
    .first();
  const record = JSON.parse(row.payload);
  const operationId = crypto.randomUUID();
  record.workDeadline = new Date(Date.now() + 60000).toISOString();
  record.status.modelJob = {
    operationId,
    state: "running",
    revision: status.revision,
    attempt: status.attempt,
  };
  await f.run(
    "UPDATE material_intakes SET payload=? WHERE intake_id=?",
    JSON.stringify(record),
    status.intakeId,
  );
  const ledger = new f.api.D1DraftAttemptLedger(f.DB);
  const start = {
    attemptId: crypto.randomUUID(),
    intakeId: status.intakeId,
    operationId,
    provider: "deepseek",
    model: "deepseek-flash",
    startedAt: new Date().toISOString(),
    approvalId: "synthetic_approval_only",
    reservedCostMicros: 100,
  };
  await assert.rejects(
    ledger.begin({ ...start, operationId: crypto.randomUUID() }),
  );
  await ledger.begin(start);
  assert.deepEqual(await ledger.recoverPending(), []);
  await f.call(ALICE, "/intake/cancel", {
    method: "POST",
    input: operation(status),
  });
  assert.deepEqual(await ledger.recoverPending(true), [start.attemptId]);
  assert.equal(
    (await f.DB.prepare("SELECT state FROM material_model_calls").first())
      .state,
    "pending",
  );
  await ledger.recoverPending(false);
  const unknown = await f.DB.prepare(
    "SELECT state,payload FROM material_model_calls",
  ).first();
  assert.equal(unknown.state, "unknown");
  assert.deepEqual(JSON.parse(unknown.payload), start);
  const result = {
    ...start,
    finishedAt: new Date().toISOString(),
    durationMs: 50,
    outcome: "failed",
    code: "UNAVAILABLE",
    billing: "unknown",
    usage: null,
    providerRequestId: null,
  };
  await ledger.finish(result);
  await ledger.finish(result);
  assert.equal(
    (await f.DB.prepare("SELECT state FROM material_model_calls").first())
      .state,
    "complete",
  );
  await assert.rejects(ledger.finish({ ...result, durationMs: 51 }));
  assert.equal((await statusOf(f, status.intakeId)).state, "cancelled");
});
