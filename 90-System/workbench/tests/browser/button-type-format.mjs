import fs from "node:fs";
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(app + "/package.json");
const { chromium } = require("playwright");
const { startNativeFixture } = await import(
  app + "/tests/browser/native-fixture.mjs"
);
const { officeSample } = await import(
  app + "/tests/fixtures/stage2-dataset.mjs"
);
const phase = process.env.PHASE || "before",
  dir =
    (process.env.BUTTON_FORMAT_EVIDENCE_DIR || "/tmp/unnc-button-format") +
    "/" +
    phase;
fs.mkdirSync(dir, { recursive: true });
const f = await startNativeFixture({
  usernames: ["provest"],
  emptyAccounts: ["provest"],
});
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  }),
  page = await context.newPage();
page.setDefaultTimeout(12000);
const errors = [],
  external = [],
  results = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("dialog", (d) => d.accept());
await context.route("**/*", (r) =>
  new URL(r.request().url()).origin === f.url
    ? r.continue()
    : (external.push(r.request().url()), r.abort()),
);
const capture = async (name) => {
  for (const width of [375, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({
      path: `${dir}/${name}-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
    const data = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth > innerWidth,
      buttons: [...document.querySelectorAll("button")]
        .filter((e) => e.checkVisibility() && !e.closest("[hidden]"))
        .map((e) => {
          const s = getComputedStyle(e),
            r = e.getBoundingClientRect();
          return {
            text: e.textContent.trim().slice(0, 100),
            size: s.fontSize,
            line: s.lineHeight,
            height: r.height,
            width: r.width,
            bg: s.backgroundColor,
            color: s.color,
            white: s.whiteSpace,
            disabled: e.disabled,
            overflow: e.scrollWidth > e.clientWidth,
          };
        }),
    }));
    if (phase === "after") {
      assert.equal(data.overflow, false, name + " fits " + width);
      for (const b of data.buttons)
        if (b.text === "Toggle Sidebar") assert.ok(b.height >= 44);
      if (name === "long-empty-course")
        assert.equal(
          data.buttons.find((b) => b.text === "上传资料")?.bg,
          "rgb(48, 82, 156)",
        );
      if (name === "upload-ready")
        assert.equal(
          data.buttons.find((b) => b.text === "直接保存到课程")?.bg,
          "rgb(48, 82, 156)",
        );
      if (name === "upload-disabled")
        assert.equal(
          data.buttons.find((b) => b.text === "直接保存到课程")?.disabled,
          true,
        );
    }
    results.push({ name, width, ...data });
    fs.writeFileSync(
      dir + "/results.json",
      JSON.stringify({ phase, results, errors, external }, null, 2),
    );
  }
  await page.setViewportSize({ width: 390, height: 844 });
};
try {
  await f.login(page, "provest");
  await page.getByRole("button", { name: "前往课程", exact: true }).waitFor();
  await capture("home-guide");
  await page.getByRole("button", { name: "暂停引导", exact: true }).click();
  const source = await f.seedLearning(context);
  let r = await f.api(context, "/api/local/v2/materials/mine", undefined, {
    headers: { "X-Workbench-Material-Course": "1" },
  });
  const own = (await r.json()).materials.find(
    (m) => m.materialVersionId === source.materialVersionId,
  );
  r = await f.api(context, "/api/local/v2/courses", {
    operationId: crypto.randomUUID(),
    name: "课程名称换行验证 EconomicsAndQuantitativeMethodsWithAnUnbrokenEnglishCourseTitle"
      .repeat(2)
      .slice(0, 190),
    code: "LONG",
    academicYear: "2026-2027",
    term: "semester_1",
  });
  assert.equal(r.status(), 200, await r.text());
  const long = (await r.json()).course;
  await page.goto(f.url + "/courses?course=" + long.courseId);
  await page.getByRole("button", { name: "上传资料", exact: true }).waitFor();
  await capture("long-empty-course");
  await page.goto(f.url + "/courses?course=" + own.courseId);
  await page
    .getByRole("button", { name: source.filename, exact: true })
    .waitFor();
  await capture("course-material");
  await page.getByRole("button", { name: "上传资料", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await capture("upload-disabled");
  await page
    .getByRole("dialog")
    .locator("input[type=file]")
    .setInputFiles({
      name: "SyntheticLongEnglishFilenameForLayoutOnly".repeat(3) + ".docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from(officeSample("docx")),
    });
  await page
    .getByRole("dialog")
    .getByRole("combobox", { name: "课程", exact: true })
    .selectOption(own.courseId);
  await capture("upload-ready");
  await page.getByRole("button", { name: "关闭上传卡片", exact: true }).click();
  await f.openLearning(page, source);
  await page
    .getByRole("textbox", { name: "第 1 题作答", exact: true })
    .waitFor();
  await capture("practice-empty");
  const sid = new URL(page.url()).searchParams.get("psid");
  await page
    .getByRole("textbox", { name: "第 1 题作答", exact: true })
    .fill(
      "中英混排原答：\\(x_i^2 = \\frac{1}{2}\\)。\n  保留两个前导空格。" +
        "UnbrokenEnglishAnswerForWrapping".repeat(8),
    );
  await page
    .getByRole("textbox", { name: "第 2 题作答", exact: true })
    .fill("第二题合成原答，比较机会成本与稀缺性；所有文字仅用于排版测试。");
  await page
    .getByRole("button", { name: "开始 AI 批改", exact: true })
    .waitFor();
  await page.waitForFunction(
    () => !document.querySelector(".recall-grade-button")?.disabled,
  );
  await capture("practice-saved");
  await page.getByRole("button", { name: "开始 AI 批改", exact: true }).click();
  await page.getByRole("heading", { name: "批改报告", exact: true }).waitFor();
  await page.locator("[data-report-phase=complete]").waitFor();
  await capture("report");
  await page
    .getByRole("button", { name: "开始新一轮练习", exact: true })
    .click();
  await page
    .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
    .waitFor();
  assert.equal(
    new URL(page.url()).searchParams.get("mid"),
    source.materialVersionId,
  );
  await page.getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true }).click();
  await page
    .getByRole("textbox", { name: "第 1 题作答", exact: true })
    .waitFor();
  assert.notEqual(new URL(page.url()).searchParams.get("psid"), sid);
  assert.equal(
    await page
      .getByRole("textbox", { name: "第 1 题作答", exact: true })
      .inputValue(),
    "",
  );
  const previous = await f.api(
    context,
    "/api/local/v2/learning/session?sessionId=" + sid,
  );
  assert.ok(
    (await previous.json()).session.answers.some((a) =>
      a.text.includes("UnbrokenEnglishAnswerForWrapping"),
    ),
  );
  await page.goto(f.url + "/history");
  await page.locator(".learning-records").waitFor();
  await capture("history");
  await page.goto(f.url + "/tasks");
  await page.locator(".tasks-view").waitFor();
  await capture("tasks");
  await page.goto(f.url + "/sync");
  await page.locator(".account-status-view").waitFor();
  await capture("account-status");
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  fs.writeFileSync(
    dir + "/results.json",
    JSON.stringify({ phase, results, errors, external, sid }, null, 2),
  );
  console.log("PASS", phase, results.length, "captures");
} finally {
  fs.writeFileSync(
    dir + "/last-state.json",
    JSON.stringify({ errors, url: page.url() }, null, 2),
  );
  await browser.close();
  await f.close();
}
