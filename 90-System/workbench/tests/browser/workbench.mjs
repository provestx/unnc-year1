import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { testWorker } from "./fixture.mjs";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const worker = await testWorker();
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
  errors = [];
async function check(name, fn) {
  await fn();
  results.push(name);
  console.log("PASS " + name);
}
async function context(role, width = 1280) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } }),
    page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.goto(worker.url);
  await page.getByLabel("用户名").fill(role);
  await page.getByLabel("密码").fill(`synthetic-${role}-only`);
  await page.getByRole("button", { name: "进入工作台" }).click();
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
  await page.getByRole("link", { name, exact: true }).first().click();
}
async function noOverflow(page) {
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
  );
}
try {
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
    await page.getByRole("button", { name: "Close", exact: true }).click();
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
    await page.getByRole("button", { name: "Close", exact: true }).click();
  });
  await check("admin未保存导航/刷新保护与草稿保存中仍可输入", async () => {
    await nav(page, "掌握检测");
    await page
      .getByRole("button", { name: "开始掌握检测", exact: true })
      .click();
    const answer = page.getByLabel("我的回答");
    await answer.fill("First draft");
    page.once("dialog", (d) => d.dismiss());
    await nav(page, "课程与资料");
    assert.ok(new URL(page.url()).pathname.startsWith("/practice/"));
    assert.equal(await answer.inputValue(), "First draft");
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
  const preview = await context("preview", 375),
    p = preview.page;
  const writes = [];
  p.on("request", (r) => {
    if (r.method() !== "GET") writes.push(r.url());
  });
  await check(
    "375px preview只在内存作答/勾选，离开与前进后退可取消",
    async () => {
      await p
        .getByRole("button", { name: "开始掌握检测", exact: true })
        .click();
      await p
        .getByRole("button", { name: "开始掌握检测", exact: true })
        .click();
      await p.getByLabel("我的回答").fill("Preview memory only");
      await p.waitForTimeout(1300);
      assert.deepEqual(writes, []);
      p.once("dialog", (d) => d.dismiss());
      await p.goBack().catch(() => {});
      await p.waitForTimeout(150);
      assert.ok(new URL(p.url()).pathname.startsWith("/practice/"));
      assert.equal(
        await p.getByLabel("我的回答").inputValue(),
        "Preview memory only",
      );
      await p.getByRole("button", { name: "保存草稿" }).click();
      assert.deepEqual(writes, []);
      await noOverflow(p);
      assert.deepEqual(await p.evaluate(() => Object.keys(localStorage)), []);
      await p.screenshot({
        path: path.join(worker.temp, "preview-mobile.png"),
      });
      p.once("dialog", (d) => d.accept());
      await p.reload();
      await p.waitForSelector(".page-heading");
      assert.equal(await p.locator(".saved-session").count(), 0);
      await p.getByRole("button", { name: "Toggle Sidebar" }).click();
      await nav(p, "今天");
      await p.getByRole("checkbox").first().click();
      assert.deepEqual(writes, []);
      const rejected = await preview.ctx.request.post(
        worker.url + "/api/local/sessions",
        { data: { role: "admin", owner: "personal", items: [] } },
      );
      assert.equal(rejected.status(), 403);
    },
  );
  await check("375px课程搜索/阅读与URL可恢复，页面无横向溢出", async () => {
    await p.getByRole("button", { name: "Toggle Sidebar" }).click();
    await nav(p, "课程与资料");
    await p.locator(".course-card").first().click();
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
  await preview.ctx.close();
  const sync = await context("admin"),
    s = sync.page;
  await s.clock.install();
  let run = null,
    reads = 0,
    fail = true,
    completeRuns = true,
    failData = false,
    failedReads = 0;
  await s.route("**/api/local/sync", async (route) => {
    if (fail) {
      fail = false;
      await route.fulfill({ status: 502, json: { error: "合成同步失败" } });
      return;
    }
    run = { firedAt: new Date().toISOString(), url: null, finishedAt: null };
    reads = 0;
    await route.fulfill({ json: run });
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
  await check(
    "同步失败可重试，新服务器完成状态收敛，完成停止轮询",
    async () => {
      await s.getByRole("button", { name: "云端同步", exact: true }).click();
      await text(s, "合成同步失败");
      await s.getByRole("button", { name: "重试云端同步" }).click();
      await text(s, "学习助手同步中");
      await s.clock.runFor(15100);
      await text(s, "上次云端同步");
      const count = reads;
      await s.clock.runFor(45000);
      assert.equal(reads, count);
      assert.ok(
        await s
          .getByRole("button", { name: "云端同步", exact: true })
          .isEnabled(),
      );
    },
  );
  await check("超时状态允许重试且不继续后台轮询", async () => {
    run = {
      firedAt: new Date(Date.now() - 21 * 60 * 1000).toISOString(),
      url: null,
      finishedAt: null,
    };
    completeRuns = false;
    reads = -100;
    await s.reload();
    await text(s, "同步等待超时，可重试");
    const count = reads;
    await s.clock.runFor(60000);
    assert.equal(reads, count);
    assert.ok(
      await s
        .getByRole("button", { name: "云端同步", exact: true })
        .isEnabled(),
    );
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
  console.log(
    JSON.stringify(
      {
        checks: results.length,
        pageErrors: errors.length,
        widths: [375, 1280],
        results,
      },
      null,
      2,
    ),
  );
  if (process.env.BROWSER_EVIDENCE_DIR) {
    fs.mkdirSync(process.env.BROWSER_EVIDENCE_DIR, { recursive: true });
    for (const name of ["admin-desktop.png", "preview-mobile.png"])
      fs.copyFileSync(
        path.join(worker.temp, name),
        path.join(process.env.BROWSER_EVIDENCE_DIR, name),
      );
  }
} finally {
  await browser.close();
  await worker.close();
}
