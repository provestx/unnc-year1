import { navigateWorkbench } from "./navigation-helpers.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { testWorker } from "./fixture.mjs";
import { startNativeFixture } from "./native-fixture.mjs";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const worker = await testWorker();
let nativeWorker;
const executable =
  process.env.CHROMIUM_EXECUTABLE ||
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : undefined);
const browser = await chromium.launch({
  headless: true,
  ...(executable ? { executablePath: executable } : {}),
});
const results = [],
  errors = [],
  externalRequests = [],
  syncRequests = [],
  authenticatedCookies = new Map();
async function check(name, fn) {
  await fn();
  results.push(name);
  console.log("PASS " + name);
}
async function context(role, width = 1280) {
  const ctx = await browser.newContext({
      viewport: { width, height: 900 },
      ...(width <= 600 ? { hasTouch: true, isMobile: true } : {}),
    }),
    page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (
      request.method() === "POST" &&
      ["/api/local/sync", "/api/local/sessions/import"].includes(pathname)
    )
      syncRequests.push(pathname);
  });
  page.setDefaultTimeout(8000);
  await ctx.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === new URL(worker.url).origin)
      return route.continue();
    externalRequests.push(new URL(route.request().url()).origin);
    return route.abort();
  });
  const cookies = authenticatedCookies.get(role);
  if (cookies) {
    await ctx.addCookies(cookies);
    const response = await ctx.request.get(worker.url + "/auth/me");
    assert.equal(response.status(), 200);
    assert.equal((await response.json()).account.role, role);
    await page.goto(worker.url);
  } else {
    // The public home page links to login; it no longer embeds the form.
    await page.goto(worker.url + "/auth/login");
    await page.getByLabel("用户名").fill(role);
    await page.getByLabel("密码").fill(`synthetic-${role}-only`);
    await page.getByRole("button", { name: "进入工作台" }).click();
    await page.waitForSelector(".page-heading");
    const response = await ctx.request.get(worker.url + "/auth/me");
    assert.equal(response.status(), 200);
    assert.equal((await response.json()).account.role, role);
    authenticatedCookies.set(role, await ctx.cookies(worker.url));
  }
  await page.waitForSelector(".page-heading");
  return { ctx, page };
}
async function text(page, needle) {
  await page.getByText(needle, { exact: false }).first().waitFor();
}
async function settle(page) {
  await page.waitForFunction(() =>
    document.querySelector(".save-status")?.textContent?.includes("已保存"),
  );
  await page.waitForTimeout(100);
}
async function nav(page, name) {
  if (name === "课程与资料") {
    // The parent link itself selects courses. Its child can disappear during
    // a retained-view transition, and mobile navigation closes the drawer.
    await page.getByRole("link", { name, exact: true }).first().click();
    return;
  }
  await navigateWorkbench(page, name);
}
async function noOverflow(page) {
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
  );
}
async function courseRegressions() {
  const only = process.env.WORKBENCH_COURSE_CASE;
  assert.ok(!only || ["focus", "recent"].includes(only));
  const { ctx, page } = await context("admin"),
    revision = "synthetic/Week03/revision.md",
    otherFile = "synthetic/Week04/week04-transcript-01-class.md",
    details = [];
  let closing = false;
  const fixtureErrors = [],
    dataFixture = async (route) => {
      try {
        const response = await route.fetch(),
          data = await response.json();
        // Keep a real owned path/Worker file body. The synthetic metadata name
        // supplies the weakness entry absent from the generic fixture.
        const file = data.courses
          ?.find((course) => course.id === "CALC")
          ?.files.find((file) => file.path === revision);
        if (file) file.name = "recall-tracker.md";
        await route.fulfill({ response, json: data });
      } catch (error) {
        if (!closing) fixtureErrors.push(error.message);
      }
    };
  const selectedTab = async (label) => {
    await page.locator(".reader-dialog").waitFor({ state: "detached" });
    try {
      await page.waitForFunction(
        (label) =>
          document.activeElement?.closest(".course-tabs") &&
          document.activeElement?.getAttribute("aria-current") === "page" &&
          document.activeElement?.textContent.trim() === label,
        label,
        { timeout: 1500 },
      );
    } catch (error) {
      details.push({
        case: "reader-close-focus-state",
        expectedTab: label,
        ...(await page.evaluate(() => ({
          url: location.href,
          readerCount: document.querySelectorAll(".reader-dialog").length,
          identityPending: document.documentElement.hasAttribute(
            "data-workbench-revalidating",
          ),
          activeTag: document.activeElement?.tagName,
          activeText: document.activeElement?.textContent?.trim().slice(0, 150),
          selectedTab: document
            .querySelector('.course-tabs [aria-current="page"]')
            ?.textContent?.trim(),
          selectedTabVisible: !!document
            .querySelector('.course-tabs [aria-current="page"]')
            ?.getClientRects().length,
        }))),
      });
      throw error;
    }
  };
  try {
    await page.route("**/api/local/data", dataFixture);
    if (only !== "recent")
      await check(
        "非资料分区深链关闭回当前分区，弱项来源与Reader路径匹配恢复焦点",
        async () => {
          for (const [tab, label] of [
            ["tasks", "任务"],
            ["feedback", "反馈"],
            ["practice", "练习"],
            ["weakness", "弱项"],
          ]) {
            await page.goto(
              worker.url +
                "/courses?course=CALC&ctab=" +
                tab +
                "&file=" +
                encodeURIComponent(otherFile),
            );
            await text(page, "Synthetic revision");
            await page.waitForFunction(
              () =>
                !document.documentElement.hasAttribute(
                  "data-workbench-revalidating",
                ),
            );
            assert.equal(await page.getByLabel("搜索文件名").count(), 0);
            await page.keyboard.press("Escape");
            await selectedTab(label);
            assert.equal(new URL(page.url()).searchParams.get("ctab"), tab);
            assert.equal(new URL(page.url()).searchParams.has("file"), false);
          }
          const source = page.getByRole("button", {
            name: "查看题目状态",
            exact: true,
          });
          await source.evaluate((element) => {
            window.__weaknessSource = element;
          });
          await source.click();
          await text(page, "Synthetic revision");
          await page.keyboard.press("Escape");
          await page.locator(".reader-dialog").waitFor({ state: "detached" });
          await page.waitForFunction(
            () => document.activeElement === window.__weaknessSource,
            undefined,
            { timeout: 1500 },
          );
          // The retained weakness source points to A. Real Back returns to the
          // earlier file B deep link in this same component, with no B trigger.
          await page.goBack();
          await text(page, "Synthetic revision");
          await page.goBack();
          await page.locator(".reader-dialog").waitFor({ state: "detached" });
          await page.goBack();
          await text(page, "Synthetic revision");
          assert.equal(new URL(page.url()).searchParams.get("file"), otherFile);
          await page.keyboard.press("Escape");
          await selectedTab("弱项");
          assert.equal(
            await source.evaluate(
              (element) => element === document.activeElement,
            ),
            false,
          );
          details.push({
            case: "course-reader-focus",
            deepTabs: ["tasks", "feedback", "practice", "weakness"],
            sourceRestored: true,
            mismatchedSourceSkipped: true,
            fixture:
              "real owned Worker path/body; synthetic weakness metadata alias",
          });
        },
      );
    if (only !== "focus") {
      await page.goto(worker.url + "/courses?course=CALC");
      await page.locator(".course-tabs").waitFor();
      await page.waitForFunction(
        () =>
          !document.documentElement.hasAttribute("data-workbench-revalidating"),
      );
      await page.clock.install();
      await check(
        "课程最近练习GET持续pending在15秒取消，显式重试回读真实空记录",
        async () => {
          let reads = 0,
            notify,
            cancelled;
          const arrived = new Promise((resolve) => {
            notify = resolve;
          });
          page.on("requestfailed", (request) => {
            if (new URL(request.url()).pathname === "/api/local/history/recent")
              cancelled = request.failure();
          });
          await page.route("**/api/local/history/recent?**", async (route) => {
            reads++;
            if (reads === 1) {
              notify();
              return;
            }
            await route.continue();
          });
          await page
            .locator(".course-tabs")
            .getByRole("button", { name: "练习", exact: true })
            .click();
          let arrivalTimeout;
          try {
            await Promise.race([
              arrived,
              new Promise((_, reject) => {
                arrivalTimeout = setTimeout(
                  () => reject(new Error("recent GET did not start within 5s")),
                  5000,
                );
              }),
            ]);
          } finally {
            clearTimeout(arrivalTimeout);
          }
          await text(page, "正在读取最近练习…");
          await page.clock.fastForward(14000);
          assert.equal(
            await page
              .getByText("正在读取最近练习…", { exact: true })
              .isVisible(),
            true,
          );
          await page.clock.fastForward(1100);
          const timeoutAlert = page
            .getByRole("alert")
            .filter({ hasText: "最近练习读取超时，请重试。" });
          await timeoutAlert.waitFor({ timeout: 1500 });
          assert.equal(
            await timeoutAlert
              .getByRole("button", { name: "重试", exact: true })
              .isVisible(),
            true,
          );
          for (let n = 0; !cancelled && n < 20; n++)
            await new Promise((resolve) => setTimeout(resolve, 25));
          assert.match(
            cancelled?.errorText || "not cancelled",
            /ABORTED|CANCELLED/i,
          );
          await page.getByRole("button", { name: "重试", exact: true }).click();
          await text(page, "本课程尚无练习记录。");
          assert.equal(reads, 2);
          assert.equal(
            await page
              .getByRole("alert")
              .filter({ hasText: "最近练习读取超时，请重试。" })
              .count(),
            0,
          );
          await page.unroute("**/api/local/history/recent?**");
          details.push({
            case: "recent-timeout",
            timerMs: 15000,
            actualBrowserRequestAborted: true,
            recovery: "actual Worker/local D1 recent GET empty result",
          });
        },
      );
      await check(
        "最近练习重试或离开后的迟到JSON不能覆盖当前课程读取",
        async () => {
          await page
            .locator(".course-tabs")
            .getByRole("button", { name: "资料", exact: true })
            .click();
          await page.evaluate(() => {
            const original = window.fetch.bind(window);
            let reads = 0;
            window.__recentDelayed = [];
            window.fetch = async (...args) => {
              const response = await original(...args),
                url = new URL(String(args[0]), location.href);
              if (url.pathname !== "/api/local/history/recent") return response;
              reads++;
              if (reads !== 1 && reads !== 3) return response;
              await response.json(); // Real Worker response arrives before the controlled body delay.
              let release;
              const delayed = new Promise((resolve) => {
                release = resolve;
              });
              window.__recentDelayed.push({ release, signal: args[1].signal });
              response.json = () => delayed;
              return response;
            };
          });
          const practice = page
            .locator(".course-tabs")
            .getByRole("button", { name: "练习", exact: true });
          await practice.click();
          await page.waitForFunction(() => window.__recentDelayed.length === 1);
          await text(page, "正在读取最近练习…");
          await page.clock.fastForward(15001);
          await text(page, "最近练习读取超时，请重试。");
          assert.equal(
            await page.evaluate(() => window.__recentDelayed[0].signal.aborted),
            true,
          );
          await page.getByRole("button", { name: "重试", exact: true }).click();
          await text(page, "本课程尚无练习记录。");
          await page.evaluate(() =>
            window.__recentDelayed[0].release({
              sessions: [
                {
                  id: "synthetic-stale-timeout",
                  mode: "drill",
                  historyStatus: "failed",
                  updatedAt: "2030-01-02T00:00:00Z",
                },
              ],
            }),
          );
          await page.waitForTimeout(100);
          assert.doesNotMatch(
            await page.locator(".course-overview").innerText(),
            /批改失败/,
          );
          await page
            .locator(".course-tabs")
            .getByRole("button", { name: "资料", exact: true })
            .click();
          await practice.click();
          await page.waitForFunction(() => window.__recentDelayed.length === 2);
          await page
            .locator(".course-tabs")
            .getByRole("button", { name: "反馈", exact: true })
            .click();
          assert.equal(
            await page.evaluate(() => window.__recentDelayed[1].signal.aborted),
            true,
          );
          await practice.click();
          await text(page, "本课程尚无练习记录。");
          await page.evaluate(() =>
            window.__recentDelayed[1].release({
              sessions: [
                {
                  id: "synthetic-stale-left",
                  mode: "drill",
                  historyStatus: "grading",
                  updatedAt: "2030-01-03T00:00:00Z",
                },
              ],
            }),
          );
          await page.waitForTimeout(100);
          assert.doesNotMatch(
            await page.locator(".course-overview").innerText(),
            /批改中/,
          );
          details.push({
            case: "recent-late-body",
            ignoredAbortBodyDelay: "after actual Worker HTTP JSON",
            timeoutAndUnmountSignalAborted: true,
            staleResultsIgnored: true,
          });
        },
      );
    }
    assert.deepEqual(fixtureErrors, []);
  } catch (error) {
    details.push({
      failed: true,
      error: error.message,
      actual: {
        url: page.url(),
        alerts: await page.getByRole("alert").allTextContents(),
        recentLoading: await page
          .getByText("正在读取最近练习…", { exact: true })
          .isVisible(),
        retryVisible: await page
          .getByRole("button", { name: "重试", exact: true })
          .isVisible(),
      },
    });
    throw error;
  } finally {
    if (process.env.BROWSER_EVIDENCE_DIR) {
      fs.mkdirSync(process.env.BROWSER_EVIDENCE_DIR, { recursive: true });
      fs.writeFileSync(
        path.join(process.env.BROWSER_EVIDENCE_DIR, "course-p2-results.json"),
        JSON.stringify({ details, fixtureErrors }, null, 2) + "\n",
      );
    }
    closing = true;
    try {
      await page.unrouteAll({ behavior: "ignoreErrors" });
    } finally {
      await ctx.close();
    }
  }
}
try {
  await courseRegressions();
  const { ctx, page } = await context("admin");
  await check(
    "第3至7天任务显示最近截止，零到期回忆时无错误空状态",
    async () => {
      await page.route("**/api/local/data", async (route) => {
        const response = await route.fetch(),
          data = await response.json();
        data.questions.forEach((q) => (q.due = false));
        data.courses.forEach((c) => (c.due = 0));
        await route.fulfill({ json: data });
      });
      await page.getByRole("button", { name: "重新读取网站资料" }).click();
      await text(page, "七天内还有 1 项");
      assert.ok(
        (await page.locator(".today-focus").innerText()).includes(
          "第5天合成截止任务",
        ),
      );
      await page.unroute("**/api/local/data");
    },
  );
  await check("文件名、类型和周次联合检索；空结果可清除", async () => {
    await nav(page, "课程与资料");
    await page.locator(".course-card").first().click();
    await page.getByLabel("搜索文件名").fill("INTRO");
    assert.equal(await page.locator(".file-row").count(), 1);
    await page.getByLabel("搜索文件名").fill("");
    await page.getByRole("combobox", { name: "按教学周查看" }).click();
    await page.getByRole("option", { name: "官方 Week 03" }).click();
    await page.getByRole("combobox", { name: "按资料类型查看" }).click();
    await page.getByRole("option", { name: "课堂转录 · transcript" }).click();
    await text(page, "没有匹配的资料");
    await page.getByRole("button", { name: "清除筛选" }).click();
    assert.equal(await page.locator(".file-row").count(), 3);
  });
  await check("课程/周次/文件URL刷新恢复与浏览器前进后退", async () => {
    await page.getByRole("combobox", { name: "按教学周查看" }).click();
    await page.getByRole("option", { name: "官方 Week 04" }).click();
    assert.ok(page.url().includes("week=Week04"));
    await page.reload();
    await page.locator(".file-row").waitFor();
    assert.equal(await page.locator(".file-row").count(), 1);
    await page.goBack();
    await page.waitForFunction(
      () => new URL(location.href).searchParams.get("week") !== "Week04",
    );
    await page.goForward();
    await page.waitForFunction(
      () => new URL(location.href).searchParams.get("week") === "Week04",
    );
    await page.locator(".file-row").click();
    await text(page, "Synthetic revision");
    assert.ok(page.url().includes("file="));
    await page.reload();
    await text(page, "Synthetic revision");
    await page.getByRole("button", { name: "关闭资料", exact: true }).click();
    await page.waitForFunction(() =>
      document.activeElement?.classList.contains("file-row"),
    );
  });
  await check("PDF跳转、页码链接恢复与范围保护", async () => {
    await page.getByRole("combobox", { name: "按教学周查看" }).click();
    await page.getByRole("option", { name: "全部教学周" }).click();
    await page.locator(".file-row").filter({ hasText: "intro.pdf" }).click();
    await page.getByRole("button", { name: "跳转", exact: true }).waitFor();
    await page.waitForFunction(
      () => !document.querySelector(".pdf-jump button").disabled,
    );
    await page.getByLabel("跳转页码").fill("3");
    await page.getByRole("button", { name: "跳转", exact: true }).click();
    await page.getByRole("img", { name: /第 3 页/ }).waitFor();
    assert.ok(page.url().includes("page=3"));
    await page.reload();
    await page.getByRole("img", { name: /第 3 页/ }).waitFor();
    await page.waitForFunction(
      () => !document.querySelector(".pdf-jump button").disabled,
    );
    await page.getByLabel("跳转页码").fill("9");
    await page.getByRole("button", { name: "跳转", exact: true }).click();
    assert.ok(page.url().includes("page=3"));
    await page.getByRole("button", { name: "关闭资料", exact: true }).click();
  });
  await check("admin未保存导航/刷新保护与草稿保存中仍可输入", async () => {
    await nav(page, "回忆练习");
    await page
      .getByRole("button", { name: "开始回忆练习", exact: true })
      .click();
    const answer = page.getByLabel("我的回答");
    await answer.fill("First draft");
    const navigationDialogs = [];
    const onDialog = (dialog) => {
      navigationDialogs.push(dialog.type());
      void dialog.dismiss();
    };
    page.on("dialog", onDialog);
    await nav(page, "课程与资料");
    assert.ok(new URL(page.url()).pathname.startsWith("/courses"));
    assert.deepEqual(
      navigationDialogs,
      [],
      "Retained editor navigation must not ask to discard the answer",
    );
    await nav(page, "回忆练习");
    assert.equal(await answer.inputValue(), "First draft");
    page.off("dialog", onDialog);
    page.once("dialog", (d) => d.dismiss());
    await page.reload().catch(() => {});
    assert.equal(await answer.inputValue(), "First draft");
    let held = true;
    await page.route("**/api/local/sessions", async (route) => {
      const response = await route.fetch();
      if (held) {
        held = false;
        await new Promise((r) => setTimeout(r, 600));
      }
      await route.fulfill({ response });
    });
    await answer.fill("Auto saved");
    await text(page, "正在保存草稿");
    assert.equal(await answer.isEnabled(), true);
    await answer.fill("Auto saved with later typing");
    await settle(page);
    await page.unroute("**/api/local/sessions");
    const data = await (
      await ctx.request.get(worker.url + "/api/local/data")
    ).json();
    assert.equal(data.sessions.length, 1);
    assert.equal(
      (
        await (
          await ctx.request.get(
            worker.url + "/api/local/history/session?id=" + data.sessions[0].id,
          )
        ).json()
      ).session.items[0].answer,
      "Auto saved with later typing",
    );
  });
  await check(
    "保存失败重试、响应丢失查重、下一题同一轮次、刷新恢复",
    async () => {
      await page.getByRole("button", { name: "保存并进入下一题" }).click();
      await page.getByText("第 2 / 6 题", { exact: true }).waitFor();
      const answer = page.getByLabel("我的回答");
      let fail = true;
      await page.route("**/api/local/sessions", async (route) => {
        if (fail) {
          fail = false;
          await route.fulfill({ status: 503, json: { error: "合成失败" } });
        } else await route.continue();
      });
      await answer.fill("Second draft");
      await text(page, "保存失败：合成失败");
      assert.equal(await answer.inputValue(), "Second draft");
      await page.getByRole("button", { name: "重试保存" }).click();
      await settle(page);
      await page.unroute("**/api/local/sessions");
      let lost = true;
      const tokens = [];
      await page.route("**/api/local/sessions", async (route) => {
        tokens.push(route.request().postDataJSON().requestId);
        if (lost) {
          lost = false;
          await route.fetch();
          await route.abort("failed");
        } else await route.continue();
      });
      await answer.fill("Second draft after lost response");
      await text(page, "保存失败：");
      await page.getByRole("button", { name: "重试保存" }).click();
      await settle(page);
      assert.equal(tokens[0], tokens[1]);
      await page.unroute("**/api/local/sessions");
      const data = await (
        await ctx.request.get(worker.url + "/api/local/data")
      ).json();
      assert.equal(data.sessions.length, 1);
      assert.equal(
        (
          await (
            await ctx.request.get(
              worker.url +
                "/api/local/history/session?id=" +
                data.sessions[0].id,
            )
          ).json()
        ).session.items[1].answer,
        "Second draft after lost response",
      );
      await page.reload();
      await page.locator(".saved-session").first().click();
      assert.equal(
        await page.getByLabel("我的回答").inputValue(),
        "Second draft after lost response",
      );
      assert.ok(
        !/answer|requestId|owner|password/.test(new URL(page.url()).search),
      );
    },
  );
  await page.screenshot({ path: path.join(worker.temp, "admin-desktop.png") });
  await ctx.close();
  const reader = await context("admin"),
    r = reader.page,
    markdownPath = "synthetic/Week03/revision.md",
    otherMarkdownPath = "synthetic/Week04/week04-transcript-01-class.md";
  const readerSource = (file) => r.locator(`[data-study-file="${file}"]`);
  async function focusedSource(file) {
    await r.locator(".reader-dialog").waitFor({ state: "detached" });
    await r.waitForFunction(
      (file) => document.activeElement?.dataset.studyFile === file,
      file,
    );
  }
  await check(
    "Markdown Escape与重复前进后退均恢复当前资料按钮焦点",
    async () => {
      await r.goto(worker.url + "/courses?course=CALC");
      await readerSource(markdownPath).focus();
      await r.keyboard.press("Enter");
      await text(r, "Synthetic revision");
      await r.keyboard.press("Escape");
      await focusedSource(markdownPath);
      await readerSource(markdownPath).click();
      await text(r, "Synthetic revision");
      await r.goBack();
      await focusedSource(markdownPath);
      await r.goForward();
      await text(r, "Synthetic revision");
      await r.goBack();
      await focusedSource(markdownPath);
      // Return to file B through real browser history while the most recent
      // clicked trigger still points to A. Closing B must restore B's source.
      await readerSource(otherMarkdownPath).click();
      await text(r, "Synthetic revision");
      await r.keyboard.press("Escape");
      await focusedSource(otherMarkdownPath);
      await readerSource(markdownPath).click();
      await text(r, "Synthetic revision");
      await r.keyboard.press("Escape");
      await focusedSource(markdownPath);
      await r.goBack();
      await text(r, "Synthetic revision");
      await r.goBack();
      await focusedSource(markdownPath);
      await r.goBack();
      await text(r, "Synthetic revision");
      await r.keyboard.press("Escape");
      await focusedSource(otherMarkdownPath);
      // A direct URL and full page refresh have no retained trigger at all.
      await r.goto(
        worker.url +
          "/courses?course=CALC&file=" +
          encodeURIComponent(otherMarkdownPath),
      );
      await text(r, "Synthetic revision");
      await r.reload();
      await text(r, "Synthetic revision");
      await r.keyboard.press("Escape");
      await focusedSource(otherMarkdownPath);
    },
  );
  await check("资料深链来源被筛选隐藏时关闭回到可见搜索框", async () => {
    await r.goto(
      worker.url +
        "/courses?course=CALC&q=intro&file=" +
        encodeURIComponent(markdownPath),
    );
    await text(r, "Synthetic revision");
    assert.equal(await readerSource(markdownPath).count(), 0);
    await r.keyboard.press("Escape");
    await r.locator(".reader-dialog").waitFor({ state: "detached" });
    await r.waitForFunction(
      () => document.activeElement?.getAttribute("aria-label") === "搜索文件名",
    );
  });
  await r.goto(worker.url + "/courses?course=CALC");
  await readerSource(markdownPath).waitFor();
  await r.clock.install();
  await check("Markdown挂起GET在15秒后取消并显示可用重试入口", async () => {
    let reads = 0,
      notifyHeld;
    const held = new Promise((resolve) => (notifyHeld = resolve));
    await r.route("**/api/local/file?path=**", async (route) => {
      if (
        new URL(route.request().url()).searchParams.get("path") !== markdownPath
      )
        return route.continue();
      reads++;
      if (reads === 1) {
        notifyHeld();
        return; // Hold the actual intercepted GET until fetch aborts it.
      }
      await route.continue();
    });
    await readerSource(markdownPath).click();
    await held;
    await text(r, "正在读取…");
    const cancelled = r.waitForEvent("requestfailed", {
      predicate: (request) =>
        new URL(request.url()).searchParams.get("path") === markdownPath,
    });
    await r.clock.fastForward(15001);
    await text(r, "资料读取超时，请重试。");
    assert.match((await cancelled).failure().errorText, /ABORTED|CANCELLED/i);
    await r.screenshot({ path: path.join(worker.temp, "reader-timeout.png") });
    await r.getByRole("button", { name: "重试读取", exact: true }).click();
    await text(r, "Synthetic revision");
    assert.equal(reads, 2);
    await r.unroute("**/api/local/file?path=**");
    await r.keyboard.press("Escape");
    await focusedSource(markdownPath);
  });
  await check("Markdown重试或离开后迟到正文不能覆盖新读取", async () => {
    // Retain a synthetic body promise after the real HTTP GET completes. It
    // intentionally ignores AbortSignal to verify the stale-result guard in
    // addition to the actual transport cancellation checked above.
    await r.evaluate((file) => {
      const original = window.fetch.bind(window);
      let reads = 0;
      window.__readerDelayed = [];
      window.fetch = async (...args) => {
        const response = await original(...args),
          url = new URL(String(args[0]), location.href);
        if (
          url.pathname !== "/api/local/file" ||
          url.searchParams.get("path") !== file
        )
          return response;
        reads++;
        if (reads !== 1 && reads !== 3) return response;
        await response.text();
        let release;
        const delayed = new Promise((resolve) => (release = resolve));
        window.__readerDelayed.push({ release, signal: args[1].signal });
        response.text = () => delayed;
        return response;
      };
    }, markdownPath);
    await readerSource(markdownPath).click();
    await r.waitForFunction(() => window.__readerDelayed.length === 1);
    await r.clock.fastForward(15001);
    await text(r, "资料读取超时，请重试。");
    assert.equal(
      await r.evaluate(() => window.__readerDelayed[0].signal.aborted),
      true,
    );
    await r.getByRole("button", { name: "重试读取", exact: true }).click();
    await text(r, "Synthetic revision");
    await r.evaluate(() =>
      window.__readerDelayed[0].release("# STALE_TIMEOUT_BODY"),
    );
    await r.waitForTimeout(100);
    assert.equal(await r.getByText("STALE_TIMEOUT_BODY").count(), 0);
    await r.keyboard.press("Escape");
    await focusedSource(markdownPath);
    await readerSource(markdownPath).click();
    await r.waitForFunction(() => window.__readerDelayed.length === 2);
    await text(r, "正在读取…");
    await r.keyboard.press("Escape");
    await focusedSource(markdownPath);
    assert.equal(
      await r.evaluate(() => window.__readerDelayed[1].signal.aborted),
      true,
    );
    await readerSource(markdownPath).click();
    await text(r, "Synthetic revision");
    await r.evaluate(() =>
      window.__readerDelayed[1].release("# STALE_CLOSED_BODY"),
    );
    await r.waitForTimeout(100);
    assert.equal(await r.getByText("STALE_CLOSED_BODY").count(), 0);
    await r.keyboard.press("Escape");
    await focusedSource(markdownPath);
  });
  await reader.ctx.close();
  const protectedReader = await context("admin"),
    protectedPage = protectedReader.page;
  await check(
    "失败草稿跨资料页保留，隐藏草稿仍保护刷新且不拦资料导航",
    async () => {
      await protectedPage.route("**/api/local/sessions", (route) =>
        route.fulfill({ status: 503, json: { error: "合成草稿保存失败" } }),
      );
      await nav(protectedPage, "回忆练习");
      await protectedPage
        .getByRole("button", { name: "开始回忆练习", exact: true })
        .click();
      await protectedPage
        .getByLabel("我的回答")
        .fill("Synthetic protected reader draft");
      await text(protectedPage, "保存失败：合成草稿保存失败");
      let accept = false;
      const dialogs = [];
      const decide = (dialog) => {
        dialogs.push({ type: dialog.type(), message: dialog.message() });
        void (accept ? dialog.accept() : dialog.dismiss());
      };
      protectedPage.on("dialog", decide);
      const practiceIndex = await protectedPage.evaluate(
        () => history.state.workbenchIndex,
      );
      await nav(protectedPage, "回忆练习");
      assert.equal(dialogs.length, 0, "The current practice link is a no-op");
      await nav(protectedPage, "课程与资料");
      assert.equal(
        dialogs.length,
        0,
        "Course navigation retains the mounted failed answer",
      );
      assert.ok(new URL(protectedPage.url()).pathname.startsWith("/courses"));
      assert.equal(
        await protectedPage.evaluate(() => history.state.workbenchIndex),
        practiceIndex + 1,
      );
      await nav(protectedPage, "回忆练习");
      assert.equal(
        await protectedPage.getByLabel("我的回答").inputValue(),
        "Synthetic protected reader draft",
      );
      accept = true;
      await nav(protectedPage, "课程与资料");
      assert.equal(
        dialogs.length,
        0,
        "Returning through retained views never discards the failed answer",
      );
      assert.equal(
        await protectedPage.evaluate(() => history.state.workbenchIndex),
        practiceIndex + 3,
      );
      await protectedPage.locator(".course-card").first().click();
      const source = protectedPage.locator(
          `[data-study-file="${markdownPath}"]`,
        ),
        otherSource = protectedPage.locator(
          `[data-study-file="${otherMarkdownPath}"]`,
        );
      let reads = 0;
      protectedPage.on("request", (request) => {
        const url = new URL(request.url());
        if (
          url.pathname === "/api/local/file" &&
          url.searchParams.get("path") === markdownPath
        )
          reads++;
      });
      await source.click();
      await text(protectedPage, "Synthetic revision");
      const openedUrl = protectedPage.url(),
        originalReads = reads;
      await protectedPage.evaluate(() => {
        window.__protectedReaderBody = document.querySelector(
          ".reader-dialog .markdown-reader",
        );
      });
      assert.equal(
        dialogs.length,
        0,
        "Hidden practice does not block course or file navigation",
      );
      accept = false;
      let before = dialogs.length;
      await protectedPage.reload().catch(() => {});
      assert.equal(dialogs.length, before + 1);
      assert.equal(dialogs.at(-1).type, "beforeunload");
      await protectedPage.waitForTimeout(100);
      assert.equal(protectedPage.url(), openedUrl);
      assert.match(
        await protectedPage
          .locator(".reader-dialog .markdown-reader")
          .innerText(),
        /Synthetic revision/,
      );
      await protectedPage.screenshot({
        path: path.join(worker.temp, "reader-cancel-preserves-content.png"),
      });
      assert.equal(
        await protectedPage.evaluate(
          () =>
            window.__protectedReaderBody ===
            document.querySelector(".reader-dialog .markdown-reader"),
        ),
        true,
      );
      assert.equal(
        reads,
        originalReads,
        "Cancellation must retain the body without a compensating refetch",
      );
      before = dialogs.length;
      await protectedPage.keyboard.press("Escape");
      assert.equal(dialogs.length, before);
      await protectedPage
        .locator(".reader-dialog")
        .waitFor({ state: "detached" });
      await protectedPage.waitForFunction(
        (file) => document.activeElement?.dataset.studyFile === file,
        markdownPath,
      );
      // Read-only course/file transitions retain the hidden failed practice.
      before = dialogs.length;
      await otherSource.click();
      assert.equal(dialogs.length, before);
      await text(protectedPage, "Synthetic revision");
      await protectedPage
        .getByRole("button", { name: "关闭资料", exact: true })
        .click();
      await protectedPage
        .locator(".reader-dialog")
        .waitFor({ state: "detached" });
      await protectedPage.waitForFunction(
        (file) => document.activeElement?.dataset.studyFile === file,
        otherMarkdownPath,
      );
      await nav(protectedPage, "练习记录");
      await nav(protectedPage, "任务中心");
      await nav(protectedPage, "回忆练习");
      assert.equal(dialogs.length, before);
      assert.equal(
        await protectedPage.getByLabel("我的回答").inputValue(),
        "Synthetic protected reader draft",
        "Returning to practice preserves the failed answer",
      );
      await protectedPage.unroute("**/api/local/sessions");
      await protectedPage
        .getByRole("button", { name: "重试保存", exact: true })
        .click();
      await settle(protectedPage);
      await nav(protectedPage, "课程与资料");
      assert.equal(
        dialogs.length,
        before,
        "A successful save clears the leave guard",
      );
      protectedPage.off("dialog", decide);
    },
  );
  await protectedReader.ctx.close();
  nativeWorker = await startNativeFixture();
  const nativeContext = await browser.newContext({
    viewport: { width: 375, height: 900 },
    hasTouch: true,
    isMobile: true,
  });
  const p = await nativeContext.newPage();
  p.setDefaultTimeout(8000);
  p.on("pageerror", (error) => errors.push(error.message));
  await nativeContext.route("**/*", (route) => {
    if (
      new URL(route.request().url()).origin === new URL(nativeWorker.url).origin
    )
      return route.continue();
    externalRequests.push(new URL(route.request().url()).origin);
    return route.abort();
  });
  await check("已删除preview不能登录或读取本人/管理员学业数据", async () => {
    await p.goto(nativeWorker.url + "/auth/login");
    await p.getByLabel("用户名", { exact: true }).fill("preview");
    await p.getByLabel("密码", { exact: true }).fill("synthetic-preview-only");
    const rejected = p.waitForResponse(
      (response) =>
        response.url().endsWith("/auth/login") &&
        response.request().method() === "POST",
    );
    await p.getByRole("button", { name: "进入工作台", exact: true }).click();
    assert.equal((await rejected).status(), 401);
    assert.equal(
      (await nativeContext.request.get(nativeWorker.url + "/auth/me")).status(),
      401,
    );
    for (const route of ["/api/local/data", "/api/local/v2/learning/history"])
      assert.equal(
        (await nativeContext.request.get(nativeWorker.url + route)).status(),
        401,
      );
    assert.equal(await p.locator(".page-heading").count(), 0);
  });
  await nativeWorker.login(p);
  const source = await nativeWorker.seedLearning(nativeContext);
  await check(
    "375px普通账号选题不写入、未保存刷新可取消、本人作答自动保存并刷新恢复",
    async () => {
      const panel = await nativeWorker.openLearning(p, source, {
        start: false,
      });
      const writes = [];
      p.on("request", (request) => {
        if (request.method() !== "GET")
          writes.push(new URL(request.url()).pathname);
      });
      await panel.locator(".learning-question-list > summary").click();
      const selected = panel.getByRole("checkbox").first();
      await selected.uncheck();
      await selected.check();
      assert.deepEqual(writes, []);
      await panel
        .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
        .click();
      const focused = p.getByRole("region", {
        name: "回忆练习作答页",
        exact: true,
      });
      const answer = focused.getByRole("textbox", {
        name: "第 1 题作答",
        exact: true,
      });
      // Hold the existing autosave debounce with the browser clock; do not
      // replace the authenticated Worker response or shorten a product timer.
      const clockStart = new Date();
      await p.clock.install({ time: clockStart });
      await p.clock.pauseAt(new Date(clockStart.getTime() + 1000));
      const draft =
        "Native mobile draft: choosing one use forgoes the next best alternative.";
      await answer.fill(draft);
      // Advance rendering within the existing 800ms autosave debounce, then
      // confirm the passive draft effect reached the parent leave guard.
      // The real reload below must still produce its own trusted dialog.
      await p.clock.runFor(100);
      assert.equal(
        await p.evaluate(() => {
          const event = new Event("beforeunload", { cancelable: true });
          window.dispatchEvent(event);
          return event.defaultPrevented;
        }),
        true,
        "The unsaved draft must register refresh protection before reload",
      );
      let cancelled = false;
      p.once("dialog", (dialog) => {
        cancelled = true;
        return dialog.dismiss();
      });
      await p.reload().catch(() => {});
      assert.equal(
        cancelled,
        true,
        "An unsaved native draft must protect destructive refresh",
      );
      assert.equal(new URL(p.url()).pathname, "/practice/recall");
      assert.deepEqual(
        writes,
        ["/api/local/v2/learning/open"],
        "Selection, typing and cancelled refresh must not write an answer or call a retired API",
      );
      assert.equal(await answer.inputValue(), draft);
      const saved = p.waitForResponse(
        (response) =>
          response.url().endsWith("/api/local/v2/learning/answer") &&
          response.request().method() === "POST",
      );
      await p.clock.resume();
      const saveResponse = await saved;
      assert.equal(saveResponse.status(), 200);
      await focused.getByText(/作答已自动保存并确认/).waitFor();
      assert.equal(await answer.inputValue(), draft);
      const input = saveResponse.request().postDataJSON();
      const stored = await nativeWorker.api(
        nativeContext,
        "/api/local/v2/learning/session?sessionId=" + input.sessionId,
      );
      assert.equal(stored.status(), 200);
      assert.equal((await stored.json()).session.answers.at(-1).text, draft);
      await noOverflow(p);
      const cache = await p.evaluate(() =>
        Object.entries(localStorage).map(([key, value]) => ({
          key,
          value: JSON.parse(value),
        })),
      );
      for (const entry of cache) {
        assert.equal(entry.value.accountId, nativeWorker.users.native_alice.id);
        assert.equal(
          entry.key,
          "unnc:device-result:v2:" +
            nativeWorker.users.native_alice.id +
            ":" +
            entry.value.key,
        );
        assert.ok(
          [
            "courses:catalog",
            "materials:loaded",
            "tasks:workspace",
            "materials:library",
          ].includes(entry.value.key),
          "Only confirmed read models may be cached, never a practice draft",
        );
      }
      assert.ok(
        !JSON.stringify(cache).includes(draft),
        "Answer text must not enter localStorage",
      );
      assert.doesNotMatch(
        JSON.stringify(cache),
        /"(?:csrfToken|password|accessToken|refreshToken|authorization|cookie)"\s*:/i,
      );
      await p.screenshot({ path: path.join(worker.temp, "native-mobile.png") });
      await p.reload();
      await focused.waitFor();
      assert.equal(
        await answer.inputValue(),
        draft,
        "Refresh restores the server-confirmed answer in the current practice",
      );
      const denied = await nativeWorker.api(
        nativeContext,
        "/api/local/sessions",
        { role: "admin", owner: "personal", items: [] },
      );
      assert.equal(denied.status(), 403);
      assert.equal(
        writes.some((route) => route === "/api/local/sessions"),
        false,
      );
    },
  );
  await check("375px本人课程搜索/阅读与URL可恢复，页面无横向溢出", async () => {
    await p.getByRole("button", { name: "切换导航" }).click();
    await nav(p, "课程与资料");
    // Returning with a retained practice material opens its actions card.
    // Close that real modal before choosing a different course/legacy file.
    await p.getByRole("button", { name: "关闭资料操作", exact: true }).click();
    await p
      .locator(".course-card")
      .filter({ hasText: nativeWorker.users.native_alice.marker })
      .click();
    await p.getByLabel("搜索文件名").fill("lecture");
    await noOverflow(p);
    await p.locator(".file-row").click();
    await p.waitForFunction(
      () => !document.querySelector(".pdf-jump button").disabled,
    );
    await noOverflow(p);
    await p.getByLabel("跳转页码").fill("2");
    await p.getByRole("button", { name: "跳转", exact: true }).click();
    await p.getByRole("img", { name: /第 2 页/ }).waitFor();
    await noOverflow(p);
  });
  await check(
    "375px真实触控关闭本人资料按钮为中文且命中范围至少44px",
    async () => {
      const close = p.getByRole("button", { name: "关闭资料", exact: true });
      const box = await close.boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44);
      await p.screenshot({
        path: path.join(worker.temp, "reader-mobile-touch.png"),
      });
      await close.tap();
      await p.locator(".reader-dialog").waitFor({ state: "detached" });
      await p.waitForFunction(() =>
        document.activeElement?.classList.contains("file-row"),
      );
      await p.getByLabel("搜索文件名").fill("revision");
      await p.locator(".file-row").tap();
      await p
        .locator(".reader-dialog")
        .getByText(nativeWorker.users.native_alice.marker, { exact: true })
        .waitFor();
      await p.keyboard.press("Escape");
      await p.locator(".reader-dialog").waitFor({ state: "detached" });
      await p.waitForFunction(() =>
        document.activeElement?.classList.contains("file-row"),
      );
      await noOverflow(p);
    },
  );
  await nativeContext.close();
  const sync = await context("admin"),
    s = sync.page;
  await s.clock.install();
  let run = null,
    reads = 0,
    completeRuns = true,
    failData = false,
    failedReads = 0;
  await s.route(/\/api\/local\/(?:sync|sessions\/import)$/, async (route) => {
    await route.fulfill({ status: 409, json: { error: "手动同步入口已移除" } });
  });
  await s.route("**/api/local/data", async (route) => {
    if (failData) {
      failedReads++;
      await route.fulfill({ status: 503, json: { error: "合成状态读取失败" } });
      return;
    }
    const response = await route.fetch(),
      data = await response.json();
    if (run) {
      reads++;
      data.cloudSync =
        reads >= 2 && completeRuns
          ? {
              ...run,
              finishedAt: new Date(
                Date.parse(run.firedAt) + 1000,
              ).toISOString(),
            }
          : run;
    }
    await route.fulfill({ json: data });
  });
  await check("手动同步入口已移除，后台完成状态仍收敛并停止轮询", async () => {
    for (const name of ["云端同步", "重试云端同步", "立即入账"])
      assert.equal(
        await s.getByRole("button", { name, exact: true }).count(),
        0,
      );
    run = {
      firedAt: new Date(await s.evaluate(() => Date.now())).toISOString(),
      url: null,
      finishedAt: null,
    };
    reads = 0;
    await s.getByRole("button", { name: "重新读取网站资料" }).click();
    await text(s, "学习助手同步中");
    await s.clock.runFor(15100);
    await text(s, "上次云端同步");
    const count = reads;
    await s.clock.runFor(45000);
    assert.equal(reads, count);
    assert.equal(
      await s.getByRole("button", { name: "云端同步", exact: true }).count(),
      0,
    );
    assert.deepEqual(syncRequests, []);
  });
  await check("超时状态只允许刷新读取，不继续轮询或唤起同步", async () => {
    run = {
      firedAt: new Date(
        (await s.evaluate(() => Date.now())) - 21 * 60 * 1000,
      ).toISOString(),
      url: null,
      finishedAt: null,
    };
    completeRuns = false;
    reads = -100;
    await s.reload();
    await text(s, "同步等待超时，可刷新状态");
    const count = reads;
    await s.clock.runFor(60000);
    assert.equal(reads, count);
    assert.equal(
      await s.getByRole("button", { name: "云端同步", exact: true }).count(),
      0,
    );
    assert.deepEqual(syncRequests, []);
  });
  await check(
    "连续三次读取失败暂停查询，手动刷新重试并恢复完成状态",
    async () => {
      run = {
        firedAt: new Date(await s.evaluate(() => Date.now())).toISOString(),
        url: null,
        finishedAt: null,
      };
      reads = 0;
      await s.getByRole("button", { name: "重新读取网站资料" }).click();
      await text(s, "学习助手同步中");
      failData = true;
      for (let n = 1; n <= 3; n++) {
        await s.clock.runFor(15100);
        for (let attempt = 0; failedReads < n && attempt < 100; attempt++)
          await new Promise((r) => setTimeout(r, 50));
        assert.equal(failedReads, n);
        await new Promise((r) => setTimeout(r, 100));
      }
      await text(s, "连续三次读取失败");
      const count = failedReads;
      await s.clock.runFor(60000);
      assert.equal(failedReads, count);
      failData = false;
      completeRuns = true;
      reads = 1;
      await s.getByRole("button", { name: "重新读取网站资料" }).click();
      await text(s, "上次云端同步");
    },
  );
  await sync.ctx.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(externalRequests, []);
  assert.deepEqual(syncRequests, []);
  console.log(
    JSON.stringify(
      {
        checks: results.length,
        pageErrors: errors.length,
        externalRequests: externalRequests.length,
        syncRequests: syncRequests.length,
        widths: [375, 1280],
        results,
      },
      null,
      2,
    ),
  );
  if (process.env.BROWSER_EVIDENCE_DIR) {
    fs.mkdirSync(process.env.BROWSER_EVIDENCE_DIR, { recursive: true });
    for (const name of [
      "admin-desktop.png",
      "native-mobile.png",
      "reader-timeout.png",
      "reader-cancel-preserves-content.png",
      "reader-mobile-touch.png",
    ])
      fs.copyFileSync(
        path.join(worker.temp, name),
        path.join(process.env.BROWSER_EVIDENCE_DIR, name),
      );
  }
} finally {
  await browser.close();
  await worker.close();
  await nativeWorker?.close();
}
