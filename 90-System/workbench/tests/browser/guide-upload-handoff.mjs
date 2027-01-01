// Built app + isolated authenticated Worker/D1/R2. Synthetic courses/files/model only.
// Only a deliberate queue transport failure is injected; successful API states stay real.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
import { officeSample } from "../fixtures/stage2-dataset.mjs";
const dir =
  process.env.GUIDE_HANDOFF_EVIDENCE_DIR || "/tmp/unnc-guide-upload-handoff";
fs.mkdirSync(dir, { recursive: true });
test(
  "accepted upload stays in processing/review through queue failures, refresh, missing selection and a prior session",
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
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [],
      external = [],
      posts = [],
      checks = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
    });
    let failQueue = false;
    await ctx.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== f.url) {
        external.push(url.href);
        return route.abort();
      }
      if (failQueue && url.pathname === "/api/local/v2/intake/queue")
        return route.abort("failed");
      return route.continue();
    });
    const until = async (read) => {
      const end = Date.now() + 30000;
      while (Date.now() < end) {
        const v = await read();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw Error("Native handoff did not settle");
    };
    const api = async (suffix, body) => {
      const r = await f.api(ctx, "/api/local/v2/" + suffix, body);
      assert.equal(r.status(), 200, await r.text());
      return r.json();
    };
    const guide = page.locator(".first-practice-guide");
    const step = (n) =>
      until(
        async () => (await guide.getAttribute("data-guide-step")) === String(n),
      );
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
    await step(1);
    await shots("01-no-course");
    for (const name of ["HANDOFF_A", "HANDOFF_B"]) {
      await api("courses", {
        operationId: crypto.randomUUID(),
        name,
        code: name.replace("_", ""),
        academicYear: "2026-2027",
        term: "semester_1",
      });
    }
    const courses = (await api("courses")).courses;
    assert.equal(courses.length, 2);
    // The local model deliberately classifies into input.courses[0]. Selecting
    // the other actual course exercises the production COURSE_CONFLICT review.
    const selected = courses[1];
    await page.goto(f.url + "/courses?course=" + selected.courseId);
    await step(2);
    const upload = async (name) => {
      await page.getByRole("button", { name: "上传资料", exact: true }).click();
      const dialog = page.locator("dialog[open]");
      await dialog.locator("input[type=file]").setInputFiles({
        name,
        mimeType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: Buffer.from(officeSample("docx")),
      });
      const inherited = dialog.getByRole("combobox", {
        name: "课程",
        exact: true,
      });
      if (await inherited.isVisible())
        await inherited.selectOption(selected.courseId);
      else await dialog.locator(".intake-course-current").waitFor();
      await dialog
        .getByRole("checkbox", { name: /识别扫描页文字与整理资料/ })
        .check();
      const accepted = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" && r.url().endsWith("/intake/upload"),
      );
      await dialog
        .getByRole("button", {
          name: /^(直接保存到课程|上传并识别|上传并加入队列)$/,
          exact: true,
        })
        .click();
      await dialog.waitFor({ state: "detached" });
      const queueChoice = page.getByRole("button", {
        name: "查看处理进度",
        exact: true,
      });
      assert.equal(await queueChoice.isEnabled(), true);
      assert.equal(
        await page
          .getByRole("button", { name: "上传资料", exact: true })
          .isEnabled(),
        true,
      );
      const response = await accepted;
      assert.ok(response.ok());
      const { intakeId } = await response.json();
      assert.ok(intakeId);
      await queueChoice.click();
      await page.locator(".processing-queue").waitFor();
      await until(() =>
        page.evaluate(
          ({ id, intakeId }) =>
            JSON.parse(
              localStorage.getItem("unnc:first-practice-guide:v2:" + id),
            )?.intakeId === intakeId,
          { id: f.users.provest.id, intakeId },
        ),
      );
      return intakeId;
    };
    failQueue = true;
    const intakeId = await upload("handoff-course-conflict.docx");
    assert.ok(intakeId);
    await step(2);
    await guide.getByText(/上传已接收/).waitFor();
    assert.equal(
      await guide
        .getByRole("heading", { name: "上传一份课程资料", exact: true })
        .count(),
      0,
    );
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/intake/upload").length,
      1,
    );
    assert.equal(
      await guide.locator("h2").evaluate((el) => el === document.activeElement),
      false,
    );
    assert.match(await guide.getByRole("status").innerText(), /上传已接收/);
    await shots("02-accepted-queue-read-failed");
    const item = await until(async () => {
      const v = (await api("intake/queue")).items.find(
        (i) => i.intakeId === intakeId,
      );
      return v?.state === "needs_review" && v;
    });
    assert.ok(item.reviewReasons.includes("COURSE_CONFLICT"));
    checks.push(
      "real upload acceptance advances to result checking despite queue transport failure; no duplicate upload or false archive",
    );
    // A fresh document cannot use the in-memory accepted event as proof. It must
    // still retain the exact intake reference, rather than asking for a new upload.
    await page.reload();
    await step(2);
    await guide.getByText(/实际状态|实际处理|尚不能确认/).waitFor();
    failQueue = false;
    await page.getByRole("button", { name: "刷新进度", exact: true }).click();
    const row = page.locator(`[data-guide-intake="${intakeId}"]`);
    await row.waitFor();
    await guide
      .getByRole("heading", { name: "核对这次上传，再保存到课程", exact: true })
      .waitFor();
    await guide
      .getByRole("button", { name: "定位当前操作", exact: true })
      .click();
    await page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-review-open="${id}"]`) ===
        document.activeElement,
      intakeId,
    );
    assert.equal(
      await row
        .locator("[data-guide-review-open]")
        .evaluate((el) => el === document.activeElement),
      true,
    );
    await row.locator("[data-guide-review-open]").click();
    const review = page.locator(
      `dialog[open][data-guide-review-intake="${intakeId}"]`,
    );
    await review
      .getByRole("button", { name: "保存到课程", exact: true })
      .waitFor();
    await until(() => review.locator("[data-first-practice-target]").count());
    await shots("03-needs-review-dialog");
    await review.getByRole("button", { name: "更换课程", exact: true }).click();
    const courseSelect = review.getByRole("combobox", {
      name: "课程",
      exact: true,
    });
    await courseSelect.selectOption("");
    assert.equal(
      await review
        .getByRole("button", { name: "保存到课程", exact: true })
        .isDisabled(),
      true,
    );
    await step(2);
    await until(() =>
      courseSelect.evaluate((el) =>
        el.hasAttribute("data-first-practice-target"),
      ),
    );
    await shots("04-review-course-unselected");
    await courseSelect.selectOption(selected.courseId);
    await review
      .getByRole("button", { name: "保存到课程", exact: true })
      .click();
    const archived = await until(async () => {
      const v = (await api("intake/queue")).items.find(
        (i) => i.intakeId === intakeId,
      );
      return v?.state === "archived" && v;
    });
    await step(3);
    assert.ok(archived.materialVersionId);
    checks.push(
      "refresh preserves processing reference; real COURSE_CONFLICT opens actual review; missing course blocks archive and tutorial; confirmed archive alone advances",
    );
    // Start a real session, then upload again from the ordinary materials page.
    // The new intake in the same course must replace the old tutorial session.
    await row.locator('[data-question-readiness="ready"]').click();
    await page
      .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
      .click();
    await page
      .getByRole("textbox", { name: "第 1 题作答", exact: true })
      .waitFor();
    await guide.waitFor({ state: "detached" });
    const sessionId = new URL(page.url()).searchParams.get("psid");
    assert.ok(sessionId);
    await page.goto(f.url + "/courses?course=" + selected.courseId);
    const secondId = await upload("handoff-after-real-session.docx");
    assert.equal(await guide.count(), 0, "started guide stays folded");
    await until(async () => {
      const v = (await api("intake/queue")).items.find(
        (i) => i.intakeId === secondId,
      );
      return v?.state === "needs_review";
    });
    await shots("05-new-upload-replaces-old-session");
    const saved = await page.evaluate(
      (id) =>
        JSON.parse(localStorage.getItem(`unnc:first-practice-guide:v2:${id}`)),
      f.users.provest.id,
    );
    assert.equal(saved.intakeId, secondId);
    assert.equal(saved.sessionId, undefined);
    assert.equal(saved.materialId, undefined);
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/intake/upload").length,
      2,
    );
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/learning/grade").length,
      0,
    );
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/learning/answer").length,
      0,
    );
    checks.push(
      "ordinary materials-page upload in same course clears prior session reference; no auto-answer or grade",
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
          intakeId,
          secondId,
          sessionId,
        },
        null,
        2,
      ),
    );
  },
);

test(
  "generate=false retains its archive and recovers a lost generation response by reading actual questions",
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
    page.setDefaultTimeout(12000);
    const errors = [],
      external = [],
      posts = [],
      checks = [];
    let loseResponse = false,
      lostResponse = false,
      serverGenerationStatus = null;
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
      if (url.pathname === "/api/local/v2/materials/regenerate-questions") {
        if (r.method() === "POST" && loseResponse) {
          loseResponse = false;
          const real = await route.fetch();
          serverGenerationStatus = real.status();
          lostResponse = true;
          return route.abort("failed");
        }
        if (r.method() === "GET" && lostResponse) return route.abort("failed");
      }
      return route.continue();
    });
    const until = async (read) => {
      const end = Date.now() + 30000;
      while (Date.now() < end) {
        const v = await read();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw Error("Native no-generation flow did not settle");
    };
    const api = async (suffix, body) => {
      const r = await f.api(ctx, "/api/local/v2/" + suffix, body);
      assert.equal(r.status(), 200, await r.text());
      return r.json();
    };
    const guide = page.locator(".first-practice-guide");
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
    const { course } = await api("courses", {
      operationId: crypto.randomUUID(),
      name: "NO_GENERATION_COURSE",
      code: "NOGEN",
      academicYear: "2026-2027",
      term: "semester_1",
    });
    await page.goto(f.url + "/courses?course=" + course.courseId);
    // This case intentionally exercises a non-tutorial upload without
    // question generation while the tutorial is paused.
    await guide.getByRole("button", { name: "暂停引导", exact: true }).click();
    await page.getByRole("button", { name: "上传资料", exact: true }).click();
    const upload = page.locator("dialog[open]");
    await upload.locator("input[type=file]").setInputFiles({
      name: "archive-without-questions.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from(officeSample("docx")),
    });
    const inherited = upload.getByRole("combobox", {
      name: "课程",
      exact: true,
    });
    if (await inherited.isVisible())
      await inherited.selectOption(course.courseId);
    else await upload.locator(".intake-course-current").waitFor();
    assert.equal(
      await upload
        .getByRole("checkbox", { name: /识别扫描页文字与整理资料/ })
        .isChecked(),
      false,
    );
    const accepted = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" && r.url().endsWith("/intake/upload"),
    );
    await upload
      .getByRole("button", {
        name: /^(直接保存到课程|上传并识别|上传并加入队列)$/,
        exact: true,
      })
      .click();
    await upload.waitFor({ state: "detached" });
    const response = await accepted;
    assert.ok(response.ok());
    const { intakeId } = await response.json();
    assert.ok(intakeId);
    await page
      .getByRole("button", { name: "查看处理进度", exact: true })
      .click();
    await page.locator(".processing-queue").waitFor();
    await until(() =>
      page.evaluate(
        ({ id, intakeId }) =>
          JSON.parse(localStorage.getItem("unnc:first-practice-guide:v2:" + id))
            ?.intakeId === intakeId,
        { id: f.users.provest.id, intakeId },
      ),
    );
    const archived = await until(async () => {
      const v = (await api("intake/queue")).items.find(
        (i) => i.intakeId === intakeId,
      );
      return v?.state === "archived" && v;
    });
    const mid = archived.materialVersionId;
    assert.equal(
      await api("materials/initial-questions?materialVersionId=" + mid),
      null,
    );
    await page
      .getByRole("button", { name: "恢复本轮引导", exact: true })
      .click();
    // Only the selected row reads question status. Reopen this exact
    // receipt as a deep link instead of inspecting an arbitrary queue row.
    await page.goto(f.url + "/processing?intake=" + intakeId);
    const primary = page.locator(
      `[data-guide-intake="${intakeId}"] [data-question-readiness="empty"]`,
    );
    await primary.waitFor({ state: "attached" });
    if (!(await primary.isVisible())) {
      await page
        .locator(`[data-guide-intake="${intakeId}"]`)
        .locator("summary")
        .filter({ hasText: "保存详情与管理" })
        .click();
    }
    await guide
      .getByRole("button", { name: "定位当前操作", exact: true })
      .click();
    await primary.waitFor();
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute("data-question-readiness") ===
        "empty",
    );
    assert.match(await primary.textContent(), /准备练习/);
    await shots("06-generate-false-archived");
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/materials/regenerate-questions")
        .length,
      0,
    );
    await primary.click();
    await guide
      .getByRole("heading", { name: "生成这份资料的练习题", exact: true })
      .waitFor();
    await page
      .getByRole("button", { name: "生成练习题", exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
        .count(),
      0,
    );
    await shots("07-explicit-generate-step");
    await guide.getByRole("button", { name: "暂停引导", exact: true }).click();
    await page.reload();
    await page
      .getByRole("button", { name: "恢复本轮引导", exact: true })
      .click();
    await guide
      .getByRole("heading", { name: "生成这份资料的练习题", exact: true })
      .waitFor();
    assert.equal(
      await api("materials/initial-questions?materialVersionId=" + mid),
      null,
    );
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/intake/upload").length,
      1,
    );
    loseResponse = true;
    await page.getByRole("button", { name: "生成练习题", exact: true }).click();
    await until(() => lostResponse);
    assert.equal(serverGenerationStatus, 200);
    await guide
      .getByRole("heading", { name: "核对这次题目生成", exact: true })
      .waitFor();
    await page
      .getByText(/尚未核对本次生成|发送等待已结束|本次生成/)
      .first()
      .waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
        .count(),
      0,
    );
    await shots("08-generation-response-lost");
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/materials/regenerate-questions")
        .length,
      1,
    );
    // Acknowledgement may precede the background write. Observe its
    // actual result independently without releasing this document's GET.
    const initial = await until(() =>
      api("materials/initial-questions?materialVersionId=" + mid),
    );
    assert.equal(initial.questions.length, 2);
    lostResponse = false;
    await page.reload();
    await page
      .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
      .waitFor();
    await guide
      .getByRole("heading", { name: "开始本轮练习", exact: true })
      .waitFor();
    await shots("09-generation-recovered-by-read");
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/materials/regenerate-questions")
        .length,
      1,
    );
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
    await page
      .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
      .click();
    const firstAnswer = page.getByRole("textbox", {
      name: "第 1 题作答",
      exact: true,
    });
    const secondAnswer = page.getByRole("textbox", {
      name: "第 2 题作答",
      exact: true,
    });
    // The three-step guide folds once a real answer page opens. Completing
    // answers must still save both edits without moving focus or auto-grading.
    await guide.waitFor({ state: "detached" });
    for (const [field, value] of [
      [firstAnswer, "SYNTHETIC_GUIDE_HANDOFF_ANSWER_ONE"],
      [secondAnswer, "SYNTHETIC_GUIDE_HANDOFF_ANSWER_TWO"],
    ]) {
      const save = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          r.url().endsWith("/learning/answer"),
      );
      await field.fill(value);
      const response = await save;
      assert.equal(response.status(), 200);
      assert.equal(response.request().postDataJSON().answer, value);
    }
    await page.waitForFunction(
      () =>
        !document.querySelector('[data-first-practice="grade"]')?.disabled &&
        document.querySelector('[data-first-practice="grade"]'),
    );
    assert.equal(
      await secondAnswer.evaluate((el) => el === document.activeElement),
      true,
      "confirmed saves never steal focus while editing",
    );
    await secondAnswer.evaluate((el) => el.blur());
    await page.waitForTimeout(300);
    assert.equal(await guide.count(), 0);
    assert.equal(
      await page.evaluate(
        () => !!document.activeElement?.closest(".first-use-guide"),
      ),
      false,
    );
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/learning/answer").length,
      2,
    );
    await shots("10-saved-answer-attention");
    assert.equal(
      posts.filter((p) => p === "/api/local/v2/learning/grade").length,
      0,
    );
    checks.push(
      "generate=false archives original without questions; tutorial names generation as actual next step; pause/refresh retains archive; lost response remains pending until real GET recovery with one explicit generation POST",
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    fs.writeFileSync(
      path.join(dir, "generate-false-results.json"),
      JSON.stringify(
        {
          checks,
          errors,
          external,
          posts,
          widths: [375, 390, 1280],
          intakeId,
          mid,
        },
        null,
        2,
      ),
    );
  },
);
