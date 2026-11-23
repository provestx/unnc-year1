// Official ThinkPython parse → visual unneeded → production text batches.
// Fake DeepSeek transport only. No production HTTP, DB, or live model.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { modelReviewFixture } from "./fixtures/stage8-model-review-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { COURSE_ID, screenshotPng } from "./fixtures/stage2-dataset.mjs";

const app = path.resolve(import.meta.dirname, "..");
const fixturePdf = path.join(app, "tests/fixtures/e2e-thinkpython2-244p.pdf");
const expectedSha =
  "6033000bac3f9268ad75ee041bf8e5d9a3bc8a33bb156399cbd014918cb59f94";
const png = screenshotPng();
const SOURCE_CHARACTERS = 160_000;
const PARSED_CHARACTERS = 1_000_000;
const MAX_ENCODED_BYTES = 256_000;

function apiFor(t) {
  return stage2Api(t, {
    additionalExports:
      'export {IntakeRepository} from "./cloud/intake/repository.ts";export {IntakeService} from "./cloud/intake/service.ts";export {runAutomaticUploads} from "./cloud/intake/automatic-runner.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";export * from "./cloud/production-model-ports.ts";export * from "./cloud/model-domain-bridges.ts";export {draftValidator,INTAKE_AI_LIMITS} from "./lib/intake/validation.ts";export {intakeRecordFacts,automaticQueueItem,resumableFailedRecognize,restartableFailedAutomatic,terminalAutomaticParseFailure,notSentClassifyEnvelopeFailure} from "./cloud/intake/automatic-processing.ts";export {intakeCoverageMessage} from "./lib/intake/coverage.ts";export {intakeFailureDiagnosticMessages} from "./lib/intake/failure-diagnostic.ts";export {readAccountAuthority} from "./cloud/access/grants.ts";',
  });
}

async function seedReviewedPool(f, options) {
  const monetary = { ...options.policy };
  delete monetary.intakeIds;
  delete monetary.resourceScopes;
  const key = "stage2-budget:platform-ai-budget";
  const payload = JSON.stringify({
    schemaVersion: "platform-ai-budget-v2",
    policyHash: await f.api.requestHash(monetary),
    revision: 0,
    reservations: [],
  });
  const previous = await f.DB.prepare(
    "SELECT payload FROM workbench_snapshot WHERE id=?",
  )
    .bind(key)
    .first();
  if (!previous)
    return f.run(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
      key,
      payload,
    );
  const old = JSON.parse(previous.payload);
  assert.equal(old.schemaVersion, "platform-ai-budget-v2");
  const result = await f.DB.prepare(
    "UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=?",
  )
    .bind(payload, key, previous.payload)
    .run();
  assert.equal(result.meta.changes, 1);
}

function draftFrom(input) {
  const first =
    input.extractedPages.find((page) => page.text.trim()) ??
    input.extractedPages[0];
  const excerpt = first.text.slice(0, 40);
  return {
    schemaVersion: "unnc-stage2-v1",
    classification: {
      courseId: input.courses[0].courseId,
      academicYear: input.courses[0].academicYear,
      term: input.courses[0].term,
      officialWeek: null,
      materialType: "lecture",
      title: "Synthetic ThinkPython batches",
      confidence: "high",
      evidence: [{ page: first.page, excerpt }],
    },
    tasks: [],
    warnings: [],
  };
}

async function collectThinkPython(f, api, bytes) {
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "thinkpython2.pdf");
  form.set("file", new Blob([bytes]), "thinkpython2.pdf");
  form.set("processingMode", "automatic");
  form.set("courseId", COURSE_ID);
  form.set("generateExercises", "true");
  form.set("visualContinuation", "true");
  for (let i = 0; i < 8; i++)
    form.set(
      `image${i + 1}`,
      new Blob([png], { type: "image/png" }),
      `page-${i + 1}.png`,
    );
  const uploaded = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  assert.equal(uploaded.status, 200, await uploaded.clone().text());
  const staged = await uploaded.json();
  const repository = new api.IntakeRepository(f.DB, {
    materialLifecycle: true,
  });
  for (let round = 0; round < 80; round++) {
    await f.instance.automatic(false);
    const current = await repository.load(staged.intakeId);
    if (
      current.status.state === "awaiting_confirmation" &&
      current.visualPreparation?.state === "collecting"
    )
      return { staged, record: current, repository };
  }
  throw new Error("did not reach collecting");
}

