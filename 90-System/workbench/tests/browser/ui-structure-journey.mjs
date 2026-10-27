// Built application, isolated Worker/D1/R2, synthetic accounts and model protocol only.
import fs from "node:fs";
import assert from "node:assert/strict";
import { startNativeFixture } from "./native-fixture.mjs";
import { testWorker } from "./fixture.mjs";
import { chromium } from "playwright";
const phase = process.env.PHASE || "after",
  dir = process.env.UI_STRUCTURE_EVIDENCE_DIR || "/tmp/unnc-ui-structure-root";
fs.mkdirSync(dir, { recursive: true });
const f = await startNativeFixture({
  usernames: ["flow_synthetic"],
  emptyAccounts: ["flow_synthetic"],
});
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
assert.ok(["before", "after"].includes(phase));
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }),
  page = await ctx.newPage(),
  errors = [];
page.setDefaultTimeout(15000);
page.on("pageerror", (e) => errors.push(e.message));
await ctx.route("**/*", (r) =>
  new URL(r.request().url()).origin === new URL(f.url).origin
    ? r.continue()
    : r.abort(),
);
const oldWrites = [];
page.on("request", (r) => {
  if (
    r.method() === "POST" &&
    /^\/api\/local\/(sessions|preview\/|questions\/split|history\/archive)/.test(
      new URL(r.url()).pathname,
    )
  )
    oldWrites.push(new URL(r.url()).pathname);
});
const out = [];
const capture = async (name) => {
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({
    path: `${dir}/${phase}-${name}-${page.viewportSize().width}.png`,
    fullPage: true,
    animations: "disabled",
  });
  return page.evaluate(() => ({
    height: document.documentElement.scrollHeight,
    overflow: document.documentElement.scrollWidth > innerWidth,
  }));
};
try {
  await f.login(page, "flow_synthetic");
  for (const width of [375, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(f.url + "/today");
    await page
      .getByRole("button", { name: "选择课程资料", exact: true })
      .waitFor();
    const home = await capture("home");
    if (phase === "after") {
      assert.equal(
        await page.locator(".first-use-guide").evaluate((e) => e.open),
        false,
      );
      assert.equal(await page.locator(".today-practice").count(), 0);
      assert.ok(home.height < 1050);
    }
    await page
      .getByRole("button", { name: "选择课程资料", exact: true })
      .click();
    await page.getByRole("region", { name: "新建课程", exact: true }).waitFor();
    const empty = await capture("empty-courses");
    if (phase === "after") {
      assert.equal(
        await page.locator("#owned-material-library").isVisible(),
        false,
      );
      assert.equal(await page.locator(".course-workflow").count(), 0);
    }
    out.push({ width, home, empty });
  }
  const source = await f.seedLearning(ctx);
  const response = await f.api(ctx, "/api/local/v2/materials/mine", undefined, {
    headers: { "X-Workbench-Material-Course": "1" },
  });
  const library = await response.json();
  const material = library.materials.find(
    (x) => x.materialVersionId === source.materialVersionId,
  );
  assert.ok(material.courseId);
  for (const width of [375, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(f.url + "/courses?course=" + material.courseId);
    await page
      .getByRole("button", { name: source.filename, exact: true })
      .waitFor();
    const filled = await capture("course-material");
    const directoryTop = await page
      .locator("#owned-material-library")
      .evaluate((e) => e.getBoundingClientRect().top + scrollY);
    if (phase === "after") {
      assert.equal(await page.locator(".course-card:visible").count(), 0);
      assert.equal(
        await page.locator(".course-tabs button:visible").count(),
        2,
      );
      assert.ok(directoryTop < 650);
      const management = page.locator(".material-batch-management");
      await management.locator("summary").click();
      const select = page.getByRole("checkbox", {
        name: "选择" + source.filename,
        exact: true,
      });
      await select.check();
      assert.equal(await select.isChecked(), true);
      await select.uncheck();
      await management.locator("summary").click();
      await page
        .getByRole("button", {
          name: `从${source.filename}进入练习`,
          exact: true,
        })
        .click();
      assert.equal(await page.getByRole("dialog").count(), 0);
      await page
        .getByRole("combobox", { name: "练习课件", exact: true })
        .waitFor();
      assert.equal(
        await page
          .getByRole("combobox", { name: "练习课件", exact: true })
          .inputValue(),
        source.materialVersionId,
      );
      await page
        .getByRole("button", { name: "开始个人练习", exact: true })
        .click();
      await page
        .getByRole("textbox", { name: "第 1 题作答", exact: true })
        .waitFor();
      await capture("direct-practice");
    }
    out.find((x) => x.width === width).filled = { ...filled, directoryTop };
  }
  if (phase === "after")
    for (const width of [375, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(f.url + "/practice/mastery?pcourse=CALC");
      await page
        .getByText("这个较早的练习链接已调整到当前回忆练习。", { exact: false })
        .waitFor();
      assert.equal(
        await page
          .getByRole("textbox", { name: "我的回答", exact: true })
          .count(),
        0,
      );
      await capture("retired-practice-link");
      await page.goto(
        f.url + "/courses?course=" + material.courseId + "&ctab=weakness",
      );
      await page.getByText("这个课程分区已调整。", { exact: false }).waitFor();
      assert.equal(await page.locator(".course-overview").count(), 0);
      await page
        .getByRole("button", { name: "查看课程资料", exact: true })
        .click();
      await page
        .getByRole("button", { name: source.filename, exact: true })
        .waitFor();
      await page.goto(f.url + "/history?hmode=legacy");
      await page.getByText("较早的作答记录（只读）", { exact: true }).waitFor();
      assert.equal(
        await page.locator(".private-learning-panel:visible").count(),
        0,
      );
      await capture("historical-read");
      await page.goto(f.url + "/sync");
      await page
        .getByRole("heading", { name: "我的状态", exact: true })
        .waitFor();
      assert.equal(
        await page
          .getByRole("button", { name: "立即同步", exact: true })
          .count(),
        0,
      );
    }
  assert.deepEqual(oldWrites, []);
  assert.deepEqual(errors, []);
  if (phase === "after")
    assert.ok(
      out.every(
        (x) => !x.home.overflow && !x.empty.overflow && !x.filled.overflow,
      ),
    );
  fs.writeFileSync(
    `${dir}/${phase}.json`,
    JSON.stringify({ phase, results: out, errors }, null, 2),
  );
  console.log(JSON.stringify({ phase, results: out, errors }));
} finally {
  await ctx.close();
  await browser.close();
  await f.close();
}

if (phase === "after") {
  // The retired workspace must show typed earlier records, not filter them out as
  // mode=legacy. This account and its answer exist only in disposable local SQLite.
  const historicalId = "11111111-1111-4111-8111-111111111111";
  const historicalAnswer = "SYNTHETIC_TYPED_HISTORICAL_ANSWER";
  const historicalPayload = {
    id: historicalId,
    label: "Synthetic saved round",
    mode: "recall",
    index: 1,
    items: [
      {
        id: "CALC-W03-RQ01",
        course: "CALC",
        week: "Week03",
        question: "Synthetic historical prompt",
        answer: historicalAnswer,
        state: "answered",
      },
    ],
  };
  const earlier = await testWorker({
    configure({ seedPath }) {
      const quote = (value) => "'" + value.replaceAll("'", "''") + "'";
      fs.appendFileSync(
        seedPath,
        `\nINSERT INTO cloud_sessions VALUES('${historicalId}','admin','2026-10-27T09:00:00.000Z','2026-10-27T09:00:00.000Z','awaiting-review',${quote(JSON.stringify(historicalPayload))});`,
      );
    },
  });
  const oldBrowser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
  try {
    const context = await oldBrowser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const oldPage = await context.newPage();
    oldPage.setDefaultTimeout(15000);
    const oldPosts = [],
      oldErrors = [];
    oldPage.on("pageerror", (error) => oldErrors.push(error.message));
    oldPage.on("request", (request) => {
      if (request.method() === "POST")
        oldPosts.push(new URL(request.url()).pathname);
    });
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === new URL(earlier.url).origin
        ? route.continue()
        : route.abort(),
    );
    await oldPage.goto(earlier.url + "/auth/login");
    await oldPage.getByLabel("用户名", { exact: true }).fill("admin");
    await oldPage
      .getByLabel("密码", { exact: true })
      .fill("synthetic-admin-only");
    await oldPage
      .getByRole("button", { name: "进入工作台", exact: true })
      .click();
    await oldPage
      .getByRole("button", { name: "查看已保存的作答", exact: true })
      .click();
    await oldPage.locator(".history-record").first().waitFor();
    assert.equal(new URL(oldPage.url()).searchParams.get("hmode"), null);
    await oldPage.locator(".history-record").first().click();
    await oldPage.getByText(historicalAnswer, { exact: true }).waitFor();
    assert.equal(
      await oldPage
        .getByRole("textbox", { name: "我的回答", exact: true })
        .count(),
      0,
    );
    assert.deepEqual(oldPosts, ["/auth/login"]);
    assert.deepEqual(oldErrors, []);
    await oldPage.screenshot({
      path: dir + "/retired-workspace-saved-recall-390.png",
      fullPage: true,
      animations: "disabled",
    });
    console.log(
      "PASS retired workspace links to all earlier records, including recall mode; original answer is read-only; no legacy POST",
    );
    await context.close();
  } finally {
    await oldBrowser.close();
    await earlier.close();
  }
}
