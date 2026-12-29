// Browser → real local Worker, owner-scoped D1/R2 and PDF.js. Synthetic PDF,
// learner and provider only. The model fixture supplies questions on page 1.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import PDFDocument from "pdfkit";
import { startNativeFixture } from "./native-fixture.mjs";

async function lecture() {
  const pdf = new PDFDocument({ autoFirstPage: false, compress: false });
  const chunks = [];
  pdf.on("data", (chunk) => chunks.push(chunk));
  const ended = new Promise((resolve) => pdf.on("end", resolve));
  for (let page = 1; page <= 12; page++) {
    pdf.addPage();
    if (page === 2) continue;
    pdf.text(
      page === 1
        ? "Cholesterol in the first passage."
        : page === 4
          ? "Cholesterol in the fourth passage. A distinct concept."
          : "Source from page " + page + " only.",
    );
  }
  pdf.end();
  await ended;
  return Buffer.concat(chunks);
}

test(
  "course reader follows pages, separates drafts and binds only the chosen evidence",
  { timeout: 150000 },
  async (t) => {
    const worker = await startNativeFixture({
      usernames: ["reader_student"],
      learningDelayMs: 600,
    });
    t.after(() => worker.close());
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 1512, height: 727 },
    });
    const page = await context.newPage();
    const capture = async (name) => {
      const dir = process.env.RECOVERY_EVIDENCE_DIR;
      if (!dir) return;
      await mkdir(dir, { recursive: true });
      await page.screenshot({
        path: path.join(dir, "reader-" + name + ".png"),
      });
    };
    const posts = [],
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().includes("/learning/"))
        posts.push([r.url().split("/").at(-1), r.postDataJSON()]);
    });
    await worker.login(page, "reader_student");
    const file = await worker.seedLearning(context, {
      filename: "reader-demo.pdf",
      bytes: await lecture(),
    });
    await page.goto(worker.url + "/courses");
    await page
      .getByRole("button")
      .filter({ hasText: "Native synthetic Economics" })
      .first()
      .click();
    await page.locator(".material-library-scope select").selectOption("all");
    await page
      .getByRole("button")
      .filter({ hasText: file.filename })
      .first()
      .click();
    const button = (name) => page.getByRole("button", { name, exact: true });
    const unobscured = (locator) =>
      locator.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return node.contains(
          document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          ),
        );
      });
    await button("帮我理解").click();
    const question = page.getByLabel("针对当前资料的问题");
    await question.waitFor();
    const send = page.getByRole("button", {
      name: /^(解释这段资料|解释这句话|生成演示讲解)/,
    });
    const jump = async (n) => {
      await page.getByLabel("跳转页码").fill(String(n));
      await button("跳转").click();
      await page.getByText(n + " / 12", { exact: true }).waitFor();
    };
    await button("下一页").click();
    await question.fill("我正在看第 4 页，讲的是什么？");
    await page.getByText(/第 2 页没有可用的讲解片段/).waitFor();
    assert.equal(await send.isDisabled(), true);
    await question.press("Control+Enter");
    assert.equal(posts.length, 0);
    await capture("missing");
    const search = page.getByLabel("搜索课件文字或页码");
    const matches = page.getByLabel("原文与讲解依据");
    await search.fill("2");
    await search.press("Enter");
    await matches.getByText("第 2 页 · 需补原文").click();
    assert.equal(await send.isDisabled(), true);
    await button("改选讲解片段").click();
    await page.getByLabel("当前资料页或片段").waitFor();
    await page
      .locator(".understanding-citation")
      .getByRole("button", { name: "取消", exact: true })
      .click();
    assert.equal(await question.inputValue(), "我正在看第 4 页，讲的是什么？");
    await jump(4);
    assert.equal(
      await page
        .locator(".pdf-search input,.understanding-locator input")
        .count(),
      1,
    );
    assert.match(await page.getByLabel("资料原文").innerText(), /第四|fourth/);
    assert.equal(await send.isEnabled(), true);
    const pageText = page
      .locator(".pdf-page-surface span")
      .filter({ hasText: "Cholesterol" })
      .first();
    await pageText.dblclick({ position: { x: 10, y: 6 } });
    await page
      .locator(".understanding-excerpt")
      .getByText(/已选择：Cholesterol/)
      .waitFor();
    const reopen = async (readingPage, offline = false) => {
      page.once("dialog", (dialog) => dialog.accept());
      await button("关闭资料操作").click();
      if (offline) {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.route("**/materials/original?*", (route) =>
          route.fulfill({ status: 503, body: "unavailable" }),
        );
      }
      await page
        .getByRole("button")
        .filter({ hasText: file.filename })
        .first()
        .click();
      await button("帮我理解").click();
      if (offline) {
        const preview = page.locator(".material-understanding-reader");
        const retry = preview.getByRole("button", { name: "重新读取" });
        await preview
          .getByRole("alert")
          .filter({ hasText: "原文件读取失败" })
          .waitFor();
        assert.equal(
          await preview.getByText("读取中", { exact: true }).count(),
          0,
        );
        assert.ok(
          await unobscured(retry),
          "retry is exposed before scrolling on mobile",
        );
        assert.equal(
          await question.inputValue(),
          "我正在看第 4 页，讲的是什么？",
        );
        assert.equal(
          await send.isEnabled(),
          true,
          "verified text is still usable",
        );
        await capture("mobile-unavailable");
        await page.unroute("**/materials/original?*");
        await retry.click();
        await pageText.waitFor();
        assert.equal(await preview.getByRole("alert").count(), 0);
        await capture("mobile-recovered");
        await page.setViewportSize({ width: 1512, height: 727 });
      }
      await page.getByText(readingPage + " / 12", { exact: true }).waitFor();
      await page
        .locator(".understanding-excerpt")
        .getByText(/已选择：Cholesterol/)
        .waitFor();
      assert.match(
        await page.locator(".understanding-citation").innerText(),
        /将引用第 4 页/,
      );
      assert.equal(
        await question.inputValue(),
        "我正在看第 4 页，讲的是什么？",
      );
      assert.equal(await send.isEnabled(), true);
      assert.equal(posts.length, 0);
    };
    await reopen(4, true);
    await button("固定这段原文").click();
    await jump(7);
    await reopen(7);
    assert.equal(await send.isEnabled(), true);
    await page.getByText(/本次仍引用第 4 页/).waitFor();
    assert.equal(posts.length, 0);
    assert.ok(
      await unobscured(button("下一页")),
      "reader toolbar is visible under the drawer header",
    );
    await capture("conflict");
    assert.equal(await button("确认引用第 4 页").count(), 0);
    assert.equal(await send.isEnabled(), true);
    await question.fill("请再解释第 4 页");
    assert.equal(
      await send.isEnabled(),
      true,
      "editing a question keeps its fixed citation available",
    );
    await button("跟随当前页").click();
    assert.match(
      await page.getByLabel("资料原文").innerText(),
      /Source from page 7/,
    );
    assert.equal(
      await send.isEnabled(),
      true,
      "mentioning a different page is a nonblocking hint",
    );
    await button("改用第 4 页").click();
    await search.fill("CHOLESTEROL");
    assert.equal(await send.isEnabled(), true);
    await search.press("Enter");
    await matches.getByText("第 1 页 · 可讲解").waitFor();
    await capture("search");
    await matches.getByText("第 4 页 · 可讲解").click();
    assert.equal(await search.inputValue(), "CHOLESTEROL");
    await button("上一个命中").click();
    await button("下一个命中").click();
    await page.getByText("4 / 12", { exact: true }).waitFor();
    await matches.getByText("第 4 页 · 可讲解").click();
    assert.equal(await send.isEnabled(), true);
    assert.equal(posts.length, 0);
    await capture("selected");
    await send.dblclick();
    await page.getByLabel("AI解释", { exact: true }).waitFor();
    const original = await page
      .getByRole("link", { name: "查看这次理解记录" })
      .getAttribute("href");
    assert.deepEqual(
      posts.map(([route]) => route),
      ["open", "answer", "grade"],
    );
    assert.equal(posts[0][1].understanding.citationPage, 4);
    assert.equal(
      posts[0][1].understanding.excerpt,
      "Cholesterol in the fourth passage.",
    );
    assert.match(
      await page.locator(".understanding-used-source").innerText(),
      /第 4 页/,
    );
    assert.doesNotMatch(
      await page.locator(".understanding-used-source").innerText(),
      /first passage/,
    );
    const ask = page.getByLabel("继续追问"),
      answer = page.getByLabel("理解检查答案");
    await ask.fill("My next question");
    await button("测一下").click();
    await answer.fill("My check draft");
    assert.equal(await ask.isVisible(), false);
    await answer.press("Control+Enter");
    await button("返回追问").click();
    assert.equal(await ask.inputValue(), "My next question");
    assert.equal(posts.length, 3);
    page.once("dialog", (d) => d.accept());
    await page.goto(worker.url + original);
    await ask.waitFor();
    assert.equal(await ask.inputValue(), "My next question");
    await button("测一下").click();
    assert.equal(await answer.inputValue(), "My check draft");
    page.once("dialog", (d) => d.accept());
    await page.reload();
    await answer.waitFor();
    assert.equal(await answer.inputValue(), "My check draft");
    assert.equal(posts.length, 3);
    const newButton = await button("开始新提问").boundingBox();
    assert.ok(newButton.y >= 0 && newButton.y + newButton.height <= 727);
    assert.ok(
      await unobscured(button("开始新提问")),
      "sticky action is below the top navigation",
    );
    await capture("history");
    await button("保存并检查我的理解").click();
    await page.getByLabel("理解检查处理状态", { exact: true }).waitFor();
    assert.doesNotMatch(
      await page.locator(".material-understanding").innerText(),
      /正在生成讲解/,
    );
    await page.getByText(/理解已过关/).waitFor();
    await button("返回追问").click();
    assert.equal(await ask.inputValue(), "My next question");
    await button("生成追问讲解").click();
    await page
      .getByText("你的追问：My next question", { exact: true })
      .waitFor();
    await page.getByLabel("AI解释", { exact: true }).waitFor();
    await button("返回理解记录").click();
    await page.getByText(/2 轮问答.*最近检查通过/).waitFor();
    assert.equal(
      await page.locator(".understanding-records ul > li").count(),
      1,
    );
    assert.deepEqual(
      posts.map(([route]) => route),
      ["open", "answer", "grade", "answer", "grade", "open", "answer", "grade"],
    );
    await capture("thread");
    assert.deepEqual(errors, []);
  },
);
