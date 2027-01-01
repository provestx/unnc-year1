import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "intake-facts-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const require = createRequire(path.join(root, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./lib/intake/coverage.ts";export * from "./lib/intake/failure-diagnostic.ts";',
    resolveDir: root,
    loader: "ts",
  },
  outfile: path.join(dir, "api.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  intakeCoverageMessage,
  intakeScreenshotNotice,
  intakeFailureDiagnosticMessages,
  describeIntakeFailure,
} = await import(pathToFileURL(path.join(dir, "api.mjs")));

test("coverage words reflect only supplied facts, never claim OCR success", () => {
  assert.equal(intakeCoverageMessage(undefined), null);
  assert.equal(
    intakeCoverageMessage({
      totalPages: 3,
      textLayerEmptyPages: 0,
      visualPagesProvided: null,
    }),
    null,
  );
  assert.match(
    intakeCoverageMessage({
      totalPages: 3,
      textLayerEmptyPages: 2,
      visualPagesProvided: null,
    }),
    /2 页没有提取到文字.*可能是空白页或图片页/,
  );
  assert.match(
    intakeCoverageMessage({
      totalPages: 10,
      textLayerEmptyPages: null,
      visualPagesProvided: 8,
    }),
    /前 8 页截图供识别.*其余页面未提供截图/,
  );
  assert.doesNotMatch(
    intakeCoverageMessage({
      totalPages: 10,
      textLayerEmptyPages: null,
      visualPagesProvided: 8,
    }),
    /识别完成|成功/,
  );
  assert.equal(
    intakeCoverageMessage(
      {
        totalPages: 450,
        textLayerEmptyPages: 2,
        visualPagesProvided: 8,
      },
      false,
    ),
    null,
  );
  assert.match(
    intakeFailureDiagnosticMessages.request_bytes,
    /请求超过大小上限/,
  );
  assert.doesNotMatch(intakeFailureDiagnosticMessages.parser_rejected, /损坏/);
  assert.match(
    describeIntakeFailure("parser_timeout", {
      parsedPages: 8,
      totalPages: 40,
    }),
    /已读 8\/40 页/,
  );
  assert.match(
    describeIntakeFailure("parser_timeout", {
      parsedPages: 8,
      totalPages: 40,
    }),
    /继续读取/,
  );
  assert.doesNotMatch(
    describeIntakeFailure("parser_timeout", {
      parsedPages: 8,
      totalPages: 40,
    }),
    /重新处理/,
  );
  assert.match(describeIntakeFailure("parser_timeout"), /尚未读入任何页/);
  assert.match(describeIntakeFailure("parser_timeout"), /重新处理/);
  assert.match(
    describeIntakeFailure("model_slots_busy"),
    /识别没有开始.*不会自动重试/,
  );
  assert.doesNotMatch(describeIntakeFailure("parser_timeout"), /UNAVAILABLE/);
  assert.match(
    describeIntakeFailure("persist_payload"),
    /一次要保存的内容太多.*继续读取/,
  );
  assert.match(
    describeIntakeFailure(
      "parser_engine",
      { parsedPages: 108, totalPages: 108 },
      { preparedPages: 21, totalPages: 108 },
    ),
    /已保存 21\/108 页图像/,
  );
});

test("screenshot notice follows coverage, not the initial eight-page image count", () => {
  assert.equal(
    intakeScreenshotNotice({
      visualProgress: { preparedPages: 8, totalPages: 450 },
    }),
    null,
  );
  assert.equal(intakeScreenshotNotice({}), null);
  assert.match(
    intakeScreenshotNotice({
      coverage: {
        totalPages: 450,
        textLayerEmptyPages: null,
        visualPagesProvided: 8,
      },
      visualProgress: { preparedPages: 8, totalPages: 450 },
    }),
    /前 8 页截图供识别/,
  );
  assert.equal(
    intakeScreenshotNotice({
      coverage: {
        totalPages: 450,
        textLayerEmptyPages: null,
        visualPagesProvided: 8,
      },
      visualProgress: { preparedPages: 48, totalPages: 450 },
    }),
    null,
  );
  assert.equal(
    intakeScreenshotNotice({
      coverage: {
        totalPages: 4,
        textLayerEmptyPages: null,
        visualPagesProvided: null,
      },
    }),
    null,
  );
});

test("intake detail uses the coverage headline and does not invent an eight-page fallback", () => {
  const panel = fs.readFileSync(
    path.join(root, "app/intake/IntakePanel.tsx"),
    "utf8",
  );
  assert.match(panel, /intakeCollectionHeadline\(/);
  assert.match(panel, /intakeScreenshotNotice\(/);
  assert.doesNotMatch(panel, /fallbackCoverage/);
});
