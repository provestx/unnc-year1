// Actual built Workbench with disposable local native accounts and D1/R2.
// Source extraction uses the fixture's local model stub; no real AI is called.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { startNativeFixture } from "./native-fixture.mjs";

const app = path.resolve(import.meta.dirname, "../.."),
  phase = process.env.UI_PRACTICE_PHASE || "after",
  captureOnly = phase === "before",
  evidence = path.resolve(
    process.env.BROWSER_EVIDENCE_DIR || path.join(app, "outputs/practice-ui"),
  );
assert.match(phase, /^[a-z0-9-]+$/i);
fs.mkdirSync(evidence, { recursive: true });
const sourceFiles = [
  "app/page.tsx",
  "app/globals.css",
  "app/course-workspace.css",
  "app/practice-workspace.css",
  "app/learning/PrivateLearningPanel.tsx",
  "app/stage2-workspace.tsx",
  "components/practice-upload-card.tsx",
  "components/practice-upload-card.css",
  "components/workbench-page-transition.tsx",
  "hooks/use-workbench-location.ts",
  "tests/browser/practice-visual-flow.mjs",
  "tests/browser/native-fixture.mjs",
  "dist/server/index.js",
];
const provenance = {
  sha: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: app,
    encoding: "utf8",
  }).trim(),
  status: execFileSync("git", ["status", "--porcelain"], {
    cwd: app,
    encoding: "utf8",
  }).trim(),
  phase,
  captureOnly,
  node: process.version,
  sourceHashes: Object.fromEntries(
    sourceFiles
      .filter((file) => fs.existsSync(path.join(app, file)))
      .map((file) => [
        file,
        createHash("sha256")
          .update(fs.readFileSync(path.join(app, file)))
          .digest("hex"),
      ]),
  ),
  limitations:
    "Built local Workbench and synthetic native accounts only. Uploaded source processing uses a declared local model protocol stub. Grade responses may be controlled for UI-only unknown/disabled observations. No real AI, production, CI, or physical-device acceptance is claimed.",
};
const { chromium } = await import(
    process.env.PLAYWRIGHT_MODULE || "playwright"
  ),
  fixture = await startNativeFixture(),
  executablePath = process.env.CHROMIUM_EXECUTABLE || chromium.executablePath(),
  browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
console.log("PRACTICE_FIXTURE_READY " + fixture.url);
provenance.browser = browser.version();
provenance.executablePath = executablePath;
const checks = [],
  screenshots = [],
  pageErrors = [],
  externalRequests = [],
  gradeRequests = [],
  uploadRequests = [],
  controlledGradeRequests = [],
  contexts = [],
  views = [];
