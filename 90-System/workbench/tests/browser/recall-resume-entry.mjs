// Built Worker, disposable D1/R2 and a synthetic learner. Simulate a failed
// session read and a lost receipt after a successful local write.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const fixture = await startNativeFixture({
  usernames: ["native_alice"],
  questionCount: 3,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
try {
  for (const width of [390, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
    });
    const page = await context.newPage();
    page.on("dialog", (dialog) => dialog.accept());
    const reads = [],
      writes = [],
      errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const answer = page.getByLabel("第 1 题作答", { exact: true });
    const retry = page.getByRole("button", {
      name: "重新读取本轮练习",
      exact: true,
    });
    const back = page.getByRole("button", {
      name: "返回回忆练习",
      exact: true,
    });
    const start = page.getByRole("button", { name: /^开始作答/ });
    const sessionPath = "/api/local/v2/learning/session";
    let rejectNext = false,
      release;
    const gate = new Promise((resolve) => (release = resolve));
    await context.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      assert.equal(url.origin, fixture.url);
      if (request.method() === "POST") writes.push(url.pathname);
      if (request.method() === "GET") reads.push(url.pathname);
      if (rejectNext && url.pathname === sessionPath) {
        rejectNext = false;
        await gate;
        return route.fulfill({
          status: 503,
          json: {
            contractVersion: "unnc-stage2-v1",
            error: {
              code: "UNAVAILABLE",
              retryable: true,
              requestId: randomUUID(),
            },
          },
        });
      }
      return route.continue();
    });
    try {
      await fixture.login(page);
      const source = await fixture.seedLearning(context);
      await fixture.openLearning(page, source);
      await answer.fill("Keep the original answer");
      await page.getByText("作答已自动保存并确认", { exact: true }).waitFor();
      const target = new URL(page.url());
      const sid = target.searchParams.get("psid");
      assert.ok(sid);
      reads.length = writes.length = 0;
      rejectNext = true;
      const requested = page.waitForRequest(
        (r) => new URL(r.url()).pathname === sessionPath,
      );
      await page.reload();
      await requested;
      await back.waitFor();
      assert.equal(await start.count(), 0);
      assert.equal(await retry.count(), 0);
      release();
      await retry.waitFor();
      assert.equal(await start.count(), 0);
      assert.equal(
        await page.locator(".learning-question-picker:visible").count(),
        0,
      );
      await retry.press("Enter");
      await answer.waitFor();
      assert.equal(await answer.inputValue(), "Keep the original answer");
      assert.equal(new URL(page.url()).searchParams.get("psid"), sid);
      assert.equal(reads.filter((p) => p === sessionPath).length, 2);
      assert.ok(
        reads.filter((p) => p.endsWith("/learning/history")).length <= 1,
      );
      assert.ok(!reads.some((p) => p.endsWith("/materials/initial-questions")));
      assert.deepEqual(writes, []);

      const third = page.getByLabel("第 3 题作答", { exact: true });
      const second = page.getByLabel("第 2 题作答", { exact: true });
      const dock = page.getByRole("complementary", { name: "作答操作" });
      const saved = page.getByText("作答已自动保存并确认", { exact: true });
      const visible = (element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return element.contains(
          document.elementFromPoint(x + width / 2, y + height / 2),
        );
      };
      const firstText = "A confirmed third answer";
      const latest = firstText + " plus another sentence.";
      const answerPath = "/api/local/v2/learning/answer";
      const answerRequests = [];
      page.on("request", (req) => {
        if (
          req.method() === "POST" &&
          new URL(req.url()).pathname === answerPath
        )
          answerRequests.push(req.postDataJSON());
      });
      await page.route(
        "**" + answerPath,
        async (route) => {
          const response = await route.fetch();
          assert.ok(response.ok());
          await third.fill(latest);
          await second.fill("Another unsent answer");
          await third.evaluate((el) => el.scrollIntoView({ block: "center" }));
          await route.abort();
        },
        { times: 1 },
      );
      await third.fill(firstText);
      const reconcile = dock.getByRole("button", { name: "核对本次保存" });
      await reconcile.waitFor();
      assert.equal(await third.inputValue(), latest);
      if (width === 390) {
        await page.setViewportSize({ width: 320, height: 568 });
        await page.reload();
        await third.waitFor();
        // The authenticated snapshot must win until the learner chooses
        // their newer local wording. A second reload must retain that choice.
        assert.equal(await third.inputValue(), firstText);
        assert.equal(await second.inputValue(), "Another unsent answer");
      } else {
        await reconcile.click();
        await reconcile.waitFor({ state: "hidden" });
        assert.equal(await third.inputValue(), latest);
        assert.deepEqual(writes, [answerPath]);
        assert.deepEqual(answerRequests[1], answerRequests[0]);
      }
      const retrySave = dock.getByRole("button", { name: "重试保存本轮作答" });
      await retrySave.waitFor();
      assert.ok(await retrySave.evaluate(visible));
      await retrySave.press("Enter");
      if (width === 390) {
        await page
          .getByText("当前作答已保存，另有本机草稿待核对", { exact: true })
          .waitFor();
        assert.deepEqual(writes, [answerPath]);
        await page.reload();
        await third.waitFor();
        assert.equal(await third.inputValue(), firstText);
        const show = dock.getByRole("button", {
          name: "查看第 3 题未保存的草稿",
        });
        await show.waitFor();
        assert.ok(await show.evaluate(visible));
        await show.press("Enter");
        await page.getByText(latest, { exact: true }).waitFor();
        assert.deepEqual(writes, [answerPath]);
        const useDraft = page.getByRole("button", {
          name: "使用这份草稿并保存",
        });
        await useDraft.click();
        await saved.waitFor();
        await show.waitFor({ state: "hidden" });
        assert.ok(
          await third.evaluate((input) => {
            const rect = input.getBoundingClientRect();
            return (
              document.elementFromPoint(rect.x + 12, rect.y + 12) === input
            );
          }),
          "the first line stays visible after the copy is saved",
        );
        assert.deepEqual(writes, [answerPath, answerPath]);
      } else await saved.waitFor();
      await page.reload();
      await third.waitFor();
      assert.equal(await third.inputValue(), latest);
      assert.equal(await second.inputValue(), "Another unsent answer");
      assert.equal(await answer.inputValue(), "Keep the original answer");
      assert.equal(
        await dock.getByRole("button", { name: /未保存的草稿/ }).count(),
        0,
      );
      assert.equal(new URL(page.url()).searchParams.get("psid"), sid);
      assert.ok(writes.every((path) => path === answerPath));
      assert.equal(
        new Set(answerRequests.map((req) => req.operationId)).size,
        3,
      );
      writes.length = 0;

      // A genuinely missing round offers a safe exit, not another submission.
      target.searchParams.set("psid", randomUUID());
      await page.goto(target.href);
      await page.getByText(/这轮练习暂不可用/).waitFor();
      assert.equal(await retry.count(), 0);
      assert.equal(await start.count(), 0);
      await back.click();
      const picker = page.getByRole("combobox", {
        name: "练习资料",
        exact: true,
      });
      await picker.selectOption(source.materialVersionId);
      await start.waitFor();
      assert.ok(reads.some((p) => p.endsWith("/materials/initial-questions")));
      assert.deepEqual(writes, []);
      assert.deepEqual(errors, []);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      console.log("PASS saved round recovery, missing round and picker", width);
    } finally {
      release();
      await context.close();
    }
  }
} finally {
  await browser.close();
  await fixture.close();
}
