import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "url";
import {
  setup,
  queued,
  code,
  aliceId,
  bobId,
  materialId,
} from "./stage3-learning-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mastery-dashboard-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({
  entryPoints: [path.resolve("lib/learning/dashboard.ts")],
  outfile: path.join(temp, "dashboard.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { projectMasteryDashboard, parseReviewAfterDays, beijingDay } =
  await import(pathToFileURL(path.join(temp, "dashboard.mjs")));
const dashboardView = fs.readFileSync(
  path.resolve("lib/learning/dashboard-view.ts"),
  "utf8",
);

const ownerId = aliceId;
const otherOwner = bobId;
const materialA = materialId;
const materialB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const session = "55555555-5555-4555-8555-555555555555";
const answer = "66666666-6666-4666-8666-666666666666";
const now = "2026-10-13T00:00:00.000Z";

const fact = (overrides = {}) => ({
  ownerId,
  materialVersionId: materialA,
  sessionId: session,
  mode: "recall",
  review: false,
  answerId: answer,
  questionId: "SYN-Q1",
  savedAt: "2026-10-12T12:00:00.000Z",
  kind: "text",
  hasText: true,
  verdict: "correct",
  reviewGeneratedAt: null,
  reviewAfterDays: null,
  ...overrides,
});

const material = (overrides = {}) => ({
  materialVersionId: materialA,
  title: "Synthetic calculus.pdf",
  courseId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  sourceReady: "questions",
  questionCount: 2,
  ...overrides,
});

test("dashboard copy names attempt accuracy 作答 and check coverage as X/Y", () => {
  assert.match(dashboardView, /作答\$\{cell\.accuracy\}%/);
  assert.match(
    dashboardView,
    /\$\{Math\.min\(cell\.attemptCount, cell\.questionCount\)\}\/\$\{cell\.questionCount\}题/,
  );
  assert.doesNotMatch(
    dashboardView,
    /if \(cell\.questionCount != null\) bits\.push\(`\$\{cell\.questionCount\}题`\)/,
  );
});

test("aggregates attempts and accuracy without treating past review advice as a task", () => {
  const dashboard = projectMasteryDashboard({
    ownerId,
    materials: [material()],
    facts: [
      fact(),
      fact({
        answerId: "77777777-7777-4777-8777-777777777777",
        questionId: "SYN-Q2",
        verdict: "incorrect",
        savedAt: "2026-10-12T13:00:00.000Z",
        reviewGeneratedAt: "2026-10-10T00:00:00.000Z",
        reviewAfterDays: 1,
      }),
    ],
    factsLimited: false,
    materialsLimited: false,
    updatedAt: now,
  });
  const recall = dashboard.materials[0].cells.find(
    (cell) => cell.key === "recall",
  );
  const review = dashboard.materials[0].cells.find(
    (cell) => cell.key === "review",
  );
  const check = dashboard.materials[0].cells.find(
    (cell) => cell.key === "check",
  );
  assert.equal(recall.attemptCount, 2);
  assert.equal(recall.correct, 1);
  assert.equal(recall.wrong, 1);
  assert.equal(recall.accuracy, 50);
  assert.equal(check.questionCount, 2);
  assert.equal(check.attemptCount, 2);
  assert.equal(check.accuracy, null);
  assert.equal(check.status, "done");
  assert.equal(review.nextDate, null);
  assert.equal(review.overdue, false);
  assert.equal(review.status, "idle");
  assert.equal(dashboard.overview.overallAccuracy, 50);
  assert.equal(dashboard.overview.overdueTaskCount, 0);
  assert.equal(dashboard.overview.dueTodayCount, 0);
  assert.equal(dashboard.today, beijingDay(now));
});

test("mastery counts dated commitments per task and ignores other materials and advice", () => {
  const dashboard = projectMasteryDashboard({
    ownerId,
    materials: [material()],
    facts: [
      fact({
        reviewGeneratedAt: "2026-10-01T00:00:00.000Z",
        reviewAfterDays: 1,
      }),
      fact({
        reviewGeneratedAt: "2026-10-12T00:00:00.000Z",
        reviewAfterDays: 1,
      }),
    ],
    reviewDates: new Map([
      [materialA, ["2026-10-13", "2026-10-12", "2026-10-11", "2026-10-14"]],
      [materialB, ["2026-10-10"]],
    ]),
    factsLimited: false,
    materialsLimited: false,
    updatedAt: now,
  });
  const review = dashboard.materials[0].cells.find(
    (cell) => cell.key === "review",
  );
  assert.equal(review.nextDate, "2026-10-11");
  assert.equal(review.status, "overdue");
  assert.equal(review.overdue, true);
  assert.equal(dashboard.overview.overdueTaskCount, 2);
  assert.equal(dashboard.overview.dueTodayCount, 1);
});

test("empty library is an empty dashboard, not inferred zeros from other owners", () => {
  const dashboard = projectMasteryDashboard({
    ownerId,
    materials: [],
    facts: [fact({ ownerId: otherOwner })],
    factsLimited: false,
    materialsLimited: false,
    updatedAt: now,
  });
  assert.deepEqual(dashboard.materials, []);
  assert.equal(dashboard.overview.materialCount, 0);
  assert.equal(dashboard.overview.notStartedMaterialCount, 0);
  assert.equal(dashboard.overview.overallAccuracy, null);
  assert.equal(dashboard.overview.overdueTaskCount, 0);
});

test("unstarted materials and question-ready cells stay idle or done without invented dates", () => {
  const dashboard = projectMasteryDashboard({
    ownerId,
    materials: [
      material({ sourceReady: "page_text", questionCount: null }),
      material({
        materialVersionId: materialB,
        title: "Empty questions.pdf",
        sourceReady: "empty_questions",
        questionCount: 0,
      }),
    ],
    facts: [],
    factsLimited: false,
    materialsLimited: false,
    updatedAt: now,
  });
  assert.equal(dashboard.overview.notStartedMaterialCount, 2);
  const idleQuestions = dashboard.materials[0].cells.find(
    (cell) => cell.key === "questions",
  );
  const emptyQuestions = dashboard.materials[1].cells.find(
    (cell) => cell.key === "questions",
  );
  assert.equal(idleQuestions.status, "idle");
  assert.equal(idleQuestions.nextDate, null);
  assert.equal(emptyQuestions.status, "idle");
  assert.equal(emptyQuestions.overdue, false);
  assert.equal(emptyQuestions.attemptCount, 0);
  assert.equal(parseReviewAfterDays([{ afterDays: 2 }, { afterDays: 5 }]), 2);
  assert.equal(parseReviewAfterDays("not-options"), null);
});

test("live recall example: 2 practices, 3 answers, 2 correct show 67% not 50%", () => {
  const secondSession = "77777777-7777-4777-8777-777777777777";
  const dashboard = projectMasteryDashboard({
    ownerId,
    materials: [material({ questionCount: 4 })],
    facts: [
      fact(),
      fact({
        answerId: "77777777-7777-4777-8777-777777777777",
        questionId: "SYN-Q1",
        verdict: "incorrect",
        savedAt: "2026-10-12T13:00:00.000Z",
      }),
      fact({
        answerId: "88888888-8888-4888-8888-888888888888",
        sessionId: secondSession,
        questionId: "SYN-Q2",
        verdict: "correct",
        savedAt: "2026-10-12T14:00:00.000Z",
      }),
    ],
    factsLimited: false,
    materialsLimited: false,
    updatedAt: now,
  });
  const recall = dashboard.materials[0].cells.find(
    (cell) => cell.key === "recall",
  );
  assert.equal(recall.attemptCount, 3);
  assert.equal(recall.correct, 2);
  assert.equal(recall.accuracy, 67);
  assert.notEqual(recall.accuracy, 50);
});

test("drill dates stay out of 复习 and genuine recall reviews remain", () => {
  const dashboard = projectMasteryDashboard({
    ownerId,
    materials: [material({ questionCount: 4 })],
    facts: [
      fact({
        review: true,
        reviewGeneratedAt: "2026-10-10T00:00:00.000Z",
        reviewAfterDays: 1,
      }),
      fact({
        answerId: "99999999-9999-4999-8999-999999999999",
        sessionId: "77777777-7777-4777-8777-777777777777",
        questionId: "SYN-Q1",
        mode: "drill",
        verdict: "correct",
        savedAt: "2026-10-12T15:00:00.000Z",
        reviewGeneratedAt: "2026-10-12T15:00:00.000Z",
        reviewAfterDays: 1,
      }),
    ],
    factsLimited: false,
    materialsLimited: false,
    updatedAt: now,
  });
  const followup = dashboard.materials[0].cells.find(
    (cell) => cell.key === "followup",
  );
  const review = dashboard.materials[0].cells.find(
    (cell) => cell.key === "review",
  );
  const check = dashboard.materials[0].cells.find(
    (cell) => cell.key === "check",
  );
  assert.equal(followup.attemptCount, 1);
  assert.equal(review.attemptCount, 1);
  assert.equal(review.nextDate, null);
  assert.equal(review.status, "done");
  assert.equal(dashboard.overview.dueTodayCount, 0);
  assert.equal(check.attemptCount, 1);
  assert.equal(check.questionCount, 4);
});

test("check coverage does not reuse recall attempt accuracy", () => {
  const dashboard = projectMasteryDashboard({
    ownerId,
    materials: [material({ questionCount: 4 })],
    facts: [
      fact(),
      fact({
        answerId: "77777777-7777-4777-8777-777777777777",
        questionId: "SYN-Q1",
        verdict: "incorrect",
        savedAt: "2026-10-12T13:00:00.000Z",
      }),
    ],
    factsLimited: false,
    materialsLimited: false,
    updatedAt: now,
  });
  const recall = dashboard.materials[0].cells.find(
    (cell) => cell.key === "recall",
  );
  const check = dashboard.materials[0].cells.find(
    (cell) => cell.key === "check",
  );
  assert.equal(recall.attemptCount, 2);
  assert.equal(recall.accuracy, 50);
  assert.equal(check.attemptCount, 1);
  assert.equal(check.questionCount, 4);
  assert.equal(check.accuracy, null);
  assert.equal(check.status, "idle");
});

test("readMasteryDashboard isolates alice from bob and keeps an empty library empty", async (t) => {
  const f = await setup(t);
  const library = [
    {
      materialVersionId: materialId,
      filename: "Synthetic calculus.pdf",
      courseId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      committedAt: "2026-10-13T00:00:00.000Z",
      contributor: null,
      sourceReady: "questions",
    },
  ];
  const { receipt } = await queued(f, f.alice);
  await f.service.executeGrade(f.alice, receipt.sessionId, receipt.operationId);
  const bobQueued = await queued(f, f.bob);
  await f.service.executeGrade(
    f.bob,
    bobQueued.receipt.sessionId,
    bobQueued.receipt.operationId,
  );
  const aliceBoard = await f.service.readMasteryDashboard(f.alice, library);
  const bobBoard = await f.service.readMasteryDashboard(f.bob, library);
  const empty = await f.service.readMasteryDashboard(f.alice, []);
  const aliceRecall = aliceBoard.materials[0].cells.find(
    (cell) => cell.key === "recall",
  );
  const bobRecall = bobBoard.materials[0].cells.find(
    (cell) => cell.key === "recall",
  );
  assert.equal(aliceRecall.attemptCount, 1);
  assert.equal(bobRecall.attemptCount, 1);
  assert.equal(aliceRecall.sessionId, receipt.sessionId);
  assert.equal(bobRecall.sessionId, bobQueued.receipt.sessionId);
  assert.notEqual(aliceRecall.sessionId, bobRecall.sessionId);
  assert.equal(empty.materials.length, 0);
  assert.equal(empty.overview.materialCount, 0);
  await assert.rejects(
    new code.PrivateLearningService({
      ...f.dependencies,
      repository: {
        dashboardAnswerFacts: async () => ({
          facts: [
            fact({
              ownerId: otherOwner,
              sessionId: bobQueued.receipt.sessionId,
            }),
          ],
          limited: false,
        }),
        dashboardQuestionCounts: (id) =>
          f.repository.dashboardQuestionCounts(id),
      },
    }).readMasteryDashboard(f.alice, library),
    (error) => error.code === "FORBIDDEN" && error.status === 403,
  );
});

test("a learning-only reader preserves progress without inferring a schedule and refuses a foreign task snapshot", async (t) => {
  const f = await setup(t);
  const library = [
    { materialVersionId: materialA, filename: "Synthetic.pdf", courseId: null },
  ];
  const { receipt } = await queued(f);
  await f.service.executeGrade(f.alice, receipt.sessionId, receipt.operationId);
  const reader = (reviewTasks) =>
    new code.PrivateLearningService({
      ...f.dependencies,
      reviewTasks,
    }).readMasteryDashboard(f.alice, library);
  const result = await reader(undefined);
  assert.equal(result.reviewDatesUnavailable, true);
  assert.equal(
    result.materials[0].cells.find((c) => c.key === "recall").attemptCount,
    1,
  );
  assert.equal(
    result.materials[0].cells.find((c) => c.key === "review").nextDate,
    null,
  );
  assert.equal(
    (await reader(f.dependencies.reviewTasks)).reviewDatesUnavailable,
    undefined,
  );
  await assert.rejects(
    reader(() => f.dependencies.reviewTasks(f.bob)),
    (e) => e.code === "FORBIDDEN",
  );
  await assert.rejects(
    reader(async () => {
      throw Error("synthetic read failure");
    }),
    /synthetic read failure/,
  );
});

test("question-bank coverage reads committed intake questions without 0025", async (t) => {
  const f = await setup(t);
  f.sql.exec(`
    CREATE TABLE material_upload_receipts(
      receipt_id TEXT, owner_id TEXT, version_id TEXT, intake_id TEXT,
      original_id TEXT, committed_at TEXT, revoked_at TEXT, payload TEXT
    );
    CREATE TABLE material_intakes(
      intake_id TEXT, owner_id TEXT, state TEXT, payload TEXT
    );
  `);
  const intakeId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const receiptId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  f.sql.prepare("INSERT INTO material_intakes VALUES(?,?,?,?)").run(
    intakeId,
    aliceId,
    "committed",
    JSON.stringify({
      draft: {
        value: {
          recallQuestions: [
            { questionId: "Q1" },
            { questionId: "Q2" },
            { questionId: "Q3" },
            { questionId: "Q4" },
          ],
        },
      },
    }),
  );
  f.sql
    .prepare("INSERT INTO material_upload_receipts VALUES(?,?,?,?,?,?,?,?)")
    .run(
      receiptId,
      aliceId,
      materialA,
      intakeId,
      materialA,
      "2026-10-13T00:00:00.000Z",
      null,
      "{}",
    );
  const counts = await f.repository.dashboardQuestionCounts(aliceId);
  assert.deepEqual(counts, [
    { materialVersionId: materialA, questionCount: 4 },
  ]);
});
