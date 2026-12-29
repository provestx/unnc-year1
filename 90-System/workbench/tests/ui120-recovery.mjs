// Local built Worker with isolated D1/R2 and a synthetic model. Only failures
// are injected. Every successful save, grade and read uses the real endpoint.
import assert from "node:assert/strict";
import { launchBrowser, localPage } from "./ui120-engine.mjs";
import { startNativeFixture } from "./browser/native-fixture.mjs";

const user = "recovery_ui";
const fixture = await startNativeFixture({
  usernames: [user],
  emptyAccounts: [user],
  questionCount: 2,
});
let browser, page;
try {
  browser = await launchBrowser();
  page = await localPage(browser, {
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(15000);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  await fixture.login(page, user);
  const source = await fixture.seedLearning(page.context());
  await page.goto(
    fixture.url +
      "/courses?course=" +
      source.confirmationInput.classification.courseId,
  );
  await page.locator(".selected-course-title").waitFor();
  await button("暂停引导").click();
  const trigger = page
    .locator('[data-first-practice="upload"]:visible')
    .first();
  const dialog = page.locator("dialog.practice-upload-card[open]");
  for (const width of [853, 640, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 600 });
    await trigger.focus();
    await trigger.press("Enter");
    await dialog.waitFor();
    assert.ok(await dialog.evaluate((d) => d.contains(document.activeElement)));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await trigger.evaluate((t) => document.activeElement === t));
  }
  console.log("Dialog focus in/out at 853, 640, 320");
  await page.goto(
    fixture.url + "/practice/recall?mid=" + source.materialVersionId,
  );
  const posts = { open: [], answer: [], grade: [] };
  let offline = true;
  await page.route(
    /\/api\/local\/v2\/learning\/(open|answer|grade)$/,
    async (route) => {
      const request = route.request();
      if (request.method() !== "POST") return route.continue();
      const kind = new URL(request.url()).pathname.split("/").at(-1);
      posts[kind].push(request.postDataJSON().operationId);
      if (kind === "answer" && offline)
        return route.abort("internetdisconnected");
      if (kind === "grade" && posts.grade.length === 1) {
        const receipt = await route.fetch();
        assert.ok(
          receipt.ok(),
          "Worker accepts grading request before response loss",
        );
        return route.abort("failed");
      }
      return route.continue();
    },
  );
  const start = button(/^开始作答 · \d+ 题$/);
  await start.waitFor();
  await start.evaluate((el) => {
    el.click();
    el.click();
  });
  const field = page.getByRole("textbox", { name: "第 1 题作答", exact: true });
  await field.waitFor();
  assert.equal(posts.open.length, 1);
  const draft = "断网后保留的合成作答。";
  await field.focus();
  await field.dispatchEvent("compositionstart");
  await field.fill("duan");
  // Deliberately pause longer than the 250ms autosave debounce.
  await page.waitForTimeout(550);
  assert.equal(posts.answer.length, 0, "IME candidates stay local");
  await field.fill(draft);
  await field.dispatchEvent("compositionend", { data: draft });
  await field.press("Control+s");
  await button("保存与恢复").click();
  const retry = button("确认上次保存结果");
  await retry.waitFor();
  assert.equal(await field.inputValue(), draft);
  assert.equal(posts.grade.length, 0);
  assert.ok(posts.answer[0]);
  offline = false;
  await retry.click();
  const sid = new URL(page.url()).searchParams.get("psid");
  assert.ok(sid);
  const read = async () =>
    (
      await (
        await fixture.api(
          page.context(),
          "/api/local/v2/learning/session?sessionId=" + sid,
        )
      ).json()
    ).session;
  const until = async (check) => {
    const start = Date.now();
    while (Date.now() - start < 20000) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.fail("Timed out waiting for confirmed session state");
  };
  await until(async () => (await read()).answers.some((a) => a.text === draft));
  assert.ok(posts.answer.length >= 2);
  assert.equal(new Set(posts.answer).size, 1);
  await page.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(), draft);
  console.log(
    "Double start sent once. Offline save kept the draft, retry reused the original operation and reload restored it",
  );
  const bookmark = await page.context().newPage();
  await bookmark.goto(
    fixture.url +
      "/courses?course=" +
      source.confirmationInput.classification.courseId,
  );
  await bookmark.locator(".material-direct-practice").first().waitFor();
  await bookmark
    .locator(".studio-nav-links")
    .getByRole("button", { name: "自习", exact: true })
    .click();
  const saved = bookmark.locator('.study-room [data-learning-state="ready"]');
  await saved.waitFor();
  assert.match(
    await saved.locator(".today-material-title").innerText(),
    /第 2\/2 题/,
  );
  assert.match(
    await saved.locator(".bookmark-source").innerText(),
    /native-learning-.+\.docx/,
  );
  assert.match(
    await saved.locator(".bookmark-course").innerText(),
    /Native synthetic Economics/,
  );
  await bookmark.close();
  await page.bringToFront();
  console.log("Bookmark shows next saved position and source");
  const grade = button("开始 AI 批改");
  await grade.click();
  await until(() => posts.grade.length === 1);
  await until(async () => (await read()).job?.state === "complete");
  assert.ok(posts.grade[0]);
  await page.reload();
  await page.goto(fixture.url + "/practice/reports/" + sid);
  await page
    .locator(".grading-report-page")
    .getByText(draft, { exact: true })
    .first()
    .waitFor();
  assert.equal(posts.grade.length, 1);
  console.log(
    "Partial grading with response loss, original answer recovered and no automatic second grade",
  );

  const queue = fixture.url + "/processing";
  const upload = button("前往课程页上传资料");
  const failRead = () =>
    page.route(
      "**/api/local/v2/intake/queue?*",
      (route) =>
        route.fulfill({
          status: 503,
          json: {
            contractVersion: "unnc-stage2-v1",
            error: {
              code: "UNAVAILABLE",
              retryable: true,
              requestId: "synthetic-read",
            },
          },
        }),
      { times: 1 },
    );
  const error = page.locator(".processing-error");
  for (const state of ["unread", "cached empty"]) {
    await failRead();
    if (state === "unread") await page.goto(queue);
    else await button("刷新进度").click();
    await error.waitFor();
    assert.equal(
      await page.locator(".processing-queue").getByRole("alert").count(),
      1,
    );
    assert.equal(await upload.count(), 0);
    assert.equal(await page.locator(".processing-empty").count(), 0);
    assert.equal(
      await page.locator(".processing-filter-strip").isVisible(),
      false,
    );
    assert.equal(
      await page.locator(".processing-queue").getByRole("button").count(),
      1,
    );
    await button("刷新进度").click();
    await upload.waitFor();
    await error.waitFor({ state: "hidden" });
    console.log(state, "queue, failed read, manual retry");
  }
} catch (error) {
  if (page) console.error((await page.locator("body").innerText()).slice(-900));
  throw error;
} finally {
  await browser?.close();
  await fixture.close();
}
