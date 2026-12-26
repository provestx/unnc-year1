// Real local Worker, D1, R2 and browser; synthetic data, no external AI.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { launchBrowser, localPage } from "../ui120-engine.mjs";
import { startNativeFixture } from "./native-fixture.mjs";
const f = await startNativeFixture({
  usernames: ["native_alice"],
  questionCount: 2,
  reviewSuggestions: true,
});
const browser = await launchBrowser();
const page = await localPage(browser, {
  viewport: { width: 1280, height: 900 },
});
const context = page.context();
const errors = [],
  external = [];
page.on("pageerror", (error) => errors.push(error.message));
await context.route("**/*", (route) => {
  if (new URL(route.request().url()).origin === f.url) return route.continue();
  external.push(new URL(route.request().url()).origin);
  return route.abort();
});
// Session and review data may revalidate after first paint. A hard navigation
// while these requests are open reports a cancelled load in WebKit.
const pendingReads = new Set();
let lastRead = 0;
page.on("request", (request) => {
  if (new URL(request.url()).pathname.startsWith("/api/local/v2/learning/"))
    pendingReads.add(request);
});
function finished(request) {
  if (pendingReads.delete(request)) lastRead = Date.now();
}
page.on("requestfinished", finished);
page.on("requestfailed", finished);
async function waitForReads() {
  const deadline = Date.now() + 15000;
  lastRead = Date.now();
  while (pendingReads.size || Date.now() - lastRead < 1000) {
    assert.ok(Date.now() < deadline, "Learning reads did not settle");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
const api = async (route, body) => {
  const result = await f.api(context, "/api/local/v2/" + route, body);
  assert.equal(result.status(), 200, await result.text());
  return result.json();
};
async function checkMobileLayout(selector, expectStart = false) {
  const original = page.viewportSize();
  const target = page.locator(selector);
  await target.waitFor();
  for (const [width, height] of [
    [320, 568],
    [375, 667],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready);
    if (expectStart) {
      const start = page.getByRole("button", { name: "开始复习", exact: true });
      await start.waitFor();
      const visible = await start.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        return (
          rect.height >= 44 &&
          [rect.top + 2, rect.bottom - 2].every((y) =>
            button.contains(document.elementFromPoint(x, y)),
          )
        );
      });
      assert.ok(visible, "Review start visible without scrolling at " + width);
    }
    const layout = await target.evaluate((el) => {
      const bounds = el.getBoundingClientRect();
      const links = [...el.querySelectorAll("button, a")];
      return {
        pageWidth: document.documentElement.scrollWidth,
        right: bounds.right,
        overflow: el.scrollWidth - el.clientWidth,
        usable:
          links.length > 0 &&
          links.every((link) => {
            const area = link.getBoundingClientRect();
            return (
              area.left >= bounds.left - 1 &&
              area.right <= bounds.right + 1 &&
              area.height >= 44
            );
          }),
      };
    });
    assert.ok(
      layout.pageWidth <= width && layout.right <= width,
      JSON.stringify(layout),
    );
    assert.ok(layout.overflow <= 1 && layout.usable, JSON.stringify(layout));
  }
  await page.setViewportSize(original);
}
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
  await waitForReads();
  await page.goto(f.url + "/tasks");
  await page
    .locator(".task-center-title")
    .filter({ hasText: arrange.task.title })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "取消安排", exact: true })
    .waitFor();
  await checkMobileLayout(".task-quick-detail > .task-card-actions", true);
  await waitForReads();
  await page.goto(f.url + "/tasks/" + taskId);
  await page
    .getByRole("heading", {
      name: "复测 · " + arrange.task.title.split(" · ")[1],
      exact: true,
    })
    .waitFor();
  await checkMobileLayout(".task-detail-summary .task-source-item", true);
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
      .getByRole("region", { name: "间隔复测作答页" })
      .getByLabel("第 1 题作答", { exact: true })
      .waitFor();
    await page
      .getByRole("region", { name: "间隔复测作答页" })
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
  await waitForReads();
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
  async function openReport(action) {
    const projection = page.waitForEvent("requestfinished", (request) => {
      const url = new URL(request.url());
      return (
        url.pathname === "/api/local/v2/learning/review-results" &&
        url.searchParams.get("sessionId") === second.sessionId
      );
    });
    const [request] = await Promise.all([projection, action()]);
    const review = await request.response();
    assert.equal(review?.status(), 200);
    await page.locator("[data-report-phase=complete]").waitFor();
    await page
      .locator('.grading-report-page .review-schedule:not([aria-busy="true"])')
      .waitFor();
    await waitForReads();
  }
  await openReport(() =>
    page.getByRole("button", { name: "开始 AI 批改", exact: true }).click(),
  );
  await openReport(() => page.reload());
  await page.getByRole("button", { name: "返回原任务", exact: true }).click();
  await page
    .getByRole("heading", {
      name: "复测 · " + arrange.task.title.split(" · ")[1],
      exact: true,
    })
    .waitFor();
  const displayName =
    "Accounting and Finance · 会计实务与财务报表分析 · " +
    "UnbrokenLectureNotesForAdvancedAccountingAndFinance2026InternationalExamplesAndSummariesWithAppendix.docx";
  await page.getByRole("link", { name: "查看本次复习的原答与报告" }).waitFor();
  await api("materials/name", {
    operationId: randomUUID(),
    materialVersionId: source.materialVersionId,
    expectedRevision: null,
    displayName,
  });
  await waitForReads();
  await page.reload();
  await page
    .getByRole("heading", { name: "复测 · " + displayName, exact: true })
    .waitFor();
  await page
    .locator(".task-detail-summary a")
    .filter({ hasText: displayName })
    .first()
    .waitFor();
  await checkMobileLayout(".task-detail-summary .task-source-item");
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
