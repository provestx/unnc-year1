// Real local Worker with synthetic Office files. A POST receipt can precede
// automatic archiving, even when the initial directory refresh succeeds.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { officeSample } from "../fixtures/stage2-dataset.mjs";
import { startNativeFixture } from "./native-fixture.mjs";

const fixture = await startNativeFixture({ usernames: ["native_alice"] });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
const release = Promise.withResolvers();
try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  const errors = [],
    writes = [],
    navigations = [];
  let tracking = false,
    archived = false,
    stale = 0;
  const names = ["Synthetic lecture.docx", "Synthetic slides.pptx"];
  page.on("pageerror", (e) => errors.push(e.message));
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    assert.equal(url.origin, fixture.url);
    if (tracking && request.isNavigationRequest())
      navigations.push(url.pathname);
    if (tracking && request.method() === "POST") {
      writes.push(url.pathname);
      if (writes.length === 1) await release.promise;
    }
    if (
      writes.length &&
      !archived &&
      url.pathname.endsWith("/materials/mine")
    ) {
      const response = await route.fetch(),
        data = await response.json();
      // Hold the directory at its last confirmed snapshot until the queue
      // actually associates both receipts with a saved version.
      data.materials = data.materials.filter(
        (m) => !names.includes(m.filename),
      );
      stale++;
      return route.fulfill({ response, json: data });
    }
    await route.continue();
  });
  await fixture.login(page);
  await fixture.seedLearning(context);
  await page.goto(fixture.url + "/courses");
  await page
    .getByRole("button", { name: /Native synthetic Economics/ })
    .first()
    .click();
  const directory = page.locator("#owned-material-library");
  await directory
    .getByText(/native-learning-.*\.docx/)
    .first()
    .waitFor();
  const course = new URL(page.url()).searchParams.get("course");
  assert.ok(course);
  const originalRow = directory
    .locator(".material-directory-row-actions > button:first-child")
    .first();
  const originalName = await originalRow.getAttribute("aria-label");
  assert.ok(originalName);
  tracking = true;
  const upload = async (index) => {
    await directory
      .getByRole("button", { name: "上传资料", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "上传资料" });
    await dialog.locator("input[type=file]").setInputFiles({
      name: names[index],
      mimeType:
        "application/vnd.openxmlformats-officedocument." +
        (index ? "presentationml.presentation" : "wordprocessingml.document"),
      buffer: Buffer.from(officeSample(index ? "pptx" : "docx")),
    });
    await dialog.getByRole("button", { name: "直接保存到课程" }).click();
    await dialog.waitFor({ state: "hidden" });
  };
  const first = page.waitForRequest((request) =>
    new URL(request.url()).pathname.endsWith("/intake/upload"),
  );
  await upload(0);
  await first;
  await upload(1);
  release.resolve();
  for (let attempt = 0; attempt < 60; attempt++) {
    const result = await fixture.api(context, "/api/local/v2/intake/queue");
    assert.equal(result.status(), 200);
    const { items } = await result.json();
    archived =
      stale > 0 &&
      names.every((name) =>
        items.some(
          (item) =>
            item.filename === name &&
            item.courseId === course &&
            item.state === "archived" &&
            item.materialVersionId,
        ),
      );
    if (archived) break;
    await page.waitForTimeout(250);
  }
  assert.ok(
    archived && stale,
    "queue archived both files after a stale directory read",
  );
  for (const name of names) {
    const row = directory.getByText(name, { exact: true });
    await row.waitFor();
    assert.equal(await row.count(), 1);
  }
  assert.equal(
    await originalRow.getAttribute("aria-label"),
    originalName,
    "newly archived uploads must not replace the current first row",
  );
  // The guide must point at the second upload, not the first completed file
  // or the pre-existing seed material.
  await page
    .getByRole("button", { name: "定位当前操作", exact: true })
    .press("Enter");
  await directory.locator("button:focus").getByText(names[1]).waitFor();
  assert.deepEqual(writes, Array(2).fill("/api/local/v2/intake/upload"));
  assert.deepEqual(navigations, []);
  assert.deepEqual(errors, []);
  console.log(
    "PASS two delayed archives appear in the course with no reload or extra write",
  );
} finally {
  release.resolve();
  await browser.close();
  await fixture.close();
}
