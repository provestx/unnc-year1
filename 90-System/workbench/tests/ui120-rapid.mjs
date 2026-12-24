// Exercise navigation while a timer is running, with native transitions on.
// The fixture provisions an isolated synthetic account on the local Worker.
import assert from "node:assert/strict";
import { startNativeFixture } from "./browser/native-fixture.mjs";
import { launchBrowser, localPage } from "./ui120-engine.mjs";
const user = "studio_rapid";
const fixture = await startNativeFixture({
  usernames: [user],
  emptyAccounts: [user],
});
const browser = await launchBrowser();
try {
  const page = await localPage(browser, {
    viewport: { width: 1280, height: 860 },
    reducedMotion: "no-preference",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await fixture.login(page, user);
  await page
    .getByRole("button", { name: "暂停引导", exact: true })
    .first()
    .click();
  for (const [width, height] of [
    [1280, 844],
    [390, 844],
    [320, 568],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(fixture.url + "/?view=study");
    await page.getByRole("button", { name: "15 分钟" }).click();
    await page.getByRole("button", { name: "开始计时" }).click();
    const frames = await page.evaluate(async () => {
      const tabs = [...document.querySelectorAll(".studio-nav-tab")];
      const samples = [];
      let stop = false;
      const sample = () => {
        const root = document.querySelector(".workbench-page");
        samples.push({
          page: root?.dataset.page,
          content: root?.innerText.trim().length,
          opacity: root && Number(getComputedStyle(root).opacity),
        });
        if (!stop) requestAnimationFrame(sample);
      };
      sample();
      for (const title of [
        "课程",
        "任务",
        "课程",
        "今天",
        "任务",
        "课程",
        "任务",
        "课程",
      ]) {
        const tab = tabs.find((el) => el.innerText.trim() === title);
        if (!tab) throw Error("Missing route " + title);
        tab.click();
        await new Promise((r) => setTimeout(r, 25));
      }
      // Wait for actual paints, not just wall time. Under load, a timer can
      // fire before WebKit has presented even one frame after the last click.
      const deadline = performance.now() + 5000;
      while (
        performance.now() < deadline &&
        !(
          samples.length > 1 &&
          samples.at(-1)?.page?.startsWith("courses:") &&
          document.querySelector(".course-browser-toolbar")
        )
      )
        await new Promise((r) => setTimeout(r, 25));
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r)),
      );
      stop = true;
      return samples;
    });
    assert.ok(frames.length > 1);
    assert.ok(frames.at(-1).page.startsWith("courses:"));
    assert.deepEqual(
      frames.filter((f) => !f.page || !f.content || f.opacity < 0.9),
      [],
    );
    await page.locator(".focus-return").click();
    await page
      .locator(".focus-clock")
      .getByText("暂停", { exact: true })
      .click();
    await page
      .locator(".focus-clock")
      .getByText("重置", { exact: true })
      .click();
    assert.equal(await page.locator("time[role=timer]").innerText(), "15:00");
    assert.deepEqual(errors, []);
    console.log(
      width,
      "Rendered navigation frames",
      frames.length,
      "timer returned intact",
    );
  }
} finally {
  await browser.close();
  await fixture.close();
}
