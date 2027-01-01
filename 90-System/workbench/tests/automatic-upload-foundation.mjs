// Disposable real schema and D1 batches; no external calls or model execution.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { COURSE, COURSE_ID, textPdf } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

async function setup(t, runtime) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {IntakeRepository} from "./cloud/intake/repository.ts";export * from "./cloud/intake/automatic-processing.ts";export * from "./cloud/access/automatic-intake-authority.ts";export {readAccountAuthority} from "./cloud/access/grants.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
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
      api.bindSiteMaintenance(DB);
    },
    extendModules(ports, options, { DB }) {
      return api.createStage2Modules(DB, ports, {
        ...options,
        requestDrivenIntake: true,
      });
    },
  });
  const repository = new api.IntakeRepository(f.DB);
  const persist = (r) =>
    f.run(
      "UPDATE material_intakes SET payload=? WHERE intake_id=?",
      JSON.stringify(r),
      r.status.intakeId,
    );
  // The route is deliberately not activated in this foundation slice. Seed the
  // exact future persisted consent/hash around an actual staged upload receipt.
  async function optIn(owner = ALICE, name = "队列资料.pdf") {
    const s = await f.stage(owner, textPdf(), name);
    const r = await repository.load(s.intakeId);
    const op = await f.DB.prepare(
      "SELECT operation_id FROM material_intake_operations WHERE intake_id=? AND route='/intake/upload'",
    )
      .bind(s.intakeId)
      .first();
    const autoProcess = { courseId: COURSE_ID, generateExercises: false };
    const hash = await api.requestHash({
      contractVersion: "unnc-stage2-v1",
      operationId: op.operation_id,
      filename: r.filename,
      serverSha256: r.original.serverSha256,
      byteLength: r.byteLength,
      ...(r.images?.length ? { images: r.images } : {}),
      autoProcess,
    });
    await f.run(
      "UPDATE material_intake_operations SET request_hash=? WHERE actor_id=? AND route='/intake/upload' AND operation_id=?",
      hash,
      owner,
      op.operation_id,
    );
    r.autoProcess = {
      version: 1,
      authorizationRevision: crypto.randomUUID(),
      grantRevision: (await api.readAccountAuthority(f.DB, owner)).principal
        .grantRevision,
      ...autoProcess,
      courseName: COURSE.name,
      requestedAt: r.uploadedAt,
      uploadOperationId: op.operation_id,
      uploadRequestHash: hash,
      sourceSha256: r.original.serverSha256,
      parseOperationId: crypto.randomUUID(),
      archiveOperationId: crypto.randomUUID(),
      revokedAt: null,
      reviewRequired: true,
      state: "queued",
      stage: "parse",
      errorCode: null,
      lease: null,
    };
    await persist(r);
    return r;
  }
  return { ...f, repository, persist, optIn };
}

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: queue upload receipts are opt-in, owner-scoped and never echo a later enqueue ID`, async (t) => {
    const f = await setup(t, runtime);
    const upload = await f.optIn();
    const other = await f.optIn(BOB);
    const read = async (owner, version, cancel = false) => {
      const response = await f.call(owner, "/intake/queue?limit=20", {
        headers: {
          "X-Workbench-Queue-Summary": "facts-v2",
          "X-Workbench-Queue-Batches": "1",
          ...(cancel ? { "X-Workbench-Queue-Cancel-Revision": "1" } : {}),
          ...(version ? { "X-Workbench-Queue-Receipts": version } : {}),
        },
      });
      assert.equal(response.status, 200);
      const { items } = await response.json();
      assert.equal(items.length, 1);
      return items[0];
    };
    const legacy = await read(ALICE);
    assert.ok(!("uploadReceipt" in legacy));
    assert.ok(!("cancelRevision" in legacy));
    assert.deepEqual(await read(ALICE, "other"), legacy);
    for (const [owner, record] of [[ALICE, upload], [BOB, other]]) {
      const item = await read(owner, "1");
      assert.deepEqual(await read(owner, "1", true), {
        ...item,
        cancelRevision: record.status.revision,
      });
      assert.equal(item.intakeId, record.status.intakeId);
      assert.deepEqual(item.uploadReceipt, {
        accountId: owner,
        operationId: record.autoProcess.uploadOperationId,
      });
      assert.ok(!JSON.stringify(item).includes(record.autoProcess.uploadRequestHash));
    }
    Object.assign(upload.autoProcess, {
      authorizationRoute: "/intake/enqueue",
      consentBaseRevision: upload.status.revision,
      uploadOperationId: crypto.randomUUID(),
    });
    await f.persist(upload);
    assert.deepEqual(await read(ALICE, "1"), legacy);
    assert.equal(f.jobs.length, 0);
  });
  test(`${runtime}: published scan checkpoints show owner-only recognition progress without leaking batch data`, async (t) => {
    const f = await setup(t, runtime);
    const record = await f.optIn();
    record.autoProcess.generateExercises = true;
    record.autoProcess.stage = "recognize";
    record.status.state = "awaiting_confirmation";
    record.status.document = {
      mediaType: "application/pdf",
      sourceUnit: "page",
      unitCount: 4,
    };
    record.pages = Array.from({ length: 4 }, (_, i) => ({
      page: i + 1,
      text: "",
    }));
    record.textParse = {
      version: 1,
      originalSha256: record.original.serverSha256,
      totalPages: 4,
    };
    record.largePdfPreparation = {
      state: "ready",
      images: record.pages.map(({ page }) => ({ page })),
    };
    record.status.modelJob = {
      operationId: crypto.randomUUID(),
      state: "queued",
    };
    record.visualBatches = {
      ownerId: ALICE,
      intakeId: record.status.intakeId,
      parentOperationId: record.status.modelJob.operationId,
      batches: [
        { state: "complete", outputHash: "a".repeat(64) },
        { state: "pending" },
      ],
    };
    await f.run(
      "UPDATE material_intakes SET state=?,payload=? WHERE intake_id=?",
      record.status.state,
      JSON.stringify(record),
      record.status.intakeId,
    );
    const get = async (owner, opt = true) =>
      (
        await (
          await f.call(owner, "/intake/queue?limit=20", {
            headers: {
              "X-Workbench-Queue-Summary": "facts-v2",
              ...(opt ? { "X-Workbench-Queue-Batches": "1" } : {}),
            },
          })
        ).json()
      ).items;
    assert.deepEqual(await get(BOB), []);
    const [old] = await get(ALICE, false);
    assert.equal("recognitionProgress" in old, false);
    const [item] = await get(ALICE);
    assert.equal(item.stage, "recognize");
    assert.deepEqual(item.recognitionProgress, {
      kind: "visual",
      completed: 1,
      total: 2,
    });
    assert.deepEqual(item.coverage, old.coverage);
    assert.ok(
      !JSON.stringify(item).includes(record.status.modelJob.operationId),
    );
    record.status.modelJob.state = "failed";
    record.visualBatches.batches[1].state = "not_sent";
    await f.persist(record);
    const [failed] = await get(ALICE);
    assert.equal(failed.state, "failed");
    assert.deepEqual(failed.recognitionProgress, {
      kind: "visual",
      completed: 1,
      total: 2,
    });
    record.visualBatches.parentOperationId = crypto.randomUUID();
    await f.persist(record);
    assert.equal("recognitionProgress" in (await get(ALICE))[0], false);
  });
  test(`${runtime}: PDF coverage facts are owner-scoped and negotiated for new queue clients`, async (t) => {
    const f = await setup(t, runtime);
    const record = await f.optIn();
    record.parsedRevision = record.status.revision;
    record.status.document = {
      mediaType: "application/pdf",
      sourceUnit: "page",
      unitCount: 3,
    };
    record.pages = [
      { page: 1, text: "Synthetic text" },
      { page: 2, text: "" },
      { page: 3, text: " " },
    ];
    await f.persist(record);
    const get = async (owner, format) =>
      (
        await (
          await f.call(owner, "/intake/queue?limit=20", {
            headers: { "X-Workbench-Queue-Summary": format },
          })
        ).json()
      ).items;
    assert.deepEqual((await get(ALICE, "facts-v2"))[0].coverage, {
      totalPages: 3,
      textLayerEmptyPages: null,
      visualPagesProvided: null,
    });
    record.textParse = {
      version: 1,
      originalSha256: record.original.serverSha256,
      totalPages: 3,
      emptyPages: 2,
    };
    record.emptyPageCount = 2;
    await f.persist(record);
    assert.deepEqual((await get(ALICE, "facts-v2"))[0].coverage, {
      totalPages: 3,
      textLayerEmptyPages: 2,
      visualPagesProvided: null,
    });
    delete record.textParse;
    await f.persist(record);
    assert.deepEqual((await get(ALICE, "facts-v2"))[0].coverage, {
      totalPages: 3,
      textLayerEmptyPages: 2,
      visualPagesProvided: null,
    });
    const statusUrl = `/intake/status?intakeId=${record.status.intakeId}`;
    const legacyStatus = await f.call(ALICE, statusUrl);
    assert.equal("coverage" in (await legacyStatus.json()), false);
    const factStatus = await f.call(ALICE, statusUrl, {
      headers: { "X-Workbench-Queue-Summary": "facts-v2" },
    });
    const factStatusBody = await factStatus.json();
    assert.equal(factStatusBody.coverage.textLayerEmptyPages, 2);
    assert.equal(typeof factStatusBody.retentionExpired, "boolean");
    const originalRetention = record.status.retentionUntil;
    record.status.retentionUntil = "2000-01-01T00:00:00.000Z";
    await f.run(
      "UPDATE material_intakes SET retention_until=?,payload=? WHERE intake_id=?",
      record.status.retentionUntil,
      JSON.stringify(record),
      record.status.intakeId,
    );
    const expiredStatus = await (
      await f.call(ALICE, statusUrl, {
        headers: { "X-Workbench-Queue-Summary": "facts-v2" },
      })
    ).json();
    assert.equal(expiredStatus.retentionExpired, true);
    const expiredLegacyStatus = await (await f.call(ALICE, statusUrl)).json();
    assert.equal("retentionExpired" in expiredLegacyStatus, false);
    record.status.retentionUntil = originalRetention;
    await f.run(
      "UPDATE material_intakes SET retention_until=?,payload=? WHERE intake_id=?",
      record.status.retentionUntil,
      JSON.stringify(record),
      record.status.intakeId,
    );
    assert.notEqual(
      (
        await f.call(BOB, statusUrl, {
          headers: { "X-Workbench-Queue-Summary": "facts-v2" },
        })
      ).status,
      200,
    );
    assert.equal("coverage" in (await get(ALICE, "counts-v1"))[0], false);
    assert.equal("coverage" in (await get(ALICE, "legacy"))[0], false);
    assert.deepEqual(await get(BOB, "facts-v2"), []);
    record.status.failure = { code: "INVALID_INPUT", retryable: false };
    record.failureDiagnostic = {
      revision: record.status.revision,
      reason: "request_bytes",
    };
    await f.persist(record);
    assert.equal(
      (await get(ALICE, "facts-v2"))[0].failureDiagnostic,
      "request_bytes",
    );
    assert.equal(
      (
        await (
          await f.call(ALICE, statusUrl, {
            headers: { "X-Workbench-Queue-Summary": "facts-v2" },
          })
        ).json()
      ).failureDiagnostic,
      "request_bytes",
    );
    assert.equal(
      "failureDiagnostic" in (await get(ALICE, "counts-v1"))[0],
      false,
    );
    record.failureDiagnostic.revision = "stale";
    await f.persist(record);
    assert.equal(
      "failureDiagnostic" in (await get(ALICE, "facts-v2"))[0],
      false,
    );
    record.status.failure = null;
    record.status.document = {
      ...record.status.document,
      unitCount: 10,
      visualPageCount: 8,
    };
    record.pages = Array.from({ length: 10 }, (_, i) => ({
      page: i + 1,
      text: "",
    }));
    await f.persist(record);
    assert.deepEqual((await get(ALICE, "facts-v2"))[0].coverage, {
      totalPages: 10,
      textLayerEmptyPages: null,
      visualPagesProvided: 8,
    });
    record.largePdfPreparation = {
      version: 1,
      originalSha256: record.original.serverSha256,
      originalVersion: "synthetic-version",
      sourceHash: "a".repeat(64),
      state: "ready",
      images: Array.from({ length: 10 }, (_, i) => ({ page: i + 1 })),
    };
    await f.persist(record);
    assert.deepEqual((await get(ALICE, "facts-v2"))[0].coverage, {
      totalPages: 10,
      textLayerEmptyPages: null,
      visualPagesProvided: null,
    });
    delete record.largePdfPreparation;
    record.parsedRevision = null;
    await f.persist(record);
    assert.equal("coverage" in (await get(ALICE, "facts-v2"))[0], false);
    record.status.coverage = {
      totalPages: 10,
      textLayerEmptyPages: 0,
      visualPagesProvided: null,
    };
    record.status.failureDiagnostic = "request_bytes";
    await f.persist(record);
    assert.equal((await f.call(ALICE, statusUrl)).status, 503);
    assert.equal(
      (
        await f.call(ALICE, statusUrl, {
          headers: { "X-Workbench-Queue-Summary": "facts-v2" },
        })
      ).status,
      503,
    );
    assert.equal(f.jobs.length, 0);
  });
  test(`${runtime}: expired or reclaimed queue work is terminal without changing records, fees or claim authority`, async (t) => {
    const f = await setup(t, runtime);
    const original = await f.optIn();
    const now = new Date();
    for (const state of ["staged", "reclaim_pending", "reclaimed"]) {
      const record = structuredClone(original);
      record.status.state = state;
      if (state === "staged")
        record.status.retentionUntil = new Date(
          now.getTime() - 1,
        ).toISOString();
      await f.run(
        "UPDATE material_intakes SET state=?,retention_until=?,payload=? WHERE intake_id=?",
        state,
        record.status.retentionUntil,
        JSON.stringify(record),
        record.status.intakeId,
      );
      const response = await f.call(ALICE, "/intake/queue?limit=20");
      assert.equal(response.status, 200);
      const item = (await response.json()).items[0];
      assert.equal(item.state, "failed");
      assert.equal(item.errorCode, "RECLAIMED");
      assert.equal(item.stage, null);
      assert.equal(f.api.automaticClaim(record, now), null);
      assert.equal((await f.repository.automaticCandidates(now)).length, 0);
      assert.deepEqual(await f.repository.load(record.status.intakeId), record);
      assert.equal(f.jobs.length, 0);
    }
    const unknown = structuredClone(original);
    unknown.status.retentionUntil = new Date(now.getTime() - 1).toISOString();
    unknown.status.modelJob = {
      operationId: crypto.randomUUID(),
      state: "unknown",
      revision: unknown.status.revision,
      attempt: 1,
    };
    assert.equal(f.api.automaticQueueItem(unknown, now).state, "unknown");
    assert.equal(f.api.automaticClaim(unknown, now), null);
  });
  test(`${runtime}: automatic metadata is self scoped, paginated and never dispatches`, async (t) => {
    const f = await setup(t, runtime),
      { api, repository } = f;
    const a = await f.optIn(),
      b = await f.optIn(ALICE, "second.pdf");
    await f.optIn(BOB);
    await f.stage(ALICE, textPdf(), "legacy.pdf");
    const first = await repository.automaticPage(ALICE, null, 1);
    assert.equal(first.length, 2); // one item plus a lookahead
    const cursor = api.automaticQueueCursor(first[0]);
    assert.ok(cursor.length < 240);
    const rest = await repository.automaticPage(
      ALICE,
      api.readAutomaticQueueCursor(cursor),
      1,
    );
    assert.equal(rest.length, 1);
    assert.deepEqual(
      new Set([first[0].status.intakeId, rest[0].status.intakeId]),
      new Set([a.status.intakeId, b.status.intakeId]),
    );
    assert.throws(() => api.readAutomaticQueueCursor("invalid!"));
    const item = api.automaticQueueItem(a);
    assert.equal(item.filename, "队列资料.pdf");
    assert.equal(item.generateExercises, false);
    assert.equal(item.reviewRequired, true);
    assert.equal(item.state, "queued");
    assert.equal("original" in item, false);
    assert.equal("draft" in item, false);
    assert.equal(f.jobs.length, 0);
  });

  test(`${runtime}: failed parse is not a candidate; dead payload leases remain while parsing`, async (t) => {
    const f = await setup(t, runtime);
    const now = new Date();
    const record = await f.optIn();
    record.status.state = "failed";
    record.status.failure = { code: "UNAVAILABLE", retryable: true };
    record.autoProcess.state = "failed";
    record.autoProcess.stage = "parse";
    record.autoProcess.errorCode = "UNAVAILABLE";
    record.autoProcess.lease = {
      token: crypto.randomUUID(),
      until: new Date(now.getTime() + 120000).toISOString(),
    };
    record.status.document = {
      mediaType: "application/pdf",
      sourceUnit: "page",
      unitCount: 769,
    };
    record.pages = Array.from({ length: 32 }, (_, index) => ({
      page: index + 1,
      text: `p${index + 1}`,
    }));
    record.textParse = { totalPages: 769 };
    record.pages = record.pages.concat(
      Array.from({ length: 700 }, (_, index) => ({
        page: index + 33,
        text: "x".repeat(80),
      })),
    );
    await f.run(
      "UPDATE material_intakes SET state='failed',payload=? WHERE intake_id=?",
      JSON.stringify(record),
      record.status.intakeId,
    );
    assert.equal(
      f.api.automaticClaim(record, now, false, undefined, false),
      null,
    );
    assert.equal((await f.repository.automaticCandidates(now)).length, 0);
    const item = f.api.automaticQueueItem(record, now);
    assert.equal(item.state, "failed");
    assert.equal(item.parseProgress.parsedPages, record.pages.length);
    assert.equal(item.parseProgress.totalPages, 769);
    const page = await f.repository.automaticPage(ALICE, null, 20);
    assert.ok(page[0].pages.every((p) => p.text === ""));
    assert.equal(page[0].pageTextsOmitted, true);
    assert.equal((await f.repository.courses(ALICE, [COURSE_ID])).length, 1);
    record.status.state = "parsing";
    record.autoProcess.state = "processing";
    record.autoProcess.errorCode = null;
    await f.run(
      "UPDATE material_intakes SET state='parsing',payload=? WHERE intake_id=?",
      JSON.stringify(record),
      record.status.intakeId,
    );
    const claimed = f.api.automaticClaim(record, now, false, undefined, false);
    assert.ok(claimed);
    assert.equal(claimed.autoProcess.stage, "parse");
    assert.equal((await f.repository.automaticCandidates(now)).length, 1);
    const runnerToken = crypto.randomUUID();
    record.autoProcess.lease.runnerToken = runnerToken;
    await f.run(
      "UPDATE material_intakes SET payload=? WHERE intake_id=?",
      JSON.stringify(record),
      record.status.intakeId,
    );
    await f.run(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
      `automatic-upload-task:v1:${record.status.intakeId}`,
      JSON.stringify({
        schemaVersion: "automatic-upload-runner-v1",
        token: runnerToken,
        until: new Date(now.getTime() + 120000).toISOString(),
      }),
    );
    assert.equal(
      f.api.automaticClaim(record, now, false, undefined, true),
      null,
    );
    assert.equal((await f.repository.automaticCandidates(now)).length, 0);
    await f.run(
      "DELETE FROM workbench_snapshot WHERE id=?",
      `automatic-upload-task:v1:${record.status.intakeId}`,
    );
    assert.ok(f.api.automaticClaim(record, now, false, undefined, false));
    assert.equal((await f.repository.automaticCandidates(now)).length, 1);
  });

  test(`${runtime}: one durable lease wins and stale consent cannot overwrite it`, async (t) => {
    const f = await setup(t, runtime),
      { api, repository } = f;
    const r = await f.optIn(),
      now = new Date();
    const results = await Promise.all([
      repository.claimAutomatic(r, now),
      repository.claimAutomatic(r, now),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
    const winner = results.find(Boolean);
    assert.equal(
      winner.autoProcess.lease.until,
      new Date(now.getTime() + 180000).toISOString(),
    );
    assert.equal(await repository.claimAutomatic(winner, now), null);
    const stale = structuredClone(r);
    stale.status.revision = crypto.randomUUID();
    await assert.rejects(repository.change(r, stale));
    assert.deepEqual(
      (await repository.load(r.status.intakeId)).autoProcess,
      winner.autoProcess,
    );
    const expired = structuredClone(winner);
    expired.autoProcess.lease.until = new Date(now.getTime() - 1).toISOString();
    await f.persist(expired);
    assert.equal((await repository.automaticCandidates(now)).length, 1);
    const reclaimed = await repository.claimAutomatic(expired, now);
    assert.ok(reclaimed);
    assert.notEqual(
      reclaimed.autoProcess.lease.token,
      winner.autoProcess.lease.token,
    );
    for (const state of ["running", "unknown"]) {
      const uncertain = structuredClone(expired);
      uncertain.status.modelJob = { state };
      uncertain.workDeadline = new Date(now.getTime() - 1).toISOString();
      await f.persist(uncertain);
      assert.equal(api.automaticClaim(uncertain, now), null);
      assert.equal((await repository.automaticCandidates(now)).length, 0);
      const before = JSON.stringify(await repository.load(r.status.intakeId));
      assert.equal(api.automaticQueueItem(uncertain, now).state, "unknown");
      assert.equal(
        JSON.stringify(await repository.load(r.status.intakeId)),
        before,
      );
    }
  });

  test(`${runtime}: internal authority binds current owner, upload, source and lease without a saved session`, async (t) => {
    const f = await setup(t, runtime),
      { api, repository } = f;
    const r = await repository.claimAutomatic(await f.optIn(), new Date());
    await f.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
    const token = await api.authorizeAutomaticIntake(repository, r);
    const context = api.automaticAuthorityContext(token, repository, r);
    assert.equal(context.ownerId, ALICE);
    assert.equal(context.courseId, COURSE_ID);
    assert.throws(() => api.automaticAuthorityContext({}, repository, r));
    assert.throws(() =>
      api.automaticAuthorityContext(token, new api.IntakeRepository({}), r),
    );
    const changed = structuredClone(r);
    changed.autoProcess.lease.token = crypto.randomUUID();
    assert.throws(() =>
      api.automaticAuthorityContext(token, repository, changed),
    );
    for (const check of context.checks) {
      const value = await f.DB.prepare(check.sql)
        .bind(...check.bindings)
        .first();
      assert.equal(Object.values(value)[0], 1);
    }
    const original = await repository.original(r.original.originalId);
    for (const mutation of [
      async () => {
        const altered = structuredClone(r);
        altered.autoProcess.revokedAt = new Date().toISOString();
        await f.persist(altered);
      },
      async () =>
        f.run(
          "UPDATE material_intake_operations SET request_hash=? WHERE actor_id=? AND route='/intake/upload'",
          "f".repeat(64),
          ALICE,
        ),
      async () =>
        f.run(
          "UPDATE material_originals SET payload=? WHERE original_id=?",
          JSON.stringify({
            ...original,
            original: { ...original.original, serverSha256: "e".repeat(64) },
          }),
          r.original.originalId,
        ),
    ]) {
      await mutation();
      await assert.rejects(api.authorizeAutomaticIntake(repository, r));
      await f.persist(r);
      await f.run(
        "UPDATE material_intake_operations SET request_hash=? WHERE actor_id=? AND route='/intake/upload'",
        r.autoProcess.uploadRequestHash,
        ALICE,
      );
      await f.run(
        "UPDATE material_originals SET payload=? WHERE original_id=?",
        JSON.stringify(original),
        r.original.originalId,
      );
    }
    assert.equal(f.jobs.length, 0);
  });

  test(`${runtime}: captured authority rejects later grant, lifecycle, course, maintenance and lease changes in one atomic batch`, async (t) => {
    const f = await setup(t, runtime),
      { api, repository } = f;
    const r = await repository.claimAutomatic(await f.optIn(), new Date());
    const token = await api.authorizeAutomaticIntake(repository, r);
    const { checks } = api.automaticAuthorityContext(token, repository, r);
    const fence = () =>
      f.DB.batch([
        f.DB.prepare(
          "INSERT INTO workbench_snapshot VALUES('automatic-sentinel','{}')",
        ),
        ...checks.map((c) =>
          f.DB.prepare(
            `SELECT CASE WHEN (${c.sql})=1 THEN 1 ELSE json('automatic-fence-failed') END`,
          ).bind(...c.bindings),
        ),
      ]);
    const noPartialWrite = async () => {
      await assert.rejects(fence());
      assert.equal(
        await f.DB.prepare(
          "SELECT id FROM workbench_snapshot WHERE id='automatic-sentinel'",
        ).first(),
        null,
      );
    };
    await f.run("INSERT INTO account_grant_state VALUES(?,'changed')", ALICE);
    await noPartialWrite();
    await assert.rejects(api.authorizeAutomaticIntake(repository, r));
    await f.run("DELETE FROM account_grant_state WHERE user_id=?", ALICE);
    await f.run(
      "INSERT INTO account_lifecycle VALUES(?,'deactivated',?,?)",
      ALICE,
      crypto.randomUUID(),
      new Date().toISOString(),
    );
    await noPartialWrite();
    await assert.rejects(api.authorizeAutomaticIntake(repository, r));
    await f.run("DELETE FROM account_lifecycle WHERE user_id=?", ALICE);
    await f.run(
      "UPDATE course_catalog SET payload=? WHERE course_id=?",
      JSON.stringify({ ...COURSE, name: "Changed" }),
      COURSE_ID,
    );
    await noPartialWrite();
    await f.run(
      "UPDATE course_catalog SET payload=? WHERE course_id=?",
      JSON.stringify(COURSE),
      COURSE_ID,
    );
    await f.run(
      "INSERT INTO task_sync_state VALUES('site:maintenance',?)",
      JSON.stringify({
        enabled: true,
        message: "网站正在升级",
        estimatedRestoreAt: "稍后",
        retryAfter: 60,
      }),
    );
    await noPartialWrite();
    await assert.rejects(api.authorizeAutomaticIntake(repository, r));
    await f.run("DELETE FROM task_sync_state WHERE id='site:maintenance'");
    const expired = structuredClone(r);
    expired.autoProcess.lease.until = new Date(Date.now() - 1000).toISOString();
    await f.persist(expired);
    await noPartialWrite();
    await assert.rejects(api.authorizeAutomaticIntake(repository, expired));
  });

  test(`${runtime}: a reclaimed or retention-stopped queue card can be removed without resuming work`, async (t) => {
    const f = await setup(t, runtime);
    const repository = f.repository;
    const now = new Date();
    const save = async (record) => {
      await f.run(
        "UPDATE material_intakes SET state=?,retention_until=?,payload=? WHERE intake_id=?",
        record.status.state,
        record.status.retentionUntil,
        JSON.stringify(record),
        record.status.intakeId,
      );
    };
    const queueItem = async (intakeId) => {
      const response = await f.call(ALICE, "/intake/queue?limit=20");
      assert.equal(response.status, 200);
      return (await response.json()).items.find(
        (item) => item.intakeId === intakeId,
      );
    };
    const cancel = (record, operationId = crypto.randomUUID()) => {
      const input = {
        contractVersion: "unnc-stage2-v1",
        operationId,
        intakeId: record.status.intakeId,
        expectedRevision: record.status.revision,
      };
      return f
        .call(ALICE, "/intake/cancel", { method: "POST", input })
        .then(async (response) => ({
          response,
          input,
          body: await response.json(),
        }));
    };

    for (const state of ["reclaim_pending", "reclaimed"]) {
      const record = await f.optIn(ALICE, `${state}.pdf`);
      const modelOperationId = crypto.randomUUID();
      record.status.state = state;
      record.status.retentionUntil = new Date(
        now.getTime() - 86_400_000,
      ).toISOString();
      record.status.modelJob = {
        operationId: modelOperationId,
        state: "unknown",
        revision: record.status.revision,
        attempt: record.status.attempt,
      };
      record.autoProcess.state = "needs_review";
      record.autoProcess.stage = "archive";
      record.autoProcess.lease = {
        token: crypto.randomUUID(),
        until: new Date(now.getTime() + 60_000).toISOString(),
      };
      await save(record);
      const beforeObjects = [...f.objects.entries()];
      const shown = await queueItem(record.status.intakeId);
      assert.equal(shown.state, "failed");
      assert.equal(shown.errorCode, "RECLAIMED");
      const usage = await repository.usage(
        ALICE,
        now.toISOString().slice(0, 10),
        now.toISOString(),
      );
      assert.equal(usage.active, 0);
      assert.equal(usage.executing, 0);
      assert.equal((await repository.automaticCandidates(now)).length, 0);

      const first = await cancel(record);
      assert.equal(first.response.status, 200, first.body?.error?.code);
      assert.equal(first.body.state, state);
      const cleared = await repository.load(record.status.intakeId);
      assert.equal(cleared.status.state, state);
      assert.equal(cleared.status.modelJob.state, "unknown");
      assert.equal(cleared.status.modelJob.operationId, modelOperationId);
      assert.ok(cleared.autoProcess.revokedAt);
      assert.equal(cleared.autoProcess.errorCode, "CANCELLED");
      assert.equal(cleared.autoProcess.lease, null);
      assert.equal(cleared.draft, null);
      assert.equal(f.api.automaticClaim(cleared, now), null);
      const hidden = await queueItem(record.status.intakeId);
      assert.equal(hidden.state, "cancelled");
      assert.equal(hidden.errorCode, "CANCELLED");
      assert.deepEqual([...f.objects.entries()], beforeObjects);
      assert.equal(f.jobs.length, 0);

      const replay = await cancel(record, first.input.operationId);
      assert.equal(replay.response.status, 200);
      assert.equal(
        (await repository.load(record.status.intakeId)).status.revision,
        cleared.status.revision,
      );
      assert.equal(
        (await repository.load(record.status.intakeId)).autoProcess.revokedAt,
        cleared.autoProcess.revokedAt,
      );
      const stale = await f.call(ALICE, "/intake/cancel", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          intakeId: record.status.intakeId,
          expectedRevision: record.status.revision,
        },
      });
      assert.equal(stale.status, 200);
      const rested = await repository.load(record.status.intakeId);
      assert.equal(rested.status.revision, cleared.status.revision);
      assert.equal(rested.autoProcess.revokedAt, cleared.autoProcess.revokedAt);
      const restart = await f.call(ALICE, "/intake/enqueue", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          intakeId: record.status.intakeId,
          expectedRevision: rested.status.revision,
          autoProcess: { courseId: COURSE_ID, generateExercises: true },
        },
      });
      assert.equal(restart.status, 409);
      assert.equal(
        (await repository.load(record.status.intakeId)).status.modelJob
          .operationId,
        modelOperationId,
      );
      assert.equal(f.jobs.length, 0);
    }
  });

  test(`${runtime}: cancelling an expired intake does not return it to the attention queue after reclaim`, async (t) => {
    const f = await setup(t, runtime);
    const record = await f.optIn(ALICE, "expired-review.pdf");
    const now = new Date();
    record.status.state = "awaiting_confirmation";
    record.status.retentionUntil = new Date(now.getTime() - 1000).toISOString();
    record.autoProcess.state = "needs_review";
    record.autoProcess.stage = "archive";
    record.workDeadline = null;
    await f.run(
      "UPDATE material_intakes SET state=?,retention_until=?,payload=? WHERE intake_id=?",
      record.status.state,
      record.status.retentionUntil,
      JSON.stringify(record),
      record.status.intakeId,
    );
    const before = await f.call(ALICE, "/intake/queue?limit=20");
    const shown = (await before.json()).items.find(
      (item) => item.intakeId === record.status.intakeId,
    );
    assert.equal(shown.state, "failed");
    assert.equal(shown.errorCode, "RECLAIMED");
    const cancelled = await f.call(ALICE, "/intake/cancel", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: record.status.intakeId,
        expectedRevision: record.status.revision,
      },
    });
    assert.equal(cancelled.status, 200);
    assert.equal((await cancelled.json()).state, "cancelled");
    await f.instance.reclaimStorage(false);
    const stored = await f.repository.load(record.status.intakeId);
    assert.ok(["reclaim_pending", "reclaimed"].includes(stored.status.state));
    assert.ok(stored.autoProcess.revokedAt);
    const after = await f.call(ALICE, "/intake/queue?limit=20");
    const item = (await after.json()).items.find(
      (row) => row.intakeId === record.status.intakeId,
    );
    assert.equal(item.state, "cancelled");
    assert.equal(item.errorCode, "CANCELLED");
    assert.equal(f.jobs.length, 0);
    assert.equal(f.api.automaticClaim(stored, new Date()), null);
  });

  test(`${runtime}: many retention-ended cards survive a double remove without a model send`, async (t) => {
    const f = await setup(t, runtime);
    const now = new Date();
    const records = [];
    for (let index = 0; index < 8; index += 1) {
      const record = await f.optIn(ALICE, `排队卡片-${index}.pdf`);
      record.status.state = index % 2 === 0 ? "reclaimed" : "reclaim_pending";
      record.status.retentionUntil = new Date(
        now.getTime() - 86_400_000,
      ).toISOString();
      record.status.modelJob = {
        operationId: crypto.randomUUID(),
        state: "unknown",
        revision: record.status.revision,
        attempt: record.status.attempt,
      };
      record.autoProcess.state = "needs_review";
      record.autoProcess.stage = "archive";
      await f.run(
        "UPDATE material_intakes SET state=?,retention_until=?,payload=? WHERE intake_id=?",
        record.status.state,
        record.status.retentionUntil,
        JSON.stringify(record),
        record.status.intakeId,
      );
      records.push(record);
    }
    const listed = await (await f.call(ALICE, "/intake/queue?limit=20")).json();
    assert.equal(listed.items.length, 8);
    for (const item of listed.items) {
      assert.equal(item.state, "failed");
      assert.equal(item.errorCode, "RECLAIMED");
    }
    const target = records[0];
    const shared = {
      contractVersion: "unnc-stage2-v1",
      intakeId: target.status.intakeId,
      expectedRevision: target.status.revision,
    };
    const [first, second] = await Promise.all([
      f.call(ALICE, "/intake/cancel", {
        method: "POST",
        input: { ...shared, operationId: crypto.randomUUID() },
      }),
      f.call(ALICE, "/intake/cancel", {
        method: "POST",
        input: { ...shared, operationId: crypto.randomUUID() },
      }),
    ]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const cleared = await f.repository.load(target.status.intakeId);
    assert.equal(
      cleared.status.modelJob.operationId,
      target.status.modelJob.operationId,
    );
    assert.equal(cleared.status.modelJob.state, "unknown");
    assert.equal(cleared.status.attempt, target.status.attempt);
    assert.ok(cleared.autoProcess.revokedAt);
    assert.equal(f.jobs.length, 0);
    const after = await (await f.call(ALICE, "/intake/queue?limit=20")).json();
    assert.equal(
      after.items.find((item) => item.intakeId === target.status.intakeId)
        .state,
      "cancelled",
    );
    const remaining = after.items.filter(
      (item) => item.intakeId !== target.status.intakeId,
    );
    assert.equal(remaining.length, 7);
    for (const item of remaining) assert.equal(item.errorCode, "RECLAIMED");
    for (const record of records.slice(1)) {
      const stored = await f.repository.load(record.status.intakeId);
      assert.equal(
        stored.status.modelJob.operationId,
        record.status.modelJob.operationId,
      );
      assert.equal(Boolean(stored.autoProcess.revokedAt), false);
    }
    const restart = await f.call(ALICE, "/intake/enqueue", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: target.status.intakeId,
        expectedRevision: cleared.status.revision,
        autoProcess: { courseId: COURSE_ID, generateExercises: true },
      },
    });
    assert.equal(restart.status, 409);
    assert.equal(
      (await f.repository.load(target.status.intakeId)).status.modelJob
        .operationId,
      target.status.modelJob.operationId,
    );
    assert.equal(f.jobs.length, 0);
  });
}
