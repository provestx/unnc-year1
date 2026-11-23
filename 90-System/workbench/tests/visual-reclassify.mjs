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

async function originals(f) {
  return (
    await f.DB.prepare("SELECT count(*) n FROM material_originals").first()
  ).n;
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
      const kinds = [
        "text",
        "text",
        "text",
        "text",
        "text",
        "text",
        "text",
        "text",
        "vacuum",
      ];
      const bytes = kindedPdf(kinds);
      const sha = createHash("sha256").update(bytes).digest("hex");
      const { staged, record, repository } = await collect(
        f,
        api,
        bytes,
        "vacuum-tail.pdf",
      );
      const before = await originals(f);
      const operationId = crypto.randomUUID();
      const response = await f.call(ALICE, "/intake/visual-reclassify", {
        method: "POST",
        input: reclassifyBody(
          staged.intakeId,
          record.status.revision,
          sha,
          operationId,
        ),
      });
      assert.equal(response.status, 200, await response.clone().text());
      const status = await response.json();
      assert.equal(status.intakeId, staged.intakeId);
      const after = await repository.load(staged.intakeId);
      assert.equal(after.visualPreparation.state, "unneeded");
      assert.equal(after.status.modelJob.state, "queued");
      assert.equal(after.original.serverSha256, sha);
      assert.equal(after.original.originalId, record.original.originalId);
      assert.equal(calls(), 0);
      assert.equal(await originals(f), before);
      const replay = await f.call(ALICE, "/intake/visual-reclassify", {
        method: "POST",
        input: reclassifyBody(
          staged.intakeId,
          record.status.revision,
          sha,
          operationId,
        ),
      });
      assert.equal(replay.status, 200);
      assert.equal(
        (await repository.load(staged.intakeId)).status.revision,
        after.status.revision,
      );
      const stale = await f.call(ALICE, "/intake/visual-reclassify", {
        method: "POST",
        input: reclassifyBody(staged.intakeId, record.status.revision, sha),
      });
      assert.equal(stale.status, 409);
      assert.equal(
        (await repository.load(staged.intakeId)).visualPreparation.state,
        "unneeded",
      );
      const queue = await (await f.call(ALICE, "/intake/queue")).json();
      const item = queue.items.find((row) => row.intakeId === staged.intakeId);
      assert.equal(item?.visualProgress, undefined);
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
    `${runtime}: remaining scan page stays collecting; SHA/owner/cancel rejected`,
    { timeout: 180_000 },
    async (t) => {
      const api = await stage2Api(t, {
        additionalExports:
          'export {IntakeRepository} from "./cloud/intake/repository.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
      });
      const { f, calls } = await openRuntime(t, runtime, api);
      const bytes = kindedPdf([
        "text",
        "text",
        "text",
        "text",
        "text",
        "text",
        "text",
        "text",
        "image",
      ]);
      const sha = createHash("sha256").update(bytes).digest("hex");
      const { staged, record, repository } = await collect(
        f,
        api,
        bytes,
        "scan-tail.pdf",
      );
      const before = await originals(f);
      const scan = await f.call(ALICE, "/intake/visual-reclassify", {
        method: "POST",
        input: reclassifyBody(staged.intakeId, record.status.revision, sha),
      });
      assert.equal(scan.status, 409);
      assert.equal(
        (await repository.load(staged.intakeId)).visualPreparation.state,
        "collecting",
      );
      const badSha = await f.call(ALICE, "/intake/visual-reclassify", {
        method: "POST",
        input: reclassifyBody(
          staged.intakeId,
          record.status.revision,
          "aa".repeat(32),
        ),
      });
      assert.equal(badSha.status, 409);
      const foreign = await f.call(BOB, "/intake/visual-reclassify", {
        method: "POST",
        input: reclassifyBody(staged.intakeId, record.status.revision, sha),
      });
      assert.equal(foreign.status, 404);
      const cancelled = await f.call(ALICE, "/intake/cancel", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          intakeId: staged.intakeId,
          expectedRevision: record.status.revision,
        },
      });
      assert.equal(cancelled.status, 200);
      const afterCancel = await repository.load(staged.intakeId);
      const late = await f.call(ALICE, "/intake/visual-reclassify", {
        method: "POST",
        input: reclassifyBody(
          staged.intakeId,
          afterCancel.status.revision,
          sha,
        ),
      });
      assert.equal(late.status, 409);
      assert.equal(
        (await repository.load(staged.intakeId)).status.state,
        "cancelled",
      );
      assert.equal(calls(), 0);
      assert.equal(await originals(f), before);
    },
  );
}

test(
  "SQLite ThinkPython collecting → unneeded from stored original SHA",
  { timeout: 180_000 },
  async (t) => {
    const bytes = fs.readFileSync(fixturePdf);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expectedSha);
    const api = await stage2Api(t, {
      additionalExports:
        'export {IntakeRepository} from "./cloud/intake/repository.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
    });
    const { f, calls } = await openRuntime(t, "SQLite", api);
    const { staged, record, repository } = await collect(
      f,
      api,
      bytes,
      "thinkpython2.pdf",
    );
    assert.equal(record.pages.length, 244);
    assert.equal(record.emptyPageCount, 1);
    const before = await originals(f);
    const response = await f.call(ALICE, "/intake/visual-reclassify", {
      method: "POST",
      input: reclassifyBody(
        staged.intakeId,
        record.status.revision,
        expectedSha,
      ),
    });
    assert.equal(response.status, 200, await response.clone().text());
    const after = await repository.load(staged.intakeId);
    assert.equal(after.status.intakeId, staged.intakeId);
    assert.equal(after.visualPreparation.state, "unneeded");
    assert.equal(after.original.serverSha256, expectedSha);
    assert.equal(after.pages.filter((page) => page.text.trim()).length, 243);
    assert.equal(calls(), 0);
    assert.equal(await originals(f), before);
  },
);
