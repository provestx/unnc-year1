// Fixed diagnostics and unchanged admission limits; all state is disposable.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { screenshotPng } from "./fixtures/stage2-dataset.mjs";

async function setup(t) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {IntakeRepository} from "./cloud/intake/repository.ts"; export {createIntakeClient} from "./lib/intake/client.ts"; export {UploadResourceError,errorResponse as intakeErrorResponse} from "./lib/intake/errors.ts"; export {uploadErrorMessage} from "./lib/intake/upload-error.ts";',
  });
  const flags = {
    usage: [],
    usageReads: 0,
    puts: 0,
    models: 0,
    create: null,
    claim: null,
    readFailure: false,
    putFailure: false,
  };
  const usage = api.IntakeRepository.prototype.usage;
  api.IntakeRepository.prototype.usage = async function (...args) {
    flags.usageReads++;
    return flags.usage.length ? flags.usage.shift() : usage.apply(this, args);
  };
  const create = api.IntakeRepository.prototype.create;
  api.IntakeRepository.prototype.create = async function (...args) {
    if (flags.create === "throw")
      throw Error(
        "Synthetic write failure; private exception text must not escape",
      );
    await create.apply(this, args);
    if (flags.create === "lost")
      throw Error("Synthetic committed response lost");
    if (flags.create === "unknown") {
      flags.readFailure = true;
      throw Error("Synthetic result unknown");
    }
  };
  const claimUncreated = api.IntakeRepository.prototype.claimUncreatedUpload;
  api.IntakeRepository.prototype.claimUncreatedUpload = async function (
    ...args
  ) {
    if (flags.claim === "false") return false;
    if (flags.claim === "throw")
      throw Error("Synthetic claim read unavailable");
    return claimUncreated.apply(this, args);
  };
  const operation = api.IntakeRepository.prototype.operation;
  api.IntakeRepository.prototype.operation = async function (...args) {
    if (flags.readFailure) throw Error("Synthetic operation read unavailable");
    return operation.apply(this, args);
  };
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    runtimeOptions: { requestDrivenIntake: true },
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        flags.models++;
        throw Error("AI forbidden");
      },
    },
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
        storage: {
          ...options.storage,
          async put(...args) {
            flags.puts++;
            if (flags.putFailure) throw Error("Synthetic R2 failure");
            return options.storage.put(...args);
          },
        },
      });
    },
  });
  const courseResponse = await f.call(ALICE, "/courses", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      name: "CCRT",
      code: "CCRT",
      academicYear: "2026-2027",
      term: "other",
    },
  });
  assert.equal(courseResponse.status, 200);
  const { course } = await courseResponse.json();
  let lastResponse;
  const client = api.createIntakeClient({
    accountId: ALICE,
    csrfToken: "synthetic",
    async fetch(_url, init) {
      lastResponse = await api.cloudRequest(
        await f.request(ALICE, "/intake/upload", {
          method: "POST",
          form: init.body,
        }),
        f.env,
      );
      return lastResponse.clone();
    },
  });
  const upload = (operationId = crypto.randomUUID()) =>
    client.upload({
      operationId,
      file: new File([screenshotPng()], "synthetic.png"),
      autoProcess: { courseId: course.courseId, generateExercises: false },
    });
  const rowCount = async () =>
    (await f.DB.prepare("SELECT count(*) n FROM material_intakes").first()).n;
  const logs = [];
  t.mock.method(console, "warn", (value) => logs.push(JSON.parse(value)));
  t.after(() => assert.equal(flags.models, 0));
  return {
    ...f,
    api,
    flags,
    client,
    upload,
    rowCount,
    logs,
    response: () => lastResponse,
  };
}
function expectedResource(error, reason, stage) {
  const definite = stage === "preflight" || reason === "ACTIVE_INTAKES";
  assert.equal(error.code, definite ? "USAGE_LIMIT" : "UNAVAILABLE");
  assert.equal(error.status, definite ? 429 : 503);
  assert.equal(error.retryable, !definite);
  assert.deepEqual(error.uploadResource, { reason, stage });
  return true;
}
function safeLogs(f, reason, stage) {
  assert.equal(f.logs.length, 1);
  assert.deepEqual(Object.keys(f.logs[0]).sort(), [
    "reason",
    "requestId",
    "stage",
    "step",
  ]);
  assert.deepEqual(f.logs[0], {
    step: "intake_upload_resource",
    requestId: f.logs[0].requestId,
    reason,
    stage,
  });
  assert.match(f.logs[0].requestId, /^[a-f0-9-]{36}$/);
}

