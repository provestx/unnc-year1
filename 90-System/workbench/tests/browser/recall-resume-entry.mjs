// Built Worker, disposable D1/R2 and a synthetic learner. Only the first
// session GET after reload is delayed and rejected, never a write.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const fixture = await startNativeFixture({ usernames: ["native_alice"] });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
try {
  for (const width of [390, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
    });
    const page = await context.newPage();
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
