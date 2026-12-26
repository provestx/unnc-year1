// Real client/public routes/disposable D1; synthetic bytes, no paid model calls.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  ALICE,
  BOB,
  runtimeFixture,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { screenshotPng, textPdf } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const VERSION = "unnc-stage2-v1";
const extra =
  'export {createIntakeClient,IntakeClientError} from "./lib/intake/client.ts";export {uploadErrorMessage} from "./lib/intake/upload-error.ts";';

test("valid PNG/PDF MIME metadata cannot block an ordinary owned course upload; content, ownership and replay checks remain", async (t) => {
  const api = await stage2Api(t, { additionalExports: extra });
  let models = 0;
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    runtimeOptions: { requestDrivenIntake: true },
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        models++;
        throw Error("No models allowed in upload validation");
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
      });
    },
  });
  const created = await f.call(ALICE, "/courses", {
    method: "POST",
    input: {
      contractVersion: VERSION,
      operationId: crypto.randomUUID(),
      name: "CCRT",
      code: "CCRT",
      academicYear: "2026-2027",
      term: "other",
    },
  });
  assert.equal(created.status, 200);
  const { course } = await created.json();
  const forms = [];
  let actor = ALICE,
    loseResponse = false;
  const client = api.createIntakeClient({
    accountId: ALICE,
    async fetch(url, init) {
      assert.equal(url, "/api/local/v2/intake/upload");
      forms.push(init.body);
      const response = await f.call(actor, "/intake/upload", {
        method: "POST",
        form: init.body,
      });
      if (loseResponse && response.ok) {
        loseResponse = false;
        throw Error("Synthetic lost upload response after durable commit");
      }
      return response;
    },
  });
  const count = async () =>
    (await f.DB.prepare("SELECT COUNT(*) n FROM material_intakes").first()).n;
  for (const type of [
    "image/png",
    "image/x-png",
    "application/octet-stream",
    "",
  ]) {
    const input = {
      operationId: crypto.randomUUID(),
      file: new File([screenshotPng()], "IMG_5521.png", { type }),
      images: [],
      autoProcess: { courseId: course.courseId, generateExercises: true },
    };
    if (type === "image/x-png") {
      loseResponse = true;
      await assert.rejects(client.upload(input), { code: "NETWORK_ERROR" });
    }
    const status = await client.upload(input);
    assert.equal(status.state, "staged");
    assert.equal(status.document.mediaType, "image/png");
    const rows = await count();
    assert.deepEqual(await client.upload(input), status);
    assert.equal(await count(), rows);
    await assert.rejects(
      client.upload({
        ...input,
        autoProcess: { ...input.autoProcess, generateExercises: false },
      }),
      { code: "IDEMPOTENCY_CONFLICT", status: 409 },
    );
  }
  const pdf = await client.upload({
    operationId: crypto.randomUUID(),
    file: new File([textPdf()], "lecture.pdf", {
      type: "application/octet-stream",
    }),
    autoProcess: { courseId: course.courseId, generateExercises: false },
  });
  assert.equal(pdf.document.mediaType, "application/pdf");
  assert.equal(await count(), 5);
  const before = [...f.objects.keys()].sort();
  await assert.rejects(
    client.upload({
      operationId: crypto.randomUUID(),
      file: new File(["not an image"], "bad.png", { type: "image/png" }),
    }),
    { code: "INVALID_INPUT", status: 415 },
  );
  actor = BOB;
  await assert.rejects(
    client.upload({
      operationId: crypto.randomUUID(),
      file: new File([screenshotPng()], "foreign.png"),
      autoProcess: { courseId: course.courseId, generateExercises: true },
    }),
    { code: "FORBIDDEN", status: 403 },
  );
  actor = ALICE;
  assert.deepEqual([...f.objects.keys()].sort(), before);
  // Twenty waiting uploads and five executing jobs are separate limits.
  for (let index = 5; index < 20; index++) {
    const accepted = await client.upload({
      operationId: crypto.randomUUID(),
      file: new File([screenshotPng()], `capacity-${index + 1}.png`),
    });
    assert.equal(accepted.state, "staged");
    assert.equal(await count(), index + 1);
  }
  const fullObjects = [...f.objects.keys()].sort();
  await assert.rejects(
    client.upload({
      operationId: crypto.randomUUID(),
      file: new File([screenshotPng()], "twenty-first.png"),
    }),
    (error) => {
      assert.equal(error.code, "USAGE_LIMIT");
      assert.equal(error.status, 429);
      assert.ok(error.requestId);
      assert.deepEqual(error.uploadResource, {
        reason: "ACTIVE_INTAKES",
        stage: "preflight",
      });
      assert.match(
        api.uploadErrorMessage(error),
        /待处理资料数量.*处理队列.*重试/,
      );
      assert.doesNotMatch(api.uploadErrorMessage(error), /截止|分类|AI 额度/);
      return true;
    },
  );
  for (const form of forms) {
    assert.equal(form.has("image1"), false);
    for (const key of ["classification", "tasks", "deadline"])
      assert.equal(form.has(key), false);
  }
  assert.equal(await count(), 20);
  assert.deepEqual([...f.objects.keys()].sort(), fullObjects);
  assert.equal(models, 0);
  assert.equal(f.jobs.length, 0);
  assert.equal(
    (await f.DB.prepare("SELECT COUNT(*) n FROM material_model_calls").first())
      .n,
    0,
  );
});

