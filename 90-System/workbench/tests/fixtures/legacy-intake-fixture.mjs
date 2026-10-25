// Disposable D1/R2; processing is disabled unless a fixture opts into synthetic seeding.
import assert from "node:assert/strict";
import { stage2Api } from "./stage2-api.mjs";
import { runtimeFixture, ALICE, BOB } from "./stage2-runtime-fixture.mjs";
import { screenshotPng, syntheticProvider } from "./stage2-dataset.mjs";
import { draft } from "../stage2-intake-storage-helper.mjs";
import { stage3SchemaPlan } from "../../scripts/stage3-schema-plan.mjs";

export async function legacyFixture(
  t,
  {
    origin = "http://127.0.0.1",
    count = 23,
    processing = false,
    beforeClassify,
  } = {},
) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {createIntakeClient,IntakeSession} from "./lib/intake/client.ts"; export {canCancelLegacyIntake} from "./lib/intake/legacy-actions.ts";',
  });
  const counters = { models: 0, parsers: 0, storage: 0 };
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    origin,
    runtimeOptions: { requestDrivenIntake: true },
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify(input) {
        counters.models++;
        if (processing) {
          await beforeClassify?.(input);
          const value = await syntheticProvider.classify(input);
          const course = input.courses.find((value) => value.code === "CCRT");
          return {
            ...value,
            classification: {
              ...value.classification,
              ...(course
                ? {
                    courseId: course.courseId,
                    academicYear: course.academicYear,
                    term: course.term,
                  }
                : {}),
            },
            tasks: [],
            warnings: [],
          };
        }
        throw Error("AI forbidden");
      },
    },
    parser: {
      async parse(...args) {
        counters.parsers++;
        if (processing) return api.createIntakeDocumentParser().parse(...args);
        throw Error("Parser forbidden");
      },
    },
    async beforeRuntime({ DB, run }) {
      for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
        .statements)
        await run(sql);
      api.bindAccountLifecycle(DB, []);
    },
    extendModules(ports, options, { DB }) {
      const storage = { ...options.storage };
      for (const name of ["put", "get", "remove"])
        storage[name] = async (...args) => {
          counters.storage++;
          return options.storage[name](...args);
        };
      return api.createStage2Modules(DB, ports, {
        ...options,
        storage,
        requestDrivenIntake: true,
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
  async function upload(owner, filename, automatic = false) {
    const form = new FormData();
    for (const [key, value] of Object.entries({
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      filename,
    }))
      form.set(key, value);
    form.set(
      "file",
      new File([screenshotPng()], filename, { type: "image/png" }),
    );
    if (automatic)
      for (const [key, value] of Object.entries({
        processingMode: "automatic",
        courseId: course.courseId,
        generateExercises: "false",
      }))
        form.set(key, value);
    const response = await f.call(owner, "/intake/upload", {
      method: "POST",
      form,
    });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).intakeId;
  }
  const records = [];
  for (let index = 0; index < count; index++) {
    const id = await upload(ALICE, `old-${String(index).padStart(2, "0")}.png`);
    const record = JSON.parse(
      (
        await f.DB.prepare(
          "SELECT payload FROM material_intakes WHERE intake_id=?",
        )
          .bind(id)
          .first()
      ).payload,
    );
    record.uploadedAt = "2026-10-18T01:00:00.000Z";
    record.touchedAt = record.uploadedAt;
    record.status.state =
      index === 0
        ? "awaiting_confirmation"
        : index === 1
          ? "committed"
          : index === 2
            ? "failed"
            : "cancelled";
    if (index === 0) {
      const value = draft(false);
      value.classification.title = "PRIVATE_DRAFT_BODY_SENTINEL";
      record.draft = { revision: record.status.revision, value };
      record.status.draft = structuredClone(record.draft);
      record.status.failure = { code: "INVALID_INPUT", retryable: false };
    }
    if (index === 1)
      record.status.receipt = {
        receiptId: crypto.randomUUID(),
        intakeId: id,
        accountId: ALICE,
        serverSha256: record.original.serverSha256,
        byteLength: record.byteLength,
        originalId: record.original.originalId,
        verifiedAt: record.uploadedAt,
        materialVersionId: crypto.randomUUID(),
        committedAt: record.uploadedAt,
      };
    if (index === 3) record.autoProcess = null;
    await f.DB.prepare(
      "UPDATE material_intakes SET state=?,payload=? WHERE intake_id=?",
    )
      .bind(record.status.state, JSON.stringify(record), id)
      .run();
    records.push(record);
  }
  const automaticId = await upload(ALICE, "automatic.png", true);
  const foreignId = await upload(BOB, "FOREIGN_FILENAME_SENTINEL.png");
  const client = api.createIntakeClient({
    accountId: ALICE,
    csrfToken: "synthetic",
    async fetch(url) {
      return f.call(ALICE, url);
    },
  });
  const snapshot = async () => {
    const rows = {};
    for (const table of [
      "material_intakes",
      "material_originals",
      "material_intake_operations",
      "material_intake_artifacts",
      "material_upload_receipts",
      "material_versions",
      "material_model_calls",
      "workbench_snapshot",
    ])
      rows[table] = (
        await f.DB.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()
      ).results;
    return {
      rows,
      counters: { ...counters },
      keys: [...f.objects.keys()].sort(),
    };
  };
  return {
    ...f,
    api,
    records,
    automaticId,
    foreignId,
    course,
    client,
    counters,
    snapshot,
  };
}
