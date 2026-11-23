// Official ThinkPython parse → unneeded → real failed draft receipt → new
// parent enqueue → production text batches. Fake DeepSeek only. No production
// HTTP, DB, or live model.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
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
      'export {IntakeRepository} from "./cloud/intake/repository.ts";export {IntakeService} from "./cloud/intake/service.ts";export {runAutomaticUploads} from "./cloud/intake/automatic-runner.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";export * from "./cloud/production-model-ports.ts";export * from "./cloud/model-domain-bridges.ts";export {draftValidator,INTAKE_AI_LIMITS} from "./lib/intake/validation.ts";export {intakeRecordFacts,automaticQueueItem,resumableFailedRecognize,restartableFailedAutomatic,terminalAutomaticParseFailure,notSentClassifyEnvelopeFailure,envelopeNotSentDraftStatus,classifyEnvelopeRefusalFromPages,rebuildClassifyEnvelopeRefusal,provenEnvelopeRefusalReason,currentAllowsEnvelopeParentReplacement} from "./cloud/intake/automatic-processing.ts";export {intakeCoverageMessage} from "./lib/intake/coverage.ts";export {intakeFailureDiagnosticMessages} from "./lib/intake/failure-diagnostic.ts";export {readAccountAuthority} from "./cloud/access/grants.ts";',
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

async function persistRecord(f, record) {
  await f.run(
    "UPDATE material_intakes SET attempt=?,state=?,revision=?,payload=? WHERE intake_id=?",
    record.status.attempt,
    record.status.state,
    record.status.revision,
    JSON.stringify(record),
    record.status.intakeId,
  );
}

async function draftOp(f, operationId) {
  return f.DB.prepare(
    "SELECT request_hash,state,receipt FROM material_intake_operations WHERE route='/intake/draft' AND operation_id=?",
  )
    .bind(operationId)
    .first();
}

function apply454Leftover(record) {
  const revision = crypto.randomUUID();
  record.status.revision = revision;
  record.status.failure = null;
  delete record.failureDiagnostic;
  record.status.modelJob = {
    ...record.status.modelJob,
    state: "queued",
    revision,
  };
  record.autoProcess = {
    ...record.autoProcess,
    state: "failed",
    stage: "recognize",
    errorCode: "IDEMPOTENCY_CONFLICT",
    parseOperationId: crypto.randomUUID(),
    requestedAt: new Date().toISOString(),
    lease: null,
  };
  record.workDeadline = null;
}

