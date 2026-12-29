// Real built app and isolated Worker/D1/R2; synthetic file/model only.
// Holding reads/writes changes transport timing, never successful server data.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
import { officeSample } from "../fixtures/stage2-dataset.mjs";
const dir =
  process.env.GUIDE_FIRSTFRAME_EVIDENCE_DIR ||
  "/tmp/unnc-guide-background-firstframes";
fs.mkdirSync(dir, { recursive: true });
test(
  "practice loading has no same-route fallback; local upload follows across routes until its real receipt",
  { timeout: 150000 },
  async (t) => {
    const f = await startNativeFixture({
      usernames: ["provest"],
      emptyAccounts: ["provest"],
      questionCount: 2,
    });
    t.after(() => f.close());
    const browser = await chromium.launch({
      executablePath: "/usr/bin/chromium",
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
      }),
      page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    const errors = [],
      external = [],
      posts = [],
      checks = [];
    let holdInitial = false,
      releaseInitial;
    const initialGate = new Promise((r) => (releaseInitial = r));
    let holdUpload = false,
      releaseUpload,
      uploadRequests = 0;
    const uploadGate = new Promise((r) => (releaseUpload = r));
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
    });
    await ctx.route("**/*", async (route) => {
      const r = route.request(),
        url = new URL(r.url());
      if (url.origin !== f.url) {
        external.push(url.href);
        return route.abort();
      }
      if (
        holdInitial &&
        url.pathname === "/api/local/v2/materials/initial-questions"
      )
        await initialGate;
      if (
        holdUpload &&
        r.method() === "POST" &&
        url.pathname === "/api/local/v2/intake/upload"
      ) {
        uploadRequests++;
        await uploadGate;
      }
      return route.continue();
    });
    const until = async (read) => {
      const end = Date.now() + 30000;
      while (Date.now() < end) {
        const v = await read();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 200));
      }
      throw Error("Native first-frame condition did not settle");
    };
    const shots = async (name) => {
      for (const width of [375, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          name + " fits " + width,
        );
        await page.screenshot({
          path: path.join(dir, `${name}-${width}.png`),
          fullPage: true,
          animations: "disabled",
        });
      }
    };
    await f.login(page, "provest");
    const source = await f.seedLearning(ctx);
    const courseId = source.confirmationInput.classification.courseId;
    await page.goto(f.url + "/courses?course=" + courseId);
    const guide = page.locator(".first-practice-guide");
    await page
      .locator(`[data-guide-material="${source.materialVersionId}"]`)
      .waitFor();
    holdInitial = true;
    await page
      .locator(`[data-guide-material="${source.materialVersionId}"]`)
      .click();
    await guide
      .getByRole("heading", { name: "正在准备这份资料的练习", exact: true })
      .waitFor();
    const preparationUrl = page.url();
    const waiting = guide.getByRole("button", {
      name: "正在准备…",
      exact: true,
    });
    assert.equal(await waiting.isDisabled(), true);
    assert.equal(
      await guide
        .getByRole("button", { name: "返回本轮练习", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await page
        .getByText("这份资料暂不可用或已移入回收站。", { exact: true })
        .count(),
      0,
    );
    await waiting.evaluate((el) => el.click());
    assert.equal(page.url(), preparationUrl);
    await shots("01-practice-first-frame-loading");
    holdInitial = false;
    releaseInitial();
    await page
      .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
      .waitFor();
    await guide
      .getByRole("heading", { name: "开始本轮练习", exact: true })
      .waitFor();
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/learning/open").length,
      0,
    );
    checks.push(
      "held real initial-question GET keeps current-mid guide in loading with a disabled status control and no unavailable/fallback route; real GET resolution enables practice",
    );
    await page.goto(f.url + "/courses?course=" + courseId);
    await page.getByRole("button", { name: "上传资料", exact: true }).click();
    const upload = page.locator("dialog[open]");
    await upload.locator("input[type=file]").setInputFiles({
      name: "background-guide-source.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from(officeSample("docx")),
    });
    const inherited = upload.getByRole("combobox", {
      name: "课程",
      exact: true,
    });
    if (await inherited.isVisible()) await inherited.selectOption(courseId);
    else await upload.locator(".intake-course-current").waitFor();
    const uploadRequest = page.waitForRequest(
      (r) =>
        r.method() === "POST" &&
        new URL(r.url()).pathname === "/api/local/v2/intake/upload",
    );
    holdUpload = true;
    await upload
      .getByRole("checkbox", { name: /识别扫描页文字与整理资料/ })
      .check();
    await upload
      .getByRole("button", { name: "上传并识别", exact: true })
      .click();
    await upload.waitFor({ state: "detached" });
    await page
      .getByRole("button", { name: "查看处理进度", exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "上传资料", exact: true })
        .isEnabled(),
      true,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "查看处理进度", exact: true })
        .isEnabled(),
      true,
    );
    assert.ok(
      (await uploadRequest)
        .postData()
        .includes('name="courseId"\r\n\r\n' + courseId + "\r\n"),
      "background transfer preserves inherited course",
    );
    assert.equal(new URL(page.url()).pathname, "/courses");
    await guide
      .getByRole("heading", { name: "正在上传这份资料", exact: true })
      .waitFor();
    await guide.getByText(/服务器尚未确认接收/).waitFor();
    await until(() => uploadRequests === 1);
    await shots("02-background-upload-local-only");
    const saved = await page.evaluate(
      (id) =>
        JSON.parse(localStorage.getItem(`unnc:first-practice-guide:v2:${id}`)),
      f.users.provest.id,
    );
    assert.match(saved.uploadLocalId, /^local:/);
    assert.equal(saved.intakeId, undefined);
    assert.equal(saved.sessionId, undefined);
    await page.locator('.studio-nav-tab[aria-label="今天"]').first().click();
    assert.equal(new URL(page.url()).pathname, "/");
    await guide
      .getByRole("heading", { name: "正在上传这份资料", exact: true })
      .waitFor();
    holdUpload = false;
    releaseUpload();
    await guide.getByText(/上传已接收/).waitFor({ timeout: 30000 });
    assert.equal(
      new URL(page.url()).pathname,
      "/",
      "server acceptance does not navigate",
    );
    const received = await page.evaluate(
      (id) =>
        JSON.parse(localStorage.getItem(`unnc:first-practice-guide:v2:${id}`)),
      f.users.provest.id,
    );
    assert.equal(received.uploadLocalId, saved.uploadLocalId);
    assert.match(received.intakeId, /^[0-9a-f-]{36}$/i);
    assert.equal(received.sessionId, undefined);
    await shots("03-accepted-while-still-browsing");
    await guide
      .getByRole("button", { name: "查看本次处理状态", exact: true })
      .click();
    await page
      .locator(`[data-guide-intake="${received.intakeId}"]`)
      .waitFor({ timeout: 30000 });
    assert.equal(
      new URL(page.url()).searchParams.get("intake"),
      received.intakeId,
    );
    await page
      .locator(
        `[data-guide-intake="${received.intakeId}"][data-state="archived"]`,
      )
      .waitFor({ timeout: 30000 });
    await until(
      async () => (await guide.getAttribute("data-guide-step")) === "3",
    );
    await shots("04-background-archive-confirmed");
    checks.push(
      "actual background upload publishes local uploading before server acceptance, survives internal browsing, rebinds the same localId to validated intakeId without navigation, and only confirmed archive advances",
    );
    assert.equal(uploadRequests, 1);
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/intake/upload").length,
      1,
    );
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/learning/grade").length,
      0,
    );
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/learning/answer").length,
      0,
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    fs.writeFileSync(
      path.join(dir, "results.json"),
      JSON.stringify(
        {
          checks,
          errors,
          external,
          posts,
          widths: [375, 390, 1280],
          source: source.materialVersionId,
          localId: saved.uploadLocalId,
          intakeId: received.intakeId,
        },
        null,
        2,
      ),
    );
  },
);
