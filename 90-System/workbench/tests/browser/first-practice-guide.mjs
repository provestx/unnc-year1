// Built app + real isolated Worker/D1/R2. All identities/files/model replies synthetic.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
import { officeSample } from "../fixtures/stage2-dataset.mjs";
const dir = process.env.GUIDE_EVIDENCE_DIR || "/tmp/unnc-dynamic-guide";
fs.mkdirSync(dir, { recursive: true });
test(
  "dynamic first practice: actual outcomes, interrupted recovery, failures, course/account scopes and exact report",
  { timeout: 180000 },
  async (t) => {
    const f = await startNativeFixture({
      usernames: ["provest", "guide_peer"],
      emptyAccounts: ["provest", "guide_peer"],
      questionCount: 2,
      learningDelayMs: 600,
    });
    t.after(() => f.close());
    const browser = await chromium.launch({
      executablePath: "/usr/bin/chromium",
      args: ["--no-sandbox"],
    });
    t.after(async () => {
      fs.writeFileSync(
        path.join(dir, "diagnostic.json"),
        JSON.stringify(
          {
            errors,
            dom: await page
              .evaluate(() =>
                [...document.querySelectorAll(".first-practice-guide")].map(
                  (el) => ({
                    html: el.outerHTML,
                    parents: [
                      ...(function* (n) {
                        while (n) {
                          yield n.tagName + "." + n.className;
                          n = n.parentElement;
                        }
                      })(el.parentElement),
                    ],
                    visible: el.getClientRects().length,
                    hidden: !!el.closest("[hidden],[inert]"),
                  }),
                ),
              )
              .catch(() => []),
          },
          null,
          2,
        ),
      );
      await browser.close();
    });
    const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
      }),
      page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [],
      external = [],
      posts = [],
      checks = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
    });
    await ctx.route("**/*", (r) =>
      new URL(r.request().url()).origin === f.url
        ? r.continue()
        : (external.push(r.request().url()), r.abort()),
    );
    const until = async (read) => {
      const end = Date.now() + 30000;
      while (Date.now() < end) {
        const v = await read();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw Error("Real guide state did not settle");
    };
    const api = async (suffix) => {
      const r = await f.api(
        ctx,
        "/api/local/v2/" + suffix,
        undefined,
        suffix === "materials/mine"
          ? { headers: { "X-Workbench-Material-Course": "1" } }
          : {},
      );
      assert.equal(r.status(), 200, await r.text());
      return r.json();
    };
    const guide = page.locator(".first-practice-guide");
    const step = async (n) =>
      until(
        async () => (await guide.getAttribute("data-guide-step")) === String(n),
      );
    const shots = async (name) => {
      for (const width of [375, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          name + " fits " + width,
        );
        await page.evaluate(() => scrollTo(0, 0));
        await page.screenshot({
          path: path.join(dir, `${name}-${width}.png`),
          fullPage: true,
          animations: "disabled",
        });
      }
      await page.setViewportSize({ width: 390, height: 844 });
    };
    await f.login(page, "provest");
    await step(1);
    await shots("01-empty-account");
    const before = posts.length;
    await guide.getByRole("button", { name: "暂停引导", exact: true }).click();
    await page
      .getByRole("button", { name: "恢复本轮引导", exact: true })
      .waitFor();
    await page.reload();
    const resume = page.getByRole("button", {
      name: "恢复本轮引导",
      exact: true,
    });
    await resume.waitFor();
    await resume.focus();
    await page.keyboard.press("Enter");
    await step(1);
    await guide.getByRole("button", { name: "前往课程", exact: true }).click();
    await page.locator('[data-first-practice="open-course"]').waitFor();
    await guide
      .getByRole("button", { name: "定位当前操作", exact: true })
      .click();
    assert.ok(
      await page
        .locator('[data-first-practice="open-course"]')
        .evaluate((el) => el === document.activeElement),
    );
    await page.locator('[data-first-practice="open-course"]').click();
    await page
      .locator('.course-create-dialog [data-first-practice="create-course"]')
      .waitFor();
    assert.equal(
      posts.length,
      before,
      "tutorial navigation never performs business writes",
    );
    await page
      .locator(".course-create-dialog")
      .getByLabel("课程名称", { exact: true })
      .fill("GUIDE_FIRST_COURSE");
    await page
      .locator(".course-create-dialog")
      .getByRole("button", { name: "创建课程", exact: true })
      .click();
    const course = await until(async () =>
      (await api("courses")).courses.find(
        (c) => c.name === "GUIDE_FIRST_COURSE",
      ),
    );
    await step(2);
    await shots("02-confirmed-course");
    checks.push(
      "fresh account starts on actual missing course; pause/refresh/keyboard resume and target focus create no business writes",
    );
    const upload = async (
      name,
      buffer,
      targetCourse = course.courseId,
      expectQueue = true,
    ) => {
      await page.getByRole("button", { name: "上传资料", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      const continueUpload = dialog.getByRole("button", {
        name: "继续上传资料",
        exact: true,
      });
      if (await continueUpload.isVisible()) await continueUpload.click();
      await dialog.locator("input[type=file]").setInputFiles({
        name,
        mimeType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer,
      });
      const courseSelect = dialog.getByRole("combobox", {
        name: "课程",
        exact: true,
      });
      if (await courseSelect.isVisible())
        await courseSelect.selectOption(targetCourse);
      else await dialog.locator(".intake-course-current").waitFor();
      const request = page.waitForRequest(
        (r) =>
          r.method() === "POST" &&
          new URL(r.url()).pathname === "/api/local/v2/intake/upload",
      );
      await dialog
        .getByRole("button", { name: "上传并加入队列", exact: true })
        .click();
      const sent = await request;
      assert.ok(
        sent
          .postData()
          .includes('name="courseId"\r\n\r\n' + targetCourse + "\r\n"),
        "upload inherits the actual current course",
      );
      const queueChoice = dialog.getByRole("button", {
        name: "进入处理队列页面",
        exact: true,
      });
      assert.equal(await queueChoice.isEnabled(), true);
      assert.equal(
        await dialog
          .getByRole("button", { name: "继续上传资料", exact: true })
          .isEnabled(),
        true,
      );
      if (!expectQueue) {
        await dialog
          .getByRole("heading", { name: "上传需要处理", exact: true })
          .waitFor();
        return null;
      }
      await queueChoice.click();
      await page.locator(".processing-queue").waitFor();
      const reference = new URL(page.url()).searchParams.get("intake");
      return reference?.startsWith("local:")
        ? until(() =>
            page.evaluate(
              (id) =>
                JSON.parse(
                  localStorage.getItem(`unnc:first-practice-guide:v2:${id}`),
                )?.intakeId,
              f.users.provest.id,
            ),
          )
        : reference;
    };
    await upload(
      "guide-invalid.docx",
      Buffer.from("synthetic invalid docx, deliberately not coursework"),
      course.courseId,
      false,
    );
    await step(2);
    await shots("03-upload-rejected");
    await page
      .getByRole("button", { name: "关闭上传卡片", exact: true })
      .click();
    await step(2);
    const intakeId = await upload(
      "guide-real-synthetic.docx",
      Buffer.from(officeSample("docx")),
    );
    const archived = await until(async () => {
      const item = (await api("intake/queue")).items.find(
        (i) => i.intakeId === intakeId,
      );
      return item?.state === "archived" && item;
    });
    await step(4);
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage))
        if (key.startsWith("unnc:device-result:")) localStorage.removeItem(key);
    });
    await page.reload();
    await step(4);
    await shots("04-archived-refreshed");
    const mid = archived.materialVersionId;
    assert.equal(
      await api("materials/initial-questions?materialVersionId=" + mid),
      null,
    );
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/materials/regenerate-questions")
        .length,
      0,
    );
    await page
      .locator(`[data-guide-intake="${intakeId}"]`)
      .getByRole("button", { name: "去生成回忆题", exact: true })
      .click();
    await step(4);
    await guide
      .getByRole("heading", { name: "生成这份资料的练习题", exact: true })
      .waitFor();
    await guide
      .getByRole("button", { name: "定位当前操作", exact: true })
      .click();
    assert.equal(
      await page
        .locator('[data-first-practice="generate-questions"]')
        .evaluate((el) => el === document.activeElement),
      true,
    );
    await page.getByRole("button", { name: "生成练习题", exact: true }).click();
    await page
      .getByRole("button", { name: "开始个人练习", exact: true })
      .waitFor({ timeout: 45000 });
    await guide
      .getByRole("heading", { name: "开始本轮练习", exact: true })
      .waitFor();
    await page
      .getByRole("button", { name: "开始个人练习", exact: true })
      .click();
    await page
      .getByRole("textbox", { name: "第 1 题作答", exact: true })
      .waitFor();
    await step(5);
    const sid = new URL(page.url()).searchParams.get("psid");
    const read = async () =>
      (await api("learning/session?sessionId=" + sid)).session;
    checks.push(
      "invalid upload is rejected and remains on upload step; confirmed archive skips completed prerequisites after processing-page refresh; generating and starting require explicit clicks",
    );
    // Inject a transport failure before the server receives this one save. No successful data is mocked.
    let failSave = true;
    await page.route("**/api/local/v2/learning/answer", async (r) => {
      if (failSave) {
        failSave = false;
        return r.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            contractVersion: "unnc-stage2-v1",
            error: { code: "UNAVAILABLE", retryable: true },
          }),
        });
      }
      return r.continue();
    });
    await page
      .getByRole("textbox", { name: "第 1 题作答", exact: true })
      .fill("GUIDE_SAVED_ORIGINAL_ONE");
    await page
      .getByRole("button", { name: "确认上次保存结果", exact: true })
      .waitFor();
    await step(5);
    await guide.getByText(/保存未成功|结果待确认/).waitFor();
    await shots("05-save-failed");
    await page
      .getByRole("button", { name: "确认上次保存结果", exact: true })
      .click();
    await until(async () =>
      (await read()).answers.some((a) => a.text === "GUIDE_SAVED_ORIGINAL_ONE"),
    );
    await page.reload();
    await step(5);
    assert.equal(
      await page
        .getByRole("textbox", { name: "第 1 题作答", exact: true })
        .inputValue(),
      "GUIDE_SAVED_ORIGINAL_ONE",
    );
    await guide
      .getByRole("button", { name: "跳过，自己操作", exact: true })
      .click();
    await page.reload();
    await resume.waitFor();
    await resume.click();
    await step(5);
    // Switching courses must drop the previous course's remembered session.
    await page.goto(f.url + "/courses");
    await page.locator('[data-first-practice="open-course"]').click();
    const create = page.locator(".course-create-dialog");
    await create
      .getByLabel("课程名称", { exact: true })
      .fill("GUIDE_SECOND_COURSE");
    await create.getByRole("button", { name: "创建课程", exact: true }).click();
    const second = await until(async () =>
      (await api("courses")).courses.find(
        (c) => c.name === "GUIDE_SECOND_COURSE",
      ),
    );
    await until(
      () => new URL(page.url()).searchParams.get("course") === second.courseId,
    );
    await step(2);
    const secondIntake = await upload(
      "guide-second-source.docx",
      Buffer.from(officeSample("docx")),
      second.courseId,
    );
    const secondResult = await until(async () => {
      const item = (await api("intake/queue")).items.find(
        (i) => i.intakeId === secondIntake,
      );
      return (
        ["archived", "needs_review", "failed", "unknown"].includes(
          item?.state,
        ) && item
      );
    });
    await step(secondResult.state === "archived" ? 4 : 3);
    await shots("09-second-course-actual-" + secondResult.state);
    checks.push(
      "second course processing kept its real outcome: " + secondResult.state,
    );
    // An additional existing source is fixture setup, not a substitute for the
    // first round above. Its real API-created record tests source switching.
    const otherSource = await f.seedLearning(ctx);
    await page.goto(
      f.url + "/practice/recall?mid=" + otherSource.materialVersionId,
    );
    await step(4);
    await guide
      .getByRole("heading", { name: "开始本轮练习", exact: true })
      .waitFor();
    assert.equal(new URL(page.url()).searchParams.get("psid"), null);
    assert.equal(
      new URL(page.url()).searchParams.get("mid"),
      otherSource.materialVersionId,
    );
    await page.goto(f.url + "/practice/recall?psid=" + sid);
    await page
      .getByRole("textbox", { name: "第 2 题作答", exact: true })
      .waitFor();
    await step(5);
    await page
      .getByRole("textbox", { name: "第 2 题作答", exact: true })
      .fill("GUIDE_SAVED_ORIGINAL_TWO");
    await until(async () =>
      (await read()).answers.some((a) => a.text === "GUIDE_SAVED_ORIGINAL_TWO"),
    );
    await step(6);
    await shots("06-confirmed-saves");
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/learning/grade").length,
      0,
      "guide never grades on user's behalf",
    );
    await guide
      .getByRole("button", { name: "定位当前操作", exact: true })
      .click();
    assert.equal(
      await page
        .getByRole("button", { name: "开始 AI 批改", exact: true })
        .evaluate((el) => el === document.activeElement),
      true,
    );
    await page
      .getByRole("button", { name: "开始 AI 批改", exact: true })
      .click();
    await page
      .getByRole("heading", { name: "批改报告", exact: true })
      .waitFor();
    await step(7);
    await guide
      .getByRole("heading", { name: "本轮报告已显示", exact: true })
      .waitFor({ timeout: 45000 });
    assert.equal(new URL(page.url()).pathname, "/practice/reports/" + sid);
    await page
      .locator(".grading-report-page")
      .getByText("GUIDE_SAVED_ORIGINAL_ONE", { exact: true })
      .waitFor();
    await shots("07-complete-report");
    await page.reload();
    await guide
      .getByRole("heading", { name: "本轮报告已显示", exact: true })
      .waitFor();
    // A completed old operation must not certify a later edited answer.
    await page.goto(f.url + "/practice/recall?psid=" + sid);
    await page
      .getByRole("textbox", { name: "第 1 题作答", exact: true })
      .fill("GUIDE_REVISED_AFTER_OLD_REPORT");
    await until(async () =>
      (await read()).answers.some(
        (a) => a.text === "GUIDE_REVISED_AFTER_OLD_REPORT",
      ),
    );
    await step(6);
    await page.goto(f.url + "/practice/reports/" + sid);
    await guide.getByText(/这是此前的批改/).waitFor();
    assert.equal(
      await guide
        .getByRole("button", { name: "结束引导", exact: true })
        .count(),
      0,
    );
    await shots("08-old-report-ungraded-edit");
    await guide
      .getByRole("button", { name: "返回本轮作答", exact: true })
      .click();
    await step(6);
    await page
      .getByRole("button", { name: "开始 AI 批改", exact: true })
      .click();
    await guide
      .getByRole("heading", { name: "本轮报告已显示", exact: true })
      .waitFor({ timeout: 45000 });
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/learning/grade").length,
      2,
    );
    checks.push(
      "editing a graded answer invalidates guide completion; old historical report cannot finish latest ungraded answers; explicit regrading is required",
    );
    await guide.getByRole("button", { name: "结束引导", exact: true }).click();
    await page.goto(f.url + "/today");
    await page.getByText("已完成一轮练习引导", { exact: true }).waitFor();
    assert.equal(await guide.count(), 0);
    const savedPref = await page.evaluate(() =>
      Object.fromEntries(
        Object.entries(localStorage).filter(([k]) =>
          k.startsWith("unnc:first-practice-guide:"),
        ),
      ),
    );
    assert.ok(!JSON.stringify(savedPref).includes("GUIDE_SAVED_ORIGINAL"));
    await f.login(page, "guide_peer");
    await step(1);
    assert.equal(
      await page.getByText("GUIDE_SAVED_ORIGINAL_ONE", { exact: true }).count(),
      0,
    );
    checks.push(
      "save failure cannot advance, retry confirms original answer, reload/skip/resume retains actual round; course switch clears old round, psid-only return binds actual source; only explicit grading leads to exact completed report; done stays dismissed and accounts are isolated",
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    fs.writeFileSync(
      path.join(dir, "results.json"),
      JSON.stringify(
        {
          checks,
          posts,
          errors,
          external,
          widths: [375, 390, 1280],
          courseId: course.courseId,
          materialId: mid,
          sessionId: sid,
        },
        null,
        2,
      ),
    );
  },
);