test(
  "SQLite and D1 ThinkPython unneeded uses text batches under 160k, does not send all 447k",
  { timeout: 240_000 },
  async (t) => {
    const bytes = fs.readFileSync(fixturePdf);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expectedSha);
    assert.equal(bytes.length, 907689);
    for (const runtime of ["SQLite", "D1"]) {
      const api = await apiFor(t);
      const f = await runtimeFixture(t, {
        api,
        runtime,
        provider: {
          provider: "deepseek",
          mode: "synthetic",
          async classify() {
            throw Error("collecting must not send a model");
          },
        },
        runtimeOptions: { requestDrivenIntake: true },
        async beforeRuntime({ env, DB, run }) {
          env.ROUTINE_FIRE = {
            idFromName: (name) => name,
            get() {
              return {
                scheduleAutomaticUploads() {
                  return Promise.resolve();
                },
              };
            },
          };
          const sql = fs
            .readFileSync(
              path.resolve(
                app,
                "cloud/migrations/stage3-drafts/private-course-preferences.sql",
              ),
              "utf8",
            )
            .replace(/^--.*$/gm, "");
          for (const statement of sql
            .split(";")
            .map((part) => part.trim())
            .filter(Boolean))
            await run(statement);
          for (const name of [
            "0010-owner-material-lifecycle.sql",
            "0012-ai-daily-usage.sql",
          ])
            for (const statement of stage3SchemaPlan(name).statements)
              await run(statement);
          await run(
            "CREATE TABLE IF NOT EXISTS material_ocr_artifacts (revision_id TEXT NOT NULL, owner_id TEXT NOT NULL, page INTEGER NOT NULL, sha256 TEXT NOT NULL, byte_length INTEGER NOT NULL, media_type TEXT NOT NULL, private_ref TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL)",
          );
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
      const { staged, record, repository } = await collectThinkPython(
        f,
        api,
        bytes,
      );
      const totalChars = record.pages.reduce(
        (sum, page) => sum + page.text.length,
        0,
      );
      assert.equal(record.pages.length, 244);
      assert.equal(totalChars, 447616);
      assert.ok(totalChars > SOURCE_CHARACTERS);
      assert.ok(totalChars < PARSED_CHARACTERS);
      assert.equal(record.status.document.visualPageCount, 8);
      const collectingFacts = api.intakeRecordFacts(record);
      assert.equal(collectingFacts.coverage.visualPagesProvided, 8);
      assert.match(
        api.intakeCoverageMessage(collectingFacts.coverage),
        /前 8 页截图/,
      );
      const reclassified = await f.call(ALICE, "/intake/visual-reclassify", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          intakeId: staged.intakeId,
          expectedRevision: record.status.revision,
          originalSha256: expectedSha,
        },
      });
      assert.equal(reclassified.status, 200, await reclassified.clone().text());
      const afterVisual = await repository.load(staged.intakeId);
      assert.equal(afterVisual.visualPreparation.state, "unneeded");
      assert.equal(afterVisual.status.document.visualPageCount, undefined);
      assert.equal(afterVisual.images?.length, 8);
      afterVisual.status.document.visualPageCount = 8;
      await f.run(
        "UPDATE material_intakes SET payload=? WHERE intake_id=?",
        JSON.stringify(afterVisual),
        staged.intakeId,
      );
      const facts = api.intakeRecordFacts(afterVisual);
      assert.equal(facts.coverage.visualPagesProvided, null);
      assert.equal(facts.coverage.textLayerEmptyPages, 1);
      assert.equal(
        api.intakeCoverageMessage(facts.coverage)?.includes("前 8 页截图"),
        false,
      );
      assert.match(api.intakeCoverageMessage(facts.coverage), /1 页没有提取到文字/);
      assert.equal(api.INTAKE_AI_LIMITS.sourceCharacters, SOURCE_CHARACTERS);
      assert.equal(api.INTAKE_AI_LIMITS.parsedCharacters, PARSED_CHARACTERS);
      assert.equal(
        api.intakeFailureDiagnosticMessages.source_characters,
        "提取的文字超过自动整理上限。请查看处理状态，或拆分文件后重新上传。",
      );
      assert.doesNotMatch(
        api.intakeFailureDiagnosticMessages.source_characters,
        /160|256|1000000/,
      );
      const utf8 = new TextEncoder().encode(
        afterVisual.pages.map((page) => page.text).join(""),
      ).byteLength;
      assert.equal(utf8, 450237);
      delete afterVisual.textParse;
      delete afterVisual.textBatches;
      delete afterVisual.draft;
      afterVisual.status.draft = null;
      afterVisual.workDeadline = null;
      afterVisual.status.state = "awaiting_confirmation";
      afterVisual.status.attempt = 2;
      afterVisual.status.failure = {
        code: "INVALID_INPUT",
        retryable: false,
      };
      afterVisual.failureDiagnostic = {
        revision: afterVisual.status.revision,
        reason: "source_characters",
      };
      afterVisual.status.modelJob = {
        ...afterVisual.status.modelJob,
        state: "failed",
        attempt: 2,
      };
      afterVisual.autoProcess = {
        ...afterVisual.autoProcess,
        state: "failed",
        stage: "recognize",
        errorCode: "INVALID_INPUT",
        lease: null,
      };
      await f.run(
        "UPDATE material_intakes SET attempt=?,state=?,payload=? WHERE intake_id=?",
        afterVisual.status.attempt,
        afterVisual.status.state,
        JSON.stringify(afterVisual),
        staged.intakeId,
      );
      assert.equal(Object.hasOwn(afterVisual, "textParse"), false);
      assert.equal(Object.hasOwn(afterVisual, "textBatches"), false);
      assert.equal(api.notSentClassifyEnvelopeFailure(afterVisual), true);
      assert.equal(api.resumableFailedRecognize(afterVisual), true);
      assert.equal(api.restartableFailedAutomatic(afterVisual), false);
      assert.equal(api.terminalAutomaticParseFailure(afterVisual), true);

      const mr = await modelReviewFixture(api);
      const time = Date.now();
      mr.setTime(time);
      const review = mr.approval();
      review.evidence.checkedAt = new Date(time - 1000).toISOString();
      review.evidence.expiresAt = new Date(time + 3600000).toISOString();
      review.evidenceDigest = await api.requestHash(review.evidence);
      mr.replace(review);
      const sent = [];
      const policy = {
        ...api.APPROVED_PLATFORM_AI_LIMITS,
        model: "deepseek-flash",
        intakeIds: [staged.intakeId],
        expiresAt: new Date(time + 3600000).toISOString(),
        maxCalls: 20,
        perCallCostMicros: 100000,
        maxInputBytes: MAX_ENCODED_BYTES,
        maxOutputTokens: 128,
      };
      delete policy.timeZone;
      await seedReviewedPool(f, { policy });
      const pair = await api.createProductionModelDomainPorts(
        {
          DB: f.DB,
          get GRADER_API_KEY() {
            return "SYNTHETIC_ONLY";
          },
        },
        {
          ...mr.options(),
          now: () => Date.now(),
          policy,
          identity: () => f.instance.access.identity,
          materials() {
            throw Error("The intake path cannot read learning materials");
          },
          outputTokens: { intake: 128, learning: 128 },
          async readSettlement() {
            throw Error("ACCOUNT_SETTLEMENT_MUST_NOT_BE_READ");
          },
          async fetch(url, init) {
            assert.equal(url, "https://api.deepseek.com/chat/completions");
            const wire = JSON.parse(init.body);
            const input = JSON.parse(JSON.parse(wire.messages[1].content).source);
            const chars = input.extractedPages.reduce(
              (sum, page) => sum + page.text.length,
              0,
            );
            assert.ok(
              chars <= SOURCE_CHARACTERS,
              "batch source_characters " + chars,
            );
            assert.equal(input.document.visualPageCount, undefined);
            sent.push(input);
            return Response.json({
              model: "deepseek-flash",
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content: JSON.stringify(draftFrom(input)),
                  },
                },
              ],
              usage: {
                prompt_tokens: 1000,
                completion_tokens: 10,
                total_tokens: 1010,
              },
            });
          },
        },
      );
      const wrapper = {
        provider: pair.draftProvider.provider,
        mode: "approved_live",
        classify: pair.draftProvider.classify,
      };
      api.bindReviewedIntakeRecovery(wrapper, pair, () =>
        api.assertMaintenanceOpen(f.DB),
      );
      const service = new api.IntakeService({
        repository,
        storage: f.storage,
        parser: api.createIntakeDocumentParser(),
        provider: wrapper,
        validator: api.draftValidator,
        tasks: {},
        autoDraft: true,
        requestDrivenIntake: true,
      });
      await api.runAutomaticUploads(repository, service, false);
      assert.equal(sent.length, 0);
      assert.equal(
        (await repository.load(staged.intakeId)).status.modelJob.state,
        "failed",
      );
      const unknown = structuredClone(afterVisual);
      unknown.status.modelJob = {
        ...unknown.status.modelJob,
        state: "unknown",
      };
      assert.equal(api.resumableFailedRecognize(unknown), false);
      const enqueued = await f.call(ALICE, "/intake/enqueue", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          intakeId: staged.intakeId,
          expectedRevision: afterVisual.status.revision,
          autoProcess: {
            courseId: COURSE_ID,
            generateExercises: true,
          },
        },
      });
      assert.equal(enqueued.status, 200, await enqueued.clone().text());
      const queued = await repository.load(staged.intakeId);
      assert.equal(queued.pages.length, 244);
      assert.equal(queued.visualPreparation.state, "unneeded");
      assert.equal(queued.images?.length, 8);
      assert.equal(queued.status.modelJob.state, "queued");
      assert.equal(queued.autoProcess.state, "queued");
      assert.equal(queued.failureDiagnostic, undefined);
      assert.equal(Object.hasOwn(queued, "textBatches"), false);
      let current = queued;
      for (let i = 0; i < 16; i++) {
        await api.runAutomaticUploads(repository, service, false);
        current = await repository.load(staged.intakeId);
        if (
          current.status.modelJob?.state === "complete" ||
          current.status.modelJob?.state === "failed" ||
          current.status.state === "failed"
        )
          break;
      }
      assert.equal(
        current.status.modelJob?.state,
        "complete",
        JSON.stringify({
          runtime,
          state: current.status.state,
          failure: current.status.failure,
          diagnostic: current.failureDiagnostic,
          job: current.status.modelJob,
          batches: current.textBatches?.batches?.map((batch) => batch.state),
        }),
      );
      assert.equal(current.failureDiagnostic, undefined);
      assert.equal(current.status.document.visualPageCount, undefined);
      assert.ok(current.textBatches?.batches.length > 1);
      assert.equal(sent.length, current.textBatches.batches.length);
      const reconstructed = new Map();
      for (const input of sent) {
        const chars = input.extractedPages.reduce(
          (sum, page) => sum + page.text.length,
          0,
        );
        assert.ok(chars <= SOURCE_CHARACTERS);
        assert.ok(chars > 0);
        for (const page of input.extractedPages)
          reconstructed.set(
            page.page,
            (reconstructed.get(page.page) ?? "") + page.text,
          );
      }
      assert.equal(reconstructed.size, 244);
      for (const page of current.pages)
        assert.equal(reconstructed.get(page.page), page.text);
      const queue = api.automaticQueueItem(current);
      assert.equal(queue.coverage.visualPagesProvided, null);
      assert.equal(
        api.intakeCoverageMessage(queue.coverage)?.includes("前 8 页截图"),
        false,
      );
    }
  },
);
