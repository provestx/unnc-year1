// Built local Workbench/auth/D1/R2. Queue GET states are explicit UI fixtures;
// this checks presentation and navigation, not durable processing or real AI.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { startNativeFixture } from "./native-fixture.mjs";
import { chromium } from "playwright";

const app = path.resolve(import.meta.dirname, "../.."),
  evidence =
    process.env.BROWSER_EVIDENCE_DIR || "/tmp/unnc-processing-queue-visual",
  fixture = await startNativeFixture(),
  browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_EXECUTABLE || chromium.executablePath(),
    headless: true,
    args: ["--no-sandbox"],
  });
fs.mkdirSync(evidence, { recursive: true });
const checks = [],
  screenshots = [],
  errors = [],
  blockedWrites = [],
  permittedLocalBrowserWrites = [],
  external = [];
let failed = true;
async function go(page, label) {
  await settled(page);
  const link = page.getByRole("link", { name: label, exact: true }).first();
  if (!(await link.isVisible()))
    await page.getByRole("button", { name: "切换导航", exact: true }).click();
  await link.click();
}
async function settled(page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) =>
          Number.isFinite(animation.effect?.getComputedTiming().endTime),
        )
        .map((animation) => animation.finished.catch(() => {})),
    ),
  );
}
async function pressFeedback(
  page,
  control,
  reduced,
  disabled = false,
  releasePoint = { x: 1, y: 1 },
) {
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await settled(page);
  const read = () =>
    control.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        scale: style.scale,
        image: style.backgroundImage,
        transform: style.transform,
        translate: style.translate,
        width: element.offsetWidth,
        height: element.offsetHeight,
      };
    });
  const before = await read();
  const handle = await control.elementHandle();
  await page.mouse.down();
  if (!disabled)
    await page.waitForFunction(
      (element) =>
        getComputedStyle(element).backgroundImage.includes("linear-gradient"),
      handle,
      { timeout: 3000 },
    );
  const pressed = await read();
  assert.equal(pressed.transform, before.transform);
  assert.equal(pressed.translate, before.translate);
  assert.equal(pressed.width, before.width);
  assert.equal(pressed.height, before.height);
  if (disabled) assert.deepEqual(pressed, before);
  else {
    assert.notEqual(pressed.image, before.image);
    if (reduced) assert.equal(pressed.scale, before.scale);
    else
      await page.waitForFunction(
        (element) =>
          Math.abs(Number(getComputedStyle(element).scale) - 0.985) < 0.001,
        handle,
        { timeout: 3000 },
      );
  }
  await page.mouse.move(releasePoint.x, releasePoint.y);
  await page.mouse.up();
  await settled(page);
  assert.deepEqual(await read(), before);
}
const states = [
  "queued",
  "processing",
  "archived",
  "needs_review",
  "failed",
  "unknown",
  "paused",
];
try {
  for (const width of [1280, 390, 320]) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      reducedMotion: width === 390 ? "reduce" : "no-preference",
    });
    try {
      const page = await context.newPage();
      let allowPracticeOpen = false;
      page.on("pageerror", (error) => errors.push(error.message));
      await context.route("**/*", (route) => {
        const request = route.request(),
          url = new URL(request.url());
        if (url.origin !== fixture.url) {
          external.push(url.origin + url.pathname);
          return route.abort();
        }
        if (
          request.method() === "POST" &&
          /^\/api\/local\/v2\/(intake|learning)\//.test(url.pathname)
        ) {
          if (url.pathname === "/api/local/v2/learning/mastery")
            return route.continue();
          if (
            allowPracticeOpen &&
            url.pathname === "/api/local/v2/learning/open"
          ) {
            permittedLocalBrowserWrites.push("learning/open");
            return route.continue();
          }
          blockedWrites.push(url.pathname);
          return route.abort();
        }
        return route.continue();
      });
      await fixture.login(page);
      const courseResponse = await fixture.api(
        context,
        "/api/local/v2/courses",
        {
          operationId: randomUUID(),
          name: "线性代数 · 合成界面检查",
          code: "MATH",
          academicYear: "2026-2027",
          term: "semester_1",
        },
      );
      assert.equal(courseResponse.status(), 200);
      const { course } = await courseResponse.json();
      const queue = states.map((state, index) => ({
        intakeId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        filename: `${index + 1} · 线性方程与向量（合成资料）.pdf`,
        courseId: course.courseId,
        courseName: course.name,
        uploadedAt: "2026-10-17T04:00:00.000Z",
        updatedAt: "2026-10-17T04:02:00.000Z",
        generateExercises: index % 2 === 0,
        state,
        stage: state === "processing" ? "recognize" : null,
        errorCode: state === "unknown" ? "UNAVAILABLE" : null,
        materialVersionId: state === "archived" ? course.courseId : null,
        reviewRequired: ["archived", "needs_review"].includes(state),
      }));
      await page.route("**/api/local/v2/intake/queue?*", (route) =>
        route.fulfill({
          json: {
            contractVersion: "unnc-stage2-v1",
            items: queue,
            nextCursor: null,
          },
        }),
      );
      await page.goto(fixture.url + "/courses");
      await page.getByRole("button", { name: "上传资料", exact: true }).click();
      const dialog = page.getByRole("dialog", {
        name: "上传资料",
        exact: true,
      });
      await dialog.waitFor();
      const heading = await dialog
          .locator(".practice-upload-card-heading h2")
          .boundingBox(),
        release = { x: heading.x + 2, y: heading.y + 2 },
        submit = dialog.getByRole("button", {
          name: /^(直接保存到课程|上传并识别|上传并加入队列)$/,
          exact: true,
        });
      assert.equal(await submit.isDisabled(), true);
      await pressFeedback(page, submit, width === 390, true, release);
      await dialog.locator("input[type=file]").setInputFiles({
        name: "中文资料.docx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: Buffer.from("Synthetic UI sample only"),
      });
      await dialog.locator("input[type=file]").evaluate((element) => {
        window.__queueFileInput = element;
        window.__queueFile = element.files[0];
      });
      await dialog
        .getByRole("combobox", { name: "课程", exact: true })
        .selectOption(course.courseId);
      await pressFeedback(page, submit, width === 390, false, release);
      await pressFeedback(
        page,
        dialog.getByRole("button", { name: "关闭上传卡片", exact: true }),
        width === 390,
        false,
        release,
      );
      checks.push(
        `native primary/icon press and disabled state preserve geometry at ${width}`,
      );
      assert.equal(
        await dialog
          .getByRole("checkbox", { name: /识别扫描页文字与整理资料/ })
          .isChecked(),
        false,
      );
      await settled(page);
      await page.screenshot({
        path: path.join(evidence, `upload-${width}.png`),
      });
      screenshots.push(`upload-${width}.png`);
      await dialog
        .getByRole("button", { name: "关闭上传卡片", exact: true })
        .click();
      await dialog.waitFor({ state: "hidden" });
      await go(page, "回忆练习");
      await page.locator(".practice-page").waitFor();
      assert.equal(
        await page
          .getByRole("button", { name: "上传资料", exact: true })
          .count(),
        0,
      );
      assert.equal(
        await page
          .getByRole("dialog", { name: "上传资料", exact: true })
          .count(),
        0,
      );
      checks.push(`practice has no upload entry or visible dialog at ${width}`);
      await go(page, "处理队列");
      await page.locator(".processing-item").last().waitFor();
      await pressFeedback(
        page,
        page.getByRole("button", { name: "刷新进度", exact: true }),
        width === 390,
      );
      await page.evaluate(() => {
        const button = document.createElement("button");
        button.id = "press-test-danger";
        button.textContent = "合成危险按钮";
        button.style.cssText =
          "position:fixed;bottom:10px;left:10px;padding:12px;background-color:rgb(180,50,50);color:white;transform:rotate(3deg);translate:2px 0;z-index:1000";
        document.body.append(button);
      });
      const danger = page.locator("#press-test-danger");
      await page.keyboard.press("Tab");
      await danger.focus();
      assert.equal(
        await danger.evaluate(
          (element) =>
            element.matches(":focus-visible") &&
            parseFloat(getComputedStyle(element).outlineWidth) > 0,
        ),
        true,
      );
      await pressFeedback(page, danger, width === 390);
      await danger.evaluate((element) => {
        element.setAttribute("aria-disabled", "true");
        element.setAttribute("role", "button");
      });
      await pressFeedback(page, danger, width === 390, true);
      await danger.evaluate((element) => element.remove());
      checks.push(
        `outline/danger/role press, release, keyboard focus and existing transform at ${width}`,
      );
      assert.equal(await page.locator(".processing-item").count(), 7);
      assert.equal(
        await page
          .getByRole("button", { name: "查看结果", exact: true })
          .count(),
        1,
      );
      assert.equal(
        await page
          .getByText("已保存到课程。AI 整理内容尚待人工核对。", { exact: true })
          .count(),
        1,
      );
      const dimensions = await page.evaluate(() => ({
        width: innerWidth,
        doc: document.documentElement.scrollWidth,
      }));
      assert.ok(dimensions.doc <= dimensions.width, JSON.stringify(dimensions));
      if (width === 390)
        assert.equal(
          await page
            .locator(".processing-item")
            .first()
            .evaluate((element) => getComputedStyle(element).animationName),
          "none",
        );
      await settled(page);
      await page.screenshot({
        path: path.join(evidence, `queue-${width}.png`),
        fullPage: true,
      });
      screenshots.push(`queue-${width}.png`);
      await page
        .getByRole("button", { name: /^需处理 / })
        .click();
      assert.equal(await page.locator(".processing-item").count(), 3);
      checks.push(
        `seven honest states, attention filter, mobile overflow and motion at ${width}`,
      );
      await page.getByRole("button", { name: "返回课程", exact: true }).click();
      await page.getByRole("button", { name: "上传资料", exact: true }).click();
      await dialog.waitFor();
      assert.equal(
        await dialog
          .locator("input[type=file]")
          .evaluate(
            (element) =>
              element === window.__queueFileInput &&
              element.files[0] === window.__queueFile,
          ),
        true,
      );
      checks.push(
        `same FileList and editor survive course/practice/queue at ${width}`,
      );
      if (width === 1280) {
        // Real disposable source/qualification/lifecycle. The external model is
        // native-fixture's local protocol stub; no real provider is contacted.
        const source = await fixture.seedLearning(context);
        queue[2].materialVersionId = source.materialVersionId;
        queue[2].filename = source.filename;
        for (const action of ["withdraw", "restore"])
          await page.route(
            `**/api/local/v2/materials/${action}`,
            async (route) => {
              permittedLocalBrowserWrites.push("materials/" + action);
              const response = await route.fetch();
              assert.equal(response.status(), 200);
              queue[2].state = action === "withdraw" ? "deleted" : "archived";
              await route.fulfill({ response });
            },
          );
        await dialog
          .getByRole("button", { name: "关闭上传卡片", exact: true })
          .click();
        await go(page, "回忆练习");
        await page
          .getByRole("combobox", { name: "练习资料", exact: true })
          .selectOption(source.materialVersionId);
        allowPracticeOpen = true;
        await page
          .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
          .click();
        const answer = page.getByRole("textbox", {
          name: "我的新作答",
          exact: true,
        });
        await answer.fill("合成的未保存作答，不含个人信息。");
        allowPracticeOpen = false;
        await answer.evaluate((element) => {
          window.__withdrawnDraft = element;
        });
        await go(page, "处理队列");
        await page
          .getByRole("button", { name: "管理与删除资料", exact: true })
          .click();
        const manage = page.getByRole("region", {
          name: "课程资料管理",
          exact: true,
        });
        await manage.getByText(/此资料关联 2 道练习题/).waitFor();
        const acceptDelete = async (dialog) => {
          assert.match(
            dialog.message(),
            /2 道关联练习题|当前另有未保存的作答或上传草稿/,
          );
          await dialog.accept();
        };
        page.on("dialog", acceptDelete);
        await manage
          .getByRole("button", { name: "删除此资料", exact: true })
          .click();
        await page.waitForFunction(
          () => document.querySelector(".learning-current")?.hidden === true,
        );
        assert.equal(
          await page
            .locator(".learning-current textarea")
            .evaluate(
              (element) =>
                element === window.__withdrawnDraft &&
                element.value === "合成的未保存作答，不含个人信息。",
            ),
          true,
        );
        await manage
          .getByRole("button", { name: "恢复此资料", exact: true })
          .click();
        await page.waitForFunction(
          () => document.querySelector(".learning-current")?.hidden === false,
        );
        page.off("dialog", acceptDelete);
        await go(page, "回忆练习");
        await answer.waitFor();
        assert.equal(
          await answer.evaluate(
            (element) =>
              element === window.__withdrawnDraft &&
              element.value === "合成的未保存作答，不含个人信息。",
          ),
          true,
        );
        checks.push(
          "real local delete hides linked question controls, restore retains exact unsaved answer DOM/value",
        );
      }
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(blockedWrites, []);
  assert.deepEqual(external, []);
  assert.deepEqual(permittedLocalBrowserWrites, [
    "learning/open",
    "materials/withdraw",
    "materials/restore",
  ]);
  const files = [
    "app/globals.css",
    "app/page.tsx",
    "app/stage2-workspace.tsx",
    "app/intake/IntakePanel.tsx",
    "app/intake/ProcessingQueue.tsx",
    "app/intake/processing-queue.css",
    "app/learning/PrivateLearningPanel.tsx",
    "app/materials/MaterialLifecyclePanel.tsx",
    "lib/intake/client.ts",
    "dist/server/index.js",
  ];
  fs.writeFileSync(
    path.join(evidence, "report.json"),
    JSON.stringify(
      {
        checks,
        screenshots,
        errors,
        blockedWrites,
        permittedLocalBrowserWrites,
        external,
        sourceHashes: Object.fromEntries(
          files.map((file) => [
            file,
            createHash("sha256")
              .update(fs.readFileSync(path.join(app, file)))
              .digest("hex"),
          ]),
        ),
        limitation:
          "Local native Worker/account and built CSS; queue GET is a UI fixture. Explicit disposable source setup uses a local model protocol stub, followed by one local practice open and two real local lifecycle mutations. No durable-job, real AI or production acceptance is claimed.",
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      checks: checks.length,
      screenshots: screenshots.length,
      errors: 0,
      unexpectedWrites: 0,
      permittedLocalBrowserWrites,
      external: 0,
      evidence,
    }),
  );
  failed = false;
} finally {
  await browser.close();
  await fixture.close({ failed });
}
