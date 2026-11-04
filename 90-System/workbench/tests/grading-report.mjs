// Real SQLite/service/schema persistence with synthetic model output only.
import { test, after } from "node:test";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { isAppPage } from "../lib/app-routes.mjs";
import {
  readLocation,
  locationHref,
  locationSearch,
  restoreLocation,
} from "../lib/workbench-state.mjs";
import {
  setup,
  queued,
  code,
  syntheticGrade,
  initialSet,
  mutation,
  op,
} from "./stage3-learning-fixture.mjs";
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-report-dto-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({
  stdin: {
    contents:
      'export * from "./lib/learning/report.ts"; export * from "./lib/learning/report-progress.ts";',
    resolveDir: path.resolve(import.meta.dirname, ".."),
    loader: "ts",
  },
  outfile: path.join(temp, "report.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  gradingReport,
  reportedAnswer,
  rememberGradingReport,
  cachedGradingReport,
  reportProgress,
} = await import(pathToFileURL(path.join(temp, "report.mjs")));
const points = {
  missingPoints: ["State the condition."],
  allPoints: ["Define the concept.", "State the condition."],
};
test("report routes survive reload/history state and expose only the opaque ID", () => {
  const id = op(),
    path = `/practice/reports/${id}`;
  const linked = readLocation(
    "?answer=private&token=private&psid=" + op(),
    path,
  );
  assert.equal(linked.view, "report");
  assert.equal(linked.rroute, id);
  assert.equal(locationHref(linked), path);
  assert.equal(locationHref(readLocation(locationSearch(linked))), path);
  assert.equal(
    locationHref(
      restoreLocation("", path, { view: "history", hq: "retained" }),
    ),
    path,
  );
  assert.equal(isAppPage(path), true);
  const operationId = op();
  assert.equal(
    locationHref(readLocation("?rop=" + operationId + "&answer=private", path)),
    path + "?rop=" + operationId,
  );
  assert.equal(readLocation("?rop=invalid", path).rop, "");
  for (const bad of ["../secret", "not-a-uuid", id + "/extra", "<script>"])
    assert.equal(isAppPage("/practice/reports/" + bad), false);
});
test("the original grade saves full/omitted points with its real prompt and submitted answer; reading never sends again", async (t) => {
  const f = await setup(t, {
    send: async (request) => {
      const output = syntheticGrade(request);
      output.items[0].report = structuredClone(points);
      output.items[0].verdict = "partial";
      output.items[0].errorKind = "minor";
      return { output, usage: { inputTokens: 10, outputTokens: 20 } };
    },
  });
  const { receipt } = await queued(f);
  await f.service.executeGrade(f.alice, receipt.sessionId, receipt.operationId);
  let session = await f.service.readSession(f.alice, receipt.sessionId);
  assert.deepEqual(session.answers[0].grade.report, points);
  assert.equal(
    session.source.questions[0].prompt,
    initialSet.questions[0].prompt,
  );
  const firstAnswerId = session.answers[0].answerId;
  const saved = await f.service.saveAnswer(f.alice, {
    ...mutation(session),
    questionId: "SYN-Q1",
    answer: "LATER_UNGRADED_DRAFT",
    draft: true,
  });
  session = await f
    .reopenRepository()
    .session(f.alice.accountId, saved.sessionId);
  const report = gradingReport(session),
    selected = reportedAnswer(report.questions[0]);
  assert.equal(selected.answerId, firstAnswerId);
  assert.equal(selected.text, "SYNTHETIC_ANSWER_ONLY");
  assert.deepEqual(selected.grade.report, points);
  assert.equal(session.answers.at(-1).text, "LATER_UNGRADED_DRAFT");
  assert.equal(report.ownerId, f.alice.accountId);
  assert.equal(report.revision, session.revision);
  for (let i = 0; i < 3; i++)
    await f.service.readSession(f.alice, saved.sessionId);
  assert.equal(f.counters.sends, 1);
  assert.equal(f.counters.reserves, 1);
});
test("legacy grades remain readable and missing feedback stays missing; cache retains only five versions of reports", async (t) => {
  const f = await setup(t),
    { receipt } = await queued(f);
  await f.service.executeGrade(f.alice, receipt.sessionId, receipt.operationId);
  const session = await f.service.readSession(f.alice, receipt.sessionId);
  assert.equal(session.answers[0].grade.report, undefined);
  const report = gradingReport(session);
  assert.deepEqual(
    report.questions[0].sources,
    session.source.questions[0].sources.map(({ page, unit }) => ({
      page,
      ...(unit ? { unit } : {}),
    })),
  );
  const oldReport = structuredClone(report);
  for (const question of oldReport.questions) delete question.sources;
  assert.deepEqual(
    cachedGradingReport(
      { [oldReport.sessionId]: oldReport },
      oldReport.ownerId,
      oldReport.sessionId,
    ),
    oldReport,
  );
  assert.equal(reportedAnswer(report.questions[0]).grade.report, undefined);
  assert.equal(reportedAnswer({ answers: [] }), undefined);
  assert.equal(
    reportedAnswer({ answers: [{ text: "ungraded", grade: null }] }).grade,
    null,
  );
  assert.equal("source" in report, false);
  const valid = { [report.sessionId]: report };
  assert.deepEqual(
    cachedGradingReport(valid, report.ownerId, report.sessionId),
    report,
  );
  assert.equal(cachedGradingReport(valid, op(), report.sessionId), null);
  assert.equal(
    cachedGradingReport(
      { [report.sessionId]: { ...report, revision: "invalid" } },
      report.ownerId,
      report.sessionId,
    ),
    null,
  );
  const changed = structuredClone(report);
  changed.questions[0].answers[0].grade.answerId = op();
  assert.equal(
    cachedGradingReport(
      { [report.sessionId]: changed },
      report.ownerId,
      report.sessionId,
    ),
    null,
  );
  assert.equal(
    cachedGradingReport(null, report.ownerId, report.sessionId),
    null,
  );
  let cache = {};
  for (let i = 0; i < 8; i++)
    cache = rememberGradingReport(cache, { ...report, sessionId: String(i) });
  assert.equal(Object.keys(cache).length, 5);
  cache = rememberGradingReport(cache, {
    ...report,
    sessionId: "7",
    revision: "new",
  });
  assert.equal(cache["7"].revision, "new");
});
test("report text remains bound to the submitted answer and isolates invalid or unsafe item fields", async () => {
  const answerId = op(),
    request = {
      answers: [{ answerId, questionId: "Q1", text: "answer" }],
      source: {
        questions: [
          { questionId: "Q1", sources: initialSet.questions[0].sources },
        ],
      },
    };
  const output = syntheticGrade(request);
  for (const invalid of [
    { missingPoints: ["\u0000"], allPoints: ["point"] },
    { missingPoints: [], allPoints: [] },
    { missingPoints: [], allPoints: ["point"], extra: true },
  ]) {
    const value = structuredClone(output);
    value.items[0].report = invalid;
    const checked = await code.strictGradeValidator.validate(value, request);
    assert.equal(checked.items.length, 0);
    assert.deepEqual(
      checked.failures.map(({ answerId, questionId, reason }) => ({
        answerId,
        questionId,
        reason,
      })),
      [{ answerId, questionId: "Q1", reason: "invalid" }],
    );
    assert.equal(typeof checked.failures[0].formatRaw, "string");
    assert.ok(checked.failures[0].formatRaw.length <= 4000);
    assert.equal(request.answers[0].text, "answer");
  }
  const value = structuredClone(output);
  value.items[0].report = { missingPoints: null, allPoints: null };
  assert.deepEqual(
    (await code.strictGradeValidator.validate(value, request)).items[0].report,
    value.items[0].report,
  );
});

test("report progress binds the submitted operation, distinguishes failures from uncertainty and never invents completion", () => {
  const operationId = op(),
    id = op();
  const base = {
    jobOperationId: operationId,
    jobAnswerIds: [id],
    jobState: "queued",
    jobDelivery: "not_sent",
    questions: [{ answers: [{ answerId: id, grade: null }] }],
  };
  assert.equal(reportProgress(base, operationId, true).phase, "queued");
  assert.equal(
    reportProgress({ ...base, jobState: "running" }, operationId, true).active,
    true,
  );
  assert.equal(
    reportProgress({ ...base, jobState: "validated" }, operationId, true).phase,
    "saving",
  );
  assert.equal(
    reportProgress({ ...base, jobState: "complete" }, operationId, true).phase,
    "incomplete",
  );
  assert.equal(
    reportProgress(
      {
        ...base,
        jobState: "complete",
        questions: [{ answers: [{ answerId: id, grade: {} }] }],
      },
      operationId,
      true,
    ).phase,
    "complete",
  );
  assert.equal(
    reportProgress(
      { ...base, jobState: "failed", failureCode: "USAGE_LIMIT" },
      operationId,
      true,
    ).canRetry,
    true,
  );
  assert.equal(
    reportProgress(
      {
        ...base,
        jobState: "failed",
        jobDelivery: "returned",
        failureCode: "UNSAFE_OUTPUT",
      },
      operationId,
      true,
    ).canRetry,
    false,
  );
  const modelFailure = reportProgress(
    {
      ...base,
      jobState: "failed",
      jobDelivery: "returned",
      failureCode: "UNSAFE_OUTPUT",
    },
    operationId,
    true,
  );
  assert.match(modelFailure.detail, /模型返回的反馈格式无法读取或未通过校验/);
  assert.match(modelFailure.detail, /你的答案已保存/);
  assert.match(modelFailure.detail, /不会自动重新批改/);
  assert.equal(modelFailure.canRetry, false);
  assert.equal(
    reportProgress(
      { ...base, jobState: "unknown", jobDelivery: "possibly_sent" },
      operationId,
      true,
    ).phase,
    "uncertain",
  );
  assert.equal(
    reportProgress({ ...base, jobState: "cancelled" }, operationId, true).phase,
    "cancelled",
  );
  const interrupted = reportProgress(
    {
      ...base,
      jobState: "unknown",
      jobDelivery: "possibly_sent",
      failureCode: "UNAVAILABLE",
    },
    operationId,
    true,
  );
  assert.equal(interrupted.active, false);
  assert.equal(interrupted.canRetry, false);
  assert.equal(interrupted.title, "本次批改未获得结果");
  assert.match(interrupted.detail, /暂无可用报告/);
  assert.equal(
    reportProgress({ ...base, jobState: "complete" }, op(), true).phase,
    "unconfirmed",
  );
  const older = reportProgress({ ...base, jobState: "complete" }, op(), true);
  assert.match(older.title, /另一轮批改/);
  assert.match(older.detail, /状态仍需核对/);
});

test("overview counts the current job, never a different operation or older graded answer", async () => {
  const { reportOverview } = await import(
    pathToFileURL(path.join(temp, "report.mjs"))
  );
  const old = {
    answerId: op(),
    questionId: "Q1",
    grade: { report: { missingPoints: ["OLD_GAP"] } },
  };
  const current = { answerId: op(), questionId: "Q1", grade: null };
  const graded = {
    answerId: op(),
    questionId: "Q2",
    grade: { report: { missingPoints: ["A", "B", "C", "D"] } },
  };
  const operationId = op();
  const report = {
    jobOperationId: operationId,
    jobAnswerIds: [current.answerId, graded.answerId],
    questions: [
      { questionId: "Q1", answers: [old, current] },
      { questionId: "Q2", answers: [graded] },
    ],
  };
  const overview = reportOverview(report, operationId);
  assert.equal(overview.graded, 1);
  assert.equal(overview.pending, 1);
  assert.equal(overview.missingUnknown, 1);
  assert.deepEqual(
    overview.gaps.map((gap) => gap.point),
    ["A", "B", "C"],
  );
  assert.equal(reportOverview(report, op()).graded, 0);
});
