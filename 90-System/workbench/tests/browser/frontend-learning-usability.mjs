// Focused usability checks: real React + local D1, synthetic source/model only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { startStage2Preview } from "../../scripts/stage2-preview.mjs";
import { ALICE } from "../fixtures/stage3-runtime-fixture.mjs";

const evidence = process.env.FRONTEND_EVIDENCE_DIR;
const label = process.env.FRONTEND_RUN_LABEL || "after";
const app = path.resolve(import.meta.dirname, "../..");
async function capture(page, name) {
  if (!evidence) return;
  fs.mkdirSync(evidence, { recursive: true });
  await page.screenshot({
    path: path.join(evidence, `${label}-learning-${name}.png`),
    fullPage: true,
  });
}
async function open(t) {
  const preview = await startStage2Preview({ learning: true });
  const browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
    headless: true,
  });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const external = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== preview.origin) {
      external.push(route.request().url());
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  t.after(async () => {
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    assert.deepEqual(preview.failures, []);
    await context.close();
    await browser.close();
    await preview.close();
  });
  console.log(
    "FRONTEND_LEARNING_PROVENANCE " +
      JSON.stringify({
        label,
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
        viewport: { width: 390, height: 844 },
        sources: Object.fromEntries(
          [
            "app/learning/PrivateLearningPanel.tsx",
            "app/stage2-workspace.tsx",
            "app/stage2-workspace.css",
            "lib/learning/client.ts",
            "tests/browser/frontend-learning-usability.mjs",
            "package-lock.json",
          ].map((file) => [
            file,
            createHash("sha256")
              .update(fs.readFileSync(path.join(app, file)))
              .digest("hex"),
          ]),
        ),
      }),
  );
  // Learning behavior uses verified material prepared before React mounts;
  // upload/review UI and its foreground/background lifecycle have own suites.
  const fixture = preview.fixture;
  const status = await fixture.upload(ALICE);
  const response = await fixture.call(ALICE, "/intake/confirm", {
    method: "POST",
    input: fixture.confirmation(status),
  });
  assert.equal(response.status, 200);
  await fixture.flush();
  await page.goto(preview.origin + "/demo/as?actor=alice");
  await page
    .getByRole("region", { name: "本人已上传课件", exact: true })
    .getByRole("button", { name: "synthetic.pdf", exact: true })
    .click();
  const panel = page.getByRole("region", { name: "我的私人练习", exact: true });
  await panel
    .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
    .click();
  const answer = panel.getByLabel("我的新作答", { exact: false });
  await answer.waitFor();
  return { page, panel, answer, preview, context };
}

test(
  "private learning: cancelling a history replacement preserves unsaved text and sends no read",
  { timeout: 60000 },
  async (t) => {
    const { page, panel, answer } = await open(t);
    await answer.fill("SYNTHETIC_UNSAVED_KEEP_ME");
    await capture(page, "draft-before-history");
    let dialogs = 0;
    const reads = [];
    const dismiss = (dialog) => {
      dialogs++;
      void dialog.dismiss();
    };
    page.on("dialog", dismiss);
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/local/v2/learning/session")
        reads.push(request.url());
    });
    await panel
      .getByRole("button", {
        name: /^(?:继续作答|查看反馈|查看记录) · 练习 1 ·/,
      })
      .click();
    if (dialogs === 0)
      await page.waitForFunction(
        () =>
          document.querySelector(".private-learning-panel textarea")?.value ===
          "",
      );
    await capture(page, "cancelled-history");
    console.log(
      "HISTORY_REPLACEMENT " +
        JSON.stringify({
          dialogs,
          reads: reads.length,
          answer: await answer.inputValue(),
        }),
    );
    assert.equal(dialogs, 1);
    assert.equal(await answer.inputValue(), "SYNTHETIC_UNSAVED_KEEP_ME");
    assert.equal(reads.length, 0);
    await panel
      .getByRole("button", {
        name: /^(?:继续作答|查看反馈|查看记录) · 练习 1 ·/,
      })
      .click();
    assert.equal(dialogs, 1, "the same cancelled draft must not prompt again");
    assert.equal(await answer.inputValue(), "SYNTHETIC_UNSAVED_KEEP_ME");
    assert.equal(reads.length, 0);
    await answer.focus();
    await page.keyboard.press("Tab");
    assert.equal(
      await panel
        .getByRole("button", { name: "保存本题作答", exact: true })
        .evaluate((el) => el === document.activeElement),
      true,
    );
    await page.keyboard.press("Enter");
    await panel
      .getByRole("heading", { name: "最近保存的本人作答", exact: true })
      .locator("..")
      .getByText("SYNTHETIC_UNSAVED_KEEP_ME", { exact: true })
      .waitFor();
    assert.equal(await answer.inputValue(), "");
    reads.length = 0;
    await answer.fill("SYNTHETIC_CHANGED_DRAFT");
    page.removeListener("dialog", dismiss);
    page.on("dialog", (dialog) => {
      dialogs++;
      void dialog.accept();
    });
    await panel
      .getByRole("button", {
        name: /^(?:继续作答|查看反馈|查看记录) · 练习 1 ·/,
      })
      .click();
    await page.waitForFunction(
      () =>
        document.querySelector(".private-learning-panel textarea")?.value ===
        "",
    );
    assert.equal(dialogs, 2);
    assert.equal(reads.length, 1);
  },
);

