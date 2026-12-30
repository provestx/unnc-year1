// Built Worker with disposable user, storage and model. Hold the final save
// to check that the results shortcut cannot expose an older snapshot.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const fixture = await startNativeFixture({
  usernames: ["native_alice"],
  questionCount: 3,
  reviewSuggestions: true,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
let release;
const gate = new Promise((resolve) => (release = resolve));
try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
    hasTouch: true,
  });
  const page = await context.newPage();
  const errors = [],
    writes = [];
  let hold = false;
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    assert.equal(url.origin, fixture.url);
    if (request.method() === "POST") {
      writes.push(url.pathname);
      if (hold && url.pathname.endsWith("/learning/answer")) await gate;
    }
    await route.continue();
  });
  await fixture.login(page);
  const source = await fixture.seedLearning(context);
  await fixture.openLearning(page, source);
  const original = page.url();
  const report =
    "/practice/reports/" + new URL(original).searchParams.get("psid");
  const dock = page.getByRole("complementary", { name: "作答操作" });
  const grade = dock.getByRole("button", { name: "开始 AI 批改" });
  const saved = page.getByText("作答已自动保存并确认", { exact: true });
  const choose = (number) =>
    page.getByRole("button", {
      name: `第 ${number} 题选择不会`,
      exact: true,
    });
  const background = () =>
    grade.evaluate((element) => getComputedStyle(element).backgroundColor);
  const checkResult = async (name) => {
    const action = dock.getByRole("link", { name, exact: true });
    await action.waitFor();
    assert.equal(
      await page.getByRole("link", { name, exact: true }).count(),
      1,
    );
    assert.equal(await action.getAttribute("href"), report);
    assert.equal(await grade.count(), 0);
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => scrollTo(0, 0));
      assert.ok(
        await action.evaluate((link) => {
          const rect = link.getBoundingClientRect();
          return (
            rect.height >= 44 &&
            rect.top >= 0 &&
            document.documentElement.scrollWidth <= innerWidth &&
            link.contains(
              document.elementFromPoint(
                rect.x + rect.width / 2,
                rect.y + rect.height / 2,
              ),
            )
          );
        }),
        "visible result action at " + width,
      );
    }
    await page.setViewportSize({ width: 390, height: 844 });
    return action;
  };
  writes.length = 0;
  assert.ok(await grade.isDisabled());
  const disabledBackground = await background();
  const field = page.getByLabel("第 1 题作答", { exact: true });
  await field.fill("Saved text");
  await saved.waitFor();
  assert.ok(await grade.isEnabled());
  assert.notEqual(await background(), disabledBackground);
  for (const number of [2, 3]) {
    await choose(number).click();
    await saved.waitFor();
    assert.ok(await grade.isEnabled());
  }
  assert.match(await dock.innerText(), /已写 1.*不会 2/);
  hold = true;
  const request = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/learning/answer"),
  );
  await choose(1).click();
  await request;
  assert.ok(await grade.isDisabled());
  assert.equal(await dock.getByRole("link").count(), 0);
  hold = false;
  release();
  await saved.waitFor();
  assert.match(await dock.innerText(), /不会 3/);
  const result = await checkResult("查看本轮结果");
  assert.equal(writes.filter((url) => url.endsWith("/grade")).length, 0);
  const count = writes.length;
  await result.press("Enter");
  await page.waitForURL(fixture.url + report);
  await page.getByText("不会（已保存选择）", { exact: true }).first().waitFor();
  await page.goBack();
  await page.waitForURL(original);
  assert.equal(writes.length, count);
  await page.getByRole("button", { name: "第 1 题改为作答" }).click();
  await field.fill("A revised answer");
  await saved.waitFor();
  assert.ok(await grade.isEnabled());
  await grade.click();
  await page.waitForURL((url) => url.pathname === report);
  await page.getByText("不会（已保存选择）", { exact: true }).first().waitFor();
  await page.goBack();
  await page.waitForURL(original);
  await checkResult("查看批改报告");
  assert.equal(writes.filter((url) => url.endsWith("/grade")).length, 1);
  assert.deepEqual(errors, []);
  console.log(
    "PASS saved choices, mixed report, edit and keyboard result access",
  );
} finally {
  release();
  await browser.close();
  await fixture.close();
}