test("upload errors distinguish local size validation from server rejection without referring to invisible deadlines", async (t) => {
  const api = await stage2Api(t, { additionalExports: extra });
  let calls = 0;
  const client = api.createIntakeClient({
    fetch: async () => {
      calls++;
      throw Error("must not send");
    },
  });
  await assert.rejects(
    client.upload({
      operationId: crypto.randomUUID(),
      file: new File([new Uint8Array(8 * 1024 * 1024 + 1)], "large.png"),
    }),
    (error) => {
      assert.equal(error.uploadIssue, "image_size");
      assert.equal(error.status, null);
      assert.match(api.uploadErrorMessage(error), /8 MiB.*尚未上传/);
      return true;
    },
  );
  assert.equal(calls, 0);
  for (const status of [null, 415, 422]) {
    const message = api.uploadErrorMessage(
      new api.IntakeClientError("INVALID_INPUT", false, status),
    );
    assert.doesNotMatch(message, /截止|分类|AI 额度/);
  }
  assert.equal(
    api.uploadErrorMessage(new api.IntakeClientError("NETWORK_ERROR", true)),
    null,
  );
  const denied = new api.IntakeClientError("FORBIDDEN", false, 403);
  assert.match(api.uploadErrorMessage(denied), /已解锁/);
  assert.match(api.uploadErrorMessage(denied, true), /仍未确认.*同一次上传/);
});

test("PDF original and screenshots share the real 20 MiB envelope before transport", async (t) => {
  const api = await stage2Api(t, { additionalExports: extra });
  let calls = 0;
  const client = api.createIntakeClient({
    fetch: async () => {
      calls++;
      return Response.json({
        contractVersion: VERSION,
        intakeId: crypto.randomUUID(),
        revision: "staged-1",
        state: "staged",
        attempt: 0,
        receipt: null,
        draft: null,
        failure: null,
        retentionUntil: "2099-01-01T00:00:00.000Z",
      });
    },
  });
  const file = new File([new Uint8Array(15 * 1024 * 1024)], "scan.pdf");
  const upload = (size) =>
    client.upload({
      operationId: crypto.randomUUID(),
      file,
      images: [
        new File([new Uint8Array(size)], "page.png", { type: "image/png" }),
      ],
    });
  await assert.rejects(upload(6 * 1024 * 1024), (error) => {
    assert.equal(error.uploadIssue, "combined_size");
    assert.match(
      api.uploadErrorMessage(error),
      /原件.*截图.*超过允许大小.*尚未上传/,
    );
    return true;
  });
  assert.equal(calls, 0);
  await upload(5 * 1024 * 1024);
  assert.equal(calls, 1);
  await client.upload({
    operationId: crypto.randomUUID(),
    file,
    images: [
      new File([new Uint8Array(400)], "page.jpg", { type: "image/jpeg" }),
    ],
  });
  assert.equal(calls, 2);
});

test("near-boundary ordinary PDF can send its bounded screenshots without enlarging other formats", async (t) => {
  const api = await stage2Api(t, { additionalExports: extra });
  let calls = 0;
  const client = api.createIntakeClient({
    fetch: async () => {
      calls++;
      return Response.json({
        contractVersion: VERSION,
        intakeId: crypto.randomUUID(),
        revision: "staged-1",
        state: "staged",
        attempt: 0,
        receipt: null,
        draft: null,
        failure: null,
        retentionUntil: "2099-01-01T00:00:00.000Z",
      });
    },
  });
  const size = 20 * 1024 * 1024 - 200_000;
  const image = new File([new Uint8Array(512 * 1024)], "page.png", {
    type: "image/png",
  });
  await client.upload({
    operationId: crypto.randomUUID(),
    file: new File([new Uint8Array(size)], "scan.pdf"),
    images: [image],
  });
  assert.equal(calls, 1);
  await assert.rejects(
    client.upload({
      operationId: crypto.randomUUID(),
      file: new File([new Uint8Array(size)], "source.docx"),
      images: [image],
    }),
    (error) => error.uploadIssue === "combined_size",
  );
  assert.equal(calls, 1);
});
