// Compiled app, local synthetic account. Hold all progress sources on reload.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { startNativeFixture } from "./native-fixture.mjs";
import { officeSample } from "../fixtures/stage2-dataset.mjs";
const f = await startNativeFixture({ exams: true });
const b = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
const p = await b.newPage({
  isMobile: true,
  hasTouch: true,
  viewport: { width: 390, height: 844 },
});
p.setDefaultTimeout(15000);
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
let failed = true;
try {
  await f.login(p);
  await f.seedLearning(p.context());
  await p.reload();
  await p.locator(".today-calendar .day-agenda .day-byline").waitFor();
  const cached = async () =>
    p.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open("salistudy-exam-index");
        req.onsuccess = () => resolve(req.result);
      });
      if (!db.objectStoreNames.contains("snapshots")) {
        db.close();
        return false;
      }
      const read = db
        .transaction("snapshots")
        .objectStore("snapshots")
        .get("today");
      return new Promise((resolve) => {
        read.onsuccess = () => {
          db.close();
          resolve(read.result?.data instanceof ArrayBuffer);
        };
      });
    });
  for (let i = 0; i < 60 && !(await cached()); i++) await p.waitForTimeout(125);
  assert.equal(await cached(), true);
  let release;
  const hold = new Promise((resolve) => (release = resolve));
  const pattern =
    /\/learning\/(calendar|calendar-provenance|history|review-plan)(\?|$)/;
  await p.route(pattern, async (route) => {
    await hold;
    await route.continue();
  });
  try {
    await p.reload();
    const preview = p.locator(".progress-preview");
    await preview.waitFor();
    assert.equal(await preview.locator("a,button,input").count(), 0);
    console.log(
      "Read-only progress restored while sources held",
      await preview.innerText(),
    );
  } finally {
    release();
  }
  await p.locator(".progress-preview").waitFor({ state: "detached" });
  await p.unroute(pattern);
  await p.locator(".home-upload-button:visible").first().tap();
  const card = p.locator("dialog.practice-upload-card:modal");
  const input = card.locator('input[type="file"]');
  const selector = card.locator(".intake-course-step");
  await selector.waitFor();
  const submit = card.locator("[data-guide-upload-submit]");
  const position = async () => {
    await p.evaluate(() => document.fonts.ready);
    return card.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const box = (sel) => el.querySelector(sel).getBoundingClientRect();
      const hit = (sel) => {
        const r = box(sel);
        return el
          .querySelector(sel)
          .contains(
            document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
          );
      };
      return {
        height: rect.height,
        top: rect.top,
        course: box(".intake-course-step").top,
        action: box("[data-guide-upload-submit]").top,
        overflow: el.scrollWidth - el.clientWidth,
        close: hit(".practice-upload-card-heading button"),
        submit: hit("[data-guide-upload-submit]"),
      };
    });
  };
  for (const [width, height] of [
    [390, 844],
    [320, 568],
    [375, 812],
  ]) {
    await p.setViewportSize({ width, height });
    await card.evaluate((el) => (el.scrollTop = 0));
    await p.waitForTimeout(250);
    const start = await position();
    const chooser = p.waitForEvent("filechooser");
    const area = await card.locator(".upload-file-description").boundingBox();
    await p.touchscreen.tap(area.x + area.width / 2, area.y + area.height / 2);
    await (
      await chooser
    ).setFiles({
      name: "Long_Name_".repeat(18) + ".docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from(officeSample("docx")),
    });
    await card.locator(".upload-remove").waitFor();
    const picked = await position();
    console.log({ width, start, picked });
    assert.ok(picked.overflow <= 1 && picked.close && picked.submit);
    for (const k of ["course", "action", "height", "top"])
      assert.ok(Math.abs(start[k] - picked[k]) < 2, k + " moved at " + width);
    await card.locator(".intake-generation-option input").tap();
    assert.ok((await position()).submit);
    await card.locator(".upload-entry-details summary").tap();
    await card.locator(".intake-full-filename").waitFor();
    await card.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const expanded = await position();
    assert.ok(expanded.overflow <= 1 && expanded.close && expanded.submit);
    await card.locator(".upload-entry-details summary").tap();
    await card.locator(".upload-remove").tap();
  }
  await input.setInputFiles({
    name: "invalid.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("invalid"),
  });
  await card.locator(".upload-selection-issue").waitFor();
  assert.ok(await submit.isDisabled());
  await input.setInputFiles({
    name: "valid.docx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from(officeSample("docx")),
  });
  await card.locator(".upload-selection-issue").waitFor({ state: "detached" });
  await card.locator(".intake-generation-option input").uncheck();
  await submit.tap();
  await card.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  failed = false;
} finally {
  await b.close();
  await f.close({ failed });
}
