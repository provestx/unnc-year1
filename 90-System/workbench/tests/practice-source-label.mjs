import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "practice-source-label-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "lib/materials/practice-source.ts")],
  outfile: path.join(temp, "practice-source.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  practiceSourceReady,
  practiceMaterialLabel,
  practiceSourceScore,
  preferredPracticeMaterial,
  practiceLaunchState,
  boundPracticeMaterialId,
} = await import(pathToFileURL(path.join(temp, "practice-source.mjs")));

test("sourceReady distinguishes finished generation with no usable questions", () => {
  assert.equal(practiceSourceReady(true, true, true), "questions");
  assert.equal(practiceSourceReady(false, true, false), "page_text");
  assert.equal(practiceSourceReady(false, true, true), "empty_questions");
  assert.equal(practiceSourceReady(false, false, true), "empty_questions");
  assert.equal(practiceSourceReady(false, false, false), "none");
  assert.equal(
    practiceMaterialLabel({
      filename: "scan.pdf",
      displayName: "扫描讲义",
      sourceReady: "empty_questions",
    }),
    "扫描讲义（已识别，无可用练习题）",
  );
  assert.equal(
    practiceMaterialLabel({
      filename: "notes.pdf",
      displayName: "课堂笔记",
      sourceReady: "page_text",
    }),
    "课堂笔记（有正文，待生成练习题）",
  );
  assert.equal(practiceSourceScore("empty_questions", "recall"), 1);
  assert.equal(practiceSourceScore("empty_questions", "drill"), 0);
  assert.equal(
    preferredPracticeMaterial(
      [
        {
          materialVersionId: "11111111-1111-4111-8111-111111111111",
          filename: "scan.pdf",
          sourceReady: "empty_questions",
          committedAt: "2026-11-10T12:00:00.000Z",
        },
      ],
      "recall",
    )?.filename,
    "scan.pdf",
  );
  assert.equal(
    preferredPracticeMaterial(
      [
        {
          materialVersionId: "11111111-1111-4111-8111-111111111111",
          filename: "scan.pdf",
          sourceReady: "empty_questions",
          committedAt: "2026-11-10T12:00:00.000Z",
        },
      ],
      "drill",
    ),
    null,
  );
});

test("queue practice launch keeps the requested material when another source is retained", () => {
  const queued = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const retained = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  assert.equal(boundPracticeMaterialId(queued, retained), queued);
  assert.equal(boundPracticeMaterialId(queued, queued), queued);
  assert.equal(boundPracticeMaterialId(undefined, retained), undefined);
  assert.equal(boundPracticeMaterialId("", retained), undefined);
});

test("practice launch stays closed until the material has questions", () => {
  const base = {
    materialVersionId: "11111111-1111-4111-8111-111111111111",
    filename: "week.pdf",
    courseId: "22222222-2222-4222-8222-222222222222",
    committedAt: "2026-11-10T12:00:00.000Z",
  };
  assert.equal(practiceLaunchState(base, true).ready, true);
  assert.equal(
    practiceLaunchState({ ...base, sourceReady: "questions" }, true).ready,
    true,
  );
  assert.equal(
    practiceLaunchState({ ...base, sourceReady: "page_text" }, true).reason,
    "先生成练习题后再练",
  );
  assert.equal(
    practiceLaunchState({ ...base, sourceReady: "empty_questions" }, true)
      .ready,
    false,
  );
  assert.equal(
    practiceLaunchState({ ...base, courseId: null }, true).ready,
    false,
  );
});
