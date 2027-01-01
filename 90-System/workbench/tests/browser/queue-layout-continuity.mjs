// Built local Worker and synthetic account. Queue, guide and directory reads
// are controlled so the same row can be checked before and after navigation.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const fixture = await startNativeFixture();
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
const contractVersion = "unnc-stage2-v1";
const top = (locator) =>
  locator.evaluate((node) => node.getBoundingClientRect().top);
async function center(locator) {
  await locator.evaluate((node) =>
    node.scrollIntoView({ block: "center", behavior: "instant" }),
  );
  return top(locator);
}
async function settled(locator) {
  await locator
    .page()
    .waitForFunction(
      () =>
        !document
          .getAnimations()
          .some(
            (a) =>
              a.playState === "running" &&
              Number.isFinite(a.effect?.getComputedTiming().endTime),
          ),
    );
}
async function stable(locator, expected, label) {
  await settled(locator);
  const actual = await top(locator);
  assert.ok(
    Math.abs(actual - expected) <= 2,
    label + " moved from " + expected + " to " + actual,
  );
}
try {
  for (const width of [390, 1440]) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
      hasTouch: width === 390,
      isMobile: width === 390,
    });
    try {
      const page = await context.newPage();
      const session = await fixture.login(
        page,
        width === 390 ? "native_alice" : "native_bob",
      );
      const response = await fixture.api(context, "/api/local/v2/courses", {
        operationId: randomUUID(),
        name: "Synthetic Layout",
        code: "QTEST",
        academicYear: "2026-2027",
        term: "semester_1",
      });
      assert.equal(response.status(), 200);
      const {
        course: { courseId },
      } = await response.json();
      const date = "2026-10-17T04:00:00.000Z";
      const materials = Array.from({ length: 15 }, (_, i) => ({
        courseId,
        materialVersionId: randomUUID(),
        originalId: randomUUID(),
        filename: "Lesson " + (i + 1) + ".pdf",
        uploadedAt: date,
        committedAt: date,
      }));
      const items = materials.map((m, i) => ({
        courseId,
        filename: m.filename,
        uploadedAt: date,
        intakeId: randomUUID(),
        courseName: "Synthetic Layout",
        updatedAt: date,
        generateExercises: false,
        state: i % 2 ? "queued" : "archived",
        stage: null,
        errorCode: null,
        materialVersionId: i % 2 ? null : m.materialVersionId,
        reviewRequired: false,
      }));
      const principal = await (
        await fixture.api(context, "/api/local/v2/me")
      ).json();
      const headers = {
        "X-Workbench-Read-Owner": session.account.id,
        "X-Workbench-Read-Grant": encodeURIComponent(principal.grantRevision),
      };
      await page.route("**/learning/tutorial-completion", (r) =>
        r.fulfill({ headers, json: { contractVersion, complete: true } }),
      );
      await page.route("**/intake/queue?*", (route) =>
        route.fulfill({
          headers,
          json: { contractVersion, items, nextCursor: null },
        }),
      );
      await page.route("**/materials/mine*", (route) =>
        route.fulfill({ headers, json: { contractVersion, materials } }),
      );
      await page.route("**/materials/preview?*", (route) =>
        route.fulfill({ status: 503, json: {} }),
      );
      await page.goto(fixture.url + "/processing");
      const last = page.locator("[data-group=ready] > summary");
      await last.waitFor();
      await settled(last);
      const headerY = await center(last);
      await last.click();
      assert.equal(await last.evaluate((el) => el.parentElement.open), false);
      await stable(last, headerY, "collapsed heading");
      await last.press("Enter");
      assert.equal(await last.evaluate((el) => el.parentElement.open), true);
      await stable(last, headerY, "reopened heading");
      const active = page.locator("[data-group=active]");
      await active.locator(">summary").click();
      const entry = page
        .locator(
          "[data-group=ready] .processing-compact-quick-actions button:first-child",
        )
        .nth(2);
      await settled(entry);
      const entryY = await center(entry);
      const entryScroll = await page.evaluate(() => scrollY);
      // Click at the position the reader sees. Locator.click() can scroll a
      // mobile viewport between the position check and pointerdown.
      const point = await entry.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        const x = rect.left + rect.width / 2,
          y = rect.top + rect.height / 2;
        if (!node.contains(document.elementFromPoint(x, y)))
          throw new Error("queue action obscured");
        node.addEventListener(
          "pointerdown",
          () => sessionStorage.setItem("queueClickY", String(scrollY)),
          { once: true },
        );
        return { x, y };
      });
      const id = await entry.evaluate(
        (el) => el.closest("[data-guide-intake]").dataset.guideIntake,
      );
      if (width === 390) await page.touchscreen.tap(point.x, point.y);
      else await page.mouse.click(point.x, point.y);
      assert.equal(
        await page.evaluate(() => sessionStorage.getItem("queueClickY")),
        String(entryScroll),
      );
      const card = page.locator(".material-actions-card");
      await card.getByText(/原文件加载失败/).waitFor();
      await page.keyboard.press("Escape");
      await card.waitFor({ state: "hidden" });
      await page.goBack();
      await entry.waitFor();
      assert.equal(await active.evaluate((e) => e.open), false);
      assert.equal(
        await entry.evaluate(
          (el) => el.closest("[data-guide-intake]").dataset.guideIntake,
        ),
        id,
      );
      await stable(entry, entryY, "return to queue");
      await entry.click();
      await card.getByText(/原文件加载失败/).waitFor();
      await card.getByRole("button", { name: "关闭资料操作" }).click();
      const row = page
        .locator(".material-directory-row-actions > button:first-child")
        .nth(6);
      await row.waitFor();
      const rowY = await center(row);
      await row.click();
      await card.getByText(/原文件加载失败/).waitFor();
      await card.getByRole("button", { name: "关闭资料操作" }).click();
      await card.waitFor({ state: "hidden" });
      await stable(row, rowY, "directory row after failed preview");
      const upload = items[1];
      upload.filename = "NewLecture.docx";
      upload.courseName = "Audit";
      await page.goto(fixture.url + "/processing?intake=" + upload.intakeId);
      const current = page.locator("[data-group=current] .processing-item");
      const following = page
        .locator("[data-group=ready] .processing-item")
        .first();
      await current.locator(".queue-live-progress").waitFor();
      await settled(following);
      const followingY = await top(following);
      async function compactCard() {
        const { height, overflow } = await current.evaluate((el) => ({
          height: el.getBoundingClientRect().height,
          overflow: el.scrollWidth - el.clientWidth,
        }));
        assert.ok(height < 165, "short upload card expanded to " + height);
        assert.ok(overflow <= 1, "upload card overflows by " + overflow);
      }
      const details = current.locator(".processing-item-details > summary");
      async function toggleInPlace() {
        const before = await details.boundingBox();
        assert.ok(before);
        for (const open of [true, false]) {
          await details.click();
          assert.equal(
            await details.evaluate((el) => el.parentElement.open),
            open,
          );
          await stable(details, before.y, "details toggle");
          const after = await details.boundingBox();
          assert.ok(after && Math.abs(after.x - before.x) <= 2);
        }
      }
      await compactCard();
      await toggleInPlace();
      upload.state = "archived";
      upload.materialVersionId = materials[1].materialVersionId;
      await page.getByRole("button", { name: "刷新进度", exact: true }).click();
      await current.locator(".processing-compact-quick-actions").waitFor();
      await stable(following, followingY, "first saved row after handoff");
      await compactCard();
      await toggleInPlace();
      console.log("PASS queue and material layout", width);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  await fixture.close();
}
