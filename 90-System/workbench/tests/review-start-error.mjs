import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const source = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("review start names timeout, stale plan, and archive distinctly", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "review-start-error-"));
  const require = createRequire(path.join(app, "package.json"));
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  await build({
    entryPoints: [path.join(app, "lib/learning/review-start-error.ts")],
    outfile: path.join(temp, "review-start-error.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
  });
  const { reviewStartFailureMessage } = await import(
    pathToFileURL(path.join(temp, "review-start-error.mjs")).href
  );
  const timeout = new Error("The operation was aborted due to timeout");
  timeout.name = "TimeoutError";
  assert.match(reviewStartFailureMessage(timeout), /超时/);
  assert.match(reviewStartFailureMessage(Error("ARCHIVED_REVIEW")), /归档/);
  assert.match(reviewStartFailureMessage(Error("STALE_REVIEW")), /已变化/);
  assert.match(reviewStartFailureMessage(Error()), /请重试/);
  fs.rmSync(temp, { recursive: true, force: true });
});

test("review entry shows practice shell before open finishes", () => {
  const panel = source("../app/learning/PrivateLearningPanel.tsx");
  const page = source("../app/page.tsx");
  const calendar = source("../app/account/LearningCalendar.tsx");
  const workspace = source("../app/stage2-workspace.tsx");
  const service = source("../cloud/learning/service.ts");
  const report = source("../app/learning/GradingReportPage.tsx");
  assert.match(page, /function openNativeReview/);
  assert.match(page, /onReviewStart=/);
  assert.match(page, /reviewStartBasis=/);
  assert.match(calendar, /onReviewStart\?/);
  assert.match(panel, /reviewStartBasis/);
  assert.match(panel, /正在开启复习，题目仍在后台核对/);
  assert.match(panel, /重试开启复习/);
  assert.match(
    panel,
    /Boolean\(reviewStartBasis\) &&\s*presentation === "practice" &&\s*!practiceSessionId;/,
  );
  assert.match(workspace, /reviewStartBasis\s*\?\s*undefined/);
  assert.match(service, /focus\?: \{ sessionId: string; answerId: string \}/);
  assert.match(service, /orderedGroups\.filter/);
  assert.match(report, /正在开始新一轮/);
  assert.match(report, /useActionPending/);
});
