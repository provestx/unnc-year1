// Handler → service → repository recovery. No production I/O, no live model.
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
import { COURSE_ID, screenshotPng } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { kindedPdf } from "./fixtures/pdf-page-kinds.mjs";

const app = path.resolve(import.meta.dirname, "..");
const fixturePdf = path.join(app, "tests/fixtures/e2e-thinkpython2-244p.pdf");
const expectedSha =
  "6033000bac3f9268ad75ee041bf8e5d9a3bc8a33bb156399cbd014918cb59f94";
const png = screenshotPng();
const text8 = Array(8).fill("text");

async function openRuntime(t, runtime, api) {
  let calls = 0;
  const f = await runtimeFixture(t, {
    api,
    runtime,
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        calls += 1;
        throw Error("visual reclassify must not send a model");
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
      for (const statement of stage3SchemaPlan(
        "0010-owner-material-lifecycle.sql",
      ).statements)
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
  return { f, calls: () => calls };
}

async function collect(f, api, bytes, filename) {
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", filename);
  form.set("file", new Blob([bytes]), filename);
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
  throw new Error("did not reach collecting for " + filename);
}

function reclassifyBody(intakeId, revision, sha, operationId) {
  return {
    contractVersion: "unnc-stage2-v1",
    operationId: operationId ?? crypto.randomUUID(),
    intakeId,
    expectedRevision: revision,
    originalSha256: sha,
  };
}

async function metering(f, owner) {
  const ocr = await f.DB.prepare(
    "SELECT count(*) n, COALESCE(sum(byte_length),0) bytes FROM material_ocr_artifacts WHERE owner_id=?",
  )
    .bind(owner)
    .first();
  const artifacts = (
    await f.DB.prepare(
      "SELECT artifact_id id, private_ref ref, state FROM material_intake_artifacts WHERE owner_id=?",
    )
      .bind(owner)
      .all()
  ).results
    .map((row) => `${row.id}:${row.ref}:${row.state}`)
    .sort();
  return {
    ocrN: Number(ocr.n),
    ocrBytes: Number(ocr.bytes),
    artifactN: artifacts.length,
    artifactRefs: artifacts,
  };
}

function assertMetering(before, after) {
  assert.deepEqual(after, before);
}

async function setJobState(f, intakeId, state) {
  const row = await f.DB.prepare(
    "SELECT payload FROM material_intakes WHERE intake_id=?",
  )
    .bind(intakeId)
    .first();
  const payload = JSON.parse(row.payload);
  payload.status.modelJob.state = state;
  await f.DB.prepare("UPDATE material_intakes SET payload=? WHERE intake_id=?")
    .bind(JSON.stringify(payload), intakeId)
    .run();
}

async function stageFirstVisualSlice(f, intakeId, revision) {
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("intakeId", intakeId);
  form.set("expectedRevision", revision);
  form.set("firstPage", "9");
  for (let i = 0; i < 8; i++)
    form.set(
      `image${i + 1}`,
      new Blob([i === 0 ? screenshotPng(true) : png], { type: "image/png" }),
      `page-${i + 9}.png`,
    );
  const request = await f.request(ALICE, "/intake/visual-batch", {
    method: "POST",
    form,
  });
  const length = (await request.clone().arrayBuffer()).byteLength;
  assert.ok(length > 157822);
  request.headers.set("Content-Length", String(length));
  const response = await f.api.cloudRequest(request, f.env);
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

for (const runtime of ["SQLite", "D1"]) {
  test(
    `${runtime}: remaining vacuum page collecting → unneeded without upload or model`,
    { timeout: 180_000 },
    async (t) => {
      const api = await stage2Api(t, {
        additionalExports:
          'export {IntakeRepository} from "./cloud/intake/repository.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
      });
      const { f, calls } = await openRuntime(t, runtime, api);
      const bytes = kindedPdf([...text8, "vacuum"]);
      const sha = createHash("sha256").update(bytes).digest("hex");
      const { staged, record, repository } = await collect(
        f,
        api,
        bytes,
        "vacuum-tail.pdf",
      );
      const before = await metering(f, ALICE);
      const images = structuredClone(record.visualPreparation.images);
      const operationId = crypto.randomUUID();
      const otherId = crypto.randomUUID();
      const [first, second] = await Promise.all([
        f.call(ALICE, "/intake/visual-reclassify", {
          method: "POST",
          input: reclassifyBody(
            staged.intakeId,
            record.status.revision,
            sha,
            operationId,
          ),
        }),
        f.call(ALICE, "/intake/visual-reclassify", {
          method: "POST",
          input: reclassifyBody(
            staged.intakeId,
            record.status.revision,
            sha,
            otherId,
          ),
        }),
      ]);
      const statuses = [first.status, second.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 409]);
      const after = await repository.load(staged.intakeId);
      assert.equal(after.visualPreparation.state, "unneeded");
      assert.deepEqual(after.visualPreparation.images, images);
      assert.equal(after.status.modelJob.state, "queued");
      assert.equal(after.visualBatches, undefined);
      assert.equal(calls(), 0);
      assertMetering(before, await metering(f, ALICE));
      const winnerId = first.status === 200 ? operationId : otherId;
      const replay = await f.call(ALICE, "/intake/visual-reclassify", {
        method: "POST",
        input: reclassifyBody(
          staged.intakeId,
          record.status.revision,
          sha,
          winnerId,
        ),
      });
      assert.equal(replay.status, 200);
      const dry = await f.instance.automatic(true);
      assert.ok(Array.isArray(dry));
      assert.equal(calls(), 0);
      assert.equal(
        (await repository.load(staged.intakeId)).status.modelJob.state,
        "queued",
      );
      assert.equal(
        (await repository.load(staged.intakeId)).visualBatches,
        undefined,
      );
      const progress = await (
        await f.call(
          ALICE,
          "/intake/visual-progress?intakeId=" + staged.intakeId,
        )
      ).json();
      assert.equal(progress.state, "unneeded");
    },
  );

  test(
    `${runtime}: first-8 scan, handed scan, stroke, and light image stay collecting`,
    { timeout: 180_000 },
    async (t) => {
      const api = await stage2Api(t, {
        additionalExports:
          'export {IntakeRepository} from "./cloud/intake/repository.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
      });
      const { f, calls } = await openRuntime(t, runtime, api);
      async function expectCollecting(kinds, filename, afterCollect) {
        const bytes = kindedPdf(kinds);
        const sha = createHash("sha256").update(bytes).digest("hex");
        const collected = await collect(f, api, bytes, filename);
        if (afterCollect) await afterCollect(collected);
        const current = await collected.repository.load(
          collected.staged.intakeId,
        );
        const before = await metering(f, ALICE);
        const images = structuredClone(current.visualPreparation.images);
        const scan = await f.call(ALICE, "/intake/visual-reclassify", {
          method: "POST",
          input: reclassifyBody(
            collected.staged.intakeId,
            current.status.revision,
            sha,
          ),
        });
        assert.equal(scan.status, 409);
        const held = await collected.repository.load(collected.staged.intakeId);
        assert.equal(held.visualPreparation.state, "collecting");
        assert.deepEqual(held.visualPreparation.images, images);
        assertMetering(before, await metering(f, ALICE));
        return { collected, sha, current };
      }
      await expectCollecting(
        ["text", "image", ...Array(7).fill("text")],
        "scan-front.pdf",
      );
      await expectCollecting(
        ["text", "stroke", ...Array(7).fill("text")],
        "stroke-front.pdf",
      );
      await expectCollecting(
        [...text8, "image", ...Array(8).fill("text")],
        "scan-handed.pdf",
        async ({ staged, record }) => {
          await stageFirstVisualSlice(
            f,
            staged.intakeId,
            record.status.revision,
          );
        },
      );
      const remaining = await expectCollecting(
        [...text8, "image"],
        "scan-tail.pdf",
      );
      const badSha = await f.call(ALICE, "/intake/visual-reclassify", {
        method: "POST",
        input: reclassifyBody(
          remaining.collected.staged.intakeId,
          remaining.current.status.revision,
          "aa".repeat(32),
        ),
      });
      assert.equal(badSha.status, 409);
      const foreign = await f.call(BOB, "/intake/visual-reclassify", {
        method: "POST",
        input: reclassifyBody(
          remaining.collected.staged.intakeId,
          remaining.current.status.revision,
          remaining.sha,
        ),
      });
      assert.equal(foreign.status, 404);
      for (const state of ["running", "unknown", "complete"]) {
        await setJobState(f, remaining.collected.staged.intakeId, state);
        const blocked = await f.call(ALICE, "/intake/visual-reclassify", {
          method: "POST",
          input: reclassifyBody(
            remaining.collected.staged.intakeId,
            remaining.current.status.revision,
            remaining.sha,
          ),
        });
        assert.equal(blocked.status, 409, state);
      }
      await setJobState(f, remaining.collected.staged.intakeId, "queued");
      const cancelled = await f.call(ALICE, "/intake/cancel", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          intakeId: remaining.collected.staged.intakeId,
          expectedRevision: remaining.current.status.revision,
        },
      });
      assert.equal(cancelled.status, 200);
      const afterCancel = await remaining.collected.repository.load(
        remaining.collected.staged.intakeId,
      );
      const late = await f.call(ALICE, "/intake/visual-reclassify", {
        method: "POST",
        input: reclassifyBody(
          remaining.collected.staged.intakeId,
          afterCancel.status.revision,
          remaining.sha,
        ),
      });
      assert.equal(late.status, 409);
      assert.equal(
        (
          await remaining.collected.repository.load(
            remaining.collected.staged.intakeId,
          )
        ).status.state,
        "cancelled",
      );
      assert.equal(calls(), 0);
    },
  );
}

