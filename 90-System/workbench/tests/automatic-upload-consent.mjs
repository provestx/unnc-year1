// New opt-in HTTP uploads on disposable real D1; no automatic/model execution.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { COURSE_ID, textPdf } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

async function setup(t, runtime) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {IntakeRepository} from "./cloud/intake/repository.ts";export * from "./cloud/intake/automatic-processing.ts";',
  });
  const f = await runtimeFixture(t, {
    api,
    runtime,
    runtimeOptions: { requestDrivenIntake: true },
    async beforeRuntime({ DB, run }) {
      for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
        .statements)
        await run(sql);
      api.bindAccountLifecycle(DB, []);
    },
    extendModules(ports, options, { DB }) {
      return api.createStage2Modules(DB, ports, {
        ...options,
        requestDrivenIntake: true,
      });
    },
  });
  async function upload({
    actor = ALICE,
    operationId = crypto.randomUUID(),
    generateExercises = false,
    courseId = COURSE_ID,
    filename = "中文识别资料.pdf",
  } = {}) {
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", operationId);
    form.set("filename", filename);
    form.set("file", new Blob([textPdf()]), filename);
    form.set("processingMode", "automatic");
    form.set("courseId", courseId);
    form.set("generateExercises", String(generateExercises));
    return f.call(actor, "/intake/upload", { method: "POST", form });
  }
  return { ...f, upload, repository: new api.IntakeRepository(f.DB) };
}

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: automatic upload persists immutable choice once and GET queue cannot dispatch`, async (t) => {
    const f = await setup(t, runtime),
      operationId = crypto.randomUUID();
    const response = await f.upload({ operationId });
    assert.equal(response.status, 200);
    const status = await response.json(),
      record = await f.repository.load(status.intakeId);
    const intent = f.api.automaticIntent(record);
    assert.equal(intent.generateExercises, false);
    assert.equal(intent.courseId, COURSE_ID);
    assert.equal(intent.uploadOperationId, operationId);
    assert.equal(intent.state, "queued");
    assert.equal(intent.sourceSha256, record.original.serverSha256);
    const op = await f.repository.operation(
      ALICE,
      "/intake/upload",
      operationId,
    );
    assert.equal(op.state, "complete");
    assert.equal(op.requestHash, intent.uploadRequestHash);
    assert.equal(op.intakeId, status.intakeId);
    const replay = await f.upload({ operationId });
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), status);
    assert.equal(
      (await f.upload({ operationId, generateExercises: true })).status,
      409,
    );
    const yes = await f.upload({
      generateExercises: true,
      filename: "questions.pdf",
    });
    assert.equal(yes.status, 200);
    const legacy = await f.stage(ALICE, textPdf(), "legacy.pdf");
    assert.equal(
      (await f.repository.load(legacy.intakeId)).autoProcess,
      undefined,
    );
    await f.upload({ actor: BOB });
    const payloads = (
      await f.DB.prepare(
        "SELECT intake_id,payload FROM material_intakes ORDER BY intake_id",
      ).all()
    ).results;
    for (let n = 0; n < 2; n++) {
      const get = await f.call(ALICE, "/intake/queue?limit=1");
      assert.equal(get.status, 200);
      const page = await get.json();
      assert.equal(page.items.length, 1);
      assert.ok(page.nextCursor);
      const rest = await (
        await f.call(
          ALICE,
          "/intake/queue?cursor=" +
            encodeURIComponent(page.nextCursor) +
            "&limit=1",
        )
      ).json();
      assert.equal(rest.items.length, 1);
      assert.equal(rest.nextCursor, null);
      assert.deepEqual(
        new Set([...page.items, ...rest.items].map((i) => i.generateExercises)),
        new Set([false, true]),
      );
      assert.equal(JSON.stringify(page).includes("serverSha256"), false);
    }
    assert.deepEqual(
      (
        await f.DB.prepare(
          "SELECT intake_id,payload FROM material_intakes ORDER BY intake_id",
        ).all()
      ).results,
      payloads,
    );
    assert.equal(f.jobs.length, 0);
    assert.equal(
      (await f.call(ALICE, "/intake/queue?cursor=bad!")).status,
      422,
    );
    assert.equal((await f.call(ALICE, "/intake/queue?limit=0")).status, 422);
  });

  test(`${runtime}: cancel atomically revokes an active automatic lease`, async (t) => {
    const f = await setup(t, runtime);
    const status = await (await f.upload()).json();
    const claimed = await f.repository.claimAutomatic(
      await f.repository.load(status.intakeId),
      new Date(),
    );
    const response = await f.call(ALICE, "/intake/cancel", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: status.intakeId,
        expectedRevision: status.revision,
      },
    });
    assert.equal(response.status, 200);
    const cancelled = await f.repository.load(status.intakeId);
    assert.equal(cancelled.status.state, "cancelled");
    assert.ok(cancelled.autoProcess.revokedAt);
    assert.equal(cancelled.autoProcess.lease, null);
    assert.equal(cancelled.autoProcess.state, "paused");
    const stale = structuredClone(claimed);
    stale.autoProcess.stage = "archive";
    assert.equal(await f.repository.compareAutomatic(claimed, stale), false);
    assert.equal(
      (await f.repository.automaticCandidates(new Date())).length,
      0,
    );
    assert.equal(
      (await (await f.call(ALICE, "/intake/queue")).json()).items[0].state,
      "cancelled",
    );
  });

  test(`${runtime}: current course and authority are fenced in the upload creation batch`, async (t) => {
    const f = await setup(t, runtime);
    assert.equal(
      (await f.upload({ courseId: crypto.randomUUID() })).status,
      403,
    );
    const originalPut = f.storage.put;
    f.storage.put = async (...args) => {
      await originalPut(...args);
      await f.run(
        "INSERT INTO account_grant_state(user_id,revision) VALUES(?,'late-change')",
        ALICE,
      );
    };
    assert.equal((await f.upload()).status, 503);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_intakes").first()).n,
      0,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_intake_operations WHERE route='/intake/upload'",
        ).first()
      ).n,
      0,
    );
    assert.equal(f.jobs.length, 0);
  });
}
