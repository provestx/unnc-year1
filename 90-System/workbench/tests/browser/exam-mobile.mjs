// Touch input against the compiled application and a local synthetic Worker.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const f = await startNativeFixture({
  exams: true,
  usernames: ["native_alice"],
});
const browser =
  process.env.TEST_BROWSER === "webkit"
    ? await webkit.launch()
    : await chromium.launch({
        executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
      });
const page = await browser.newPage({
  ignoreHTTPSErrors: Boolean(process.env.TEST_TLS_CERT),
  isMobile: true,
  hasTouch: true,
  viewport: { width: 390, height: 844 },
});
const out = process.env.EXAM_SAMPLES || f.temp;
fs.mkdirSync(out, { recursive: true });
const snap = (name) =>
  page.screenshot({ path: path.join(out, "touch-" + name + ".png") });
const button = (name) => page.getByRole("button", { name, exact: true });
const sends = () =>
  fs
    .readFileSync(path.join(f.temp, "worker.log"), "utf8")
    .split("SYNTHETIC_MODEL_SEND unnc-exams-v1").length - 1;
const calls = [];
const selectedPages = [];
page.on("request", (request) => {
  if (request.method() === "POST" && request.url().endsWith("/v2/exams")) {
    const cmd = request.postDataJSON();
    calls.push(cmd.action);
    if (cmd.action === "create") selectedPages.push(cmd.input.sources[0].to);
  }
});
const settle = () =>
  page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
  });
