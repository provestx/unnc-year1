// Local Worker/D1/R2 with a synthetic account. No API interception.
import { officeSample } from "./fixtures/stage2-dataset.mjs";
import assert from "node:assert/strict";
import { launchBrowser, localPage } from "./ui120-engine.mjs";
import { startNativeFixture } from "./browser/native-fixture.mjs";
const user = "course_audit";
const fixture = await startNativeFixture({
  usernames: [user],
  emptyAccounts: [user],
});
const browser = await launchBrowser();
const page = await localPage(browser, {
  viewport: { width: 390, height: 844 },
  reducedMotion: "reduce",
  hasTouch: true,
});
const goto = (path) => page.goto(fixture.url + path);
const snap = async (name) => {
  if (process.env.COURSE_CAPTURE)
    await page.screenshot({
      path: process.env.COURSE_CAPTURE + "/" + name + ".png",
    });
};
const zoom = async (factor) =>
  page.evaluate(
    (value) => (document.documentElement.style.zoom = String(value)),
    factor,
  );
const failures = [];
const check = (ok, name) => {
  if (!ok) failures.push(name);
  console.log(ok ? "PASS" : "FAIL", name);
};
try {
  const session = await fixture.login(page, user);
  await page
    .getByRole("button", { name: "暂停引导", exact: true })
    .first()
    .click();
  await goto("/courses");
  await page.locator(".course-browser-toolbar").waitFor();
  assert.equal(await page.locator("main").count(), 1);
  const more = page.getByRole("button", { name: "更多课程操作" });
  await more.tap();
  await page.getByRole("button", { name: "管理课程" }).waitFor();
  await page.getByRole("button", { name: "掌握情况", exact: true }).waitFor();
  for (const factor of [1, 1.5, 2]) {
    await zoom(factor);
    await snap("empty-" + factor);
    const widths = await page
      .locator(".course-toolbar-row button:visible")
      .evaluateAll((buttons) =>
        buttons.map((el) => {
          const range = new Range();
          range.selectNodeContents(el);
          const lines = [...range.getClientRects()].filter(
            (r) => r.width > 0 && r.height > 0,
          );
          return [
            el.textContent,
            el.offsetWidth,
            el.scrollWidth,
            lines.at(-1)?.bottom - lines[0]?.top,
            el.offsetHeight,
          ];
        }),
      );
    console.log(factor, widths);
    check(
      widths.length >= 5 &&
        widths.every(
          ([, w, sw, , h]) => w >= 44 && w >= sw - 1 && h >= 44 && h <= 48,
        ),
      "course actions " + factor,
    );
  }
  await zoom(1);
  await more.press("Escape");
  assert.equal(await more.getAttribute("aria-expanded"), "false");
  assert.ok(await more.evaluate((el) => el === document.activeElement));
  await page
    .locator(".course-toolbar-row")
    .getByRole("button", { name: "处理队列" })
    .click();
  const empty = page.getByRole("button", { name: "前往课程页上传资料" });
  await empty.waitFor();
  await snap("queue");
  check(
    (await page
      .locator(".processing-summary,.processing-filter-strip")
      .count()) === 0,
    "empty queue hides filters",
  );
  await empty.click();
  await page.locator(".course-browser-toolbar").waitFor();
  const source = await fixture.seedLearning(page.context());
  const course = source.confirmationInput.classification.courseId;
  const created = await fixture.api(page.context(), "/api/local/v2/courses", {
    operationId: crypto.randomUUID(),
    name: "无空格课程名称" + "InternationalEconomics".repeat(3),
    code: "HISTORY111",
    academicYear: "2026-2027",
    term: "semester_1",
  });
  assert.equal(created.status(), 200, await created.text());
  await goto("/courses");
  const picker = page
    .locator(".course-picker-card")
    .filter({ hasText: "Native synthetic" })
    .first();
  await picker.waitFor();
  await snap("list");
  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => document.fonts.ready);
  const controls = await page
    .locator(".course-toolbar-row button:visible")
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const box = button.getBoundingClientRect();
        return {
          label: button.getAttribute("aria-label") || button.innerText.trim(),
          left: box.left,
          right: box.right,
          top: Math.round(box.top),
          width: box.width,
          height: box.height,
        };
      }),
    );
  assert.deepEqual(
    controls.map(({ label }) => label),
    ["新建课程", "备考", "处理队列", "搜索课程", "更多课程操作"],
  );
  assert.equal(new Set(controls.map((button) => button.top)).size, 1);
  assert.ok(
    controls.every(
      ({ width, height, left, right }) =>
        width >= 44 && height >= 44 && left >= 0 && right <= 320,
    ),
  );
  const visibleCourses = await page
    .locator(".course-picker-card")
    .evaluateAll((cards) => {
      const floor = document
        .querySelector(".studio-topbar")
        .getBoundingClientRect().top;
      const ceiling = document
        .querySelector(".workbench-mobile-bar")
        .getBoundingClientRect().bottom;
      return cards.filter((card) => {
        const box = card.getBoundingClientRect();
        const title = card.querySelector(".course-picker-card-title");
        return (
          box.top >= ceiling &&
          box.bottom <= floor &&
          title.scrollWidth <= title.clientWidth + 1 &&
          card.contains(
            document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            ),
          )
        );
      }).length;
    });
  check(
    visibleCourses >= 2,
    "two complete courses and working targets at 320px",
  );
  await snap("compact-list");
  await page
    .locator(".course-picker-card")
    .filter({ hasText: "无空格课程名称" })
    .tap();
  const firstUpload = page
    .locator(".material-directory-empty")
    .getByRole("button", { name: "上传资料" });
  await firstUpload.waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(
    await page.getByText("这个课程还没有资料", { exact: true }).count(),
    1,
  );
  const target = await firstUpload.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    const dock = document
      .querySelector(".studio-topbar")
      .getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    return {
      x,
      y: rect.top + rect.height / 2,
      visible:
        scrollY === 0 &&
        rect.height >= 44 &&
        rect.bottom <= dock.top &&
        [rect.top + 2, rect.bottom - 2].every((y) =>
          button.contains(document.elementFromPoint(x, y)),
        ),
    };
  });
  await snap("empty-course");
  assert.ok(
    target.visible,
    "empty course upload clears the dock without scrolling",
  );
  await page.touchscreen.tap(target.x, target.y);
  const dialog = page.getByRole("dialog", { name: "上传资料", exact: true });
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    dialog.locator(".upload-file-button").tap(),
  ]);
  await chooser.setFiles([]);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page
    .locator(".studio-topbar")
    .getByRole("button", { name: "课程与资料" })
    .tap();
  await picker.waitFor();
  assert.equal(new URL(page.url()).searchParams.has("course"), false);
  const courseSearch = page.getByLabel("搜索课程、代码或学期");
  const searchButton = page.getByRole("button", {
    name: "搜索课程",
    exact: true,
  });
  assert.equal(await courseSearch.isVisible(), false);
  await searchButton.tap();
  await page.waitForFunction(() =>
    document.activeElement.matches(".folio-search"),
  );
  await courseSearch.press("Escape");
  assert.ok(await searchButton.evaluate((el) => el === document.activeElement));
  await page.setViewportSize({ width: 390, height: 844 });
  await searchButton.press("Enter");
  await courseSearch.fill("ＥＣＯＮＯＭＩＣＳ  native");
  await courseSearch.press("ArrowDown");
  assert.ok(await picker.evaluate((el) => el === document.activeElement));
  await picker.press("Enter");
  const launch = page.locator(".material-direct-practice").first();
  await launch.waitFor();
  await page.evaluate(() => document.fonts.ready);
  for (const [width, height] of [
    [390, 844],
    [320, 568],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await snap("course-" + width);
    const stats = await launch.evaluate((el) => {
      const r = el.getBoundingClientRect(),
        name = el
          .closest(".material-directory-row-actions")
          .querySelector("button"),
        nr = name.getBoundingClientRect(),
        title = name
          .querySelector(".material-file-description strong")
          .getBoundingClientRect();
      return {
        top: nr.top,
        titleWidth: title.width,
        titleHeight: title.height,
        bottom: r.bottom,
        limit:
          innerWidth <= 768
            ? document.querySelector(".studio-topbar").getBoundingClientRect()
                .top
            : innerHeight,
        hit: el.contains(
          document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
        ),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    console.log(width, stats);
    check(stats.overflow <= 0, "directory width " + width);
    check(
      stats.top >= 0 &&
        stats.bottom <= stats.limit &&
        stats.hit &&
        stats.titleWidth >= 100 &&
        stats.titleHeight >= 14,
      "file and practice visible " + width,
    );
  }
  await page.setViewportSize({ width: 320, height: 568 });
  await page
    .getByRole("button")
    .filter({ hasText: source.filename })
    .first()
    .click();
  const sheet = page.locator(".material-actions-card");
  const close = sheet.getByRole("button", { name: "关闭资料操作" });
  await sheet.getByRole("button", { name: "帮我理解" }).click();
  await page.getByLabel("针对当前资料的问题").waitFor();
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    await close.click({ trial: true });
    const withinBars = await sheet.evaluate((drawer) => {
      const box = drawer.getBoundingClientRect();
      const top = document
        .querySelector(".workbench-mobile-bar")
        .getBoundingClientRect().bottom;
      const bottom = document
        .querySelector(".studio-topbar")
        .getBoundingClientRect().top;
      return (
        box.left >= 0 &&
        box.right <= document.documentElement.clientWidth + 1 &&
        box.top >= top &&
        box.bottom <= bottom &&
        drawer.scrollWidth <= drawer.clientWidth + 1
      );
    });
    check(withinBars, "understanding drawer fits " + width);
  }
  await close.click();
  await sheet.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 320, height: 568 });
  const filters = page.locator(".material-directory-filters");
  const input = filters.getByLabel("搜索资料", { exact: true });
  if (!(await input.isVisible())) await filters.locator("summary").click();
  await input.fill("ＤＯＣＸ native");
  await launch.waitFor();
  await input.fill("unmatched-material");
  await filters.locator("summary").click();
  await page.locator(".stage2-empty-action").getByText("清除搜索").click();
  check(
    await filters
      .locator("summary")
      .evaluate((el) => el === document.activeElement),
    "closed directory returns focus",
  );
  await launch.waitFor();
  await page.locator(".course-actions summary").first().click();
  await page
    .getByRole("button", { name: "查看本课程掌握情况", exact: true })
    .click();
  const tag = page.locator(".mastery-course-tag").first();
  await tag.waitFor();
  await tag.scrollIntoViewIfNeeded();
  await snap("monitor");
  const rowActions = page.locator(".mastery-table tbody tr").first();
  const cells = rowActions.locator(".mastery-cell:visible");
  assert.equal(await cells.count(), 1);
  const toggle = rowActions.locator(".mastery-toggle");
  await toggle.press("Enter");
  assert.equal(await cells.count(), 6);
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  await toggle.tap();
  assert.equal(await cells.count(), 1);
  check(
    await tag.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth + 1 &&
        el.getBoundingClientRect().right <=
          el.closest("th").getBoundingClientRect().right,
    ),
    "320 mastery label",
  );
  // seedLearning archives a manual draft. Only automatic uploads populate this queue.
  const upload = await page
    .context()
    .request.post(fixture.url + "/api/local/v2/intake/upload", {
      headers: { "X-Workbench-CSRF": session.csrfToken, Origin: fixture.url },
      multipart: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        courseId: course,
        processingMode: "automatic",
        generateExercises: "false",
        reviewBeforeArchive: "true",
        filename: "course-audit.docx",
        file: {
          name: "course-audit.docx",
          mimeType:
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          buffer: Buffer.from(officeSample("docx")),
        },
      },
    });
  assert.ok(upload.ok(), await upload.text());
  await goto("/processing");
  const search = page.locator(".processing-search-field input");
  await search.waitFor();
  await search.fill("not-in-queue");
  await page.getByText("当前筛选条件下暂时没有资料").waitFor();
  await page
    .getByRole("button", { name: "重置全部筛选", exact: true })
    .last()
    .click();
  assert.equal(await search.inputValue(), "");
  check(
    await search.evaluate((el) => el === document.activeElement),
    "queue reset returns focus",
  );
  // A pending upload has no archive receipt. Its original must still be
  // accessible through the review dialog, never through the archived-file API.
  const row = page
    .locator(".processing-item")
    .filter({ hasText: "course-audit.docx" })
    .first();
  await row.locator("[data-guide-review-open]").waitFor();
  const trigger = row.getByRole("button", { name: /更多快捷操作/ });
  for (const [width, height] of [
    [1280, 844],
    [390, 844],
    [320, 568],
  ]) {
    await page.setViewportSize({ width, height });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await menu.getByRole("menuitem", { name: "查看所属课程" }).waitFor();
    assert.equal(await menu.getByText("查看原件").count(), 0);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    await page.waitForFunction(() =>
      document.activeElement?.matches(
        '[data-slot="studio-action-menu-trigger"]',
      ),
    );
    check(
      await row.evaluate((el) => {
        const emblem = el
          .querySelector(".studio-file-emblem")
          .getBoundingClientRect();
        const card = el.getBoundingClientRect();
        return (
          emblem.left >= card.left + 5 &&
          emblem.right <= card.right &&
          document.documentElement.scrollWidth <= innerWidth
        );
      }),
      "unclipped queue emblem and menu " + width,
    );
  }
  const attention = page.getByRole("button", { name: /^需处理 / });
  await attention.click();
  assert.equal(await attention.getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: /^全部 1/ }).click();
  await trigger.click();
  await page.getByRole("menuitem", { name: "查看所属课程" }).click();
  await launch.waitFor();
  assert.ok(page.url().includes(course));
  await page.goBack();
  await row.getByRole("button", { name: "保存到课程", exact: true }).waitFor();
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
  await fixture.close();
}