let failure;
async function check(name, run) {
  await run();
  checks.push(name);
  console.log("PASS " + name);
}
async function capture(page, name) {
  const filename = `${phase}-${name}.png`;
  await page.evaluate(async () => {
    await Promise.all(window.__practiceTransitionPromises || []);
  });
  const modal = page.locator("dialog:modal");
  if (await modal.count()) {
    await modal.evaluate(async (element) => {
      await Promise.all(
        element
          .getAnimations({ subtree: true })
          .filter((animation) =>
            Number.isFinite(animation.effect?.getComputedTiming().endTime),
          )
          .map((animation) => animation.finished.catch(() => {})),
      );
    });
    const surface = await modal.evaluate((element) => ({
      opacity: Number(getComputedStyle(element).opacity),
      background: getComputedStyle(element).backgroundColor,
    }));
    assert.equal(surface.opacity, 1, "Capture the fully entered modal");
    const channels = surface.background
      .match(/^rgba?\(([^)]+)\)$/)?.[1]
      .split(",");
    assert.ok(
      channels && (channels.length === 3 || Number(channels[3]) === 1),
      "Upload card must have an opaque background: " + surface.background,
    );
  }
  await page.screenshot({
    path: path.join(evidence, filename),
    fullPage: !(await modal.count()),
  });
  screenshots.push(filename);
}
async function noOverflow(page) {
  const size = await page.evaluate(() => ({
    viewport: innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  assert.ok(
    size.document <= size.viewport && size.body <= size.viewport,
    JSON.stringify(size),
  );
}
async function open(width, username, reducedMotion = "no-preference") {
  const context = await browser.newContext({
    viewport: { width, height: width <= 600 ? 844 : 900 },
    reducedMotion,
  });
  contexts.push(context);
  await context.addInitScript(() => {
    window.__practiceTransitions = 0;
    window.__practiceAnimations = 0;
    window.__practiceTransitionPromises = [];
    if (document.startViewTransition) {
      const start = document.startViewTransition.bind(document);
      document.startViewTransition = (...args) => {
        window.__practiceTransitions++;
        const transition = start(...args);
        window.__practiceTransitionPromises.push(
          transition.finished.catch(() => {}),
        );
        return transition;
      };
    }
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      if (this.matches(".workbench-page")) window.__practiceAnimations++;
      return animate.apply(this, args);
    };
  });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== fixture.url) {
      externalRequests.push(url.origin + url.pathname);
      return route.abort();
    }
    if (url.pathname === "/api/local/v2/learning/grade") {
      gradeRequests.push(route.request().postDataJSON());
      return route.abort();
    }
    if (url.pathname === "/api/local/v2/intake/upload") {
      uploadRequests.push({
        method: route.request().method(),
        path: url.pathname,
      });
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  await fixture.login(page, username);
  const history = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/local/v2/learning/history",
  );
  await page.goto(fixture.url + "/practice/mastery");
  await page.locator(".page-heading").waitFor();
  assert.equal((await history).status(), 200);
  await page
    .getByRole("region", { name: "我的私人练习", exact: true })
    .waitFor();
  return { page, context, width, username };
}
async function prepareSource(view, source) {
  view.source = source;
  view.panel = await openLearning(view.page, source);
  await view.panel
    .getByRole("button", { name: "开始个人练习", exact: true })
    .click();
  view.answer = view.panel.getByRole("textbox", { name: "我的新作答" });
  await view.answer.waitFor();
}
async function openLearning(page, source) {
  await page.goto(fixture.url + "/practice/mastery");
  await page
    .getByRole("combobox", { name: "练习课件", exact: true })
    .selectOption(source.materialVersionId);
  const panel = page.getByRole("region", { name: "我的私人练习", exact: true });
  await panel
    .getByRole("button", { name: "开始个人练习", exact: true })
    .waitFor();
  return panel;
}
function uploadTrigger(page) {
  return page.getByRole("button", { name: "上传资料", exact: true });
}
function uploadDialog(page) {
  return page.getByRole("dialog", { name: "上传资料", exact: true });
}
async function openUpload(page) {
  await uploadTrigger(page).click();
  const dialog = uploadDialog(page);
  await dialog.waitFor();
  return dialog;
}
async function nav(page, label, pathname) {
  if (page.viewportSize().width <= 600)
    await page.getByRole("button", { name: "切换导航", exact: true }).click();
  await page.locator(".nav-item").getByText(label, { exact: true }).click();
  await page.waitForFunction(
    (pathname) => location.pathname === pathname,
    pathname,
  );
  const view = pathname.startsWith("/practice/") ? "practice" : "courses";
  await page.waitForFunction(
    (view) =>
      document
        .querySelector(".workbench-page")
        ?.getAttribute("data-page")
        ?.startsWith(view + ":"),
    view,
  );
  await uploadTrigger(page).waitFor({ state: "visible" });
  await page
    .locator("dialog.practice-upload-card[open]")
    .waitFor({ state: "detached" });
  if (page.viewportSize().width <= 600)
    await page
      .locator('[data-slot="sheet-content"]')
      .waitFor({ state: "hidden" });
}
async function assertDialogDraft(view, filename) {
  assert.deepEqual(
    await view.page.locator('input[type="file"]').evaluate((element) => ({
      same: element === window.__practiceFile,
      name: element.files[0]?.name,
    })),
    { same: true, name: filename },
  );
  assert.deepEqual(
    await view.page
      .locator("#personal-practice textarea")
      .evaluate((element) => ({
        same: element === window.__dialogLearningAnswer,
        text: element.value,
      })),
    { same: true, text: view.dialogLearningDraft },
  );
  if (view.uploadCourseId)
    assert.deepEqual(
      await view.page
        .locator('.intake-course-step select[aria-label="课程"]')
        .evaluate((element) => ({
          same: element === window.__courseUploadChoice,
          value: element.value,
        })),
      { same: true, value: view.uploadCourseId },
    );
}
async function assertClosedFocus(page) {
  await uploadDialog(page).waitFor({ state: "hidden" });
  await page.waitForFunction(
    () => document.activeElement === window.__practiceUploadTrigger,
  );
}
function savedAnswer(view, text) {
  return view.panel
    .getByRole("heading", { name: "最近保存的本人作答", exact: true })
    .locator("..")
    .getByText(text, { exact: true });
}
async function saveAnswer(view, text) {
  await view.answer.fill(text);
  const written = view.page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/local/v2/learning/answer" &&
      response.request().method() === "POST",
  );
  await view.panel
    .getByRole("button", { name: "保存本题作答", exact: true })
    .click();
  const response = await written;
  assert.equal(response.status(), 200);
  const receipt = await response.json();
  view.sessionId = receipt.receipt.sessionId;
  await savedAnswer(view, text).waitFor();
  assert.equal(await view.answer.inputValue(), "");
  const read = await fixture.api(
    view.context,
    "/api/local/v2/learning/session?sessionId=" + view.sessionId,
  );
  assert.equal(read.status(), 200);
  view.sessionEnvelope = await read.json();
}
async function assertEditor(view) {
  await noOverflow(view.page);
  assert.equal(
    await view.page
      .locator(".workbench-page.practice-page.learning-page")
      .count(),
    1,
  );
  assert.ok(
    await view.answer.evaluate(
      (element) => parseFloat(getComputedStyle(element).fontSize) >= 16,
    ),
  );
  for (const control of [
    view.panel.getByRole("button", { name: "保存本题作答", exact: true }),
    view.panel.getByRole("button", { name: /^(?:AI|模拟) 批改已保存作答$/ }),
    view.panel.getByLabel("选择题目", { exact: false }),
    uploadTrigger(view.page),
    view.page.getByRole("combobox", { name: "练习课件", exact: true }),
    ...(await view.page
      .locator(".practice-overview a[data-slot='button']")
      .all()),
  ]) {
    const box = await control.boundingBox();
    assert.ok(
      box && box.width >= 44 && box.height >= 44,
      "Critical practice controls need at least a 44px hit target: " +
        JSON.stringify(box),
    );
  }
  await view.answer.focus();
  await view.answer.evaluate((element) => {
    window.__practiceAnswer = element;
    element.setSelectionRange(10, 24, "backward");
  });
  const text = await view.answer.inputValue();
  const refreshed = view.page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/local/data",
  );
  // The topbar refresh reads account data while the current editor stays live.
  // The panel's own history refresh deliberately disables it while busy.
  await view.page
    .getByRole("button", { name: "刷新我的资料", exact: true })
    .evaluate((button) => button.click());
  assert.equal((await refreshed).status(), 200);
  assert.deepEqual(
    await view.answer.evaluate((element) => ({
      same: element === window.__practiceAnswer,
      focused: document.activeElement === element,
      start: element.selectionStart,
      end: element.selectionEnd,
      direction: element.selectionDirection,
      text: element.value,
    })),
    {
      same: true,
      focused: true,
      start: 10,
      end: 24,
      direction: "backward",
      text,
    },
  );
  const grade = view.panel.getByRole("button", {
    name: /^(?:AI|模拟) 批改已保存作答$/,
  });
  assert.equal(
    await grade.isDisabled(),
    true,
    "An unsaved answer must not enable grading",
  );
  await grade.evaluate((button) => button.click());
}
function canonical(value) {
  const sorted = (entry) =>
    Array.isArray(entry)
      ? entry.map(sorted)
      : entry && typeof entry === "object"
        ? Object.fromEntries(
            Object.entries(entry)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([key, item]) => [key, sorted(item)]),
          )
        : entry;
  return JSON.stringify(sorted(value));
}
try {
  for (const [width, username] of [
    [1280, "native_alice"],
    [390, "native_bob"],
  ]) {
    const view = await open(width, username);
    views.push(view);
    await capture(view.page, `${width}-empty`);
    view.source = await fixture.seedLearning(view.context);
    view.panel = await openLearning(view.page, view.source);
    await capture(view.page, `${width}-materials`);
    await view.panel
      .getByRole("button", { name: "开始个人练习", exact: true })
      .click();
    view.answer = view.panel.getByRole("textbox", { name: "我的新作答" });
    await view.answer.fill(
      `Synthetic ${width}px draft: opportunity cost is the next best alternative forgone.`,
    );
    await view.answer.evaluate((element) => {
      window.__practiceAnswer = element;
      element.setSelectionRange(10, 24, "backward");
    });
    await capture(view.page, `${width}-answer`);
  }
  if (!captureOnly) {
    for (const view of views)
      await check(
        `${view.width}px练习编辑器无溢出、主控件44px、字体16px，刷新保留同节点焦点选区和草稿`,
        () => assertEditor(view),
      );
    const mobile = await open(320, "native_bob");
    await prepareSource(mobile, views[1].source);
    await mobile.answer.fill(
      "Synthetic 320px draft: resources are scarce and choices have opportunity costs.",
    );
    await check("320px练习编辑器和主控件可操作，数据刷新保留输入", () =>
      assertEditor(mobile),
    );
    await capture(mobile.page, "320-answer");
    await check(
      "练习主区默认只显示练习和上传入口，上传表单保持隐藏",
      async () => {
        for (const view of [...views, mobile]) {
          assert.equal(await uploadDialog(view.page).isVisible(), false);
          assert.equal(
            await view.page.locator('input[type="file"]').count(),
            1,
          );
          assert.equal(
            await view.page.locator('input[type="file"]').isVisible(),
            false,
          );
          assert.equal(
            await view.page.locator(".practice-overview").isVisible(),
            false,
          );
          assert.equal(
            await view.page
              .getByRole("region", { name: "当前本人课件", exact: true })
              .isVisible(),
            false,
          );
          assert.equal(await uploadTrigger(view.page).isVisible(), true);
        }
      },
    );
    await check(
      "上传浮层Escape、关闭按钮、外部点击均恢复焦点并保留文件和练习草稿",
      async () => {
        const view = views[0],
          filename = "synthetic-dialog-draft.pdf";
        view.dialogLearningDraft = await view.answer.inputValue();
        await view.answer.evaluate((element) => {
          window.__dialogLearningAnswer = element;
        });
        await uploadTrigger(view.page).evaluate((element) => {
          window.__practiceUploadTrigger = element;
        });
        let dialog = await openUpload(view.page);
        const file = dialog.locator('input[type="file"]');
        await file.setInputFiles({
          name: filename,
          mimeType: "application/pdf",
          buffer: Buffer.from("%PDF-1.4\nSynthetic selection only\n%%EOF"),
        });
        await file.evaluate((element) => {
          window.__practiceFile = element;
        });
        await capture(view.page, "1280-upload-dialog");
        await view.page.keyboard.press("Escape");
        await assertClosedFocus(view.page);
        await assertDialogDraft(view, filename);
        dialog = await openUpload(view.page);
        await dialog
          .getByRole("button", { name: "关闭上传卡片", exact: true })
          .click();
        await assertClosedFocus(view.page);
        await assertDialogDraft(view, filename);
        await openUpload(view.page);
        await view.page.mouse.click(1, 1);
        await assertClosedFocus(view.page);
        await assertDialogDraft(view, filename);
      },
    );
    await check(
      "课程上传默认关闭，浮层开关与跨页保持同一文件、课程选择和练习草稿",
      async () => {
        const view = views[0];
        await nav(view.page, "课程与资料", "/courses");
        assert.equal(
          await view.page.locator('input[type="file"]').isVisible(),
          false,
        );
        assert.equal(
          await view.page.locator(".practice-upload-card-inline").count(),
          0,
        );
        assert.equal(await uploadTrigger(view.page).count(), 1);
        const courseURL = view.page.url();
        await capture(view.page, "1280-courses");
        await uploadTrigger(view.page).evaluate((element) => {
          window.__practiceUploadTrigger = element;
        });
        let dialog = await openUpload(view.page);
        const choice = dialog.getByRole("combobox", {
          name: "课程",
          exact: true,
        });
        view.uploadCourseId = await choice
          .locator("option")
          .evaluateAll(
            (options) =>
              options.find(
                (option) => option.value && option.value !== "__new__",
              )?.value,
          );
        assert.ok(
          view.uploadCourseId,
          "Synthetic native source has an owned course",
        );
        await choice.selectOption(view.uploadCourseId);
        await choice.evaluate((element) => {
          window.__courseUploadChoice = element;
        });
        await assertDialogDraft(view, "synthetic-dialog-draft.pdf");
        await capture(view.page, "1280-course-upload-dialog");
        for (const close of ["escape", "button", "outside"]) {
          if (close === "escape") await view.page.keyboard.press("Escape");
          else if (close === "button")
            await dialog
              .getByRole("button", { name: "关闭上传卡片", exact: true })
              .click();
          else await view.page.mouse.click(1, 1);
          await assertClosedFocus(view.page);
          assert.equal(
            view.page.url(),
            courseURL,
            "Dialog open/close must not change the route or hash",
          );
          await assertDialogDraft(view, "synthetic-dialog-draft.pdf");
          if (close !== "outside") dialog = await openUpload(view.page);
        }
        await check(
          "上传浮层打开时浏览器返回再前进不会恢复旧弹窗或丢失草稿",
          async () => {
            await openUpload(view.page);
            await view.page.goBack();
            await view.page.waitForFunction(
              () =>
                location.pathname === "/practice/mastery" &&
                document
                  .querySelector(".workbench-page")
                  ?.getAttribute("data-page")
                  ?.startsWith("practice:") &&
                !document.querySelector("dialog.practice-upload-card")?.open,
            );
            await assertDialogDraft(view, "synthetic-dialog-draft.pdf");
            await view.page.goForward();
            await view.page.waitForFunction(
              () =>
                location.pathname === "/courses" &&
                document
                  .querySelector(".workbench-page")
                  ?.getAttribute("data-page")
                  ?.startsWith("courses:") &&
                !document.querySelector("dialog.practice-upload-card")?.open,
            );
            assert.equal(
              await view.page.locator('input[type="file"]').isVisible(),
              false,
            );
            await assertDialogDraft(view, "synthetic-dialog-draft.pdf");
          },
        );
        await check(
          "共享编辑器切页仍保护未保存的新建课程草稿，取消后留在课程页",
          async () => {
            const disclosure = view.page.locator(
              "details.course-create-disclosure",
            );
            if (!(await disclosure.evaluate((element) => element.open)))
              await disclosure.locator(":scope > summary").click();
            const name = disclosure.getByLabel("课程名称", { exact: true });
            await name.fill("Synthetic course draft must remain protected");
            let prompted = false;
            view.page.removeAllListeners("dialog");
            view.page.once("dialog", async (dialog) => {
              prompted = true;
              await dialog.dismiss();
            });
            try {
              await view.page
                .locator(".nav-item")
                .getByText("回忆练习", { exact: true })
                .click();
              assert.equal(prompted, true);
              assert.equal(new URL(view.page.url()).pathname, "/courses");
              assert.equal(
                await name.inputValue(),
                "Synthetic course draft must remain protected",
              );
            } finally {
              view.page.removeAllListeners("dialog");
              view.page.on("dialog", (dialog) => dialog.accept());
            }
            await name.fill("");
          },
        );
        await nav(view.page, "回忆练习", "/practice/mastery");
        assert.equal(await uploadDialog(view.page).isVisible(), false);
        assert.equal(
          await view.page.locator('input[type="file"]').isVisible(),
          false,
        );
        await assertDialogDraft(view, "synthetic-dialog-draft.pdf");
        await uploadTrigger(view.page).evaluate((element) => {
          window.__practiceUploadTrigger = element;
        });
      },
    );
    await check(
      "320和390px课程与练习上传浮层不溢出，入口和关闭控件可用",
      async () => {
        for (const view of [views[1], mobile]) {
          for (const presentation of ["practice", "courses"]) {
            if (presentation === "courses") {
              await nav(view.page, "课程与资料", "/courses");
              assert.equal(
                await view.page.locator('input[type="file"]').isVisible(),
                false,
              );
              const triggerBox = await uploadTrigger(view.page).boundingBox();
              assert.ok(
                triggerBox && triggerBox.width >= 44 && triggerBox.height >= 44,
              );
              await noOverflow(view.page);
              await capture(view.page, `${view.width}-courses`);
            }
            await uploadTrigger(view.page).evaluate((element) => {
              window.__practiceUploadTrigger = element;
            });
            const dialog = await openUpload(view.page),
              box = await dialog.boundingBox();
            assert.ok(
              box &&
                box.x >= 0 &&
                box.x + box.width <= view.width &&
                box.y >= 0 &&
                box.y + box.height <= 844,
            );
            const close = dialog.getByRole("button", {
                name: "关闭上传卡片",
                exact: true,
              }),
              closeBox = await close.boundingBox();
            assert.ok(
              closeBox && closeBox.width >= 44 && closeBox.height >= 44,
            );
            assert.ok(
              await dialog
                .locator('input[type="file"]')
                .evaluate(
                  (element) =>
                    parseFloat(getComputedStyle(element).fontSize) >= 16,
                ),
            );
            await noOverflow(view.page);
            await capture(
              view.page,
              `${view.width}-${presentation === "courses" ? "course-" : ""}upload-dialog`,
            );
            await close.click();
            await assertClosedFocus(view.page);
          }
          await nav(view.page, "回忆练习", "/practice/mastery");
        }
      },
    );
    await check(
      "课程上传浮层遇隐私和维护门禁立即关闭且保留文件与课程选择",
      async () => {
        const view = views[0];
        await nav(view.page, "课程与资料", "/courses");
        for (const attribute of [
          "data-workbench-revalidating",
          "data-workbench-session-hidden",
          "data-workbench-maintenance",
        ]) {
          const dialog = await openUpload(view.page);
          const state = await dialog.evaluate((element, attribute) => {
            document.documentElement.setAttribute(attribute, "true");
            return {
              visibility: getComputedStyle(element).visibility,
              pointer: getComputedStyle(element).pointerEvents,
            };
          }, attribute);
          assert.deepEqual(state, { visibility: "hidden", pointer: "none" });
          await view.page.waitForFunction(
            () => !document.querySelector("dialog.practice-upload-card")?.open,
          );
          await view.page.evaluate(
            (attribute) => document.documentElement.removeAttribute(attribute),
            attribute,
          );
          await assertDialogDraft(view, "synthetic-dialog-draft.pdf");
        }
        await nav(view.page, "回忆练习", "/practice/mastery");
      },
    );
    await check(
      "真实保存后显示最新作答，保存控件和答案输入保持可用",
      async () => {
        for (const view of views) {
          view.savedText = `Synthetic saved ${view.width}px answer: the next best alternative is forgone.`;
          await saveAnswer(view, view.savedText);
          assert.equal(await view.answer.isEnabled(), true);
          await capture(view.page, `${view.width}-saved`);
        }
      },
    );
    await check("减少动态效果仍可导航，练习不创建页面动画", async () => {
      const reduced = await open(390, "native_alice", "reduce");
      const dialog = await openUpload(reduced.page);
      assert.deepEqual(
        await dialog.evaluate((element) => ({
          name: getComputedStyle(element).animationName,
          running: element.getAnimations({ subtree: true }).length,
        })),
        { name: "none", running: 0 },
      );
      await dialog
        .getByRole("button", { name: "关闭上传卡片", exact: true })
        .click();
      await nav(reduced.page, "课程与资料", "/courses");
      const courseDialog = await openUpload(reduced.page);
      assert.deepEqual(
        await courseDialog.evaluate((element) => ({
          name: getComputedStyle(element).animationName,
          running: element.getAnimations({ subtree: true }).length,
        })),
        { name: "none", running: 0 },
      );
      await reduced.page.keyboard.press("Escape");
      await courseDialog.waitFor({ state: "hidden" });
      await nav(reduced.page, "回忆练习", "/practice/mastery");
      assert.deepEqual(
        await reduced.page.evaluate(() => ({
          transitions: window.__practiceTransitions,
          animations: window.__practiceAnimations,
        })),
        { transitions: 0, animations: 0 },
      );
      await noOverflow(reduced.page);
    });
    await check("隐私和维护门禁立即隐藏练习且不清除同一草稿节点", async () => {
      const view = views[0];
      await view.answer.fill("Synthetic preserved privacy-gate draft.");
      await view.answer.evaluate((element) => {
        window.__practiceAnswer = element;
      });
      for (const attribute of [
        "data-workbench-revalidating",
        "data-workbench-session-hidden",
        "data-workbench-maintenance",
      ]) {
        await openUpload(view.page);
        const state = await view.page
          .locator("#personal-practice textarea")
          .evaluate((element, attribute) => {
            document.documentElement.setAttribute(attribute, "true");
            const result = {
              same: element === window.__practiceAnswer && element.isConnected,
              text: element.value,
              pointer: getComputedStyle(element).pointerEvents,
              visibility: getComputedStyle(element).visibility,
              transition: getComputedStyle(
                document.documentElement,
                "::view-transition",
              ).display,
            };
            return result;
          }, attribute);
        assert.equal(state.same, true);
        assert.equal(state.text, "Synthetic preserved privacy-gate draft.");
        assert.equal(state.pointer, "none");
        assert.equal(state.transition, "none");
        if (attribute !== "data-workbench-revalidating")
          assert.equal(state.visibility, "hidden");
        await view.page.waitForFunction(
          () => !document.querySelector("dialog.practice-upload-card")?.open,
        );
        await view.page.evaluate(
          (attribute) => document.documentElement.removeAttribute(attribute),
          attribute,
        );
        assert.deepEqual(
          await view.page.locator('input[type="file"]').evaluate((element) => ({
            same: element === window.__practiceFile,
            name: element.files[0]?.name,
          })),
          { same: true, name: "synthetic-dialog-draft.pdf" },
        );
      }
    });
    await check(
      "维护公共面板可关闭上传浮层，恢复按钮不被原生modal阻挡",
      async () => {
        const view = views[0];
        let enabled = true;
        await view.page.route("**/api/public/maintenance", async (route) =>
          route.fulfill({
            json: {
              enabled,
              message: "Synthetic local maintenance UI",
              retryAfter: 60,
              estimatedRestoreAt: "测试完成后",
            },
          }),
        );
        await openUpload(view.page);
        await view.page.evaluate(() =>
          window.dispatchEvent(new Event("workbench-maintenance")),
        );
        const maintenance = view.page.getByRole("alert", {
          name: "网站维护中",
          exact: true,
        });
        await maintenance.waitFor();
        await view.page.waitForFunction(
          () => !document.querySelector("dialog.practice-upload-card")?.open,
        );
        enabled = false;
        await maintenance
          .getByRole("button", { name: "检查是否恢复", exact: true })
          .click();
        await maintenance.waitFor({ state: "detached" });
        assert.equal(
          await view.answer.inputValue(),
          "Synthetic preserved privacy-gate draft.",
        );
        assert.equal(
          await view.page
            .locator('input[type="file"]')
            .evaluate((element) => element === window.__practiceFile),
          true,
        );
        await view.page.unroute("**/api/public/maintenance");
      },
    );
    await check(
      "状态未知的受控批改只发送一次，保留已保存和未保存作答并禁用重发",
      async () => {
        const view = views[1];
        await view.answer.fill(
          "Synthetic unsaved answer retained after an unknown delivery.",
        );
        let unknown;
        const calls = [];
        await view.page.route(
          "**/api/local/v2/learning/session?**",
          async (route) => {
            const url = new URL(route.request().url());
            if (
              !unknown ||
              url.searchParams.get("sessionId") !== view.sessionId
            )
              return route.fallback();
            return route.fulfill({ json: unknown });
          },
        );
        await view.page.route(
          "**/api/local/v2/learning/grade",
          async (route) => {
            const { contractVersion, ...payload } = route
              .request()
              .postDataJSON();
            calls.push(payload);
            controlledGradeRequests.push({ scenario: "unknown", payload });
            const hash = createHash("sha256")
                .update(canonical(payload))
                .digest("hex"),
              revision = randomUUID();
            unknown = structuredClone(view.sessionEnvelope);
            unknown.session.revision = revision;
            unknown.session.job = {
              operationId: payload.operationId,
              attemptId: randomUUID(),
              requestHash: hash,
              state: "unknown",
              answerIds: unknown.session.answers.map(
                (answer) => answer.answerId,
              ),
              delivery: "possibly_sent",
            };
            return route.fulfill({
              json: {
                contractVersion,
                receipt: {
                  status: "saved",
                  operationId: payload.operationId,
                  requestHash: hash,
                  sessionId: view.sessionId,
                  revision,
                },
              },
            });
          },
        );
        const grade = view.panel.getByRole("button", {
          name: /^(?:AI|模拟) 批改已保存作答$/,
        });
        assert.equal(await grade.isEnabled(), true);
        await grade.click();
        await view.panel
          .getByText("此前批改发送状态待核对，暂不能重新批改。", {
            exact: true,
          })
          .waitFor();
        assert.equal(await grade.isDisabled(), true);
        await grade.evaluate((button) => button.click());
        await view.panel
          .getByRole("button", { name: "刷新练习列表", exact: true })
          .click();
        await view.page.waitForTimeout(400);
        assert.equal(calls.length, 1);
        assert.equal(
          await view.answer.inputValue(),
          "Synthetic unsaved answer retained after an unknown delivery.",
        );
        await savedAnswer(view, view.savedText).waitFor();
        await capture(view.page, "390-unknown");
      },
    );
    await check(
      "模型禁用的受控响应不自动重发，保留当前和已保存的答案",
      async () => {
        const view = views[0],
          calls = [];
        await view.page.route(
          "**/api/local/v2/learning/grade",
          async (route) => {
            calls.push(route.request().postDataJSON());
            controlledGradeRequests.push({
              scenario: "disabled",
              payload: route.request().postDataJSON(),
            });
            return route.fulfill({
              status: 503,
              json: {
                contractVersion: "unnc-stage2-v1",
                error: {
                  code: "MODEL_DISABLED",
                  retryable: false,
                  requestId: randomUUID(),
                },
              },
            });
          },
        );
        const grade = view.panel.getByRole("button", {
          name: /^(?:AI|模拟) 批改已保存作答$/,
        });
        await grade.click();
        await view.panel
          .getByRole("alert")
          .filter({ hasText: "此次操作尚未核对完成" })
          .waitFor();
        assert.equal(await grade.isDisabled(), true);
        await grade.evaluate((button) => button.click());
        await view.page.waitForTimeout(400);
        assert.equal(calls.length, 1);
        assert.equal(
          await view.answer.inputValue(),
          "Synthetic preserved privacy-gate draft.",
        );
        await savedAnswer(view, view.savedText).waitFor();
        await capture(view.page, "1280-disabled");
      },
    );
  }
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(externalRequests, []);
  assert.deepEqual(gradeRequests, []);
  assert.deepEqual(uploadRequests, []);
  console.log(
    JSON.stringify(
      { captureOnly, checks: checks.length, screenshots },
      null,
      2,
    ),
  );
} catch (error) {
  failure = error;
  throw error;
} finally {
  fs.writeFileSync(
    path.join(evidence, `${phase}-report.json`),
    JSON.stringify(
      {
        provenance,
        checks,
        screenshots,
        pageErrors,
        externalRequests,
        gradeRequests,
        uploadRequests,
        controlledGradeRequests,
        ...(failure ? { failure: failure.stack } : {}),
      },
      null,
      2,
    ) + "\n",
  );
  for (const context of contexts) {
    for (const page of context.pages())
      await page.unrouteAll({ behavior: "wait" });
    await context.close();
  }
  await browser.close();
  await fixture.close({ failed: !!failure });
}
