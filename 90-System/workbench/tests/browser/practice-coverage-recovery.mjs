// Built workbench with disposable, same-origin D1 and a synthetic provider.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const owner = "practice_retry";
const f = await startNativeFixture({
  usernames: [owner],
  emptyAccounts: [owner],
  exams: true,
  questionCount: 7,
  reviewSuggestions: true,
});
let browser;
let page;
const evidence = process.env.BROWSER_EVIDENCE_DIR || f.temp;
const button = (name) =>
  page.getByRole("button", { name, exact: typeof name === "string" }).first();
const field = (name) => page.getByLabel(name, { exact: true }).first();
const answer = (n) => field("第 " + n + " 题作答");
const shot = async (name) => {
  fs.mkdirSync(evidence, { recursive: true });
  await page.screenshot({
    path: path.join(evidence, name + ".png"),
    animations: "disabled",
  });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
};
try {
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [],
    posts = [],
    checks = [];
  let failSave = false;
  let loseGrade = false;
  let coverageFailure = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== f.url) return route.abort();
    if (url.searchParams.has("coverage")) {
      checks.push(url);
      if (coverageFailure)
        return route.fulfill({ status: coverageFailure, json: {} });
    }
    if (request.method() === "POST") {
      const action = url.pathname.split("/").at(-1);
      if (["grade", "answer", "open", "exams"].includes(action)) {
        posts.push({ action, body: request.postDataJSON() });
      }
      if (action === "answer" && failSave) {
        failSave = false;
        return route.fulfill({ status: 503, json: { error: "UNAVAILABLE" } });
      }
      if (action === "grade" && loseGrade) {
        loseGrade = false;
        const response = await route.fetch();
        assert.ok(response.ok());
        return route.abort();
      }
    }
    return route.continue();
  });
  const sent = (name) => posts.filter((post) => post.action === name);
  await f.login(page, owner);
  if (await button("暂停引导").isVisible()) await button("暂停引导").click();
  const seed = await f.seedLearning(context);
  const prepare = () =>
    page.goto(f.url + "/practice/recall?mid=" + seed.materialVersionId);
  const start = () => button("开始作答 · 3 题").click();
  const grade = () => button("开始 AI 批改").click();
  const readyToResume = () =>
    page
      .locator(".recall-answer-page:not([data-unconfirmed]) textarea:enabled")
      .first()
      .waitFor();
  const saved = () =>
    page
      .locator(".practice-save-feedback-message")
      .filter({
        hasText: "作答已自动保存并确认",
      })
      .waitFor();
  await prepare();
  await start();
  await answer(1).fill("Synthetic first answer");
  await saved();
  failSave = true;
  await answer(2).fill("Synthetic second answer");
  await button("核对本次保存").waitFor();
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await shot("recovery-save-bottom");
  await button("核对本次保存").click();
  await saved();
  assert.deepEqual(sent("answer")[1].body, sent("answer")[2].body);
  await button("第 3 题选择不会").click();
  await page.getByText("已保存：不会", { exact: true }).waitFor();
  loseGrade = true;
  await grade();
  await button("查询本次批改").waitFor();
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await shot("recovery-grade-bottom");
  assert.equal(await page.getByText(/上次保存结果待确认/).count(), 0);
  await page.getByRole("link", { name: "查看本轮结果" }).click();
  await page
    .getByText(/已批改\s*2\s*\/\s*3\s*题/)
    .first()
    .waitFor();
  await button("继续本轮作答").click();
  await readyToResume();
  assert.equal(await answer(1).inputValue(), "Synthetic first answer");
  assert.equal(await answer(2).isEditable(), true);
  assert.equal(sent("grade").length, 1);
  await shot("recovery-grade-return");
  console.log(
    "PASS confirmed save under the same ID and reconciled a lost grade by GET",
  );

  await prepare();
  await start();
  await answer(1).fill("First in partial round");
  await saved();
  const partial = new URL(page.url()).searchParams.get("psid");
  assert.ok(partial);
  await grade();
  await page
    .getByText(/已批改\s*1\s*\/\s*3\s*题/)
    .first()
    .waitFor();
  await button("练习记录").click();
  await button(/^待继续\s*1$/).waitFor();
  await button(/^需核对\s*0$/).waitFor();
  await button(/^已批改\s*1$/).waitFor();
  await button(/^待继续/).click();
  const card = page.locator(".learning-history-card:visible");
  await card.getByText("未作答 2 题").waitFor();
  assert.equal(await card.count(), 1);
  await shot("partial-history-resume");
  await card.getByRole("button", { name: "继续作答" }).scrollIntoViewIfNeeded();
  await shot("partial-history-action");
  await card.getByRole("button", { name: "继续作答" }).click();
  await page.waitForURL((url) => url.searchParams.get("psid") === partial);
  await readyToResume();
  assert.equal(await answer(1).inputValue(), "First in partial round");
  assert.equal(await answer(2).isEditable(), true);
  await prepare();
  await button("继续上次作答").waitFor();
  await shot("partial-preparation");
  await button("继续上次作答").click();
  await page.waitForURL((url) => url.searchParams.get("psid") === partial);
  assert.equal(sent("open").length, 2);
  assert.equal(sent("grade").length, 2);
  assert.equal(checks.length, 0);
  console.log(
    "PASS partial grades and don't-know results have separate history actions",
  );

  await page.goto(f.url + "/courses/monitor");
  coverageFailure = 403;
  await button(/检测 · 未完成 · 3\/7/).click();
  await page.getByText(/暂时无法核对这份资料的访问权限/).waitFor();
  assert.equal(
    await page.locator(".learning-question-picker:visible").count(),
    0,
  );
  coverageFailure = 503;
  await button("重试读取检测进度").click();
  await page.getByText(/检测进度暂未读到/).waitFor();
  assert.equal(
    await page.locator(".learning-question-picker input:checked").count(),
    0,
  );
  assert.equal(await button("开始初次练习").isDisabled(), true);
  await shot("diagnostic-retry");
  coverageFailure = 0;
  await button("重试读取检测进度").click();
  await page.getByText(/已检测 3\/7 题 · 剩余 4 题/).waitFor();
  const selected = () =>
    page
      .locator(".learning-question-picker input")
      .evaluateAll((fields) =>
        fields.flatMap((item, i) => (item.checked ? [i + 1] : [])),
      );
  assert.deepEqual(await selected(), [2, 4, 6]);
  await shot("diagnostic-next-three");
  await button("开始初次练习").click();
  for (const n of [1, 2, 3]) await answer(n).fill("Diagnostic answer " + n);
  await grade();
  await page
    .getByText(/已批改\s*3\s*\/\s*3\s*题/)
    .first()
    .waitFor();
  await button("查看此资料的掌握情况").click();
  await button(/检测 · 未完成 · 6\/7/).waitFor();
  await shot("diagnostic-progress");
  await button(/检测 · 未完成 · 6\/7/).click();
  await page.getByText(/已检测 6\/7 题 · 剩余 1 题/).waitFor();
  assert.deepEqual(await selected(), [7]);
  await shot("diagnostic-last-question");
  await button("自选题目").click();
  await page.locator(".learning-question-picker input").first().check();
  assert.deepEqual(await selected(), [1]);
  assert.equal(sent("grade").length, 3);
  console.log(
    "PASS diagnostic coverage 3/7 to 6/7 with the last question selected",
  );

  await page.goto(f.url + "/exams");
  await page.getByText(seed.filename, { exact: true }).first().click();
  await button("自定义").click();
  await button("分析所选资料").click();
  await field("时长（分钟）").fill("43");
  await field("套数").fill("3");
  await field("题型名称").fill("我的选择题");
  const examPosts = sent("exams").length;
  await button("今天").click();
  await button("备考 · 讲义与模拟卷").click();
  await button("沿用上次分析").click();
  await field("时长（分钟）").waitFor();
  assert.equal(await field("时长（分钟）").inputValue(), "43");
  assert.equal(await field("套数").inputValue(), "3");
  assert.equal(await field("题型名称").inputValue(), "我的选择题");
  await field("时长（分钟）").evaluate((el) =>
    el.scrollIntoView({ block: "center" }),
  );
  await shot("exam-return-retained");
  assert.equal(
    await page.evaluate(() =>
      [sessionStorage, localStorage].some((storage) =>
        Object.values(storage).some((value) => value.includes("我的选择题")),
      ),
    ),
    false,
  );
  await page.reload();
  await button("沿用上次分析").click();
  assert.notEqual(await field("题型名称").inputValue(), "我的选择题");
  assert.equal(sent("exams").length, examPosts);
  assert.deepEqual(errors, []);
  console.log(
    "PASS exam edits survive navigation only in page memory without resubmission",
  );
} catch (error) {
  if (page) {
    await shot("practice-failure");
    console.error((await page.locator("body").innerText()).slice(0, 1100));
  }
  throw error;
} finally {
  await browser?.close();
  await f.close();
}
