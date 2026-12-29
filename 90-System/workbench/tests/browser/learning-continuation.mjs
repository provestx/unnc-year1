// Built app + authenticated Worker/D1/R2, disposable synthetic provest account.
// The fixture supplies controlled local model replies; production is never used.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { startNativeFixture } from "./native-fixture.mjs";
import { officeSample } from "../fixtures/stage2-dataset.mjs";
import { chromium } from "playwright";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
const evidence =
  process.env.BROWSER_EVIDENCE_DIR ||
  "/tmp/unnc-learning-continuation-evidence";
fs.mkdirSync(evidence, { recursive: true });
const fixture = await startNativeFixture({
  usernames: ["provest", "flow_peer"],
});
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 900 },
});
const errors = [],
  external = [],
  checks = [];
const page = await context.newPage();
page.setDefaultTimeout(20000);
page.on("pageerror", (error) => errors.push(error.message));
await context.route("**/*", async (route) => {
  try {
    if (new URL(route.request().url()).origin === fixture.url)
      return await route.continue();
    external.push(route.request().url());
    return await route.abort();
  } catch (error) {
    if (!String(error).includes("Route is already handled")) throw error;
  }
});
async function api(route, body) {
  const response = await fixture.api(context, "/api/local/v2/" + route, body);
  assert.equal(response.status(), 200, await response.text());
  return response.json();
}
async function home() {
  await page.goto(fixture.url);
  await page.locator(".today-continuation[aria-busy=false]").waitFor();
}
async function shot(name) {
  await page.waitForFunction(
    () =>
      !document
        .getAnimations()
        .some(
          (animation) =>
            animation.playState === "running" &&
            animation.effect?.getComputedTiming().iterations !== Infinity,
        ),
  );
  await page.screenshot({
    path: path.join(evidence, name + ".png"),
    fullPage: true,
    animations: "disabled",
  });
}
try {
  await fixture.login(page, "provest");
  await page
    .getByRole("heading", { name: "从课程资料开始", exact: true })
    .waitFor();
  checks.push("empty homepage uses course action without invented progress");
  const source = await fixture.seedLearning(context);
  const opened = await api("learning/open", {
    operationId: randomUUID(),
    source: {
      materialVersionId: source.materialVersionId,
      setId: source.initial.setId,
      setRevision: source.initial.revision,
      questionIds: source.initial.questions.map((q) => q.questionId),
    },
    mode: "recall",
  });
  let current = await api(
    "learning/session?sessionId=" + opened.receipt.sessionId,
  );
  await api("learning/answer", {
    operationId: randomUUID(),
    sessionId: current.session.sessionId,
    expectedRevision: current.session.revision,
    questionId: current.session.source.questions[0].questionId,
    answer: "Synthetic saved answer for question one.",
  });
  await home();
  await page
    .locator(".today-material-title")
    .getByText(source.filename, { exact: true })
    .waitFor();
  await page.getByText("继续位置：第 2/2 题", { exact: true }).waitFor();
  await shot("home-desktop");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await shot("home-mobile");
  await page.getByRole("button", { name: "继续作答", exact: true }).click();
  assert.equal(
    new URL(page.url()).searchParams.get("psid"),
    current.session.sessionId,
  );
  await page
    .getByRole("textbox", { name: "第 2 题作答", exact: true })
    .waitFor();
  await page.waitForFunction(
    () => document.activeElement?.textContent === "第 2 题",
  );
  assert.equal(
    await page
      .getByRole("textbox", { name: "第 1 题作答", exact: true })
      .inputValue(),
    "Synthetic saved answer for question one.",
  );
  await shot("resume-question");
  await page.reload();
  await page.waitForFunction(
    () => document.activeElement?.textContent === "第 2 题",
  );
  checks.push(
    "home resumes exact persisted session, saved answer and first incomplete question after reload",
  );
  await page
    .getByRole("textbox", { name: "第 2 题作答", exact: true })
    .fill("Synthetic saved answer for question two.");
  await page
    .getByRole("region", { name: "回忆练习作答页" })
    .locator(".practice-save-feedback-message")
    .filter({ hasText: "作答已自动保存并确认" })
    .waitFor();
  // Only these transient phase reads are frozen. Never enqueue/replay a job.
  current = await api("learning/session?sessionId=" + opened.receipt.sessionId);
  for (const state of ["queued", "running", "unknown"]) {
    const operationId = randomUUID();
    const snapshot = structuredClone(current);
    snapshot.session.job = {
      operationId,
      attemptId: randomUUID(),
      requestHash: "a".repeat(64),
      state,
      answerIds: snapshot.session.answers.map((answer) => answer.answerId),
      delivery: state === "queued" ? "not_sent" : "possibly_sent",
    };
    await page.route("**/api/local/v2/learning/history", async (route) => {
      // Preserve the real authenticated response's owner/grant binding. Only
      // the declared transient job state is synthetic; no job is submitted.
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      const history = await response.json();
      const entry = history.history.find(
        (item) => item.sessionId === snapshot.session.sessionId,
      );
      const status = state === "running" ? "grading" : state;
      entry.summary.status = status;
      entry.summary.jobOperationId = operationId;
      entry.summary.continuation = {
        ...entry.summary.continuation,
        status,
        label: {
          queued: "排队批改中",
          grading: "批改中",
          unknown: "批改结果待确认",
        }[status],
        position: null,
        action: "report",
        actionLabel: "查看本轮批改状态",
      };
      try {
        await route.fulfill({ response, json: history });
      } catch (error) {
        // Navigation may cancel the request while its authenticated read is in flight.
        if (!String(error).includes("Route is already handled")) throw error;
      }
    });
    await home();
    assert.equal(
      await page
        .locator(".today-continuation")
        .getByText(/第 \d+\/\d+ 题/)
        .count(),
      0,
    );
    await page
      .getByRole("button", { name: "查看本轮批改状态", exact: true })
      .click();
    assert.equal(
      new URL(page.url()).pathname,
      "/practice/reports/" + current.session.sessionId,
    );
    assert.equal(new URL(page.url()).searchParams.get("rop"), operationId);
    await page.unroute("**/api/local/v2/learning/history");
  }
  await page.route("**/api/local/v2/learning/history", (route) =>
    route.fulfill({ status: 503, body: "Synthetic read failure" }),
  );
  await home();
  await page
    .getByText("最近学习读取失败，暂时无法确认进度。", { exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: "继续作答", exact: true }).count(),
    0,
  );
  await page.unroute("**/api/local/v2/learning/history");
  checks.push(
    "controlled pending/uncertain GET snapshots open the same operation report; read failures never claim progress",
  );
  await home();
  await page.getByText("待提交批改", { exact: false }).waitFor();
  await page
    .getByRole("button", { name: "返回本轮核对并批改", exact: true })
    .click();
  await page.getByRole("button", { name: "开始 AI 批改", exact: true }).click();
  await page.locator('[data-report-phase="complete"]').waitFor();
  await home();
  await page.getByText("已批改完成", { exact: false }).waitFor();
  await page
    .locator(".today-continuation")
    .getByRole("button", { name: "查看批改报告", exact: true })
    .click();
  await page.locator('[data-report-phase="complete"]').waitFor();
  await shot("report-next-step");
  await page.getByRole("button", { name: "回看本轮资料", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("heading", { name: source.filename, exact: true })
    .waitFor();
  assert.equal(
    new URL(page.url()).searchParams.get("mid"),
    source.materialVersionId,
  );
  await shot("report-material-context");
  await page.reload();
  await dialog
    .getByRole("heading", { name: source.filename, exact: true })
    .waitFor();
  await dialog
    .getByRole("button", { name: "查看掌握情况", exact: true })
    .click();
  const evidencePanel = page.getByRole("region", {
    name: "掌握情况",
    exact: true,
  });
  // The monitor opens on the review-needed filter; this synthetic result has
  // no review-needed questions, so inspect all questions for its evidence.
  await evidencePanel.getByRole("button", { name: /^全部题目/ }).click();
  await evidencePanel.locator(".monitor-evidence > li").first().waitFor();
  const evidenceCount = await evidencePanel
    .locator(".monitor-evidence > li")
    .count();
  assert.equal(
    new URL(page.url()).searchParams.get("mid"),
    source.materialVersionId,
  );
  const monitorRead = await api("learning/monitor");
  const evidenceRow = monitorRead.monitor.materials
    .find((m) => m.materialVersionId === source.materialVersionId)
    .evidence.find(
      (row) => row.questionId === source.initial.questions[0].questionId,
    );
  assert.ok(evidenceRow);
  assert.equal(evidenceRow.state, "graded");
  assert.equal(evidenceRow.sessionId, current.session.sessionId);
  await evidencePanel
    .getByRole("button", { name: "刷新", exact: true })
    .click();
  await evidencePanel.locator(".monitor-evidence > li").first().waitFor();
  assert.equal(
    await evidencePanel.locator(".monitor-evidence > li").count(),
    evidenceCount,
  );
  await shot("mastery-evidence-native");
  await evidencePanel
    .getByRole("button", { name: "回看原题、原答与报告" })
    .first()
    .click();
  await page
    .locator(`[data-selected-answer="${evidenceRow.answerId}"]`)
    .waitFor();
  await page.reload();
  await page
    .locator(`[data-selected-answer="${evidenceRow.answerId}"]`)
    .waitFor();
  assert.equal(
    new URL(page.url()).searchParams.get("raid"),
    evidenceRow.answerId,
  );
  checks.push(
    "real local Worker evidence uses exact answer ids, keeps counts on refresh and restores report after reload",
  );
  checks.push(
    "completed homepage opens exact report; report opens same material under default course filter and survives reload",
  );
  await page.goto(fixture.url + "/practice/recall?mid=" + randomUUID());
  await page
    .getByRole("alert")
    .filter({ hasText: "这份资料暂不可用" })
    .waitFor();
  assert.equal(await page.getByRole("textbox").count(), 0);
  checks.push(
    "unavailable material has explicit state and no previous answer editor",
  );
  await home();
  await page.getByRole("button", { name: "上传", exact: true }).click();
  await page.getByRole("button", { name: /上传资料.*上传讲义/ }).click();
  const upload = page.getByRole("dialog");
  const uploadParts = unzipSync(officeSample("docx"));
  uploadParts["word/document.xml"] = strToU8(
    strFromU8(uploadParts["word/document.xml"]).replace(
      "SYNTHETIC_SOURCE_ONLY",
      "SYNTHETIC_SOURCE_ONLY_NEXT_UPLOAD",
    ),
  );
  await upload.locator('input[type="file"]').setInputFiles({
    name: "synthetic-flow-upload.docx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from(zipSync(uploadParts)),
  });
  const mineResponse = await fixture.api(
    context,
    "/api/local/v2/materials/mine",
    undefined,
    { headers: { "X-Workbench-Material-Course": "1" } },
  );
  assert.equal(mineResponse.status(), 200);
  const mine = await mineResponse.json();
  const courseId = mine.materials.find(
    (item) => item.materialVersionId === source.materialVersionId,
  ).courseId;
  const courseSelect = upload.getByRole("combobox", {
    name: "课程",
    exact: true,
  });
  if (!(await courseSelect.isVisible()))
    await upload.getByRole("button", { name: "更换课程", exact: true }).click();
  await courseSelect.selectOption(courseId);
  const generateQuestions = upload.getByRole("checkbox", {
    name: /识别扫描页文字与整理资料/,
  });
  if (!(await generateQuestions.isChecked())) await generateQuestions.check();
  await upload
    .getByRole("button", { name: "上传并识别", exact: true })
    .click();
  await upload.getByText("上传已接收", { exact: true }).waitFor();
  await upload
    .getByRole("button", { name: "进入处理队列页面", exact: true })
    .click();
  await page.locator(".processing-queue").waitFor();
  assert.equal(new URL(page.url()).pathname, "/processing");
  const intakeId = new URL(page.url()).searchParams.get("intake");
  assert.match(intakeId, /^[a-f0-9-]{36}$/);
  const item = page.locator(".processing-item").filter({ hasText: "当前上传" });
  await item
    .getByRole("button", { name: "选择题目开始练习", exact: true })
    .waitFor({ timeout: 45000 });
  await page
    .getByRole("combobox", { name: "查看状态", exact: true })
    .selectOption("attention");
  await item.waitFor();
  await shot("upload-archived-next-step");
  const queue = await api("intake/queue");
  const archived = queue.items.find((entry) => entry.intakeId === intakeId);
  assert.ok(archived.materialVersionId);
  await item
    .getByRole("button", { name: "选择题目开始练习", exact: true })
    .click();
  assert.equal(
    new URL(page.url()).searchParams.get("mid"),
    archived.materialVersionId,
  );
  await page
    .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
    .waitFor();
  await page.reload();
  await page
    .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
    .waitFor();
  checks.push(
    "home upload categories remain usable; upload carries intake ID, pins the archived item through filtering, and starts only that material with reload-safe context",
  );
  // Returning from a target link must still allow opening another library row.
  await page.goto(fixture.url + "/courses?mid=" + source.materialVersionId);
  await dialog
    .getByRole("heading", { name: source.filename, exact: true })
    .waitFor();
  await page.getByRole("button", { name: "关闭资料操作", exact: true }).click();
  assert.equal(new URL(page.url()).searchParams.has("mid"), false);
  await page.goto(
    fixture.url +
      "/courses?course=" +
      encodeURIComponent(courseId) +
      "&ctab=materials",
  );
  await page
    .getByRole("button", { name: "synthetic-flow-upload.docx", exact: true })
    .click();
  await dialog
    .getByRole("heading", { name: "synthetic-flow-upload.docx", exact: true })
    .waitFor();
  assert.equal(
    new URL(page.url()).searchParams.get("mid"),
    archived.materialVersionId,
  );
  await shot("material-switch-context");
  checks.push(
    "closing target material A and choosing library material B updates the target and opens B",
  );
  // A second tab changes another answer before this tab's autosave arrives.
  // Only the browser transport is delayed: both writes and the revision
  // conflict/recovery run through the configured Worker and isolated D1.
  const conflictOpen = await api("learning/open", {
    operationId: randomUUID(),
    source: {
      materialVersionId: source.materialVersionId,
      setId: source.initial.setId,
      setRevision: source.initial.revision,
      questionIds: source.initial.questions.map(
        (question) => question.questionId,
      ),
    },
    mode: "recall",
  });
  const conflictSessionId = conflictOpen.receipt.sessionId;
  let conflictSession = (
    await api("learning/session?sessionId=" + conflictSessionId)
  ).session;
  const [firstQuestion, secondQuestion] = conflictSession.source.questions;
  await api("learning/answer", {
    operationId: randomUUID(),
    sessionId: conflictSessionId,
    expectedRevision: conflictSession.revision,
    questionId: secondQuestion.questionId,
    answer: "Synthetic earlier second answer",
    draft: true,
  });
  await page.goto(
    fixture.url +
      "/practice/recall?mid=" +
      source.materialVersionId +
      "&psid=" +
      conflictSessionId,
  );
  const firstEditor = page.getByRole("textbox", {
    name: "第 1 题作答",
    exact: true,
  });
  const secondEditor = page.getByRole("textbox", {
    name: "第 2 题作答",
    exact: true,
  });
  await firstEditor.waitFor();
  let concurrentWrites = 0;
  const concurrentAnswer = async (route) => {
    if (concurrentWrites) return route.continue();
    concurrentWrites++;
    conflictSession = (
      await api("learning/session?sessionId=" + conflictSessionId)
    ).session;
    await api("learning/answer", {
      operationId: randomUUID(),
      sessionId: conflictSessionId,
      expectedRevision: conflictSession.revision,
      questionId: firstQuestion.questionId,
      answer: "Synthetic competing first answer from another tab",
      draft: true,
    });
    conflictSession = (
      await api("learning/session?sessionId=" + conflictSessionId)
    ).session;
    await api("learning/answer", {
      operationId: randomUUID(),
      sessionId: conflictSessionId,
      expectedRevision: conflictSession.revision,
      questionId: secondQuestion.questionId,
      answer: "Synthetic latest answer from another tab",
      draft: true,
    });
    await route.continue();
  };
  await page.route("**/api/local/v2/learning/answer", concurrentAnswer);
  await firstEditor.fill("Synthetic unsaved first answer to preserve");
  await page
    .getByText("本轮操作尚未确认，打开详情恢复。", { exact: true })
    .waitFor();
  await page.getByText("保存与恢复", { exact: true }).click();
  await page
    .getByRole("button", { name: "刷新当前练习并保留作答", exact: true })
    .click();
  await page
    .getByRole("button", { name: "重试自动保存", exact: true })
    .waitFor();
  await page.unroute("**/api/local/v2/learning/answer", concurrentAnswer);
  await shot("conflict-refreshed");
  assert.equal(
    await firstEditor.inputValue(),
    "Synthetic unsaved first answer to preserve",
  );
  await page.getByRole("button", { name: "重试自动保存", exact: true }).click();
  await page
    .getByRole("region", { name: "回忆练习作答页" })
    .locator(".practice-save-feedback-message")
    .filter({ hasText: "作答已自动保存并确认" })
    .waitFor();
  conflictSession = (
    await api("learning/session?sessionId=" + conflictSessionId)
  ).session;
  const latestSecond = conflictSession.answers
    .filter((answer) => answer.questionId === secondQuestion.questionId)
    .at(-1);
  console.log(
    "CONCURRENT_ANSWER_RECOVERY " +
      JSON.stringify({
        concurrentWrites,
        editor: await secondEditor.inputValue(),
        saved: latestSecond.text,
      }),
  );
  await shot("conflict-saved");
  assert.equal(concurrentWrites, 1);
  assert.equal(latestSecond.text, "Synthetic latest answer from another tab");
  assert.equal(await secondEditor.inputValue(), latestSecond.text);
  await page.reload();
  await firstEditor.waitFor();
  assert.equal(
    await firstEditor.inputValue(),
    "Synthetic unsaved first answer to preserve",
  );
  assert.equal(await secondEditor.inputValue(), latestSecond.text);
  checks.push(
    "same-question revision conflict recovery retains the local draft for explicit retry and adopts untouched answers from the latest server session",
  );
  // The Worker commits an answer while its response is held back. Clearing
  // the editor before that response arrives must schedule a second save.
  await firstEditor.fill("");
  await page
    .getByRole("region", { name: "回忆练习作答页" })
    .locator(".practice-save-feedback-message")
    .filter({ hasText: "作答已自动保存并确认" })
    .waitFor();
  let releaseReply, committed;
  const replyGate = new Promise((resolve) => {
    releaseReply = resolve;
  });
  const committedGate = new Promise((resolve) => {
    committed = resolve;
  });
  let held = false;
  const holdAnswerReply = async (route) => {
    if (held) return route.continue();
    held = true;
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    committed();
    await replyGate;
    await route.fulfill({ response });
  };
  await page.route("**/api/local/v2/learning/answer", holdAnswerReply);
  await firstEditor.fill("Synthetic in-flight answer then cleared");
  await committedGate;
  await firstEditor.fill("");
  releaseReply();
  await page
    .getByRole("region", { name: "回忆练习作答页" })
    .locator(".practice-save-feedback-message")
    .filter({ hasText: "作答已自动保存并确认" })
    .waitFor();
  await page.unroute("**/api/local/v2/learning/answer", holdAnswerReply);
  conflictSession = (
    await api("learning/session?sessionId=" + conflictSessionId)
  ).session;
  assert.equal(await firstEditor.inputValue(), "");
  assert.equal(
    conflictSession.answers
      .findLast((answer) => answer.questionId === firstQuestion.questionId)
      .text.trim(),
    "",
  );
  assert.equal(
    conflictSession.answers.findLast(
      (answer) => answer.questionId === secondQuestion.questionId,
    ).text,
    latestSecond.text,
  );
  await shot("cleared-after-in-flight-save");
  checks.push(
    "clearing an answer before its committed save reply returns remains blank in the editor and actual D1",
  );
  // Lose two successful responses. Confirmation must keep retrying the same
  // operation, retaining input and never appending duplicate answer records.
  const retryBodies = [];
  const loseSaveReplies = async (route) => {
    retryBodies.push(route.request().postData());
    if (retryBodies.length > 2) return route.continue();
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.abort();
  };
  await page.route("**/api/local/v2/learning/answer", loseSaveReplies);
  await firstEditor.fill("Synthetic answer after repeated lost replies");
  await page
    .getByText("本轮操作尚未确认，打开详情恢复。", { exact: true })
    .waitFor();
  await page.getByText("保存与恢复", { exact: true }).click();
  const confirmSave = page.getByRole("button", {
    name: "确认上次保存结果",
    exact: true,
  });
  await confirmSave.waitFor();
  for (let attempt = 0; attempt < 2; attempt++) {
    await confirmSave.click();
    if (attempt === 0) {
      await page.waitForFunction(() => {
        const button = Array.from(document.querySelectorAll("button")).find(
          (item) => item.textContent === "确认上次保存结果",
        );
        return button && !button.disabled;
      });
      assert.equal(
        await firstEditor.inputValue(),
        "Synthetic answer after repeated lost replies",
      );
    }
  }
  await page
    .getByRole("region", { name: "回忆练习作答页" })
    .locator(".practice-save-feedback-message")
    .filter({ hasText: "作答已自动保存并确认" })
    .waitFor();
  await page.unroute("**/api/local/v2/learning/answer", loseSaveReplies);
  assert.equal(retryBodies.length, 3);
  assert.equal(new Set(retryBodies).size, 1);
  conflictSession = (
    await api("learning/session?sessionId=" + conflictSessionId)
  ).session;
  assert.equal(
    conflictSession.answers.filter(
      (answer) => answer.questionId === firstQuestion.questionId,
    ).length,
    1,
  );
  assert.equal(
    conflictSession.answers.find(
      (answer) => answer.questionId === firstQuestion.questionId,
    ).text,
    "Synthetic answer after repeated lost replies",
  );
  await page.reload();
  await firstEditor.waitFor();
  assert.equal(
    await firstEditor.inputValue(),
    "Synthetic answer after repeated lost replies",
  );
  assert.equal(await secondEditor.inputValue(), latestSecond.text);
  await shot("repeated-save-recovery");
  checks.push(
    "two lost successful save replies retry the identical operation, preserve input and leave one confirmed answer per question after reload",
  );
  const peer = await browser.newContext();
  const peerPage = await peer.newPage();
  await fixture.login(peerPage, "flow_peer");
  await peerPage
    .getByRole("heading", { name: "从课程资料开始", exact: true })
    .waitFor();
  assert.equal(
    await peerPage
      .getByText("Synthetic native learning source", { exact: false })
      .count(),
    0,
  );
  const ownBefore = (
    await api("learning/session?sessionId=" + conflictSessionId)
  ).session;
  const foreignRead = await fixture.api(
    peer,
    "/api/local/v2/learning/session?sessionId=" + conflictSessionId,
  );
  assert.equal(foreignRead.status(), 404);
  const foreignWrite = await fixture.api(
    peer,
    "/api/local/v2/learning/answer",
    {
      operationId: randomUUID(),
      sessionId: conflictSessionId,
      expectedRevision: ownBefore.revision,
      questionId: firstQuestion.questionId,
      answer: "Synthetic foreign write must be rejected",
      draft: true,
    },
  );
  assert.equal(foreignWrite.status(), 404);
  const ownAfter = (
    await api("learning/session?sessionId=" + conflictSessionId)
  ).session;
  assert.equal(ownAfter.revision, ownBefore.revision);
  assert.deepEqual(ownAfter.answers, ownBefore.answers);
  await peer.close();
  checks.push(
    "isolated second synthetic account does not inherit saved continuation and cannot read or alter the first account's session through native APIs",
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  fs.writeFileSync(
    path.join(evidence, "results.json"),
    JSON.stringify(
      { passed: true, checks, errors, external, syntheticOnly: true },
      null,
      2,
    ),
  );
  console.log("PASS " + checks.join("; "));
} catch (error) {
  await shot("failure").catch(() => {});
  fs.writeFileSync(
    path.join(evidence, "results.json"),
    JSON.stringify(
      {
        passed: false,
        checks,
        error: error.message,
        errors,
        external,
        syntheticOnly: true,
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await browser.close();
  await fixture.close();
}
