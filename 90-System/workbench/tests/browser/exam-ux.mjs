// Both entry points, real local course and owned material, synthetic provider.
// Additional read-only rows model a large catalog without 12 extra uploads.
import assert from "node:assert/strict";
import path from "node:path";
import { launchBrowser, localPage } from "../ui120-engine.mjs";
import { startNativeFixture } from "./native-fixture.mjs";
import { examRefresh } from "./exam-navigation.mjs";

const f = await startNativeFixture({ exams: true });
let browser,
  page,
  failed = true;
const out = process.env.EXAM_SAMPLES || f.temp;
const button = (name) =>
  page
    .getByRole("button", { name, exact: typeof name === "string" })
    .filter({ visible: true })
    .first();
const field = (name) => page.getByLabel(name, { exact: true });
const check = (name) => page.getByRole("checkbox", { name });
const screenshot = (name) =>
  page.screenshot({ path: path.join(out, name + ".png") });
const fits = async () =>
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    "No horizontal overflow",
  );
try {
  browser = await launchBrowser();
  const login = await localPage(browser, {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    reducedMotion: "reduce",
  });
  await f.login(login);
  page = await login.context().newPage();
  const seed = await f.seedLearning(page.context());
  const course = seed.confirmationInput.classification.courseId;
  const response = await f.api(page.context(), "/api/local/v2/courses", {
    operationId: crypto.randomUUID(),
    name: "Other synthetic course",
    code: "OTHER",
    academicYear: "2026-2027",
    term: "semester_1",
  });
  assert.equal(response.status(), 200);
  const other = (await response.json()).course.courseId;
  const items = Array.from({ length: 12 }, (_, i) => ({
    materialVersionId: crypto.randomUUID(),
    filename: "Selection " + (i + 1) + ".pdf",
    courseId: course,
    committedAt: new Date().toISOString(),
  }));
  const refresh = examRefresh(page);
  const posts = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (request.url().endsWith("/v2/exams") && request.method() === "POST")
      posts.push(request.postDataJSON());
  });
  await page.goto(f.url + "/");
  const openSection = async (name) => {
    await page.locator('[data-slot="sidebar-trigger"]').first().click();
    await page.getByRole("link", { name, exact: true }).press("Enter");
    await page
      .locator('[data-sidebar="sidebar"][data-mobile="true"]')
      .waitFor({ state: "detached" });
  };
  await openSection("日常回忆与错题");
  await field("练习课程").selectOption(course);
  await screenshot("practice");
  await openSection("备考 · 讲义与模拟卷");
  await page.waitForURL(/\/exams/);
  await field("考试课程").selectOption(course);
  assert.equal(await field("考试课程").inputValue(), course);
  const original = check(/Opportunity cost/);
  await original.focus();
  await page.keyboard.press("Space");
  await button("全选页面").click();
  await button("15 分钟快练").click();
  await button("考前讲义").click();
  assert.ok(!(await original.isChecked()));
  await original.check();
  await field("资料用途").selectOption("syllabus");
  assert.ok(await button("分析所选资料").isDisabled());
  await button("模拟试卷").click();
  assert.equal(await field("资料用途").inputValue(), "mock");
  await button("自定义页码").waitFor();
  await refresh();
  await button("自定义页码").waitFor();
  assert.equal(
    await button("15 分钟快练").getAttribute("aria-pressed"),
    "true",
  );
  await field("考试课程").selectOption(other);
  assert.equal(await original.count(), 0);
  assert.equal(await page.locator(".exam-chosen-name").count(), 0);
  await refresh();
  assert.equal(await field("考试课程").inputValue(), other);
  await field("考试课程").selectOption(course);
  await button("考前讲义").click();
  assert.equal(await field("资料用途").inputValue(), "syllabus");
  await button("模拟试卷").click();
  assert.ok(await original.isChecked());
  await button("前往课程与资料").click();
  await page.waitForURL(/\/courses/);
  if (!(await button("考试").isVisible()))
    await page.getByText("更多操作", { exact: true }).first().click();
  await button("考试").click();
  await page.waitForURL(/\/exams/);
  assert.equal(await field("考试课程").inputValue(), course);
  await button("自定义页码").waitFor();
  assert.equal(posts.length, 0);
  console.log(
    "PASS practice and course entries, keyboard, scoped drafts, no generation on view/reload",
  );

  await page.route("**/api/local/v2/materials/mine**", async (route) => {
    const r = await route.fetch(),
      data = await r.json();
    await route.fulfill({
      response: r,
      json: { ...data, materials: [...data.materials, ...items] },
    });
  });
  await page.route("**/api/local/v2/exams?**", async (route) => {
    const request = route.request();
    const id = new URL(request.url()).searchParams.get("coverage");
    if (!items.some((m) => m.materialVersionId === id)) return route.continue();
    const r = await route.fetch({
      url: request.url().replace(id, seed.materialVersionId),
    });
    const data = await r.json();
    await route.fulfill({
      response: r,
      json: { ...data, coverage: { ...data.coverage, total: 2 } },
    });
  });
  await refresh();
  await field("搜索本课程资料").fill("nowhere");
  await page.getByText("筛选外 1 份", { exact: false }).waitFor();
  assert.match(
    await page.locator(".exam-chosen").innerText(),
    /Opportunity cost/,
  );
  assert.ok(await button("分析所选资料").isEnabled());
  await screenshot("hidden-source");
  await page.locator(".exam-chosen-name").click();
  assert.equal(await field("搜索本课程资料").inputValue(), "");
  const source = (i) =>
    page.locator(".exam-item").filter({ hasText: "Selection " + i + ".pdf" });
  const second = source(1);
  await second.getByRole("checkbox").check();
  await second.getByText("共 2 页").waitFor();
  for (const [from, to, error] of [
    ["2", "1", "起始页不能大于末页"],
    ["3", "3", "仅有 2 页"],
    ["0", "1", "整数"],
    ["1", "1.5", "整数"],
  ]) {
    await second.getByLabel("起始页").fill(from);
    await second.getByLabel("末页").fill(to);
    await second.getByLabel("末页").press("Tab");
    const alert = second.getByRole("alert");
    assert.ok((await alert.innerText()).includes(error));
    assert.ok(await button("分析所选资料").isDisabled());
    assert.equal(
      await second.getByLabel("末页").getAttribute("aria-describedby"),
      await alert.getAttribute("id"),
    );
  }
  await second.getByRole("button", { name: "全选页面" }).click();
  for (let i = 2; i <= 10; i++) await source(i).getByRole("checkbox").check();
  await button("考前讲义").click();
  await button("模拟试卷").click();
  assert.equal(await page.locator(".exam-chosen-name").count(), 11);
  assert.equal(await page.getByRole("checkbox", { checked: true }).count(), 11);
  await source(11).getByRole("checkbox").check();
  assert.ok(await source(12).getByRole("checkbox").isDisabled());
  await source(11).getByRole("checkbox").uncheck();
  assert.ok(await source(12).getByRole("checkbox").isEnabled());
  await field("搜索本课程资料").fill("no results");
  await page.getByText("筛选外 11 份", { exact: false }).waitFor();
  await button("清空已选").click();
  assert.equal(await page.locator(".exam-chosen-name").count(), 0);
  await button("撤销清空").click();
  assert.equal(await page.locator(".exam-chosen-name").count(), 11);
  await fits();
  await button("清空已选").click();
  await field("搜索本课程资料").fill("Opportunity");
  await original.check();
  await button("全选页面").click();
  assert.equal(posts.length, 0);
  console.log(
    "PASS 11/12 selection, filtering, undo, page bounds and field associations",
  );

  await field("搜索本课程资料").fill("no result");
  await page.getByText("筛选外 1 份", { exact: false }).waitFor();
  await button("分析所选资料").click();
  await button("确认生成 1 套").waitFor();
  assert.ok(await field("时长（分钟）").isHidden());
  await button("调整快练设置").click();
  assert.equal(posts[0].input.sources.length, 1);
  assert.equal(posts[0].input.sources[0].versionId, seed.materialVersionId);
  assert.equal(await field("时长（分钟）").inputValue(), "15");
  assert.match(
    await page.locator(".exam-distribution").innerText(),
    /2 题 · 4 分 · 15 分钟/,
  );
  await field("套数").fill("0");
  assert.equal(await field("套数").getAttribute("aria-invalid"), "true");
  assert.equal(await page.getByText(/单卷最多 80 题/).count(), 0);
  await field("套数").fill("2");
  await field("时长（分钟）").fill("22");
  const sections = page.locator("form section details.exam-item");
  await sections.first().locator("summary").click();
  await field("题数").fill("61");
  assert.ok(await button("确认生成 2 套").isDisabled());
  await field("题数").fill("60");
  await button("添加题型").click();
  await sections.last().locator("summary").click();
  await sections.last().getByLabel("题数").fill("21");
  assert.match(await page.locator("#exam-total-error").innerText(), /81 题/);
  await sections.last().getByLabel("题数").fill("20");
  assert.ok(await button("确认生成 2 套").isEnabled());
  const before = posts.length;
  await button("返回选材").click();
  await button("沿用上次分析").click();
  await button("确认生成 2 套").waitFor();
  assert.equal(posts.length, before);
  assert.equal(await field("时长（分钟）").inputValue(), "22");
  await button("返回选材").click();
  await button("重新分析资料").evaluate((control) => {
    control.click();
    control.click();
  });
  await button("确认生成 2 套").waitFor();
  assert.equal(posts.length, before + 2);
  assert.equal(await field("时长（分钟）").inputValue(), "22");
  await page.getByText("逐项查看或采用新建议", { exact: true }).click();
  await button("采用建议的时长").click();
  assert.equal(await field("时长（分钟）").inputValue(), "30");
  assert.match(await page.locator(".exam-distribution").innerText(), /80 题/);
  await fits();
  await screenshot("reanalysis");
  assert.deepEqual(errors, []);
  console.log(
    "PASS quick practice, 60 and 80 field limits, reuse without dispatch, reanalysis and per-field adoption",
  );
  await button("还原建议").click();
  await field("套数").fill("1");
  assert.match(
    await page.locator(".exam-distribution").innerText(),
    /2 题 · 4 分 · 15 分钟/,
  );
  // The fixture always emits one question here. An incomplete 2-question
  // quick practice must remain recoverable and must not become printable.
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/api/local/v2/exams", async (route) => {
    if (route.request().postDataJSON()?.action === "advance") await gate;
    await route.continue();
  });
  try {
    await button("确认生成 1 套").press("Enter");
    await button("停止生成").waitFor();
    await screenshot("running");
    assert.equal(
      await button(/从第 .*步继续|补全(?:题目|第 .* 题)/).count(),
      0,
    );
  } finally {
    release();
  }
  const retry = button("补全第 2 题");
  await retry.waitFor();
  const first = posts.find((p) => p.action === "confirm");
  assert.equal(first.plan.minutes, 15);
  assert.equal(first.plan.sections.length, 1);
  assert.equal(first.plan.sections[0].count, 2);
  assert.equal(first.plan.sections[0].marks, 2);
  assert.equal(await button("停止生成").count(), 0);
  assert.equal(await button(/下载空白练习/).count(), 0);
  assert.match(
    await page.locator(".exam-progress").innerText(),
    /待补第 2 题 · 本套已保留 1 题/,
  );
  await screenshot("incomplete");
  const beforeView = posts.length;
  await refresh();
  const task = page
    .locator(".exam-history")
    .filter({ hasText: "第 1 步" })
    .first();
  await task.waitFor();
  await task.scrollIntoViewIfNeeded();
  await screenshot("history");
  await task.press("Enter");
  await retry.waitFor();
  assert.equal(posts.length, beforeView);
  const advanced = page.waitForRequest(
    (r) =>
      r.url().endsWith("/v2/exams") &&
      r.method() === "POST" &&
      r.postDataJSON()?.action === "advance",
  );
  await retry.press("Enter");
  await advanced;
  await retry.waitFor();
  assert.equal(posts[beforeView].action, "retry");
  assert.equal(await button("停止生成").count(), 0);
  await button("返回选材").click();
  await field("考试课程").selectOption(other);
  await page
    .getByText(/生成的文件会保存在这里/)
    .first()
    .waitFor();
  assert.equal(await page.locator(".exam-history").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS real quick submission, incomplete output withheld, stop while running, keyboard retry and inspection did not dispatch, isolated history",
  );
  // Replay the read-only diagnostics supplied by the question checker.
  // Only this section uses substituted exam responses. The account, course,
  // material and incomplete batch are still from the native fixture above.
  const id = first.id;
  // Reuse the Worker response for this authenticated account. Every
  // successful private read must still carry its owner and grant headers.
  const scoped = await f.api(
    page.context(),
    "/api/local/v2/exams?id=" + id,
    undefined,
    { headers: { "X-Workbench-Read-Scope": "1" } },
  );
  assert.equal(scoped.status(), 200);
  assert.ok(scoped.headers()["x-workbench-read-owner"]);
  assert.ok(scoped.headers()["x-workbench-read-grant"]);
  const originalBatch = await scoped.json();
  assert.equal(originalBatch.batch.id, id);
  const issue = { book: 1, number: 2, reason: "no_match", source: 1, page: 1 };
  const version = "a".repeat(64);
  const draft = {
    issue,
    calculation: { qd: 30, qs: 10, excessDemand: 20 },
    question: {
      stem: "Synthetic draft only",
      parts: [{ ask: "Choose the difference.", marks: 2 }],
      options: ["5", "10", "15", "25"],
      refs: [
        { source: 1, page: 1, unit: "document", excerpt: "Synthetic evidence" },
      ],
    },
  };
  let status = {
    ...originalBatch.batch,
    questionIssues: [issue],
    failure: "exam_answer",
    revising: true,
    questionVersions: [""],
  };
  let inspected = 0,
    filesRead = 0,
    downloads = 0;
  page.on("download", () => downloads++);
  await page.route("**/api/local/v2/exams**", async (route) => {
    const request = route.request();
    const query = new URL(request.url()).searchParams;
    const payload =
      request.method() === "POST" ? request.postDataJSON() : undefined;
    const respond = (fields) =>
      route.fulfill({
        response: scoped,
        status: 200,
        json: {
          owner: originalBatch.owner,
          contractVersion: originalBatch.contractVersion,
          ...fields,
        },
      });
    if (
      query.get("courseId") === course &&
      !query.has("preview") &&
      !query.has("coverage")
    )
      return respond({
        list: [
          {
            id,
            mode: "mock",
            titles: [seed.filename],
            created: status.created,
            state: status.state,
            done: status.done,
            count: status.count,
            questionIssues: status.questionIssues,
          },
        ],
      });
    if (payload?.id === id) {
      if (payload.action === "retry")
        status = { ...status, state: "queued", revision: crypto.randomUUID() };
      if (payload.action === "advance")
        status = {
          ...status,
          done: 1,
          state: "complete",
          progress: 1,
          questionVersions: [version],
          formulaBooks: [],
          questionIssues: undefined,
          failure: undefined,
          revision: crypto.randomUUID(),
        };
      return respond({ batch: status });
    }
    if (query.get("id") !== id) return route.fallback();
    if (query.get("draft") === "2") {
      inspected++;
      return respond({ draft });
    }
    if (query.has("part")) {
      filesRead++;
      return respond({
        reading: { questions: [], questionVersion: "b".repeat(64) },
      });
    }
    return respond({ batch: status });
  });
  const readOnly = posts.length;
  const correction = status;
  // A checkpoint identifies exactly which zero-based slot is missing.
  status = {
    ...originalBatch.batch,
    failure: "exam_math",
    missing: "questions",
    checkpoint: {
      attempts: 2,
      lastTokens: 1010,
      remaining: [1],
      problems: [
        { slot: 1, part: 0, field: "steps", item: 1, source: 1, page: 1 },
      ],
    },
  };
  await field("考试课程").selectOption(course);
  await page.locator(".exam-history").first().press("Enter");
  await button("补全第 2 题").waitFor();
  const checkpoint = await page.locator(".exam-progress").innerText();
  assert.match(checkpoint, /本套已保留 1 题/);
  assert.match(checkpoint, /第 2 题 · 第 1 问 · 评分步骤 · 第 2 项/);
  assert.match(checkpoint, /本步已尝试 2 次/);
  assert.doesNotMatch(checkpoint, /tokens|上次用量/);
  assert.equal(await button("停止生成").count(), 0);
  await button("核对资料 1 第 1 页").click();
  await page
    .getByRole("dialog")
    .getByText(/Opportunity cost is the value/)
    .waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await fits();
  await button("返回选材").click();
  await field("考试课程").selectOption(other);
  await page
    .getByText(/生成的文件会保存在这里/)
    .first()
    .waitFor();
  assert.equal(posts.length, readOnly);
  console.log(
    "PASS substituted partial checkpoint, retained work, exact repair, original text and no send",
  );
  status = correction;
  await field("考试课程").selectOption(course);
  await page
    .locator(".exam-history")
    .filter({ hasText: "需修正 1 题" })
    .press("Enter");
  await button("只重做第 2 题").waitFor();
  assert.equal(await page.locator(".exam-downloads").count(), 0);
  assert.equal(inspected, 0);
  assert.doesNotMatch(
    await page.locator("body").innerText(),
    /Synthetic draft only|两者相减/,
  );
  await button("查看资料 1 第 1 页").click();
  await page
    .getByRole("dialog")
    .getByText(/Opportunity cost is the value/)
    .waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(inspected, 0);
  await button("查看题目和复算依据（含答案）").press("Enter");
  await page.getByText(/两者相减为 20/).waitFor();
  assert.equal(inspected, 1);
  await screenshot("issue-details");
  await fits();
  await button("收起题目与依据").click();
  assert.equal(posts.length, readOnly);
  await button("只重做第 2 题").evaluate((control) => {
    control.click();
    control.click();
  });
  await page.getByText(/可练习 · 试卷已通过检查/).waitFor();
  assert.deepEqual(
    posts.slice(readOnly).map((p) => p.action),
    ["retry", "advance"],
  );
  await page.getByText(/版本 aaaaaaaaaa/).waitFor();
  assert.equal(await button("预览分步答案").count(), 0);
  await button("预览试卷").click();
  await page.getByText(/预览试卷 · 试卷已更新或仍有题目需修正/).waitFor();
  assert.equal(await page.locator(".exam-document").count(), 0);
  await button("下载空白练习 ZIP · 2 份").click();
  await page.getByText(/练习版 · 试卷已更新或仍有题目需修正/).waitFor();
  assert.equal(filesRead, 2);
  await button("刷新当前版本").waitFor();
  assert.equal(downloads, 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS substituted checked-paper contract, opt-in draft and calculation, explicit retry, stale preview and ZIP refusal",
  );
  failed = false;
} finally {
  if (failed && page) {
    console.error((await page.locator("body").innerText()).slice(-1200));
    await screenshot("failure");
  }
  await browser?.close();
  await f.close({ failed });
}
