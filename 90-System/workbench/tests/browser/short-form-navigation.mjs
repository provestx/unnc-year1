// Actual built app/Worker. Only injected failures are unsent local HTTP errors;
// successful retries go through the real synthetic account's D1/R2 services.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const dir =
  process.env.SHORT_FORM_NAV_EVIDENCE_DIR || "/tmp/unnc-short-form-navigation";
fs.mkdirSync(dir, { recursive: true });
test(
  "short forms retain unknown operations across real Back and release navigation after confirmed retry",
  { timeout: 120000 },
  async (t) => {
    const f = await startNativeFixture({
      usernames: ["provest"],
      emptyAccounts: ["provest"],
    });
    t.after(() => f.close());
    const browser = await chromium.launch({
      executablePath: "/usr/bin/chromium",
      args: ["--no-sandbox"],
    });
    t.after(async () => {
      fs.writeFileSync(
        dir + "/last-state.json",
        JSON.stringify(
          {
            url: page.url(),
            errors,
            dialogs,
            courseOps,
            nameOps,
            notices: await page
              .locator(".sync-warning")
              .allTextContents()
              .catch(() => []),
          },
          null,
          2,
        ),
      );
      await browser.close();
    });
    const context = await browser.newContext({
        viewport: { width: 375, height: 844 },
      }),
      page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [],
      external = [],
      dialogs = [],
      courseOps = [],
      nameOps = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", async (d) => {
      dialogs.push(d.message());
      await d.dismiss();
    });
    await context.route("**/*", (r) =>
      new URL(r.request().url()).origin === f.url
        ? r.continue()
        : (external.push(r.request().url()), r.abort()),
    );
    await f.login(page, "provest");
    const source = await f.seedLearning(context);
    const ownResponse = await f.api(
      context,
      "/api/local/v2/materials/mine",
      undefined,
      { headers: { "X-Workbench-Material-Course": "1" } },
    );
    const own = (await ownResponse.json()).materials.find(
      (m) => m.materialVersionId === source.materialVersionId,
    );
    await page.goto(f.url + "/today");
    await page.getByRole("button", { name: "暂停引导", exact: true }).click();
    await page
      .getByRole("button", { name: "选择课程资料", exact: true })
      .click();
    await page.locator('[data-first-practice="open-course"]').click();
    const courseCard = page.locator(".course-create-dialog");
    await courseCard
      .getByLabel("课程名称", { exact: true })
      .fill("PENDING_NAV_COURSE");
    let failCourse = true;
    await page.route("**/api/local/v2/courses", async (r) => {
      if (r.request().method() !== "POST") return r.continue();
      courseOps.push(r.request().postDataJSON().operationId);
      if (failCourse) {
        failCourse = false;
        return r.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "UNAVAILABLE" } }),
        });
      }
      return r.continue();
    });
    await courseCard
      .getByRole("button", { name: "创建课程", exact: true })
      .click();
    await courseCard.getByText(/网络不稳定，请点击“重试”以完成创建/).waitFor();
    await page.goBack();
    await page.waitForURL((u) => u.pathname === "/courses");
    await courseCard.waitFor();
    assert.equal(
      await courseCard.getByLabel("课程名称", { exact: true }).inputValue(),
      "PENDING_NAV_COURSE",
    );
    assert.deepEqual(dialogs, []);
    await page.screenshot({
      path: dir + "/course-back-blocked-375.png",
      fullPage: true,
    });
    await courseCard
      .getByRole("button", { name: "重试", exact: true })
      .click();
    await courseCard.waitFor({ state: "hidden" });
    await page.waitForURL((u) => Boolean(u.searchParams.get("course")));
    const createdCourse = new URL(page.url()).searchParams.get("course");
    assert.equal(courseOps.length, 2);
    assert.equal(courseOps[0], courseOps[1]);
    await page.locator(".course-picker-disclosure > summary").click();
    await page
      .locator(`.course-picker-card[data-course-id="${own.courseId}"]`)
      .click();
    await page
      .getByRole("button", { name: source.filename, exact: true })
      .click();
    const material = page.locator("dialog.material-actions-card");
    await material
      .getByRole("button", { name: "编辑资料名称", exact: true })
      .click();
    const name = page.locator(".material-name-popover");
    await name
      .getByLabel("资料显示名称", { exact: true })
      .fill("PENDING_NAV_RENAMED");
    let failName = true;
    await page.route("**/api/local/v2/materials/name", async (r) => {
      if (r.request().method() !== "POST") return r.continue();
      nameOps.push(r.request().postDataJSON().operationId);
      if (failName) {
        failName = false;
        return r.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "UNAVAILABLE" } }),
        });
      }
      return r.continue();
    });
    await name.getByRole("button", { name: "保存名称", exact: true }).click();
    await name.getByText(/保存结果尚未核对/).waitFor();
    await page.goBack();
    await page.waitForURL(
      (u) =>
        u.searchParams.get("course") === own.courseId &&
        u.searchParams.get("mid") === source.materialVersionId,
    );
    await name.waitFor();
    assert.equal(
      new URL(page.url()).searchParams.get("mid"),
      source.materialVersionId,
    );
    assert.deepEqual(dialogs, []);
    assert.equal(
      await name.getByLabel("资料显示名称", { exact: true }).inputValue(),
      "PENDING_NAV_RENAMED",
    );
    await page.screenshot({
      path: dir + "/rename-back-blocked-375.png",
      fullPage: true,
    });
    await name
      .getByRole("button", { name: "核对并重试本次保存", exact: true })
      .click();
    await name.waitFor({ state: "hidden" });
    assert.equal(nameOps.length, 2);
    assert.equal(nameOps[0], nameOps[1]);
    await material
      .getByRole("heading", { name: "PENDING_NAV_RENAMED", exact: true })
      .waitFor();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await page.goBack();
    await page.waitForURL(
      (u) =>
        u.searchParams.get("course") === own.courseId &&
        !u.searchParams.get("mid"),
    );
    await material.waitFor({ state: "hidden" });
    await page.goBack();
    await page.waitForURL(
      (u) => u.searchParams.get("course") === createdCourse,
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    fs.writeFileSync(
      dir + "/results.json",
      JSON.stringify(
        {
          checks: [
            "unknown create Back blocked; exact operation ID retry confirms course and navigates",
            "unknown rename Back blocked with source and popover retained; exact operation ID retry confirms name, then Back succeeds",
          ],
          errors,
          external,
          dialogs,
          courseOps,
          nameOps,
        },
        null,
        2,
      ),
    );
  },
);
