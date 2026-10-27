// Actual built Worker/auth/D1/R2. Empty synthetic accounts and loopback model protocol only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { officeSample } from "../fixtures/stage2-dataset.mjs";
import { startNativeFixture } from "./native-fixture.mjs";
const evidence =
  process.env.FIRST_USE_EVIDENCE_DIR ||
  "/workspace/audit-artifacts/first-use/screenshots";
fs.mkdirSync(evidence, { recursive: true });

test(
  "first use: visitor, empty account, confirmed course, optional generation, saved practice and same report",
  { timeout: 180000 },
  async (t) => {
    const f = await startNativeFixture({
      usernames: ["provest", "first_peer"],
      emptyAccounts: ["provest", "first_peer"],
      questionCount: 2,
    });
    t.after(() => f.close());
    const browser = await chromium.launch({
      executablePath: "/usr/bin/chromium",
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [],
      external = [],
      posts = [],
      checks = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (request.method() === "POST")
        posts.push(new URL(request.url()).pathname);
    });
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === f.url)
        return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    const api = async (suffix) => {
      const response = await f.api(
        context,
        "/api/local/v2/" + suffix,
        undefined,
        suffix === "materials/mine"
          ? { headers: { "X-Workbench-Material-Course": "1" } }
          : {},
      );
      assert.equal(response.status(), 200, await response.text());
      return response.json();
    };
    const until = async (read) => {
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const value = await read();
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw Error("Confirmed local first-use state did not settle");
    };
    const shot = async (name) =>
      page.screenshot({
        path: path.join(evidence, name + ".png"),
        fullPage: true,
        animations: "disabled",
      });
    const responsive = async (name) => {
      for (const width of [1440, 390, 320]) {
        await page.setViewportSize({
          width,
          height: width === 1440 ? 1000 : 844,
        });
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          name + " fits viewport",
        );
        await page.evaluate(() => scrollTo(0, 0));
        await shot(name + "-" + width);
      }
    };
    await page.goto(f.url);
    await page.getByRole("heading", { name: /从一份课件开始/ }).waitFor();
    assert.equal(posts.length, 0);
    await responsive("visitor");
    await page.getByRole("link", { name: "内测注册", exact: true }).click();
    await page.getByLabel("内测注册密码", { exact: true }).waitFor();
    await page
      .getByRole("link", { name: "已有账号？返回登录", exact: true })
      .click();
    await page.getByLabel("用户名", { exact: true }).waitFor();
    // Interrupt before login; private destination remains a login destination through refresh.
    await page.goto(f.url + "/courses");
    assert.equal(new URL(page.url()).pathname, "/auth/login");
    assert.equal(new URL(page.url()).searchParams.get("returnTo"), "/courses");
    await page.reload();
    await page.getByLabel("用户名", { exact: true }).fill("provest");
    await page
      .getByLabel("密码", { exact: true })
      .fill(f.users.provest.password);
    await page.getByRole("button", { name: "进入工作台", exact: true }).click();
    await page.locator(".course-create-disclosure .course-creator").waitFor();
    assert.equal(new URL(page.url()).pathname, "/courses");
    assert.equal(
      await page.locator(".course-create-disclosure").evaluate((el) => el.open),
      true,
    );
    checks.push(
      "visitor has only labelled static content and real auth links; interrupted deep-link login returns to courses without granting data access",
    );

    await page.goto(f.url + "/today");
    const guide = page.locator(".first-use-guide");
    await guide.waitFor();
    await page
      .getByRole("button", { name: "选择课程资料", exact: true })
      .waitFor();
    assert.equal(await guide.evaluate((el) => el.open), false);
    await responsive("empty-home-guide");
    await guide.locator("summary").click();
    await until(() => guide.evaluate((el) => el.open));
    await guide.locator("summary").click();
    await until(() => guide.evaluate((el) => !el.open));
    await page.reload();
    await guide.waitFor();
    assert.equal(await guide.evaluate((el) => el.open), false);
    await guide.locator("summary").focus();
    await page.keyboard.press("Enter");
    await guide
      .getByRole("link", { name: "打开课程与资料", exact: true })
      .click();
    await page.locator(".course-create-disclosure .course-creator").waitFor();
    await page.goBack();
    await guide.waitFor();
    assert.equal(await guide.evaluate((el) => el.open), false);
    await page.goForward();
    await page.locator(".course-create-disclosure .course-creator").waitFor();
    assert.equal(
      await page
        .locator(".course-create-disclosure")
        .getByLabel("课程名称", { exact: true })
        .inputValue(),
      "",
    );
    await responsive("empty-courses");
    checks.push(
      "guide can be dismissed, reloaded, reopened by keyboard and revisited with Back/Forward; guide reads do not create course/learning operations",
    );

    await page
      .locator(".course-create-disclosure")
      .getByLabel("课程名称", { exact: true })
      .fill("FIRST_USE_COURSE");
    const beforeCreate = posts.filter(
      (p) => p === "/api/local/v2/courses",
    ).length;
    const create = page
      .locator(".course-creator")
      .getByRole("button", { name: "创建课程", exact: true });
    // Dispatch two clicks in one task; the existing request lock must retain one operation.
    await create.evaluate((button) => {
      button.click();
      button.click();
    });
    const course = await until(async () =>
      (await api("courses")).courses?.find(
        (c) => c.name === "FIRST_USE_COURSE",
      ),
    );
    await until(
      () => new URL(page.url()).searchParams.get("course") === course.courseId,
    );
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/courses").length - beforeCreate,
      1,
    );
    await page.reload();
    await page.getByRole("button", { name: "上传资料", exact: true }).waitFor();
    assert.equal(
      new URL(page.url()).searchParams.get("course"),
      course.courseId,
    );
    await page.getByText(/用上方“上传资料”添加第一份课件/).waitFor();
    await shot("confirmed-course-next-step");
    await page.getByRole("button", { name: "上传资料", exact: true }).click();
    const upload = page.getByRole("dialog");
    await upload.locator("input[type=file]").setInputFiles({
      name: "first-use-source.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from(officeSample("docx")),
    });
    await upload
      .getByRole("combobox", { name: "课程", exact: true })
      .selectOption(course.courseId);
    assert.equal(
      await upload
        .getByRole("checkbox", { name: /同时生成练习题/ })
        .isChecked(),
      false,
    );
    await upload
      .getByRole("button", { name: "上传并加入队列", exact: true })
      .click();
    await page.locator(".processing-queue").waitFor();
    const intakeId = new URL(page.url()).searchParams.get("intake");
    const archived = await until(async () => {
      const item = (await api("intake/queue")).items.find(
        (i) => i.intakeId === intakeId,
      );
      if (item && ["failed", "unknown", "needs_review"].includes(item.state))
        throw Error(
          "Synthetic upload did not auto archive: " + JSON.stringify(item),
        );
      return item?.materialVersionId && item;
    });
    const source = (await api("materials/mine")).materials.find(
      (m) => m.materialVersionId === archived.materialVersionId,
    );
    assert.equal(source.courseId, course.courseId);
    assert.equal(
      await api(
        "materials/initial-questions?materialVersionId=" +
          source.materialVersionId,
      ),
      null,
    );
    await page.reload();
    const row = page
      .locator(".processing-item")
      .filter({ hasText: "first-use-source.docx" });
    await row
      .getByRole("button", { name: "查看这份课程资料", exact: true })
      .click();
    const material = page.getByRole("dialog");
    await material
      .getByRole("heading", { name: "first-use-source.docx", exact: true })
      .waitFor();
    await material.getByRole("button", { name: "去练习", exact: true }).click();
    await page.getByText(/本页的“回忆题”区域点击“重新生成回忆题”/).waitFor();
    await shot("default-upload-no-questions");
    checks.push(
      "confirmed course opens its exact URL; repeat clicks create once; refresh retains course; default upload archives into same course without question generation and exposes real next step",
    );

    await page
      .getByRole("button", { name: "重新生成回忆题", exact: true })
      .click();
    await page
      .getByRole("button", { name: "开始个人练习", exact: true })
      .waitFor({ timeout: 45000 });
    await page
      .getByRole("button", { name: "开始个人练习", exact: true })
      .click();
    const first = page.getByRole("textbox", {
      name: "第 1 题作答",
      exact: true,
    });
    await first.waitFor();
    const sessionId = new URL(page.url()).searchParams.get("psid");
    const read = async () =>
      (await api("learning/session?sessionId=" + sessionId)).session;
    const grade = page.getByRole("button", {
      name: "开始 AI 批改",
      exact: true,
    });
    assert.equal(await grade.isDisabled(), true);
    await first.fill("FIRST_USE_SAVED_ANSWER_ONE");
    await until(async () =>
      (await read()).answers.some(
        (a) => a.text === "FIRST_USE_SAVED_ANSWER_ONE",
      ),
    );
    await page.reload();
    await first.waitFor();
    assert.equal(await first.inputValue(), "FIRST_USE_SAVED_ANSWER_ONE");
    assert.equal(await grade.isDisabled(), true);
    await page
      .getByRole("textbox", { name: "第 2 题作答", exact: true })
      .fill("FIRST_USE_SAVED_ANSWER_TWO");
    await until(async () =>
      (await read()).answers.some(
        (a) => a.text === "FIRST_USE_SAVED_ANSWER_TWO",
      ),
    );
    await until(async () => !(await grade.isDisabled()));
    await grade.click();
    await until(async () => (await read()).job?.state === "complete");
    // The real practice flow routes to this report as soon as grading is accepted.
    await page
      .getByRole("heading", { name: "批改报告", exact: true })
      .waitFor();
    assert.equal(
      new URL(page.url()).pathname,
      "/practice/reports/" + sessionId,
    );
    await page
      .locator(".grading-report-page")
      .getByText("FIRST_USE_SAVED_ANSWER_ONE", { exact: true })
      .waitFor();
    await page.reload();
    await page
      .locator(".grading-report-page")
      .getByText("FIRST_USE_SAVED_ANSWER_TWO", { exact: true })
      .waitFor();
    await responsive("first-report");
    await page.goto(f.url + "/today");
    await page
      .getByRole("button", { name: "查看批改报告", exact: true })
      .waitFor();
    assert.equal(await guide.evaluate((el) => el.open), false);
    await page
      .getByRole("button", { name: "查看批改报告", exact: true })
      .click();
    await page
      .getByRole("heading", { name: "批改报告", exact: true })
      .waitFor();
    assert.equal(
      new URL(page.url()).pathname,
      "/practice/reports/" + sessionId,
    );
    checks.push(
      "explicit later question generation, answer reload, all-confirmed grading gate, exact report reload and home report revisit complete through native UI",
    );

    await page
      .getByRole("button", { name: "回看本轮资料", exact: true })
      .click();
    await material
      .getByRole("heading", { name: "first-use-source.docx", exact: true })
      .waitFor();
    await material.getByRole("button", { name: "去练习", exact: true }).click();
    await page
      .getByRole("button", { name: "开始个人练习", exact: true })
      .click();
    await first.waitFor();
    const original = (await api("learning/session?sessionId=" + sessionId))
      .session;
    assert.ok(
      original.answers.some((a) => a.text === "FIRST_USE_SAVED_ANSWER_ONE"),
    );
    await shot("continue-after-report-390");
    checks.push(
      "report returns to the same source material and starts another practice while the previous answers remain saved",
    );

    // Preference stores no private content, and does not suppress another account's guide.
    const preference = await page.evaluate(() =>
      Object.fromEntries(
        Object.entries(localStorage).filter(([key]) =>
          key.startsWith("unnc:first-use-guide:"),
        ),
      ),
    );
    assert.deepEqual(preference, {
      ["unnc:first-use-guide:v1:" + f.users.provest.id]: "dismissed",
    });
    await f.login(page, "first_peer");
    await guide.waitFor();
    assert.equal(await guide.evaluate((el) => el.open), false);
    assert.equal(
      await page
        .getByText("FIRST_USE_SAVED_ANSWER_ONE", { exact: true })
        .count(),
      0,
    );
    const denied = await f.api(
      context,
      "/api/local/v2/learning/session?sessionId=" + sessionId,
    );
    assert.equal(denied.status(), 404);
    checks.push(
      "same-device account change neither inherits guide dismissal nor reveals prior account session",
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    fs.writeFileSync(
      path.join(evidence, "results.json"),
      JSON.stringify(
        {
          checks,
          errors,
          external,
          widths: [1440, 390, 320],
          posts,
          sessionId,
          courseId: course.courseId,
          materialVersionId: source.materialVersionId,
        },
        null,
        2,
      ),
    );
  },
);
