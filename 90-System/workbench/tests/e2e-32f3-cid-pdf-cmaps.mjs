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
import { pdfjsCmapsPlugin } from "../build/pdfjs-cmaps-plugin.mjs";

const app = path.resolve(import.meta.dirname, "..");
const fixturePdf = path.join(
  app,
  "tests/fixtures/e2e-32f3-elementary-number-theory-128p.pdf",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "cid-pdf-cmaps-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const cmapsPlugin = pdfjsCmapsPlugin();
await build({
  entryPoints: [path.join(app, "lib/intake/parsing.ts")],
  outfile: path.join(temp, "parsing.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["pdfjs-dist/legacy/build/pdf.mjs"],
  plugins: [
    {
      name: "workbench-pdfjs-cmaps",
      setup(build) {
        build.onResolve({ filter: /(^|\/)pdfjs-cmaps(\.ts)?$/ }, (args) => {
          if (!cmapsPlugin.resolveId(args.path)) return;
          return {
            path: "workbench-pdfjs-cmaps",
            namespace: "workbench-pdfjs-cmaps",
          };
        });
        build.onLoad(
          { filter: /.*/, namespace: "workbench-pdfjs-cmaps" },
          () => ({
            contents: cmapsPlugin.load("\0virtual:workbench-pdfjs-cmaps"),
            loader: "js",
          }),
        );
      },
    },
  ],
});
const packed = fs.readFileSync(path.join(temp, "parsing.mjs"), "utf8");
if (!packed.includes("Adobe Systems Incorporated"))
  throw Error("packed parser dropped Adobe CMap LICENSE");
if (!packed.includes("Redistributions in binary form"))
  throw Error("packed parser dropped Adobe CMap BSD notice");
if (packed.includes("pdfjs-dist/cmaps/LICENSE"))
  throw Error("packed parser still reads CMap files from disk");
const p = await import(pathToFileURL(path.join(temp, "parsing.mjs")));
const pdfjs = await import(
  pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.mjs"))
);
const pdfOptions = { loadPdfJs: async () => pdfjs, allowEmptyPdf: true };

test("production pdf.js extracts CID/GB text from the 128-page original-only sample", async () => {
  const bytes = new Uint8Array(fs.readFileSync(fixturePdf));
  assert.equal(bytes.length, 224928);
  const parsed = await p.parseDocument(
    bytes,
    "E2E测试-32f3-新内容-初等数论-128p.pdf",
    pdfOptions,
  );
  const nonempty = parsed.pages.filter((page) => page.text.trim());
  const chars = parsed.pages.reduce((n, page) => n + page.text.length, 0);
  assert.equal(parsed.pageCount, 128);
  assert.equal(parsed.pages.length, 128);
  assert.equal(nonempty.length, 128);
  assert.ok(chars > 10000);
  assert.equal((parsed.warnings ?? []).length, 0);
  assert.match(nonempty[0].text, /[\u4e00-\u9fff]/);
  const operators = await pdfjs
    .getDocument({
      data: bytes,
      isEvalSupported: false,
      enableXfa: false,
      useWorkerFetch: false,
      useSystemFonts: false,
      disableFontFace: true,
      stopAtErrors: true,
      disableAutoFetch: true,
      verbosity: 0,
    })
    .promise.then(async (doc) => {
      const page = await doc.getPage(1);
      const ops = await page.getOperatorList();
      const names = Object.fromEntries(
        Object.entries(pdfjs.OPS).map(([key, value]) => [value, key]),
      );
      await doc.destroy?.();
      return ops.fnArray.filter((op) => names[op] === "showText").length;
    });
  assert.ok(operators > 0);
});

test("original-only generateExercises=false archives extracted pages without a model send", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {IntakeRepository} from "./cloud/intake/repository.ts";export {runAutomaticUploads} from "./cloud/intake/automatic-runner.ts";export * from "./cloud/intake/automatic-processing.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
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
        throw Error("original-only must not classify");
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
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "E2E测试-32f3-新内容-初等数论-128p.pdf");
  form.set("file", new Blob([bytes]), "E2E测试-32f3-新内容-初等数论-128p.pdf");
  form.set("processingMode", "automatic");
  form.set("courseId", COURSE_ID);
  form.set("generateExercises", "false");
  const uploaded = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  assert.equal(uploaded.status, 200, await uploaded.clone().text());
  const staged = await uploaded.json();
  const repository = new api.IntakeRepository(f.DB, {
    materialLifecycle: true,
  });
  for (let round = 0; round < 24; round++) {
    await f.instance.automatic(false);
    const current = await repository.load(staged.intakeId);
    if (
      current.status.state === "awaiting_confirmation" ||
      current.status.state === "committed"
    )
      break;
  }
  const record = await repository.load(staged.intakeId);
  const nonempty = record.pages.filter((page) => page.text.trim()).length;
  assert.equal(record.pages.length, 128);
  assert.equal(nonempty, 128);
  assert.equal(record.emptyPageCount ?? 0, 0);
  assert.equal(
    (record.sourceWarnings ?? []).includes(
      "PDF 没有可用文字，可归档后补做识别。",
    ),
    false,
  );
  assert.equal(record.status.modelJob, undefined);
  assert.equal(calls, 0);
});