for (const [reason, usage] of [["ACTIVE_INTAKES", { active: 20, bytes: 0 }]]) {
  test(`${reason}: preflight is a definite 429 with fixed diagnostics and no writes`, async (t) => {
    const f = await setup(t);
    f.flags.usage.push(usage);
    await assert.rejects(f.upload(), (error) => {
      expectedResource(error, reason, "preflight");
      assert.match(
        f.api.uploadErrorMessage(error),
        /待处理资料.*上限.*处理队列.*重试/,
      );
      assert.doesNotMatch(f.api.uploadErrorMessage(error), /AI 额度|清理|像素/);
      assert.match(
        f.api.uploadErrorMessage(error, true),
        /上次上传结果仍未确认/,
      );
      return true;
    });
    assert.deepEqual(
      Object.keys((await f.response().clone().json()).error).sort(),
      ["code", "requestId", "retryable"],
    );
    assert.equal(f.flags.puts, 0);
    assert.equal(await f.rowCount(), 0);
    assert.equal(f.objects.size, 0);
    safeLogs(f, reason, "preflight");
  });
  for (const failure of ["storage", "create"])
    test(`${reason}: ${failure} failure plus a later policy observation remains a definite 429`, async (t) => {
      const f = await setup(t);
      f.flags.usage.push({ active: 0, bytes: 0 }, usage);
      if (failure === "storage") f.flags.putFailure = true;
      else f.flags.create = "throw";
      await assert.rejects(f.upload(), (error) => {
        expectedResource(error, reason, "after_write_failure");
        if (reason === "ACTIVE_INTAKES") {
          assert.equal(error.status, 429);
          assert.equal(error.code, "USAGE_LIMIT");
          assert.match(f.api.uploadErrorMessage(error), /待处理资料较多/);
          assert.doesNotMatch(f.api.uploadErrorMessage(error), /结果尚未确认/);
          assert.match(f.api.uploadErrorMessage(error, true), /待处理资料较多/);
        } else {
          assert.match(
            f.api.uploadErrorMessage(error),
            /结果尚未确认.*写入失败后观察到.*同一次/,
          );
        }
        return true;
      });
      assert.equal(await f.rowCount(), 0);
      assert.equal(f.objects.size, 0);
      safeLogs(f, reason, "after_write_failure");
    });
}

for (const claim of ["false", "throw"])
  test(`ACTIVE_INTAKES: create failure keeps 503 when claimUncreatedUpload is ${claim}`, async (t) => {
    const f = await setup(t);
    f.flags.usage.push({ active: 0, bytes: 0 }, { active: 20, bytes: 0 });
    f.flags.create = "throw";
    f.flags.claim = claim;
    await assert.rejects(
      f.upload(),
      (error) =>
        error.code === "UNAVAILABLE" &&
        error.status === 503 &&
        error.uploadResource === undefined,
    );
    assert.equal(await f.rowCount(), 0);
  });

test("prior daily uploaded bytes do not block a new ordinary upload", async (t) => {
  const f = await setup(t);
  f.flags.usage.push({ active: 0, bytes: 100 * 1024 * 1024 });
  const result = await f.upload();
  assert.equal(result.state, "staged");
  assert.equal(await f.rowCount(), 1);
});

