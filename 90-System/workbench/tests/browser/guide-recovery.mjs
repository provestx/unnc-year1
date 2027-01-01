// Disposable local accounts and document bytes. Only the named responses
// are intercepted. Assertions for saving, archiving and tasks use the Worker.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startNativeFixture } from "./native-fixture.mjs";
import { launchBrowser, localPage } from "../ui120-engine.mjs";
import { officeSample } from "../fixtures/stage2-dataset.mjs";

const evidence = process.env.GUIDE_RECOVERY_DIR;
if (evidence) fs.mkdirSync(evidence, { recursive: true });
const users = [
  "guide_mobile",
  "guide_recovery",
  "guide_tabs",
  "guide_file",
  "guide_notice",
  "guide_slow",
  "guide_catalog",
  "guide_home",
];
const f = await startNativeFixture({
  usernames: users,
  emptyAccounts: users,
  questionCount: 2,
});
const browser = await launchBrowser();
const errors = [];
let page;
const observe = (p) => {
  p.setDefaultTimeout(15000);
  p.on("pageerror", (err) => errors.push(err.message));
  return p;
};
async function start(i, opts = {}) {
  page = observe(
    await localPage(browser, {
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
      reducedMotion: "reduce",
      ...opts,
    }),
  );
  await page
    .context()
    .route("**/*", (r) =>
      new URL(r.request().url()).origin === f.url ? r.continue() : r.abort(),
    );
  await f.login(page, users[i]);
  await guide().waitFor();
}
const btn = (name, p = page) =>
  p.getByRole("button", { name, exact: true }).first();
const guide = () => page.locator(".first-practice-guide");
const primary = () => guide().locator(".first-practice-primary").click();
const stage = (n) =>
  page.locator('.first-practice-guide[data-guide-step="' + n + '"]').waitFor();
const snap = async (id) => {
  if (evidence)
    await page.screenshot({
      path: path.join(evidence, id + ".png"),
      animations: "disabled",
    });
};
const course = async () => {
  await stage(1);
  await primary();
  await page.locator('[data-first-practice="open-course"]').click();
  await page
    .locator(".course-create-dialog")
    .getByLabel("课程名称", { exact: true })
    .fill("微观经济学");
  await btn("创建课程").click();
  await stage(2);
  await btn("上传资料").waitFor();
};
const selectFile = async (valid = true) => {
  await btn("上传资料").click();
  await page.locator("dialog[open] input[type=file]").setInputFiles({
    name: valid ? "Seminar 4 · 课堂笔记.docx" : "损坏的文件.docx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: valid
      ? Buffer.from(officeSample("docx"))
      : Buffer.from("invalid docx"),
  });
};
const checkbox = () =>
  page.getByRole("checkbox", { name: "识别扫描页文字与整理资料" });
const nav = (label) =>
  page
    .locator('.studio-nav-tab[aria-label="' + label + '"]')
    .first()
    .click();
