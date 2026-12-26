// Real local Worker, D1, R2 and browser; synthetic data, no external AI.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const f = await startNativeFixture({
  usernames: ["native_alice"],
  questionCount: 2,
  reviewSuggestions: true,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 900 },
});
const page = await context.newPage();
const errors = [],
  external = [];
page.on("pageerror", (error) => errors.push(error.message));
await context.route("**/*", (route) => {
  if (new URL(route.request().url()).origin === f.url) return route.continue();
  external.push(new URL(route.request().url()).origin);
  return route.abort();
});
const api = async (route, body) => {
  const result = await f.api(context, "/api/local/v2/" + route, body);
  assert.equal(result.status(), 200, await result.text());
  return result.json();
};
try {
  await f.login(page, "native_alice");
  const source = await f.seedLearning(context);
  const opened = await api("learning/open", {
    operationId: randomUUID(),
    mode: "recall",
    source: {
      materialVersionId: source.materialVersionId,
      setId: source.initial.setId,
      setRevision: source.initial.revision,
      questionIds: [source.initial.questions[0].questionId],
    },
  });
  const sid = opened.receipt.sessionId;
  const saved = await api("learning/answer", {
    operationId: randomUUID(),
    sessionId: sid,
    expectedRevision: opened.receipt.revision,
    questionId: source.initial.questions[0].questionId,
    answer: "",
    answerKind: "dont_know",
    draft: true,
  });
  assert.equal(saved.receipt.sessionId, sid);
  const afterSave = await api("learning/session?sessionId=" + sid);
  const basis = afterSave.session.answers[0];
  assert.equal(basis.kind, "dont_know");
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const arrange = await api("learning/arrange-review", {
    operationId: randomUUID(),
    sessionId: sid,
    answerId: basis.answerId,
    date: today,
  });
  const taskId = arrange.task.id;
  await page.goto(f.url + "/tasks/" + taskId);
  await page
    .getByRole("heading", {
      name: "复测 · " + arrange.task.title.split(" · ")[1],
      exact: true,
    })
    .waitFor();
  async function enter() {
    const response = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/local/v2/learning/open" &&
        r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "开始复习", exact: true }).click();
    const result = await response;
    assert.equal(result.status(), 200);
    await page
      .getByRole("region", { name: "到期复测作答页" })
      .getByLabel("第 1 题作答", { exact: true })
      .waitFor();
    await page
      .getByRole("region", { name: "到期复测作答页" })
      .getByText(source.initial.questions[0].prompt, { exact: true })
      .waitFor();
    const sessionId = new URL(page.url()).searchParams.get("psid");
    assert.ok(sessionId);
    const confirmed = await api("learning/session?sessionId=" + sessionId);
    assert.equal(confirmed.session.sessionId, sessionId);
    return {
      sessionId,
      operationId: result.request().postDataJSON().operationId,
    };
  }
  const first = await enter();
  await page.goBack();
  await page
    .getByRole("heading", {
      name: "复测 · " + arrange.task.title.split(" · ")[1],
      exact: true,
    })
    .waitFor();
  const second = await enter();
  assert.equal(second.sessionId, first.sessionId);
  assert.equal(second.operationId, first.operationId);
  await page
    .getByLabel("第 1 题作答", { exact: true })
    .fill("Synthetic review answer");
  await page
    .locator(".practice-save-feedback-message")
    .filter({ hasText: "作答已自动保存并确认" })
    .waitFor();
  await page.getByRole("button", { name: "开始 AI 批改", exact: true }).click();
  await page.locator("[data-report-phase=complete]").waitFor();
  await page.reload();
  await page.getByRole("button", { name: "返回原任务", exact: true }).click();
  await page
    .getByRole("heading", {
      name: "复测 · " + arrange.task.title.split(" · ")[1],
      exact: true,
    })
    .waitFor();
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log(
    "PASS real Worker: task detail -> exact review -> same session -> report after reload -> original task",
  );
} finally {
  await context.close();
  await browser.close();
  await f.close();
}
