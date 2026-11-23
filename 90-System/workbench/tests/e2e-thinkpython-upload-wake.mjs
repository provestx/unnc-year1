// Official Think Python 2 PDF (CC BY-NC, Green Tea Press). Production pdf.js
// parser only; no Poppler, no live model, no production I/O.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { COURSE_ID, screenshotPng } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const app = path.resolve(import.meta.dirname, "..");
const fixturePdf = path.join(app, "tests/fixtures/e2e-thinkpython2-244p.pdf");
const expectedSha =
  "6033000bac3f9268ad75ee041bf8e5d9a3bc8a33bb156399cbd014918cb59f94";

test(
  "ThinkPython 244p upload returns intakeId while scheduler hangs; parse waits on visual continuation",
  { timeout: 180_000 },
  async (t) => {
    const bytes = fs.readFileSync(fixturePdf);
    assert.equal(bytes.length, 907689);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expectedSha);
    const api = await stage2Api(t, {
      additionalExports:
        'export {IntakeRepository} from "./cloud/intake/repository.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
    });
    let calls = 0;
    const f = await runtimeFixture(t, {
      api,
      runtime: "SQLite",
      provider: {
        provider: "deepseek",
        mode: "synthetic",
        async classify() {
          calls += 1;
          throw Error("collecting visual handoff must not classify");
        },
      },
      runtimeOptions: { requestDrivenIntake: true },
      async beforeRuntime({ env, DB, run }) {
        let hang;
        t.after(() => clearTimeout(hang));
        env.ROUTINE_FIRE = {
          idFromName: (name) => name,
          get() {
            return {
              scheduleAutomaticUploads() {
                return new Promise((resolve) => {
                  hang = setTimeout(resolve, 60_000);
                });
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
    const png = screenshotPng();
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
    const started = Date.now();
    const uploaded = await f.call(ALICE, "/intake/upload", {
      method: "POST",
      form,
    });
    const elapsed = Date.now() - started;
    assert.equal(uploaded.status, 200, await uploaded.clone().text());
    assert.ok(elapsed < 8_000, "upload waited " + elapsed + "ms for scheduler");
    const staged = await uploaded.json();
    assert.equal(staged.state, "staged");
    assert.match(staged.intakeId, /^[0-9a-f-]{36}$/i);
    const repository = new api.IntakeRepository(f.DB, {
      materialLifecycle: true,
    });
    for (let round = 0; round < 40; round++) {
      await f.instance.automatic(false);
      const current = await repository.load(staged.intakeId);
      if (current.status.state === "awaiting_confirmation") break;
    }
    const record = await repository.load(staged.intakeId);
    assert.equal(record.status.state, "awaiting_confirmation");
    assert.equal(record.pages.length, 244);
    assert.equal(record.emptyPageCount, 1);
    const emptyPages = record.pages
      .filter((page) => !page.text.trim())
      .map((page) => page.page);
    assert.equal(emptyPages.length, 1);
    assert.ok(
      emptyPages[0] <= 8,
      "mixed probe empty page is " + emptyPages[0],
    );
    assert.equal(
      record.pages.filter((page) => page.text.trim()).length,
      243,
    );
    const chars = record.pages.reduce((n, page) => n + page.text.length, 0);
    assert.equal(chars, 447616);
    assert.equal(record.autoProcess.generateExercises, true);
    assert.equal(record.visualPreparation?.state, "collecting");
    assert.equal(record.visualPreparation?.images.length, 0);
    assert.equal(record.status.modelJob?.state, "queued");
    assert.equal(record.status.failure, null);
    assert.equal(calls, 0);
  },
);
