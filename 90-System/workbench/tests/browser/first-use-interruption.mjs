// Supplementary exact-candidate local integration check; no product edits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
import { officeSample } from "../fixtures/stage2-dataset.mjs";
import fs from "node:fs";
const evidence =
  process.env.FIRST_USE_CLOSURE_EVIDENCE_DIR ||
  "/workspace/audit-artifacts/first-use-closure";
fs.mkdirSync(evidence + "/screenshots", { recursive: true });
test(
  "interrupted first course keeps original unknown operation; cancelled navigation and upload close retain drafts; repeat upload dispatches once",
  { timeout: 90000 },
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
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [],
      external = [],
      creates = [],
      uploads = [],
      dialogs = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("dialog", async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.dismiss();
    });
    let loseFirstReceipt = true;
    await context.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin !== f.url) {
        external.push(request.url());
        return route.abort();
      }
      if (
        request.method() === "POST" &&
        url.pathname === "/api/local/v2/courses"
      ) {
        creates.push(request.postDataJSON());
        if (loseFirstReceipt) {
          loseFirstReceipt = false;
          const response = await route.fetch();
          assert.equal(response.status(), 200, await response.text());
          return route.abort("failed"); // Server committed; only the browser receipt is lost.
        }
      }
      if (
        request.method() === "POST" &&
        url.pathname === "/api/local/v2/intake/upload"
      )
        uploads.push(request.postDataBuffer().toString("utf8"));
      return route.continue();
    });
    const read = async (suffix) => {
      const response = await f.api(context, "/api/local/v2/" + suffix);
      assert.equal(response.status(), 200, await response.text());
      return response.json();
    };
    const until = async (check) => {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const value = await check();
        if (value) return value;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw Error("Supplementary confirmed local state did not settle");
    };
    await f.login(page, "provest");
    await page.goto(f.url + "/courses");
    const disclosure = page.locator(".course-create-disclosure");
    const name = disclosure.getByLabel("课程名称", { exact: true });
    await name.fill("FIRST_UNKNOWN_COURSE");
    await disclosure
      .getByRole("button", { name: "创建课程", exact: true })
      .click();
    await disclosure.getByText(/网络不稳定，请点击“重试”以完成创建/).waitFor();
    const courses = (await read("courses")).courses;
    const course = courses.find((item) => item.name === "FIRST_UNKNOWN_COURSE");
    assert.ok(
      course,
      "The first lost receipt follows an actual committed course",
    );
    assert.equal(
      courses.filter((item) => item.name === "FIRST_UNKNOWN_COURSE").length,
      1,
    );
    assert.equal(creates.length, 1);
    const sourceUrl = page.url();
    await page.getByRole("link", { name: "今天", exact: true }).first().click();
    assert.equal(dialogs.length, 1);
    assert.equal(page.url(), sourceUrl);
    assert.equal(await name.inputValue(), "FIRST_UNKNOWN_COURSE");
    assert.equal(
      await name.isDisabled(),
      true,
      "Unknown operation keeps the original payload locked",
    );
    await page.screenshot({
      path: evidence + "/screenshots/unknown-course-cancelled-leave.png",
      fullPage: true,
    });
    if (!(await disclosure.evaluate((element) => element.open)))
      await disclosure.locator("summary").click();
    await disclosure
      .getByRole("button", { name: "重试", exact: true })
      .click();
    await until(
      () => new URL(page.url()).searchParams.get("course") === course.courseId,
    );
    assert.equal(creates.length, 2);
    assert.deepEqual(
      creates[1],
      creates[0],
      "Reconcile uses exactly the original operation ID/body",
    );
    assert.equal(
      dialogs.length,
      1,
      "Confirmed course draft cleanup causes no spurious discard prompt",
    );
    assert.equal(
      (await read("courses")).courses.filter(
        (item) => item.name === "FIRST_UNKNOWN_COURSE",
      ).length,
      1,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "上传资料", exact: true }).click();
    const upload = page.getByRole("dialog");
    await upload.locator("input[type=file]").setInputFiles({
      name: "first-interrupted-source.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from(officeSample("docx")),
    });
    await upload
      .getByRole("combobox", { name: "课程", exact: true })
      .selectOption(course.courseId);
    await upload
      .getByRole("button", { name: "关闭上传卡片", exact: true })
      .click();
    await upload.waitFor({ state: "hidden" });
    assert.equal(uploads.length, 0);
    await page.getByRole("button", { name: "上传资料", exact: true }).click();
    await upload.waitFor();
    assert.equal(
      await upload
        .locator("input[type=file]")
        .evaluate((el) => el.files[0]?.name),
      "first-interrupted-source.docx",
    );
    assert.equal(
      await upload
        .getByRole("combobox", { name: "课程", exact: true })
        .inputValue(),
      course.courseId,
    );
    assert.equal(
      await upload
        .getByRole("checkbox", { name: /识别扫描页文字与整理资料/ })
        .isChecked(),
      false,
    );
    await upload
      .getByRole("button", { name: "直接保存到课程", exact: true })
      .evaluate((button) => {
        button.click();
        button.click();
      });
    await page.locator(".processing-queue").waitFor();
    await until(async () =>
      (await read("intake/queue")).items.find(
        (item) =>
          item.filename === "first-interrupted-source.docx" &&
          item.materialVersionId,
      ),
    );
    assert.equal(uploads.length, 1, "Repeat clicks dispatch one native upload");
    assert.equal(
      (await read("intake/queue")).items.filter(
        (item) => item.filename === "first-interrupted-source.docx",
      ).length,
      1,
    );
    assert.equal(dialogs.length, 1);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    fs.writeFileSync(
      evidence + "/interruption-results.json",
      JSON.stringify(
        {
          baseCandidate: "84b7504ea7085fc7025de2ee3dffe07690d721a2",
          courseId: course.courseId,
          identicalCreateBodies: true,
          createDeliveries: creates.length,
          committedCourses: 1,
          cancelledNavigation: dialogs.length,
          uploadDispatches: uploads.length,
          retainedFile: "first-interrupted-source.docx",
          errors,
          external,
        },
        null,
        2,
      ),
    );
  },
);
