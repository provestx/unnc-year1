// Compiled route imports against a loopback Worker. Only simulate a release
// transition and unavailable JS assets; no production accounts or writes.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const f = await startNativeFixture({ exams: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});
let failed = true;
try {
  const login = await context.newPage();
  await f.login(login);
  await f.seedLearning(context);
  const current = (
    await (await context.request.get(f.url + "/api/public/app-version")).json()
  ).commit;
  assert.match(current, /^[a-f0-9]{40}$/);
  const newer = randomBytes(20).toString("hex");
  for (const scenario of [
    "transient",
    "exams",
    "courses",
    "draft",
    "term",
    "online",
    "same",
    "loop",
    "away",
  ]) {
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const courses = ["courses", "draft", "term"].includes(scenario);
    const path = courses ? "/courses" : "/exams";
    const pattern = courses
      ? /\/courses-view-[^/]+\.js$/
      : /\/Exams-[^/]+\.js$/;
    const writes = [];
    let online = false;
    let pages = 0,
      scripts = 0,
      checks = 0,
      release;
    const gate = new Promise((r) => (release = r));
    page.on("request", (request) => {
      if (request.resourceType() === "document") pages++;
      if (request.method() === "POST")
        writes.push(new URL(request.url()).pathname);
    });
    await page.addInitScript(() => {
      delete Array.prototype.toSorted;
    });
    await page.route(pattern, (route) => {
      scripts++;
      const reject =
        scenario === "transient"
          ? scripts === 1
          : scenario === "online"
            ? !online
            : scenario === "loop" || pages === 1;
      return reject
        ? route.fulfill({ status: 404, body: "" })
        : route.continue();
    });
    await page.route("**/api/public/app-version", async (route) => {
      checks++;
      if (["term", "draft", "away"].includes(scenario)) await gate;
      const commit = ["same", "online"].includes(scenario) ? current : newer;
      await route.fulfill({
        json: { commit },
        headers: { "X-Workbench-Commit": commit },
      });
    });
    await page.goto(f.url + path);
    if (scenario === "draft") {
      const input = page
        .getByRole("region", { name: "简版课程目录" })
        .getByLabel("课程名称", { exact: true });
      await input.fill("Synthetic unsaved draft");
      release();
      await page.waitForTimeout(600);
      assert.equal(await input.inputValue(), "Synthetic unsaved draft");
      assert.equal(pages, 1);
    } else if (scenario === "term") {
      const term = page
        .getByRole("region", { name: "简版课程目录" })
        .getByLabel("学期", { exact: true });
      await term.selectOption("summer");
      release();
      await page.waitForTimeout(600);
      assert.equal(await term.inputValue(), "summer");
      assert.equal(pages, 1);
    } else if (scenario === "online") {
      await page.getByRole("button", { name: "重试加载" }).first().waitFor();
      online = true;
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await page.locator("#exam-form").waitFor();
      assert.equal(pages, 1);
    } else if (scenario === "away") {
      await page.getByRole("button", { name: "重试加载" }).first().waitFor();
      await page.locator('[aria-label="今天"]:visible').first().click();
      await page.waitForURL(f.url + "/");
      release();
      await page.waitForTimeout(600);
      assert.equal(pages, 1);
    } else if (scenario === "loop" || scenario === "same") {
      if (scenario === "loop")
        await page.waitForFunction(
          () => !!sessionStorage.getItem("salistudy:last-route-recovery"),
        );
      await page.getByRole("button", { name: "重试加载" }).first().waitFor();
      await page.waitForTimeout(1200);
      assert.equal(pages, scenario === "loop" ? 2 : 1);
    } else {
      if (courses)
        await page
          .locator("#course-library")
          .getByRole("button", { name: "备考", exact: true })
          .first()
          .waitFor();
      else await page.locator("#exam-form").waitFor();
      assert.equal(pages, scenario === "transient" ? 1 : 2);
      assert.equal(checks, scenario === "transient" ? 0 : 1);
      assert.equal(new URL(page.url()).pathname, path);
    }
    assert.deepEqual(writes, []);
    console.log("PASS", scenario, { pages, scripts, checks });
    await page.close();
  }
  failed = false;
} finally {
  await browser.close();
  await f.close({ failed });
}
