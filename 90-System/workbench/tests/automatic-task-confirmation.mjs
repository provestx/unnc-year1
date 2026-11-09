// Disposable real SQLite and D1 only; no external service, AI or live account.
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
      'export {IntakeRepository} from "./cloud/intake/repository.ts";export * from "./cloud/access/automatic-intake-authority.ts";export {readAccountAuthority} from "./cloud/access/grants.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";export {createTaskConfirmationPort} from "./cloud/access/task-confirmation.ts";',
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
  });
  const repository = new api.IntakeRepository(f.DB),
    staged = await f.stage(ALICE, textPdf(), "synthetic-auto-task.pdf"),
    record = await repository.load(staged.intakeId),
    upload = await f.DB.prepare(
      "SELECT operation_id FROM material_intake_operations WHERE intake_id=? AND route='/intake/upload'",
    )
      .bind(staged.intakeId)
      .first();
  const choice = { courseId: COURSE_ID, generateExercises: false },
    uploadHash = await api.requestHash({
      contractVersion: "unnc-stage2-v1",
      operationId: upload.operation_id,
      filename: record.filename,
      serverSha256: record.original.serverSha256,
      byteLength: record.byteLength,
      autoProcess: choice,
    });
  record.autoProcess = {
    version: 1,
    authorizationRevision: crypto.randomUUID(),
    grantRevision: (await api.readAccountAuthority(f.DB, ALICE)).principal
      .grantRevision,
    ...choice,
    courseName: COURSE.name,
    requestedAt: record.uploadedAt,
    uploadOperationId: upload.operation_id,
    uploadRequestHash: uploadHash,
    sourceSha256: record.original.serverSha256,
    parseOperationId: crypto.randomUUID(),
    archiveOperationId: crypto.randomUUID(),
    revokedAt: null,
    reviewRequired: false,
    state: "processing",
    stage: "archive",
    errorCode: null,
    lease: {
      token: crypto.randomUUID(),
      until: new Date(Date.now() + 180000).toISOString(),
    },
  };
  const persist = (r) =>
    f.run(
      "UPDATE material_intakes SET payload=?,owner_id=?,state=?,revision=?,retention_until=? WHERE intake_id=?",
      JSON.stringify(r),
      r.ownerId,
      r.status.state,
      r.status.revision,
      r.status.retentionUntil,
      r.status.intakeId,
    );
  await f.run(
    "UPDATE material_intake_operations SET request_hash=? WHERE actor_id=? AND route='/intake/upload' AND operation_id=?",
    uploadHash,
    ALICE,
    upload.operation_id,
  );
  await persist(record);
  const identity = api.createIdentityPort(f.env),
    principal = await identity.resolve(
      await f.request(ALICE, "/intake/confirm"),
    ),
    port = api.createTaskConfirmationPort(f.env, identity),
    authority = await api.authorizeAutomaticIntake(repository, record),
    operation = record.autoProcess.archiveOperationId,
    requestHash = "9".repeat(64),
    versionId = crypto.randomUUID();
  const prepare = (token = authority, r = record, courseId = COURSE_ID) =>
    port.prepareAutomatic(
      token,
      repository,
      r,
      operation,
      requestHash,
      courseId,
      versionId,
    );
  const apply = (plan) =>
    f.DB.batch(
      [port.gate(plan, { sql: "1", bindings: [] }), ...plan.statements].map(
        (s) => f.DB.prepare(s.sql).bind(...s.bindings),
      ),
    );
  const taskRows = async () => {
    const result = {};
    for (const table of [
      "account_access_operations",
      "workbench_snapshot",
      "account_task_content",
      "material_task_links",
    ])
      result[table] = (
        await f.DB.prepare("SELECT * FROM " + table).all()
      ).results.sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b)),
      );
    return result;
  };
  return {
    ...f,
    repository,
    record,
    persist,
    identity,
    principal,
    port,
    authority,
    prepare,
    apply,
    taskRows,
    operation,
    requestHash,
    versionId,
    initialJobs: f.jobs.length,
  };
}
const forbidden = (error) => error?.code === "FORBIDDEN";

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: internal empty task plan needs genuine authority; HTTP still needs a live session`, async (t) => {
    const f = await setup(t, runtime),
      before = await f.taskRows();
    for (const token of [{}, structuredClone(f.authority)])
      await assert.rejects(f.prepare(token), forbidden);
    const wrongOwner = structuredClone(f.record);
    wrongOwner.ownerId = BOB;
    await assert.rejects(f.prepare(f.authority, wrongOwner), forbidden);
    await assert.rejects(
      f.prepare(f.authority, f.record, crypto.randomUUID()),
      forbidden,
    );
    await assert.rejects(
      f.port.prepareAutomatic(
        f.authority,
        new f.api.IntakeRepository({}),
        f.record,
        f.operation,
        f.requestHash,
        COURSE_ID,
        f.versionId,
      ),
      forbidden,
    );
    await assert.rejects(
      f.port.prepare(
        structuredClone(f.principal),
        f.operation,
        f.requestHash,
        [],
        COURSE_ID,
        f.versionId,
      ),
    );
    assert.deepEqual(
      (
        await f.port.prepare(
          f.principal,
          f.operation,
          f.requestHash,
          [],
          COURSE_ID,
          f.versionId,
        )
      ).taskIds,
      [],
    );
    await f.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
    await assert.rejects(
      f.port.prepare(
        f.principal,
        f.operation,
        f.requestHash,
        [],
        COURSE_ID,
        f.versionId,
      ),
    );
    const plan = await f.prepare();
    assert.deepEqual(plan.taskIds, []);
    assert.deepEqual(await f.taskRows(), before);
    await assert.rejects(f.port.verify(plan));
    await f.apply(plan);
    await f.port.verifyAutomatic(plan, f.authority, f.repository, f.record);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT COUNT(*) n FROM account_task_content",
        ).first()
      ).n,
      0,
    );
    assert.equal(f.jobs.length, f.initialJobs);
  });

  test(`${runtime}: authority changes between prepare and gate cannot publish task rows`, async (t) => {
    const f = await setup(t, runtime),
      plan = await f.prepare(),
      original = await f.repository.original(f.record.original.originalId),
      old = structuredClone(f.record),
      mutateRecord = async (change) => {
        const next = structuredClone(old);
        change(next);
        await f.persist(next);
      };
    const beforeOwnerAttempt = await f.taskRows();
    await assert.rejects(
      mutateRecord((r) => {
        r.ownerId = BOB;
      }),
    );
    assert.deepEqual(await f.taskRows(), beforeOwnerAttempt);
    const mutations = [
      [
        "revoked",
        () =>
          mutateRecord((r) => {
            r.autoProcess.revokedAt = new Date().toISOString();
          }),
        () => f.persist(old),
      ],
      [
        "expired lease",
        () =>
          mutateRecord((r) => {
            r.autoProcess.lease.until = new Date(
              Date.now() - 1000,
            ).toISOString();
          }),
        () => f.persist(old),
      ],
      [
        "lease changed",
        () =>
          mutateRecord((r) => {
            r.autoProcess.lease.token = crypto.randomUUID();
          }),
        () => f.persist(old),
      ],
      [
        "grant revision",
        () =>
          f.run("INSERT INTO account_grant_state VALUES(?,'changed')", ALICE),
        () => f.run("DELETE FROM account_grant_state WHERE user_id=?", ALICE),
      ],
      [
        "source",
        () =>
          f.run(
            "UPDATE material_originals SET payload=? WHERE original_id=?",
            JSON.stringify({
              ...original,
              original: { ...original.original, serverSha256: "a".repeat(64) },
            }),
            old.original.originalId,
          ),
        () =>
          f.run(
            "UPDATE material_originals SET payload=? WHERE original_id=?",
            JSON.stringify(original),
            old.original.originalId,
          ),
      ],
      [
        "upload receipt",
        () =>
          f.run(
            "UPDATE material_intake_operations SET request_hash=? WHERE actor_id=? AND route='/intake/upload'",
            "f".repeat(64),
            ALICE,
          ),
        () =>
          f.run(
            "UPDATE material_intake_operations SET request_hash=? WHERE actor_id=? AND route='/intake/upload'",
            old.autoProcess.uploadRequestHash,
            ALICE,
          ),
      ],
      [
        "course",
        () =>
          f.run(
            "UPDATE course_catalog SET payload=? WHERE course_id=?",
            JSON.stringify({ ...COURSE, name: "Changed" }),
            COURSE_ID,
          ),
        () =>
          f.run(
            "UPDATE course_catalog SET payload=? WHERE course_id=?",
            JSON.stringify(COURSE),
            COURSE_ID,
          ),
      ],
      [
        "course owner",
        () =>
          f.run(
            "INSERT INTO workbench_snapshot VALUES(?,?)",
            "private-course:" + COURSE_ID,
            JSON.stringify({ courseId: COURSE_ID, ownerId: BOB }),
          ),
        () =>
          f.run(
            "DELETE FROM workbench_snapshot WHERE id=?",
            "private-course:" + COURSE_ID,
          ),
      ],
      [
        "account lifecycle",
        () =>
          f.run(
            "INSERT INTO account_lifecycle VALUES(?,'deactivated',?,?)",
            ALICE,
            crypto.randomUUID(),
            new Date().toISOString(),
          ),
        () => f.run("DELETE FROM account_lifecycle WHERE user_id=?", ALICE),
      ],
      [
        "maintenance",
        () =>
          f.run(
            "INSERT INTO task_sync_state VALUES(?,?)",
            "site:maintenance",
            JSON.stringify({
              enabled: true,
              message: "Synthetic",
              estimatedRestoreAt: "soon",
              retryAfter: 60,
            }),
          ),
        () =>
          f.run("DELETE FROM task_sync_state WHERE id=?", "site:maintenance"),
      ],
    ];
    for (const [name, mutate, restore] of mutations) {
      await t.test(name, async () => {
        await mutate();
        const before = await f.taskRows();
        await assert.rejects(f.prepare(), forbidden);
        await f.apply(plan);
        assert.deepEqual(await f.taskRows(), before);
        await assert.rejects(
          f.port.verifyAutomatic(plan, f.authority, f.repository, f.record),
        );
        await restore();
      });
    }
    assert.equal(f.jobs.length, f.initialJobs);
  });

  test(`${runtime}: genuine empty plan preserves task state and replays; readback rejects tampering`, async (t) => {
    const f = await setup(t, runtime),
      stateKey = "site-tasks:" + ALICE,
      existing = JSON.stringify(
        {
          version: 1,
          ownerId: ALICE,
          tasks: [
            {
              id: "existing_task",
              title: "Keep me",
              completed: false,
              version: "site:existing",
            },
          ],
          legacyPending: 0,
          updatedAt: "2026-10-01T00:00:00Z",
        },
        null,
        2,
      );
    await f.run(
      "INSERT INTO workbench_snapshot VALUES(?,?)",
      stateKey,
      existing,
    );
    await f.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
    const plan = await f.prepare();
    assert.deepEqual(plan.taskIds, []);
    await f.apply(plan);
    assert.equal(
      (
        await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .bind(stateKey)
          .first()
      ).payload,
      existing,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT COUNT(*) n FROM account_task_content",
        ).first()
      ).n,
      0,
    );
    assert.equal(
      (await f.DB.prepare("SELECT COUNT(*) n FROM material_task_links").first())
        .n,
      0,
    );
    const saved = await f.taskRows();
    await f.apply(plan);
    assert.deepEqual(await f.taskRows(), saved);
    // Archive naturally replaces old payload/revision within the joint batch.
    const committed = structuredClone(f.record);
    committed.status.state = "committed";
    committed.status.revision = crypto.randomUUID();
    await f.persist(committed);
    await f.port.verifyAutomatic(plan, f.authority, f.repository, f.record);
    await f.run("INSERT INTO account_grant_state VALUES(?,'changed')", ALICE);
    const beforeRevokedReadback = await f.taskRows();
    await assert.rejects(
      f.port.verifyAutomatic(plan, f.authority, f.repository, f.record),
      forbidden,
    );
    assert.deepEqual(await f.taskRows(), beforeRevokedReadback);
    await f.run("DELETE FROM account_grant_state WHERE user_id=?", ALICE);
    await assert.rejects(
      f.port.verifyAutomatic(
        structuredClone(plan),
        f.authority,
        f.repository,
        f.record,
      ),
    );
    await assert.rejects(
      f.port.verifyAutomatic(plan, {}, f.repository, f.record),
      forbidden,
    );
    await f.run(
      "UPDATE account_access_operations SET receipt='{}' WHERE actor_id=?",
      ALICE,
    );
    await assert.rejects(
      f.port.verifyAutomatic(plan, f.authority, f.repository, f.record),
      forbidden,
    );
    assert.equal(f.jobs.length, f.initialJobs);
  });

  test(`${runtime}: concurrent empty original-only confirms do not CAS site-tasks`, async (t) => {
    const f = await setup(t, runtime),
      stateKey = "site-tasks:" + ALICE,
      existing = JSON.stringify(
        {
          version: 1,
          ownerId: ALICE,
          tasks: [
            {
              id: "existing_task",
              title: "Keep me",
              completed: false,
              version: "site:existing",
            },
          ],
          legacyPending: 0,
          updatedAt: "2026-10-01T00:00:00Z",
        },
        null,
        2,
      );
    await f.run("INSERT INTO workbench_snapshot VALUES(?,?)", stateKey, existing);
    const first = await f.port.prepare(
      f.principal,
      crypto.randomUUID(),
      "a".repeat(64),
      [],
      COURSE_ID,
      crypto.randomUUID(),
    );
    const second = await f.port.prepare(
      f.principal,
      crypto.randomUUID(),
      "b".repeat(64),
      [],
      COURSE_ID,
      crypto.randomUUID(),
    );
    await Promise.all([f.apply(first), f.apply(second)]);
    await f.port.verify(first);
    await f.port.verify(second);
    assert.equal(
      (
        await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .bind(stateKey)
          .first()
      ).payload,
      existing,
    );
  });
}
