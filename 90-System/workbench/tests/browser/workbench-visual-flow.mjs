// Actual cloud build with real synthetic login and isolated local Worker/D1.
// This suite does not submit answers for grading or contact external services.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { testWorker } from "./fixture.mjs";
import { startNativeFixture } from "./native-fixture.mjs";
import { locationHref, locationDefaults } from "../../lib/workbench-state.mjs";

const app = path.resolve(import.meta.dirname, "../.."),
  todayPath = locationHref(locationDefaults),
  phase = process.env.UI_FLOW_PHASE || "after",
  captureOnly = phase === "before",
  evidence = path.resolve(
    process.env.BROWSER_EVIDENCE_DIR || path.join(app, "outputs/ui-flow"),
  );
assert.match(phase, /^[a-z0-9-]+$/i);
fs.mkdirSync(evidence, { recursive: true });
const { chromium } = await import(
    process.env.PLAYWRIGHT_MODULE || "playwright"
  ),
  worker = await testWorker(),
  executablePath = process.env.CHROMIUM_EXECUTABLE || chromium.executablePath(),
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
const checks = [],
  screenshots = [],
  pageErrors = [],
  externalRequests = [],
  gradingRequests = [],
  contexts = [];
const observations = {};
const hash = (file) =>
  createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const provenance = {
  sha: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: app,
    encoding: "utf8",
  }).trim(),
  status: execFileSync("git", ["status", "--porcelain"], {
    cwd: app,
    encoding: "utf8",
  }).trim(),
  node: process.version,
  browser: browser.version(),
  executablePath,
  phase,
  captureOnly,
  sourceHashes: Object.fromEntries(
    [
      "app/page.tsx",
      "app/globals.css",
      "app/course-workspace.css",
      "app/courses-view.tsx",
      "app/stage2-workspace.tsx",
      "components/practice-upload-card.tsx",
      "components/practice-upload-card.css",
      "components/workbench-page-transition.tsx",
      "hooks/use-workbench-location.ts",
      "tests/browser/workbench-visual-flow.mjs",
      "dist/server/index.js",
    ]
      .filter((file) => fs.existsSync(path.join(app, file)))
      .map((file) => [file, hash(path.join(app, file))]),
  ),
  limitations:
    "Local synthetic compatibility and native accounts only; source hashes record the checkout at run time and do not prove equivalence to the separately hashed build. Native source creation uses the existing local model protocol stub, with no real provider request or grading. Viewport emulation is not physical mobile-device acceptance. No production or CI acceptance is claimed.",
};
async function check(name, fn) {
  await fn();
  checks.push(name);
  console.log("PASS " + name);
}
async function capture(page, name) {
  const filename = `${phase}-${name}.png`;
  await page.screenshot({
    path: path.join(evidence, filename),
    fullPage: true,
  });
  screenshots.push(filename);
}
async function login(
  width = 1280,
  reducedMotion = "no-preference",
  fallback = false,
  fixture = worker,
) {
  const context = await browser.newContext({
    viewport: { width, height: width <= 600 ? 844 : 900 },
    reducedMotion,
  });
  contexts.push(context);
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== fixture.url) {
      externalRequests.push(url.origin + url.pathname);
      return route.abort();
    }
    if (/\/(?:grade|grading)(?:\/|$)/.test(url.pathname)) {
      gradingRequests.push(url.pathname);
      return route.abort();
    }
    return route.continue();
  });
  await context.addInitScript(
    ({ fallback }) => {
      window.__uiFlowAnimations = [];
      window.__uiFlowTransitions = [];
      if (fallback)
        Object.defineProperty(document, "startViewTransition", {
          configurable: true,
          value: undefined,
        });
      window.__uiFlowNativeAvailable = !!document.startViewTransition;
      if (document.startViewTransition) {
        const start = document.startViewTransition.bind(document);
        document.startViewTransition = (...args) => {
          const transition = start(...args),
            record = { transition, finished: false, skipped: 0, styles: null },
            skip = transition.skipTransition.bind(transition);
          transition.skipTransition = () => {
            record.skipped++;
            return skip();
          };
          window.__uiFlowTransitions.push(record);
          void transition.ready.then(
            () => {
              const root = document.documentElement;
              record.styles = {
                old: getComputedStyle(
                  root,
                  "::view-transition-old(workbench-page)",
                ).animationName,
                new: getComputedStyle(
                  root,
                  "::view-transition-new(workbench-page)",
                ).animationName,
              };
            },
            () => {},
          );
          const finish = () => {
            record.finished = true;
          };
          void transition.finished.then(finish, finish);
          return transition;
        };
      }
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        const animation = animate.apply(this, args);
        if (this.matches(".workbench-page"))
          window.__uiFlowAnimations.push({
            page: this.getAttribute("data-page"),
            frames: animation.effect.getKeyframes(),
            duration: animation.effect.getTiming().duration,
          });
        return animation;
      };
    },
    { fallback },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  if (fixture.login) await fixture.login(page);
  else {
    await page.goto(fixture.url + "/auth/login");
    await page.getByLabel("用户名", { exact: true }).fill("admin");
    await page.getByLabel("密码", { exact: true }).fill("synthetic-admin-only");
    await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  }
  await page.locator(".page-heading").waitFor();
  await settled(page);
  return page;
}
async function settled(page) {
  await page.waitForFunction(() => {
    const wrapper = document.querySelector(".workbench-page");
    return (
      (!wrapper ||
        wrapper
          .getAnimations()
          .every((animation) =>
            ["finished", "idle"].includes(animation.playState),
          )) &&
      window.__uiFlowTransitions.every((transition) => transition.finished)
    );
  });
}
async function nav(page, name, pathname) {
  if (page.viewportSize().width <= 600)
    await page
      .getByRole("button", { name: /^(?:Toggle Sidebar|切换导航)$/ })
      .click();
  await page.locator(".nav-item").getByText(name, { exact: true }).click();
  await page.waitForFunction(
    (expected) => location.pathname === expected,
    pathname,
  );
  await settled(page);
  if (page.viewportSize().width <= 600) {
    // Radix retains its modal privacy/focus boundary until the closing sheet
    // animation finishes, independently of the page transition's lifetime.
    await page
      .locator('[data-slot="sheet-content"]')
      .waitFor({ state: "hidden" });
    await page
      .getByRole("button", { name: /^(?:Toggle Sidebar|切换导航)$/ })
      .waitFor({ state: "visible" });
  }
}
async function noOverflow(page) {
  const sizes = await page.evaluate(() => ({
    viewport: innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  assert.ok(
    sizes.document <= sizes.viewport && sizes.body <= sizes.viewport,
    JSON.stringify(sizes),
  );
}
async function animationCount(page) {
  return page.evaluate(() => window.__uiFlowAnimations.length);
}
async function transitionCount(page) {
  return page.evaluate(() => window.__uiFlowTransitions.length);
}
function report(error) {
  fs.writeFileSync(
    path.join(evidence, `${phase}-report.json`),
    JSON.stringify(
      {
        provenance,
        checks,
        screenshots,
        pageErrors,
        externalRequests,
        gradingRequests,
        observations,
        ...(error ? { failure: error.stack } : {}),
      },
      null,
      2,
    ) + "\n",
  );
}
let failure, nativeFixture;
try {
  const desktop = await login();
  await capture(desktop, "desktop-today");
  await nav(desktop, "课程与资料", "/courses");
  await desktop.locator(".course-card").first().waitFor();
  await capture(desktop, "desktop-courses");
  await nav(desktop, "回忆练习", "/practice/mastery");
  await desktop.locator(".practice-main").waitFor();
  await capture(desktop, "desktop-practice");
  const mobile390 = await login(390);
  await nav(mobile390, "课程与资料", "/courses");
  await mobile390.locator(".course-card").first().waitFor();
  await capture(mobile390, "mobile-390-courses");

  if (!captureOnly) {
    await check(
      "真实导航和浏览器返回保持容器，原生过渡同时淡出旧页和淡入新页",
      async () => {
        await desktop.locator(".workbench-page[data-page]").waitFor();
        await desktop.evaluate(() => {
          window.__uiFlowWrapper = document.querySelector(".workbench-page");
        });
        assert.equal(
          await desktop.evaluate(() => window.__uiFlowNativeAvailable),
          true,
        );
        const before = await transitionCount(desktop);
        await nav(desktop, "任务中心", "/tasks");
        assert.ok((await transitionCount(desktop)) > before);
        await nav(desktop, "课程与资料", "/courses");
        await desktop.goBack();
        await desktop.waitForFunction(() => location.pathname === "/tasks");
        await desktop.getByLabel("任务搜索").waitFor();
        await settled(desktop);
        assert.equal(
          await desktop.evaluate(
            () =>
              window.__uiFlowWrapper ===
              document.querySelector(".workbench-page"),
          ),
          true,
        );
        const animation = await desktop.evaluate(
          () => window.__uiFlowTransitions.at(-1).styles,
        );
        assert.deepEqual(animation, {
          old: "workbench-page-out",
          new: "workbench-page-in",
        });
      },
    );
    await check(
      "输入筛选只更新URL，不触发切页动画且保持输入节点和焦点",
      async () => {
        const search = desktop.getByLabel("任务搜索"),
          before = await animationCount(desktop),
          nativeBefore = await transitionCount(desktop),
          pageKey = await desktop
            .locator(".workbench-page")
            .getAttribute("data-page");
        await search.focus();
        await search.evaluate((element) => {
          window.__uiFlowSearch = element;
        });
        await search.pressSequentially("Synthetic filter", { delay: 12 });
        await desktop.waitForFunction(() =>
          location.search.includes("tq=Synthetic"),
        );
        await desktop.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        );
        assert.equal(await animationCount(desktop), before);
        assert.equal(await transitionCount(desktop), nativeBefore);
        assert.equal(
          await desktop.locator(".workbench-page").getAttribute("data-page"),
          pageKey,
        );
        assert.equal(
          await search.evaluate(
            (element) =>
              element === window.__uiFlowSearch &&
              document.activeElement === element,
          ),
          true,
        );
        assert.equal(await search.inputValue(), "Synthetic filter");
      },
    );
    await check("快速切换后页面可见、动画收敛且容器没有重挂载", async () => {
      observations.rapid = await desktop.evaluate(() => {
        const steps = [];
        for (const name of ["今天", "课程与资料", "回忆练习", "今天"]) {
          [...document.querySelectorAll(".nav-item")]
            .find((element) => element.textContent.trim() === name)
            .click();
          steps.push({
            name,
            path: location.pathname,
            page: document.querySelector(".workbench-page").dataset.page,
          });
        }
        return steps;
      });
      console.log("RAPID " + JSON.stringify(observations.rapid));
      await desktop.waitForFunction(
        (today) => location.pathname === today,
        todayPath,
      );
      await settled(desktop);
      assert.equal(
        await desktop.evaluate(() => {
          const wrapper = document.querySelector(".workbench-page"),
            style = getComputedStyle(wrapper);
          return (
            wrapper === window.__uiFlowWrapper &&
            Number(style.opacity) === 1 &&
            style.visibility === "visible" &&
            wrapper.getClientRects().length > 0 &&
            wrapper.dataset.page.startsWith("today:") &&
            wrapper.getAnimations().length === 0
          );
        }),
        true,
      );
    });
    await check("减少动态效果设置不创建页面动画，路由仍正常切换", async () => {
      const reduced = await login(1280, "reduce");
      await nav(reduced, "课程与资料", "/courses");
      await nav(reduced, "回忆练习", "/practice/mastery");
      await nav(reduced, "任务中心", "/tasks");
      assert.equal(await animationCount(reduced), 0);
      assert.equal(await transitionCount(reduced), 0);
      assert.equal(
        await reduced
          .locator(".workbench-page")
          .evaluate((element) => getComputedStyle(element).opacity),
        "1",
      );
    });
    await check("隐私和维护门禁立即隐藏过渡快照并停止原生过渡", async () => {
      for (const attribute of [
        "data-workbench-revalidating",
        "data-workbench-session-hidden",
        "data-workbench-maintenance",
      ]) {
        const observation = await desktop.evaluate(async (attribute) => {
          const link = [...document.querySelectorAll(".nav-item")].find(
            (element) =>
              element.textContent.trim() ===
              (location.pathname === "/tasks" ? "今天" : "任务中心"),
          );
          link.click();
          const record = window.__uiFlowTransitions.at(-1);
          await record.transition.ready;
          document.documentElement.setAttribute(attribute, "true");
          const display = getComputedStyle(
            document.documentElement,
            "::view-transition",
          ).display;
          await new Promise((resolve) => setTimeout(resolve, 0));
          const skipped = record.skipped;
          document.documentElement.removeAttribute(attribute);
          return { display, skipped };
        }, attribute);
        assert.equal(observation.display, "none", attribute);
        assert.ok(observation.skipped > 0, attribute);
        await settled(desktop);
      }
    });
    await check(
      "不支持原生过渡时使用短淡入，减少动态效果时跳过回退动画",
      async () => {
        const fallback = await login(1280, "no-preference", true);
        await nav(fallback, "课程与资料", "/courses");
        await nav(fallback, "任务中心", "/tasks");
        assert.equal(await transitionCount(fallback), 0);
        const animation = await fallback.evaluate(() =>
          window.__uiFlowAnimations.at(-1),
        );
        assert.ok(animation.duration > 0 && animation.duration <= 200);
        assert.ok(Number(animation.frames[0].opacity) < 1);
        assert.equal(Number(animation.frames.at(-1).opacity), 1);
        const reduced = await login(1280, "reduce", true);
        await nav(reduced, "课程与资料", "/courses");
        assert.equal(await animationCount(reduced), 0);
        assert.equal(await transitionCount(reduced), 0);
      },
    );
    for (const width of [320, 390]) {
      await check(
        `${width}px页面没有横向溢出，手机菜单和页面入口可操作`,
        async () => {
          const page = width === 390 ? mobile390 : await login(width);
          for (const [name, pathname] of [
            ["课程与资料", "/courses"],
            ["回忆练习", "/practice/mastery"],
            ["任务中心", "/tasks"],
            ["今天", todayPath],
          ]) {
            await nav(page, name, pathname);
            await noOverflow(page);
            assert.equal(
              await page
                .getByRole("button", {
                  name: /^(?:Toggle Sidebar|切换导航)$/,
                })
                .isVisible(),
              true,
            );
          }
          await capture(page, `mobile-${width}-today`);
        },
      );
    }
    await check(
      "真实合成普通账号的课程与练习在390px无溢出并保留作答焦点",
      async () => {
        nativeFixture = await startNativeFixture();
        const page = await login(390, "no-preference", false, nativeFixture);
        await nav(page, "课程与资料", "/courses");
        await noOverflow(page);
        await check(
          "新建课程默认折叠，展开和折叠保持同一输入草稿",
          async () => {
            const disclosure = page.locator("details.course-create-disclosure"),
              summary = disclosure.locator(":scope > summary");
            assert.equal(
              await disclosure.evaluate((element) => element.open),
              false,
            );
            await summary.click();
            const name = disclosure.getByLabel("课程名称", { exact: true });
            await name.fill("Synthetic retained course draft");
            await name.evaluate((element) => {
              window.__uiFlowCourseName = element;
            });
            await summary.click();
            assert.equal(
              await disclosure.evaluate((element) => element.open),
              false,
            );
            await summary.click();
            assert.equal(
              await name.inputValue(),
              "Synthetic retained course draft",
            );
            assert.equal(
              await name.evaluate(
                (element) => element === window.__uiFlowCourseName,
              ),
              true,
            );
            await name.fill("");
            await summary.click();
          },
        );
        await check(
          "课程上传浮层开关保持路由、同一文件草稿和入口焦点",
          async () => {
            const file = page.locator('.intake-panel input[type="file"]'),
              trigger = page.getByRole("button", {
                name: "上传资料",
                exact: true,
              }),
              dialog = page.getByRole("dialog", {
                name: "上传资料",
                exact: true,
              }),
              beforeURL = page.url(),
              before = await transitionCount(page);
            assert.equal(await file.isVisible(), false);
            assert.equal(await trigger.count(), 1);
            await trigger.click();
            await dialog.waitFor();
            await file.setInputFiles({
              name: "synthetic-modal-draft.pdf",
              mimeType: "application/pdf",
              buffer: Buffer.from(
                "%PDF-1.4\nSynthetic file selection only\n%%EOF",
              ),
            });
            await file.evaluate((element) => {
              window.__uiFlowFile = element;
            });
            await dialog
              .getByRole("button", { name: "关闭上传卡片", exact: true })
              .click();
            await dialog.waitFor({ state: "hidden" });
            assert.equal(page.url(), beforeURL);
            assert.equal(
              await trigger.evaluate(
                (element) => document.activeElement === element,
              ),
              true,
            );
            assert.equal(await transitionCount(page), before);
            await trigger.click();
            await dialog.waitFor();
            assert.deepEqual(
              await file.evaluate((element) => ({
                same: element === window.__uiFlowFile,
                name: element.files[0]?.name,
              })),
              { same: true, name: "synthetic-modal-draft.pdf" },
            );
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "hidden" });
          },
        );
        const source = await nativeFixture.seedLearning(page.context());
        await page.reload();
        await page.locator(".page-heading").waitFor();
        await page
          .locator(".course-card")
          .filter({ hasText: "ECON" })
          .first()
          .waitFor();
        const nativeCourse = page
          .locator(".course-card")
          .filter({ hasText: "ECON" })
          .first();
        assert.equal(
          await nativeCourse.getByText("打开课程", { exact: true }).count(),
          1,
        );
        assert.equal(
          await nativeCourse.getByText(/0 份资料|尚未出回忆题/).count(),
          0,
        );
        await noOverflow(page);
        await capture(page, "native-mobile-390-courses");
        const nativeDesktop = await login(
          1280,
          "no-preference",
          false,
          nativeFixture,
        );
        await nav(nativeDesktop, "课程与资料", "/courses");
        await noOverflow(nativeDesktop);
        await capture(nativeDesktop, "native-desktop-courses");
        const panel = await nativeFixture.openLearning(page, source);
        await settled(page);
        const answer = panel.getByRole("textbox", { name: "我的新作答" });
        await answer.fill(
          "Synthetic draft: the next best alternative forgone.",
        );
        await answer.evaluate((element) => {
          window.__uiFlowAnswer = element;
          element.setSelectionRange(5, 16, "backward");
        });
        await noOverflow(page);
        await capture(page, "native-mobile-390-practice");
        assert.doesNotMatch(
          await page.locator(".page-heading").innerText(),
          /\b(?:undefined|null)\b/,
          "Missing optional metadata must not become literal placeholder text",
        );
        assert.equal(
          await answer.evaluate((element) => element === window.__uiFlowAnswer),
          true,
        );
        assert.equal(
          await answer.inputValue(),
          "Synthetic draft: the next best alternative forgone.",
        );
        assert.equal(
          await answer.evaluate(
            (element) => document.activeElement === element,
          ),
          true,
        );
      },
    );
  }
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(externalRequests, []);
  assert.deepEqual(gradingRequests, []);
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
  report(failure);
  for (const context of contexts) {
    for (const page of context.pages())
      await page.unrouteAll({ behavior: "wait" });
    await context.close();
  }
  await browser.close();
  await worker.close({ failed: !!failure });
  await nativeFixture?.close({ failed: !!failure });
}
