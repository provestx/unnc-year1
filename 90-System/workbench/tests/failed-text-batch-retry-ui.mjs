import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "failed-text-batch-retry-ui-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export {buildFailedTextBatchRetryConfirm,failedTextBatchRetryCopy} from "./lib/intake/failed-text-batch-retry.ts";export {failedTextBatchRetryQuoteSchema,retryFailedTextBatchSchema} from "./lib/stage2-contracts.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "api.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "api.mjs")));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

test("confirm request is the quoted identity plus explicit fee flags", () => {
  const quote = api.failedTextBatchRetryQuoteSchema.parse({
    contractVersion: "unnc-stage2-v1",
    intakeId: "1d9451f1-eaf2-47dc-a13b-165a0c2dabc7",
    revision: "11111111-1111-4111-8111-111111111111",
    eligible: true,
    requiresNewCharge: true,
    captureRecoverable: false,
    batchIndex: 2,
    failedOperationId: "a37466e6-2408-45df-8c73-93e613d077b8",
    failedAttemptId: "ae5ab8fd-842d-44ce-806a-8a80924fee54",
    parentOperationId: "22222222-2222-4222-8222-222222222222",
    fingerprint: "a".repeat(64),
    purpose: "upload",
    currency: "CNY",
    maxDailyCostMicros: 10_000_000,
    maxMonthlyCostMicros: 100_000_000,
    maxOutputTokens: 8192,
    previousChargedMicros: 99978,
    remaining: {
      day: "2026-11-23",
      dailyCostMicros: 9_000_000,
      monthlyCostMicros: 90_000_000,
    },
    failurePhase: "response_validation",
    validationStage: "inner_json",
    reason: "json_structure",
    finishReason: null,
    contentChars: null,
    completionTokens: 1352,
    refusal: "capture_missing",
  });
  const copy = api.failedTextBatchRetryCopy(quote);
  assert.equal(copy.title, "只重做失败的这一批");
  assert.equal(copy.unrefunded, "上一笔已结算费用不会退回。");
  assert.equal(
    copy.newCharge,
    "确认后才会新增一次模型调用和费用预占。取消或关闭则不会新发。",
  );
  assert.equal(copy.dailyCap, "当日剩余额度上限 9000000 micros（¥9.00）");
  assert.equal(copy.monthlyCap, "本月剩余额度上限 90000000 micros（¥90.00）");
  assert.equal(copy.previousCharge, "上次已结算 99978 micros（¥0.10）。");
  assert.equal(
    copy.outputCap,
    "文字批输出上限 8192 token。低于该上限不能排除 length 截断。",
  );
  assert.equal(
    copy.syntax,
    "已保存的结构类别是 json_structure。这不能证明历史响应含有未转义换行。",
  );
  assert.equal(copy.confirm, "确认新增费用并重做这一批");
  assert.equal(copy.cancel, "取消");
  const operationId = "33333333-3333-4333-8333-333333333333";
  const body = api.buildFailedTextBatchRetryConfirm(quote, operationId);
  assert.deepEqual(body, {
    contractVersion: "unnc-stage2-v1",
    operationId,
    intakeId: quote.intakeId,
    expectedRevision: quote.revision,
    failedOperationId: quote.failedOperationId,
    failedAttemptId: quote.failedAttemptId,
    batchIndex: 2,
    fingerprint: quote.fingerprint,
    acceptNewCharge: true,
    acknowledgedUnrefunded: true,
  });
  assert.equal(api.retryFailedTextBatchSchema.safeParse(body).success, true);
  assert.equal(
    api.retryFailedTextBatchSchema.safeParse({
      ...body,
      acceptNewCharge: false,
    }).success,
    false,
  );
});