test(
  "private learning: grading saved text preserves a new draft and mobile content stays inside viewport",
  { timeout: 60000 },
  async (t) => {
    const { page, panel, answer } = await open(t);
    const saved = "SYNTHETIC_SOURCE_ONLY " + "LONG_SYNTHETIC_".repeat(35);
    await answer.fill(saved);
    await panel
      .getByRole("button", { name: "保存本题作答", exact: true })
      .click();
    await panel
      .getByRole("heading", { name: "最近保存的本人作答", exact: true })
      .waitFor();
    await answer.fill("SYNTHETIC_NEW_DRAFT_AFTER_SAVE");
    await panel
      .getByRole("button", { name: "模拟批改已保存作答", exact: true })
      .click();
    await panel.getByText(/评分：正确/).waitFor();
    await capture(page, "graded-with-new-draft");
    const overflow = await page.evaluate(() => ({
      width: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      panelWidth: document
        .querySelector(".private-learning-panel")
        .getBoundingClientRect().width,
    }));
    console.log(
      "GRADE_DRAFT " +
        JSON.stringify({ answer: await answer.inputValue(), overflow }),
    );
    assert.equal(await answer.inputValue(), "SYNTHETIC_NEW_DRAFT_AFTER_SAVE");
    assert.ok(
      overflow.scrollWidth <= overflow.width + 1,
      JSON.stringify(overflow),
    );
    await panel
      .getByRole("button", { name: "保存本题作答", exact: true })
      .click();
    await panel
      .getByRole("heading", { name: "最近保存的本人作答", exact: true })
      .locator("..")
      .getByText("SYNTHETIC_NEW_DRAFT_AFTER_SAVE", { exact: true })
      .waitFor();
    await page.reload();
    await page
      .getByRole("region", { name: "本人已上传课件", exact: true })
      .getByRole("button", { name: "synthetic.pdf", exact: true })
      .click();
    await panel
      .getByRole("button", {
        name: /^(?:继续作答|查看反馈|查看记录) · 练习 1 ·/,
      })
      .click();
    await panel
      .getByRole("heading", { name: "最近保存的本人作答", exact: true })
      .locator("..")
      .getByText("SYNTHETIC_NEW_DRAFT_AFTER_SAVE", { exact: true })
      .waitFor();
  },
);

test(
  "private learning: same-turn clicks send one operation and failed history refresh has a working retry",
  { timeout: 60000 },
  async (t) => {
    const { page, panel, answer, context } = await open(t);
    await answer.fill("SYNTHETIC_BURST_ANSWER");
    let saves = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/local/v2/learning/answer")
        saves++;
    });
    await panel
      .getByRole("button", { name: "保存本题作答", exact: true })
      .evaluate((button) => {
        button.click();
        button.click();
        button.click();
      });
    await panel
      .getByRole("heading", { name: "最近保存的本人作答", exact: true })
      .locator("..")
      .getByText("SYNTHETIC_BURST_ANSWER", { exact: true })
      .waitFor();
    assert.equal(saves, 1);
    assert.equal(
      await panel
        .getByRole("button", { name: "确认上次保存结果", exact: true })
        .count(),
      0,
    );
    let blockHistory = true;
    await context.route("**/api/local/v2/learning/history", (route) =>
      blockHistory ? route.abort() : route.continue(),
    );
    await panel
      .getByRole("button", { name: "刷新练习列表", exact: true })
      .click();
    await panel.getByRole("alert").waitFor();
    await capture(page, "history-error");
    blockHistory = false;
    await panel
      .getByRole("button", { name: "刷新练习列表", exact: true })
      .click();
    await panel.getByRole("alert").waitFor({ state: "hidden" });
    assert.equal(
      await panel
        .getByRole("button", {
          name: /^(?:继续作答|查看反馈|查看记录) · 练习 1 ·/,
        })
        .count(),
      1,
    );
  },
);

test(
  "private learning: lost grading reply retries the original operation while retaining a new draft",
  { timeout: 60000 },
  async (t) => {
    const { page, panel, answer, preview, context } = await open(t);
    await answer.fill("SYNTHETIC_SOURCE_ONLY");
    await panel
      .getByRole("button", { name: "保存本题作答", exact: true })
      .click();
    await panel
      .getByRole("heading", { name: "最近保存的本人作答", exact: true })
      .waitFor();
    await answer.fill("SYNTHETIC_DRAFT_DURING_GRADE_RETRY");
    const bodies = [];
    let lose = true;
    // open() already registered a context-wide **/* route; later page.route
    // handlers do not see these POSTs. Replace it so lost-reply abort works.
    await context.unroute("**/*");
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== preview.origin) return route.abort();
      if (
        url.pathname === "/api/local/v2/learning/grade" &&
        request.method() === "POST"
      ) {
        bodies.push(request.postData());
        if (lose) {
          lose = false;
          const response = await route.fetch();
          assert.equal(response.status(), 200);
          return route.abort();
        }
      }
      return route.continue();
    });
    await panel
      .getByRole("button", { name: "模拟批改已保存作答", exact: true })
      .click();
    await panel
      .getByRole("button", { name: "查看上次批改状态", exact: true })
      .waitFor();
    assert.equal(
      await answer.inputValue(),
      "SYNTHETIC_DRAFT_DURING_GRADE_RETRY",
    );
    await panel
      .getByRole("button", { name: "查看上次批改状态", exact: true })
      .click();
    await panel
      .getByRole("button", { name: "查看上次批改状态", exact: true })
      .waitFor({ state: "hidden" });
    await panel
      .getByRole("button", { name: "保存本题作答", exact: true })
      .waitFor({ state: "visible" });
    await page.waitForFunction(
      () =>
        !document.querySelector(".private-learning-panel textarea")?.disabled,
    );
    assert.equal(
      await answer.inputValue(),
      "SYNTHETIC_DRAFT_DURING_GRADE_RETRY",
    );
    await preview.fixture.flush();
    assert.equal(bodies.length, 1);
    assert.ok(
      preview.fixture.sendCount <= 1,
      "viewing last grade status must not send another model request",
    );
    await capture(page, "grade-retry-draft");
  },
);