test("committed response loss and replay precede resource rejection, without duplicate R2 writes", async (t) => {
  const f = await setup(t);
  f.flags.create = "lost";
  const op = crypto.randomUUID(),
    first = await f.upload(op);
  assert.equal(first.state, "staged");
  const before = {
    reads: f.flags.usageReads,
    puts: f.flags.puts,
    rows: await f.rowCount(),
  };
  f.flags.usage.push({ active: 20, bytes: 100 * 1024 * 1024 });
  assert.deepEqual(await f.upload(op), first);
  assert.deepEqual(
    { reads: f.flags.usageReads, puts: f.flags.puts, rows: await f.rowCount() },
    before,
  );
  assert.equal(f.logs.length, 0);
});

test("unknown operation read remains 503 without inferred resource tags or deleting committed bytes", async (t) => {
  const f = await setup(t);
  f.flags.create = "unknown";
  f.flags.usage.push(
    { active: 0, bytes: 0 },
    { active: 20, bytes: 100 * 1024 * 1024 },
  );
  await assert.rejects(
    f.upload(),
    (error) =>
      error.code === "UNAVAILABLE" &&
      error.status === 503 &&
      error.uploadResource === undefined,
  );
  assert.equal(f.flags.usageReads, 1);
  assert.equal(await f.rowCount(), 1);
  assert.equal(f.objects.size, 1);
  assert.equal(f.logs.length, 0);
});

test("unknown or forged diagnostic tags cannot escape headers or logs, and unrelated errors cannot acquire policy meaning", async (t) => {
  const f = await setup(t);
  const forged = new f.api.UploadResourceError({
    reason: "PRIVATE_ACCOUNT_AND_BODY",
    stage: "private-stage",
  });
  const response = f.api.intakeErrorResponse(forged, crypto.randomUUID());
  assert.equal(response.headers.has("X-Workbench-Upload-Reason"), false);
  assert.equal(f.logs.length, 0);
  assert.doesNotMatch(await response.text(), /PRIVATE|private-stage/);
  for (const [status, code, reason, stage] of [
    [429, "USAGE_LIMIT", "PRIVATE_ACCOUNT_AND_BODY", "preflight"],
    [429, "USAGE_LIMIT", "ACTIVE_INTAKES", "unrecognized"],
    [503, "UNAVAILABLE", "ACTIVE_INTAKES", "preflight"],
    [403, "FORBIDDEN", "ACTIVE_INTAKES", "preflight"],
  ]) {
    const client = f.api.createIntakeClient({
      async fetch() {
        return Response.json(
          {
            contractVersion: "unnc-stage2-v1",
            error: {
              code,
              retryable: status === 503,
              requestId: crypto.randomUUID(),
            },
          },
          {
            status,
            headers: {
              "X-Workbench-Upload-Reason": reason,
              "X-Workbench-Upload-Stage": stage,
            },
          },
        );
      },
    });
    await assert.rejects(
      client.upload({
        operationId: crypto.randomUUID(),
        file: new File([screenshotPng()], "synthetic.png"),
      }),
      (error) => error.code === code && error.uploadResource === undefined,
    );
  }
});

test("expired staged queue projections no longer occupy active slots; old rows and bytes stay intact", async (t) => {
  const f = await setup(t),
    expired = new Date(Date.now() - 86400000).toISOString();
  for (let index = 0; index < 5; index++) {
    const status = await f.upload();
    const row = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(status.intakeId)
      .first();
    const record = JSON.parse(row.payload);
    record.status.retentionUntil = expired;
    await f.DB.prepare(
      "UPDATE material_intakes SET retention_until=?,payload=? WHERE intake_id=?",
    )
      .bind(expired, JSON.stringify(record), status.intakeId)
      .run();
  }
  const queue = await f.call(ALICE, "/intake/queue?limit=20");
  assert.equal(queue.status, 200);
  const items = (await queue.json()).items;
  assert.equal(items.length, 5);
  assert.ok(
    items.every(
      (item) => item.state === "failed" && item.errorCode === "RECLAIMED",
    ),
  );
  const puts = f.flags.puts;
  assert.equal((await f.upload()).state, "staged");
  assert.equal(f.flags.puts, puts + 1);
  assert.equal(await f.rowCount(), 6);
  assert.equal(f.objects.size, 6);
  assert.equal(f.logs.length, 0);
});