const checkHit = async () => {
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  await page.waitForFunction(() => scrollY === 0);
  await primary();
  const target = page.locator('[data-guide-located="true"]');
  await target.waitFor();
  const point = await target.evaluate((e) => {
    const r = e.getBoundingClientRect(),
      x = Math.round(r.x + r.width / 2),
      y = Math.round(r.y + r.height / 2);
    return {
      x,
      y,
      name: e.innerText,
      center: e.contains(document.elementFromPoint(x, y)),
      lower: e.contains(document.elementFromPoint(x, r.bottom - 4)),
    };
  });
  assert.equal(point.name, "上传资料");
  assert.ok(point.center && point.lower, JSON.stringify(point));
  return point;
};
const tests = {
  async homeUpload() {
    await start(7);
    await course();
    const gate = Promise.withResolvers();
    const model = Promise.withResolvers();
    await page.route("**/api/local/v2/me", async (route) => {
      const response = await route.fetch();
      const headers = response.headers();
      delete headers["x-stage2-model-mode"];
      await route.fulfill({ response, headers });
    });
    await page.route("**/api/local/v2/model-status", async (route) => {
      // Explicit mode transition gives the test a visible completion signal.
      // Keep the authenticated worker's owner and grant revision intact.
      await model.promise;
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: { ...response.headers(), "x-stage2-model-mode": "synthetic" },
      });
    });
    await page.route("**/api/local/v2/courses", async (route) => {
      await gate.promise;
      await route.continue();
    });
    await page.goto(f.url + "/today");
    await page.locator(".home-upload-button").click();
    const dialog = page.locator("dialog.practice-upload-card[open]");
    await dialog.waitFor();
    const measure = () =>
      dialog.evaluate((el) => {
        const top = (selector) =>
          el.querySelector(selector)?.getBoundingClientRect().top;
        return {
          top: el.getBoundingClientRect().top,
          picker: top(".upload-file-picker"),
          kind: top(".upload-kind"),
          course: top(".intake-course-step"),
          submit: top("[data-guide-upload-submit]"),
          scroll: el.scrollTop,
          background: window.scrollY,
        };
      });
    await dialog.getByText(/正在读取课程目录/).waitFor();
    assert.equal(await dialog.getByText(/AI 草稿服务尚未启用/).count(), 0);
    const before = await measure();
    await snap("home-loading");
    gate.resolve();
    await dialog.locator(".intake-course-step:enabled").waitFor();
    await page.evaluate(() => document.fonts.ready);
    await snap("home-ready");
    const after = await measure();
    console.log({ before, after });
    assert.ok(Math.abs(after.top - before.top) <= 1);
    assert.ok(Math.abs(after.picker - before.picker) <= 1);
    assert.ok(Math.abs(after.kind - before.kind) <= 1);
    assert.equal(after.scroll, before.scroll);
    await dialog.getByRole("button", { name: "上传日程" }).click();
    assert.ok(Math.abs((await measure()).top - before.top) <= 1);
    await dialog.getByRole("button", { name: "上传资料", exact: true }).click();
    await dialog.locator("input[type=file]").setInputFiles({
      name: "Seminar 4 · 课堂笔记.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from(officeSample("docx")),
    });
    assert.ok(Math.abs((await measure()).picker - before.picker) <= 1);
    const input = await dialog.locator("input[type=file]").elementHandle();
    const selected = await measure();
    model.resolve();
    await dialog.getByText("当前为演示数据").waitFor();
    assert.ok(
      await input.evaluate((el) => el.isConnected && el.files.length === 1),
    );
    const resolved = await measure();
    assert.equal(resolved.scroll, selected.scroll);
    assert.equal(resolved.background, selected.background);
    assert.ok(Math.abs(resolved.picker - selected.picker) <= 1);
    await snap("home-selected");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.locator(".home-upload-button").click();
    await dialog.waitFor();
    assert.equal(
      await dialog
        .locator("input[type=file]")
        .evaluate((el) => el.files.length),
      1,
    );
  },
  async catalog() {
    await start(6);
    await page.addInitScript(() => {
      delete Crypto.prototype.randomUUID;
      delete AbortSignal.any;
      delete AbortSignal.timeout;
    });
    const chunk = /\/courses-view-[^/]+\.js(?:\?.*)?$/;
    let requests = 0;
    let offline = false;
    let writes = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/v2/courses"))
        writes++;
    });
    await page.route(chunk, (route) => {
      requests++;
      return offline || requests === 1
        ? route.abort("failed")
        : route.continue();
    });
    await page.route(/\/(StudyMarkdown|tasks-view)-[^/]+\.js$/, (route) =>
      route.abort("failed"),
    );
    await page.goto(f.url + "/courses");
    await page.locator('[data-first-practice="open-course"]').waitFor();
    assert.ok(requests >= 2);
    assert.equal(writes, 0);
    offline = true;
    await page.reload();
    const fallback = page.getByRole("region", { name: "简版课程目录" });
    await fallback.waitFor();
    await snap("catalog-recovery");
    await guide().getByText("定位当前操作").waitFor();
    const name = fallback.getByLabel("课程名称", { exact: true });
    await primary();
    await name.fill("课程加载恢复测试");
    assert.equal(await btn("重新加载完整目录").isDisabled(), true);
    await btn("创建课程").click();
    await stage(2);
    await btn("上传资料").waitFor();
    assert.equal(writes, 1);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await snap("catalog-created");
    offline = false;
    await btn("重新加载完整目录").click();
    await fallback.waitFor({ state: "detached" });
    await btn("上传资料").waitFor();
    assert.equal(writes, 1);
  },
  async slowStart() {
    await start(5);
    const history = Promise.withResolvers();
    const materials = Promise.withResolvers();
    await page.route("**/learning/tutorial-completion", async (route) => {
      await history.promise;
      await route.continue();
    });
    await page.route("**/materials/mine", async (route) => {
      await materials.promise;
      await route.continue();
    });
    try {
      await page.goto(f.url + "/today");
      await page.getByText("正在核对练习进度，可以先去选课。").waitFor();
      await btn("前往课程").click();
      await page.waitForURL("**/courses");
      history.resolve();
      await guide().getByText("建一门课程").waitFor();
      await primary();
      await page.locator('[data-first-practice="open-course"]').click();
      await page.locator(".course-create-dialog").waitFor();
      await page.keyboard.press("Escape");
      await page.goto(f.url + "/tasks");
      await btn("前往课程").click();
      await page.waitForURL("**/courses");
      await guide().getByText("建一门课程").waitFor();
    } finally {
      history.resolve();
      materials.resolve();
    }
  },
  async mobile() {
    await start(0);
    await course();
    await page.evaluate(() => document.fonts.ready);
    const results = [];
    for (const reducedMotion of ["reduce", "no-preference"]) {
      await page.emulateMedia({ reducedMotion });
      for (const [width, height] of [
        [320, 568],
        [360, 640],
        [375, 667],
        [375, 812],
        [390, 844],
        [412, 660],
        [430, 932],
        [844, 390],
        [768, 1024],
        [1280, 800],
      ]) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(280);
        const hit = await checkHit();
        results.push({ width, height, reducedMotion, ...hit });
        if (
          (width === 375 && height === 667) ||
          (width === 412 && height === 660)
        ) {
          await snap("hit-" + width + "-" + reducedMotion);
          await page.touchscreen.tap(hit.x, hit.y);
          await page.locator("dialog.practice-upload-card[open]").waitFor();
          await page.keyboard.press("Escape");
          await page
            .locator("dialog.practice-upload-card[open]")
            .waitFor({ state: "detached" });
          await stage(2);
        }
      }
    }
    if (evidence)
      fs.writeFileSync(
        path.join(evidence, "hits.json"),
        JSON.stringify(results, null, 2),
      );
    assert.equal(results.length, 20);
  },
  async recovery() {
    await start(1);
    await course();
    const url = page.url();
    const endpoints = /\/api\/local\/v2\/(courses|materials\/mine)$/;
    let fail = true;
    const retried = new Set();
    await page.route(endpoints, async (route) => {
      if (fail)
        return route.fulfill({
          status: 503,
          json: {
            contractVersion: "unnc-stage2-v1",
            error: { code: "UNAVAILABLE", retryable: true },
          },
        });
      retried.add(new URL(route.request().url()).pathname);
      return route.continue();
    });
    await page.goto(f.url + "/courses");
    await btn("重新读取课程资料").waitFor();
    await snap("retry");
    fail = false;
    await btn("重新读取课程资料").click();
    await stage(2);
    assert.equal(retried.size, 2);
    await snap("recovered");
    let release;
    const waitForRelease = new Promise((resolve) => {
      release = resolve;
    });
    await page.route(
      "**/learning/tutorial-completion",
      async (r) => {
        await waitForRelease;
        await r.continue();
      },
      { times: 1 },
    );
    await page.goto(url);
    await selectFile();
    await checkbox().check();
    await checkbox().uncheck();
    release();
    await page
      .locator(".first-practice-guide[data-guide-step='2']")
      .waitFor({ state: "attached" });
    await snap("manual");
    assert.equal(await checkbox().isChecked(), false);
    assert.equal(await checkbox().isEnabled(), true);
    const sent = page.waitForRequest((r) => r.url().endsWith("/intake/upload"));
    await btn("直接保存到课程").click();
    const req = await sent;
    const form = await new Response(req.postDataBuffer(), {
      headers: req.headers(),
    }).formData();
    assert.equal(form.get("generateExercises"), "false");
    await btn("查看本次处理状态").click();
    await stage(3);
    await nav("今天");
    await stage(3);
    await page.reload();
    await stage(3);
    await snap("today-reloaded");
    await page.goto(url);
    await stage(3);
    await snap("course-reloaded");
    await selectFile();
    assert.equal(await checkbox().isEnabled(), true);
    assert.equal(await checkbox().isChecked(), false);
    await page.keyboard.press("Escape");
    const search = page.getByLabel("搜索资料", { exact: true }).first();
    if (!(await search.isVisible()))
      await page.locator(".material-directory-filters summary").click();
    await search.fill("lecture");
    await btn("清除搜索并定位").click();
    await page.locator("[data-guide-material][data-guide-located]").waitFor();
    assert.equal(await search.inputValue(), "");
    const located = page.locator("[data-guide-material][data-guide-located]");
    assert.equal(await located.isEnabled(), true);
    assert.match(await located.getAttribute("aria-label"), /Seminar 4/);
    await snap("revealed");
    await btn("恢复上次搜索").click();
    assert.equal(await search.inputValue(), "lecture");
  },
  async tabs() {
    await start(2);
    const first = page;
    await btn("暂停引导").click();
    await btn("恢复本轮引导").waitFor();
    page = observe(await first.context().newPage());
    await page.goto(f.url);
    await btn("恢复本轮引导").click();
    await course();
    await btn("暂停引导").click();
    const second = page;
    page = first;
    await page.bringToFront();
    await btn("恢复本轮引导").click();
    await stage(2);
    await second.locator(".first-practice-guide").waitFor();
    await primary();
    await btn("上传资料").waitFor();
    await snap("tabs-recovered");
    await second.close();
    await page.goto(f.url + "/tasks");
    await btn("新增任务").click();
    const name = "阅读第三章并准备课堂讨论";
    await page.getByLabel("任务名称", { exact: true }).fill(name);
    page.once("dialog", (d) => d.dismiss());
    await page.keyboard.press("Escape");
    const warning = page.getByText(
      "已保留当前内容。保存或导出后可再次尝试离开。",
      { exact: true },
    );
    await warning.waitFor();
    await btn("保存任务").click();
    await warning.waitFor({ state: "detached" });
    await nav("今天");
    await page.getByText(name, { exact: false }).first().waitFor();
    assert.equal(await warning.count(), 0);
    await snap("task-saved");
    await btn("专注自习").click();
    await btn("开始计时").waitFor();
    assert.equal(await warning.count(), 0);
  },
  async notice() {
    await start(4, { viewport: { width: 320, height: 568 } });
    await course();
    const notice = page.locator(".upload-progress-notice");
    const posts = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "POST" && path.includes("/intake/"))
        posts.push(path);
    });
    // The isolated Worker has no large-file binding. Only file size matters
    // here: preflight must stop before reading or sending image bytes.
    await btn("上传资料").click();
    await page.locator("dialog[open] input[type=file]").setInputFiles({
      name: "large-scan.png",
      mimeType: "image/png",
      buffer: Buffer.alloc(8 * 1024 * 1024 + 1),
    });
    await btn(/^(上传并识别|直接保存到课程)$/).click();
    await notice.getByText("上传未完成", { exact: true }).waitFor();
    await guide()
      .getByText(/当前无法处理这类大文件/)
      .waitFor();
    assert.deepEqual(posts, []);
    assert.equal(
      await guide()
        .getByText(/尚未确认接收/)
        .count(),
      0,
    );
    await snap("failed-before-transfer");
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const upload = "**/api/local/v2/intake/upload";
    await page.route(
      upload,
      async (route) => {
        await gate;
        await route.abort();
      },
      { times: 1 },
    );
    try {
      await selectFile();
      const sending = page.waitForRequest(upload);
      await btn(/^(上传并识别|直接保存到课程)$/).click();
      await sending;
      await notice.getByText("正在上传", { exact: true }).waitFor();
      await snap("still-sending");
    } finally {
      release();
    }
    await notice.getByText("上传结果待确认", { exact: true }).waitFor();
    await guide()
      .getByText(/尚未确认接收/)
      .waitFor();
    assert.ok(
      await notice.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const [open, close] = Array.from(
          node.querySelectorAll("button"),
          (el) => el.getBoundingClientRect(),
        );
        return (
          box.left >= 0 &&
          box.right <= innerWidth &&
          box.bottom < innerHeight &&
          Math.abs(open.top - close.top) < 1 &&
          close.width >= 44 &&
          close.height >= 44
        );
      }),
    );
    await snap("unknown-transfer");
    await btn("查看处理进度", notice).press("Enter");
    const row = page.locator('[data-upload-phase="unknown"]');
    await row.waitFor();
    assert.equal(
      new URL(page.url()).searchParams.get("intake"),
      await row.getAttribute("data-background-upload"),
    );
    assert.equal(await notice.count(), 0);
    assert.deepEqual(posts, ["/api/local/v2/intake/upload"]);
  },
  async rejection() {
    await start(3);
    await course();
    await selectFile(false);
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/intake/upload"),
    );
    await btn(/^(上传并识别|直接保存到课程)$/).click();
    assert.equal((await response).status(), 415);
    await guide().getByText("换一个支持的文件").waitFor();
    await page
      .locator(".upload-progress-notice")
      .getByText("文件未接收")
      .waitFor();
    await btn("查看处理进度").click();
    await btn("移除本地记录").waitFor();
    await page.reload();
    await btn("移除本地记录").waitFor();
    assert.equal(await btn("重试本次上传").count(), 0);
    assert.equal(await page.getByText(/选择原文件/).count(), 0);
    await snap("rejected");
    await btn("移除本地记录").click();
    await page.waitForURL((u) => !u.searchParams.has("intake"));
    await page.reload();
    await guide().getByText("上传一份课程资料").waitFor();
    await snap("removed");
    await primary();
    await selectFile();
    await btn(/^(上传并识别|直接保存到课程)$/).click();
    await page
      .locator(".upload-progress-notice")
      .getByText("上传已接收")
      .waitFor();
    await btn("查看本次处理状态").click();
    await stage(3);
  },
};
try {
  for (const [name, run] of Object.entries(tests)) {
    if (process.argv[2] && process.argv[2] !== name) continue;
    console.log("Testing", name);
    try {
      await run();
      assert.deepEqual(errors, []);
      console.log("PASS", name);
    } catch (error) {
      console.error(name, error, errors);
      if (page && !page.isClosed()) {
        await snap("failure-" + name);
        console.error((await page.locator("body").innerText()).slice(0, 760));
      }
      process.exitCode = 1;
    } finally {
      if (page && !page.isClosed()) await page.context().close();
    }
  }
} finally {
  await browser.close();
  await f.close();
}