async function geometry(target) {
  return target.evaluate((el) => {
    const { left, top, bottom, right, width, height } =
      el.getBoundingClientRect();
    const visible =
      left >= -1 &&
      right <= innerWidth + 1 &&
      top >= 0 &&
      bottom <= innerHeight &&
      [top + 3, (top + bottom) / 2, bottom - 3].every((y) =>
        el.contains(document.elementFromPoint(left + width / 2, y)),
      );
    return {
      left,
      top,
      width,
      height,
      visible,
      focused: document.activeElement === el,
      scrollY,
    };
  });
}
const issues = [];
function check(condition, description, details) {
  if (!condition) issues.push(description + " " + JSON.stringify(details));
}
let failed = true;
try {
  await f.login(page);
  const seed = await f.seedLearning(page.context());
  // Hold courses until the independent material request is in flight.
  const materials = page.waitForRequest(f.url + "/api/local/v2/materials/mine");
  await page.route(
    f.url + "/api/local/v2/courses",
    async (route) => {
      await materials;
      await route.continue();
    },
    { times: 1 },
  );
  const source = page.getByRole("checkbox", {
    name: new RegExp(seed.filename),
  });
  const preview = button("预览");
  const dialog = page.getByRole("dialog", { name: "原文预览" });
  const analyze = page.getByRole("button", {
    name: /^(分析所选资料|重新分析资料)$/,
  });
  const confirm = button("确认生成 1 套");
  for (const [width, height] of [
    [390, 844],
    [375, 812],
    [320, 568],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(f.url + "/exams");
    if (!(await source.isChecked())) await source.tap();
    await preview.tap();
    await dialog.getByText(/Opportunity cost is the value/).waitFor();
    await dialog.evaluate((el) =>
      Promise.all(el.getAnimations().map((a) => a.finished)),
    );
    const sheet = await dialog.boundingBox();
    await snap("preview-" + width);
    check(
      Math.abs(sheet.x) <= 1 &&
        Math.abs(sheet.width - width) <= 1 &&
        sheet.y >= -1 &&
        sheet.y + sheet.height <= height + 1,
      "Drawer must fill width " + width,
      sheet,
    );
    const close = dialog.getByRole("button", { name: "关闭", exact: true });
    const control = await geometry(close);
    if (control.visible) await close.tap();
    else {
      // Keep the failure but exercise the remaining interactions too.
      issues.push(
        "Unreachable preview close button at " +
          width +
          " " +
          JSON.stringify(control),
      );
      await page.keyboard.press("Escape");
    }
    await dialog.waitFor({ state: "hidden" });
    await settle();
    const focus = await geometry(preview);
    check(
      focus.focused && focus.visible,
      "Focus not restored to visible preview at " + width,
      focus,
    );
    await snap("closed-" + width);
    const start = calls.length,
      before = sends();
    const end = page.getByLabel("末页", { exact: true });
    await end.tap();
    await end.fill("1");
    await analyze.tap();
    await settle();
    console.log("Touch", width, { sheet, focus, actions: calls.slice(start) });
    await snap("analysis-" + width);
    if (!calls.slice(start).includes("create")) {
      issues.push("One touch did not submit analysis at " + width);
      continue;
    }
    await confirm.waitFor();
    const scope = page.locator(".exam-final-scope");
    const summary = scope.locator("summary");
    assert.match(
      await summary.innerText(),
      /1 份资料 · 第 1 页 · [0-9]+ 分钟 · 1 套/,
    );
    await summary.tap();
    assert.match(await scope.locator(".exam-scope").innerText(), /第 1 页/);
    await scope.getByRole("button", { name: "调整主题" }).tap();
    await page.waitForFunction(
      () =>
        document.activeElement === document.querySelector("form h2[aria-live]"),
    );
    await summary.tap();
    assert.equal(await scope.evaluate((el) => el.open), false);
    // Stop with the button centred on the dock edge. After the scroll
    // settles, its entire hit area should be available, with no new POST.
    await confirm.evaluate(async (el) => {
      window.scrollTo(0, 0);
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r)),
      );
      window.scrollBy(
        0,
        Math.round(el.getBoundingClientRect().bottom - innerHeight + 42),
      );
    });
    await page
      .waitForFunction(
        () => {
          const el = document.querySelector("form .exam-actions button");
          if (!el) return false;
          const b = el.getBoundingClientRect();
          return b.bottom <= innerHeight - 60;
        },
        null,
        { timeout: 3000 },
      )
      .catch(() => {});
    await settle();
    const primary = await geometry(confirm);
    console.log("Confirmation edge", width, primary);
    check(
      primary.visible && primary.height >= 44,
      "Primary action clipped at " + width,
      primary,
    );
    await snap("confirm-" + width);
    assert.equal(selectedPages.at(-1), 1, "Submission must retain last page");
    assert.deepEqual(calls.slice(start), ["create", "advance"]);
    assert.equal(
      sends() - before,
      1,
      "A single touch must make exactly one planning request",
    );
  }
  // An independent run also exercises the completed pack if selection failed.
  if (!(await confirm.isVisible())) {
    await page.goto(f.url + "/exams");
    if (!(await source.isChecked())) await source.tap();
    await analyze.tap();
    await confirm.waitFor();
  }
  await confirm.tap();
  await page.locator(".exam-progress[data-complete]").waitFor();
  const pack = button("下载空白练习 ZIP · 2 份");
  await pack.waitFor();
  await settle();
  // Measure before Playwright has a chance to scroll the target into view.
  const box = await geometry(pack);
  await snap("pack-320");
  console.log("Pack at 320px", box);
  check(
    box.visible && box.height >= 44,
    "Pack button must fit above dock on the first screen",
    box,
  );
  if (box.visible) {
    const before = sends();
    const [archive] = await Promise.all([
      page.waitForEvent("download", { timeout: 90000 }),
      page.touchscreen.tap(box.left + box.width / 2, box.top + box.height / 2),
    ]);
    assert.match(archive.suggestedFilename(), /练习版\.zip$/u);
    assert.equal(await archive.failure(), null);
    assert.equal(
      sends(),
      before,
      "Packing must not submit a new model request",
    );
  }
  assert.deepEqual(issues, []);
  failed = false;
} finally {
  if (failed) {
    console.error("Mobile exam checks", issues, calls);
    await snap("failure");
  }
  await browser.close();
  await f.close({ failed });
}