test(
  "SQLite and D1 ThinkPython p2 vacuum collecting → unneeded from stored original SHA",
  { timeout: 180_000 },
  async (t) => {
    const bytes = fs.readFileSync(fixturePdf);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expectedSha);
    for (const runtime of ["SQLite", "D1"]) {
      const api = await stage2Api(t, {
        additionalExports:
          'export {IntakeRepository} from "./cloud/intake/repository.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
      });
      const { f, calls } = await openRuntime(t, runtime, api);
      const { staged, record, repository } = await collect(
        f,
        api,
        bytes,
        "thinkpython2.pdf",
      );
      assert.equal(record.pages.length, 244);
      assert.equal(record.emptyPageCount, 1);
      const before = await metering(f, ALICE);
      const started = Date.now();
      const opA = crypto.randomUUID();
      const opB = crypto.randomUUID();
      const [first, second] = await Promise.all([
        f.call(ALICE, "/intake/visual-reclassify", {
          method: "POST",
          input: reclassifyBody(
            staged.intakeId,
            record.status.revision,
            expectedSha,
            opA,
          ),
        }),
        f.call(ALICE, "/intake/visual-reclassify", {
          method: "POST",
          input: reclassifyBody(
            staged.intakeId,
            record.status.revision,
            expectedSha,
            opB,
          ),
        }),
      ]);
      const elapsed = Date.now() - started;
      if (runtime === "D1")
        assert.ok(elapsed < 15_000, "D1 reclassify " + elapsed);
      const statuses = [first.status, second.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 409]);
      const after = await repository.load(staged.intakeId);
      assert.equal(after.status.intakeId, staged.intakeId);
      assert.equal(after.visualPreparation.state, "unneeded");
      assert.equal(after.status.document.visualPageCount, undefined);
      assert.equal(after.original.serverSha256, expectedSha);
      assert.equal(after.pages.filter((page) => page.text.trim()).length, 243);
      assert.equal(after.visualBatches, undefined);
      assert.equal(calls(), 0);
      assertMetering(before, await metering(f, ALICE));
      const dry = await f.instance.automatic(true);
      assert.ok(Array.isArray(dry));
      assert.equal(calls(), 0);
      assert.equal(
        (await repository.load(staged.intakeId)).status.modelJob.state,
        "queued",
      );
    }
  },
);