test(
  "SQLite and D1 ThinkPython real failed draft receipt recovers with a new parent",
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
      assert.match(
        api.intakeCoverageMessage(facts.coverage),
        /1 页没有提取到文字/,
      );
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
            const input = JSON.parse(
              JSON.parse(wire.messages[1].content).source,
            );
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
      const unbound = {
        provider: pair.draftProvider.provider,
        mode: "approved_live",
        classify: pair.draftProvider.classify,
      };
      const failService = new api.IntakeService({
        repository,
        storage: f.storage,
        parser: api.createIntakeDocumentParser(),
        provider: unbound,
        validator: api.draftValidator,
        tasks: {},
        autoDraft: true,
        requestDrivenIntake: true,
      });
      await api.runAutomaticUploads(repository, failService, false);
      assert.equal(sent.length, 0);
      const failed = await repository.load(staged.intakeId);
      assert.equal(failed.status.failure?.code, "INVALID_INPUT");
      assert.equal(failed.failureDiagnostic?.reason, "source_characters");
      assert.equal(failed.status.modelJob.state, "failed");
      assert.equal(failed.status.attempt, 2);
      const parentOp = failed.status.modelJob.operationId;
      const storedFail = await draftOp(f, parentOp);
      assert.ok(storedFail, "real /intake/draft complete receipt");
      assert.equal(storedFail.state, "complete");
      const failReceipt = JSON.parse(storedFail.receipt);
      assert.equal(failReceipt.modelJob.state, "failed");
      assert.equal(failReceipt.failure.code, "INVALID_INPUT");
      assert.equal(failReceipt.failure.retryable, false);
      assert.equal(failReceipt.failureDiagnostic, "source_characters");
      assert.equal(Object.hasOwn(failReceipt, "failureDiagnostic"), true);
      assert.equal(
        api.rebuildClassifyEnvelopeRefusal(failed),
        "source_characters",
      );
      assert.equal(api.envelopeNotSentDraftStatus(failReceipt), true);
      const historicReceipt = { ...failReceipt };
      delete historicReceipt.failureDiagnostic;
      assert.equal(Object.hasOwn(historicReceipt, "failureDiagnostic"), false);
      assert.equal(api.notSentClassifyEnvelopeFailure(failed), true);
      assert.equal(api.resumableFailedRecognize(failed), false);
      assert.equal(api.restartableFailedAutomatic(failed), false);
      assert.equal(api.terminalAutomaticParseFailure(failed), true);
      const leftover = structuredClone(failed);
      apply454Leftover(leftover);
      await persistRecord(f, leftover);
      const after454 = await repository.load(staged.intakeId);
      assert.equal(after454.status.modelJob.operationId, parentOp);
      assert.equal(after454.status.modelJob.state, "queued");
      assert.equal(after454.autoProcess.errorCode, "IDEMPOTENCY_CONFLICT");
      assert.equal(after454.failureDiagnostic, undefined);
      assert.equal(after454.status.failure, null);
      assert.equal(api.notSentClassifyEnvelopeFailure(after454), false);
      assert.equal(api.resumableFailedRecognize(after454), false);
      assert.equal(
        api.currentAllowsEnvelopeParentReplacement(after454, failReceipt),
        true,
      );
      assert.equal(
        api.currentAllowsEnvelopeParentReplacement(after454, historicReceipt),
        true,
      );
      assert.equal(
        api.provenEnvelopeRefusalReason(after454, historicReceipt),
        "source_characters",
      );
      const stillStored = await draftOp(f, parentOp);
      assert.equal(stillStored.request_hash, storedFail.request_hash);
      assert.equal(stillStored.receipt, storedFail.receipt);
      const enqueueInput = (operationId, expectedRevision) => ({
        contractVersion: "unnc-stage2-v1",
        operationId,
        intakeId: staged.intakeId,
        expectedRevision,
        autoProcess: { courseId: COURSE_ID, generateExercises: true },
      });
      const foreign = await f.call(BOB, "/intake/enqueue", {
        method: "POST",
        input: enqueueInput(crypto.randomUUID(), after454.status.revision),
      });
      assert.equal(foreign.status, 404);
      const unknownJob = structuredClone(after454);
      unknownJob.status.modelJob = {
        ...unknownJob.status.modelJob,
        state: "unknown",
      };
      await persistRecord(f, unknownJob);
      assert.equal(
        (
          await f.call(ALICE, "/intake/enqueue", {
            method: "POST",
            input: enqueueInput(
              crypto.randomUUID(),
              unknownJob.status.revision,
            ),
          })
        ).status,
        409,
      );
      await persistRecord(f, after454);
      const execKey = `stage2-budget:execution.${ALICE}.${parentOp}`;
      await f.run(
        "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
        execKey,
        JSON.stringify({
          state: "unknown",
          result: { billing: "reported" },
        }),
      );
      assert.equal(
        (
          await f.call(ALICE, "/intake/enqueue", {
            method: "POST",
            input: enqueueInput(crypto.randomUUID(), after454.status.revision),
          })
        ).status,
        409,
      );
      await f.run("DELETE FROM workbench_snapshot WHERE id=?", execKey);
      await f.run(
        "DELETE FROM material_intake_operations WHERE route='/intake/draft' AND operation_id=?",
        parentOp,
      );
      assert.equal(
        (
          await f.call(ALICE, "/intake/enqueue", {
            method: "POST",
            input: enqueueInput(crypto.randomUUID(), after454.status.revision),
          })
        ).status,
        409,
      );
      await f.run(
        "INSERT INTO material_intake_operations(actor_id,route,operation_id,request_hash,state,receipt,intake_id) VALUES(?,?,?,?,?,?,?)",
        ALICE,
        "/intake/draft",
        parentOp,
        storedFail.request_hash,
        storedFail.state,
        storedFail.receipt,
        staged.intakeId,
      );
      const staleCancel = await f.call(ALICE, "/intake/cancel", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          intakeId: staged.intakeId,
          expectedRevision: failed.status.revision,
        },
      });
      assert.equal(staleCancel.status, 409);
      const recoveryOp = crypto.randomUUID();
      const racingOp = crypto.randomUUID();
      const first = await f.call(ALICE, "/intake/enqueue", {
        method: "POST",
        input: enqueueInput(recoveryOp, after454.status.revision),
      });
      const raced = await f.call(ALICE, "/intake/enqueue", {
        method: "POST",
        input: enqueueInput(racingOp, after454.status.revision),
      });
      assert.equal(first.status, 200, await first.clone().text());
      assert.equal(raced.status, 409);
      const replay = await f.call(ALICE, "/intake/enqueue", {
        method: "POST",
        input: enqueueInput(recoveryOp, after454.status.revision),
      });
      assert.equal(replay.status, 200);
      assert.deepEqual(await replay.json(), await first.json());
      const queued = await repository.load(staged.intakeId);
      assert.equal(queued.status.modelJob.state, "queued");
      assert.notEqual(queued.status.modelJob.operationId, parentOp);
      assert.equal(queued.autoProcess.state, "queued");
      assert.equal(queued.autoProcess.errorCode, null);
      assert.equal(queued.status.attempt, 2);
      assert.equal(queued.failureDiagnostic, undefined);
      assert.equal(Object.hasOwn(queued, "textBatches"), false);
      const frozen = await draftOp(f, parentOp);
      assert.equal(frozen.request_hash, storedFail.request_hash);
      assert.equal(frozen.receipt, storedFail.receipt);
      assert.equal(frozen.state, "complete");
      const repeat = await f.call(ALICE, "/intake/enqueue", {
        method: "POST",
        input: enqueueInput(crypto.randomUUID(), queued.status.revision),
      });
      assert.equal(repeat.status, 409);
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
      assert.notEqual(current.status.modelJob.operationId, parentOp);
      assert.equal(current.failureDiagnostic, undefined);
      assert.equal(current.status.document.visualPageCount, undefined);
      assert.equal(current.textBatches?.batches.length, 3);
      assert.equal(sent.length, 3);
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
      const shown = await f.call(
        ALICE,
        "/intake/status?intakeId=" + staged.intakeId,
      );
      assert.equal(shown.status, 200);
      const status = await shown.json();
      assert.ok(status.draft);
      const confirmed = await f.call(ALICE, "/intake/confirm", {
        method: "POST",
        input: f.confirmation(status),
      });
      assert.equal(confirmed.status, 200, await confirmed.clone().text());
      const archived = await repository.load(staged.intakeId);
      assert.equal(archived.status.state, "committed");
      assert.ok(archived.status.receipt.materialVersionId);
      const stillFrozen = await draftOp(f, parentOp);
      assert.equal(stillFrozen.request_hash, storedFail.request_hash);
      assert.equal(stillFrozen.receipt, storedFail.receipt);
    }
  },
);
