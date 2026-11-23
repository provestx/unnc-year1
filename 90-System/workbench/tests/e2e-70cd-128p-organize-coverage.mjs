import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { COURSE_ID } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const app = path.resolve(import.meta.dirname, "..");
const fixturePdf = path.join(
  app,
  "tests/fixtures/e2e-32f3-elementary-number-theory-128p.pdf",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "organize-coverage-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: [
      'export { planSourceBatches } from "./lib/intake/batch-planning.ts";',
      'export { INTAKE_SYSTEM_PROMPT } from "./cloud/intake/deepseek.ts";',
    ].join("\n"),
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "plan.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { planSourceBatches, INTAKE_SYSTEM_PROMPT } = await import(
  pathToFileURL(path.join(temp, "plan.mjs"))
);

test("128-page Chinese PDF is one model envelope; discarded recall count is durable; confirm stays blocked-clean", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {IntakeRepository} from "./cloud/intake/repository.ts";export {runAutomaticUploads} from "./cloud/intake/automatic-runner.ts";export * from "./cloud/intake/automatic-processing.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
  });
  const calls = [];
  const f = await runtimeFixture(t, {
    api,
    runtime: "SQLite",
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify(input) {
        calls.push({
          pages: input.extractedPages.map((page) => page.page),
          chars: input.extractedPages.reduce(
            (n, page) => n + page.text.length,
            0,
          ),
        });
        const page4 = input.extractedPages.find((page) => page.page === 4);
        assert.ok(page4?.text.trim());
        const excerpt = page4.text.trim().slice(0, 40);
        assert.equal(page4.text.includes(excerpt), true);
        const evidence = [{ page: 4, excerpt, unit: page4.unit ?? "page" }];
        return {
          schemaVersion: "unnc-stage2-v1",
          classification: {
            courseId: COURSE_ID,
            academicYear: "2026-2027",
            term: "semester_1",
            officialWeek: null,
            materialType: "reading",
            title: "初等数论",
            confidence: "low",
            evidence,
          },
          tasks: [],
          warnings: [
            "来源范围未覆盖全书论证。",
            "来源范围偏重例题。",
            "来源范围未核对后续章节。",
          ],
          recallQuestions: [
            {
              prompt: "第4页这段文字在讲什么？",
              sources: evidence,
            },
            {
              prompt: "Invented one?",
              sources: [
                { page: 4, excerpt: "Invented quotation", unit: "page" },
              ],
            },
            {
              prompt: "Invented two?",
              sources: [{ page: 99, excerpt, unit: "page" }],
            },
            {
              prompt: "Invented three?",
              sources: [{ page: 4, excerpt: "not in source", unit: "page" }],
            },
          ],
        };
      },
    },
    runtimeOptions: { requestDrivenIntake: true },
    async beforeRuntime({ DB, run }) {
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
  const bytes = fs.readFileSync(fixturePdf);
  assert.equal(bytes.length, 224928);
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "E2E测试-32f3-新内容-初等数论-128p.pdf");
  form.set("file", new Blob([bytes]), "E2E测试-32f3-新内容-初等数论-128p.pdf");
  form.set("processingMode", "automatic");
  form.set("courseId", COURSE_ID);
  form.set("generateExercises", "true");
  const uploaded = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  assert.equal(uploaded.status, 200, await uploaded.clone().text());
  const staged = await uploaded.json();
  const repository = new api.IntakeRepository(f.DB, {
    materialLifecycle: true,
  });
  for (let round = 0; round < 40; round++) {
    await f.instance.automatic(false);
    const current = await repository.load(staged.intakeId);
    if (current.status.state === "awaiting_confirmation") break;
  }
  const record = await repository.load(staged.intakeId);
  assert.equal(
    record.status.state,
    "awaiting_confirmation",
    JSON.stringify({
      state: record.status.state,
      failure: record.status.failure,
      job: record.status.modelJob,
    }),
  );
  assert.equal(record.pages.length, 128);
  assert.equal(record.emptyPageCount ?? 0, 0);
  const chars = record.pages.reduce((n, page) => n + page.text.length, 0);
  assert.equal(chars, 74659);
  assert.deepEqual(
    [0, 1, 2, 3].map((group) =>
      record.pages
        .slice(group * 32, group * 32 + 32)
        .reduce((n, page) => n + page.text.length, 0),
    ),
    [17663, 17251, 20190, 19555],
  );
  const parent = "00000000-0000-4000-8000-000000000001";
  const batches = planSourceBatches(
    record.pages.map((page) => ({
      page: page.page,
      unit: "page",
      text: page.text,
    })),
    { maxCharacters: 160000, maxEncodedBytes: 256000, maxBatches: 5000 },
    (slices) => {
      const sourceText = JSON.stringify({
        domain: "unnc-intake-model-v1",
        actorHash: "a".repeat(64),
        intakeId: staged.intakeId,
        extractedPages: slices.map(({ page, unit, text }) => ({
          page,
          unit,
          text,
        })),
        document: {
          mediaType: "application/pdf",
          sourceUnit: "page",
          unitCount: 128,
        },
        generateExercises: true,
        courses: [
          {
            courseId: COURSE_ID,
            academicYear: "2026-2027",
            term: "semester_1",
            name: "Synthetic course",
            code: "SYN",
            aliases: [],
          },
        ],
        textBatch: { parentOperationId: parent, index: 4999 },
        operationId: "00000000-0000-4000-8000-000000000000",
      });
      return `${INTAKE_SYSTEM_PROMPT}\n${JSON.stringify({
        source: sourceText,
        originalSha256: "b".repeat(64),
        upstreamOcrCaptureSha256: null,
      })}`;
    },
  );
  assert.equal(batches.length, 1);
  assert.equal(batches[0][0].page, 1);
  assert.equal(batches[0].at(-1).page, 128);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].pages.length, 128);
  assert.equal(calls[0].chars, 74659);
  assert.equal(record.draft.value.recallQuestions.length, 1);
  assert.equal(record.draft.value.recallQuestions[0].sources[0].page, 4);
  assert.equal(record.draft.value.discardedQuestionCount, undefined);
  assert.equal(record.status.generatedQuestions, undefined);
  assert.equal(record.textParse, undefined);
  assert.equal(
    record.draft.value.warnings.includes(
      "本次生成有 3 道题因核对或数量限制未保留。",
    ),
    true,
  );
  const status = await f.call(
    ALICE,
    "/intake/status?intakeId=" + staged.intakeId,
    {
      headers: { "X-Workbench-Queue-Summary": "facts-v2" },
    },
  );
  assert.equal(status.status, 200);
  const body = await status.json();
  assert.equal(body.coverage?.totalPages, 128);
  assert.equal(body.coverage?.textLayerEmptyPages, 0);
  assert.equal(body.draft.value.rootcoverage, undefined);
  assert.equal(body.draft.value.draftcoverage, undefined);
  const confirmed = await f.call(ALICE, "/intake/confirm", {
    method: "POST",
    input: f.confirmation(body),
  });
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const receipt = await confirmed.json();
  const stored = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_versions WHERE version_id=?",
      )
        .bind(receipt.materialVersionId)
        .first()
    ).payload,
  );
  assert.equal(stored.version.pageCount, 128);
  assert.equal(stored.manifest.state, "failed");
  assert.equal(stored.manifest.sanitizerVersion, "blocked-unverified-v1");
  assert.equal(stored.manifest.pages.length, 128);
  assert.ok(
    stored.manifest.pages.every(
      (page) =>
        page.state === "blocked" &&
        page.cleanRef === null &&
        page.reason === "NO_VERIFIED_CLEAN_SOURCE",
    ),
  );
  const preview = await f.call(
    ALICE,
    "/materials/preview?materialVersionId=" + receipt.materialVersionId,
  );
  assert.equal(preview.status, 200);
  assert.equal((await preview.json()).personalOriginal.originalId.length, 36);
});
