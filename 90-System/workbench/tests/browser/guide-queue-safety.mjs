// Synthetic display evidence only: no Worker, account writes or AI calls.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { chromium } from "playwright";
const server = await createServer({
  root: process.cwd(),
  configFile: false,
  appType: "custom",
  plugins: [react()],
  server: { host: "127.0.0.1", port: 0 },
});
server.middlewares.use("/queue-safety", async (_req, res, next) => {
  try {
    res.setHeader("Content-Type", "text/html");
    res.end(
      await server.transformIndexHtml(
        "/queue-safety",
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{--primary:#5f7259;--background:#faf8f3;--border:#ccd3c8;--muted:#eee;--muted-foreground:#576351;--primary-foreground:white}*{box-sizing:border-box}body{margin:0;padding:18px;font:16px system-ui}button{min-height:44px}</style><div id="root"></div><script type="module" src="/tests/browser/fixtures/guide-queue-safety.tsx"></script>',
      ),
    );
  } catch (e) {
    next(e);
  }
});
await server.listen();
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
after(async () => {
  await browser.close();
  await server.close();
});
test("a sliver of the original card does not hide queue progress", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  t.after(() => context.close());
  await context.route("**/api/local/v2/learning/history", (r) =>
    r.fulfill({
      contentType: "application/json",
      body: '{"contractVersion":"unnc-stage2-v1","history":[]}',
    }),
  );
  const page = await context.newPage();
  await page.goto(
    `http://127.0.0.1:${server.httpServer.address().port}/queue-safety`,
  );
  await page.locator('.first-practice-guide[data-guide-step="3"]').waitFor();
  await page.evaluate(() => {
    document.querySelector("[data-test-queue-spacer]").style.height = "500px";
    const tail = document.createElement("div");
    tail.style.height = "1000px";
    document.body.append(tail);
    const card = document
      .querySelector(".first-practice-guide")
      .getBoundingClientRect();
    scrollTo(0, card.bottom + scrollY - 12);
  });
  await page
    .locator(".first-practice-context:not([data-guide-measure])")
    .waitFor();
  const guide = await page.locator(".first-practice-guide").boundingBox();
  assert.ok(guide && guide.y + guide.height <= 13);
  assert.match(
    await page
      .locator(".first-practice-context:not([data-guide-measure])")
      .innerText(),
    /资料处理中/,
  );
});
test("a moving control cannot be covered by the waiting card", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  t.after(() => context.close());
  await context.route("**/api/local/v2/learning/history", (r) =>
    r.fulfill({
      contentType: "application/json",
      body: '{"contractVersion":"unnc-stage2-v1","history":[]}',
    }),
  );
  const page = await context.newPage();
  await page.goto(
    `http://127.0.0.1:${server.httpServer.address().port}/queue-safety`,
  );
  await page.locator('.first-practice-guide[data-guide-step="3"]').waitFor();
  await page.evaluate(() => window.setQueueFar(true));
  await page.locator(".processing-item-heading").scrollIntoViewIfNeeded();
  const hint = page.locator(
    ".first-practice-context:not([data-guide-measure])",
  );
  await hint.waitFor();
  await page.evaluate(() => {
    const control = document.createElement("button");
    control.id = "colour-control";
    control.textContent = "其他操作";
    control.style.cssText =
      "position:fixed;right:0;top:150px;background-color:red;transition:background-color 250ms linear";
    document.body.append(control);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        control.style.backgroundColor = "blue";
      }),
    );
  });
  await page.waitForTimeout(120);
  assert.equal(
    await hint.count(),
    1,
    "a colour-only transition does not hide the hint",
  );
  await page.waitForTimeout(200);
  await page.locator("#colour-control").evaluate((el) => el.remove());
  const card = await hint.boundingBox();
  await page.evaluate(({ x, y, width, height }) => {
    const alert = document.createElement("div");
    alert.id = "queue-alert";
    alert.setAttribute("role", "alert");
    alert.textContent = "处理状态需要核对";
    alert.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
    document.body.append(alert);
  }, card);
  await page.waitForFunction(() => {
    const card = document
      .querySelector(".first-practice-context:not([data-guide-measure])")
      ?.getBoundingClientRect();
    const alert = document
      .querySelector("#queue-alert")
      ?.getBoundingClientRect();
    return (
      card &&
      alert &&
      (card.right <= alert.left ||
        card.left >= alert.right ||
        card.bottom <= alert.top ||
        card.top >= alert.bottom)
    );
  });
  await page.locator("#queue-alert").evaluate((el) => el.remove());
  await page.waitForTimeout(100);
  const currentCard = await hint.boundingBox();
  await page.evaluate((top) => {
    const control = document.createElement("button");
    control.id = "moving-control";
    control.textContent = "其他操作";
    control.style.cssText = `position:fixed;left:390px;top:${top}px;transition:transform 350ms linear`;
    document.body.append(control);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        control.style.transform = "translateX(-220px)";
      }),
    );
  }, currentCard.y + 20);
  await hint.waitFor({ state: "detached" });
  await hint.waitFor();
  const moving = await page.locator("#moving-control").boundingBox();
  const after = await hint.boundingBox();
  assert.ok(
    moving &&
      after &&
      (after.x + after.width <= moving.x ||
        after.x >= moving.x + moving.width ||
        after.y + after.height <= moving.y ||
        after.y >= moving.y + moving.height),
  );
  assert.equal(
    await page.locator("#moving-control").evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
      );
    }),
    true,
  );
});
test("a moving error message cannot be covered by the waiting card", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  t.after(() => context.close());
  await context.route("**/api/local/v2/learning/history", (r) =>
    r.fulfill({
      contentType: "application/json",
      body: '{"contractVersion":"unnc-stage2-v1","history":[]}',
    }),
  );
  const page = await context.newPage();
  await page.goto(
    `http://127.0.0.1:${server.httpServer.address().port}/queue-safety`,
  );
  await page.locator('.first-practice-guide[data-guide-step="3"]').waitFor();
  await page.evaluate(() => window.setQueueFar(true));
  await page.locator(".processing-item-heading").scrollIntoViewIfNeeded();
  const hint = page.locator(
    ".first-practice-context:not([data-guide-measure])",
  );
  await hint.waitFor();
  const card = await hint.boundingBox();
  await page.evaluate((top) => {
    const alert = document.createElement("div");
    alert.id = "moving-alert";
    alert.setAttribute("role", "alert");
    alert.textContent = "处理状态需要核对";
    alert.style.cssText = `position:fixed;left:390px;top:${top}px;transition:transform 350ms linear`;
    document.body.append(alert);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        alert.style.transform = "translateX(-220px)";
      }),
    );
  }, card.y + 20);
  await hint.waitFor({ state: "detached" });
  await hint.waitFor();
  const alert = await page.locator("#moving-alert").boundingBox();
  const after = await hint.boundingBox();
  assert.ok(
    alert &&
      after &&
      (after.x + after.width <= alert.x ||
        after.x >= alert.x + alert.width ||
        after.y + after.height <= alert.y ||
        after.y >= alert.y + alert.height),
  );
  assert.equal(
    await page.locator("#moving-alert").evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
      );
    }),
    true,
  );
});
for (const width of [320, 390, 1280])
  test(`offscreen queue guidance distinguishes waiting and recovery at ${width}`, async (t) => {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
    });
    t.after(() => context.close());
    await context.route("**/api/local/v2/learning/history", (r) =>
      r.fulfill({
        contentType: "application/json",
        body: '{"contractVersion":"unnc-stage2-v1","history":[]}',
      }),
    );
    const page = await context.newPage();
    await page.goto(
      `http://127.0.0.1:${server.httpServer.address().port}/queue-safety`,
    );
    await page.locator('.first-practice-guide[data-guide-step="3"]').waitFor();
    await page.evaluate(() => window.setQueueFar(true));
    await page.locator(".processing-item-heading").scrollIntoViewIfNeeded();
    const hint = page.locator(
      ".first-practice-context:not([data-guide-measure])",
    );
    await hint.waitFor();
    assert.match(await hint.innerText(), /资料处理中/);
    assert.match(await hint.innerText(), /可先离开页面/);
    assert.equal(await page.locator(".first-practice-spotlight").count(), 0);
    assert.equal(
      await page
        .locator("#cancel-processing")
        .getAttribute("data-first-practice-target"),
      null,
    );
    await page.evaluate(() => {
      const previous = document.createElement("button");
      previous.id = "prior-queue-action";
      previous.textContent = "返回课程";
      previous.style.cssText = "position:fixed;top:150px;right:0";
      document.body.append(previous);
      previous.focus({ preventScroll: true });
    });
    await hint.getByRole("button", { name: "暂停引导" }).focus();
    await page.evaluate(() => window.setQueueState("queued"));
    await hint.waitFor();
    await page.waitForTimeout(100);
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "prior-queue-action",
      "state transition restores the prior visible button",
    );
    await hint.getByRole("button", { name: "暂停引导" }).focus();
    await page.evaluate(() => window.setQueueState("failed"));
    await page.locator("#view-processing").waitFor();
    await page.locator(".first-practice-spotlight").waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "prior-queue-action",
      "recovery transition keeps keyboard focus visible",
    );
    assert.match(await hint.innerText(), /这份资料还需要处理/);
    assert.match(await hint.innerText(), /点击亮起/);
    assert.equal(
      await page
        .locator("#cancel-processing")
        .getAttribute("data-first-practice-target"),
      null,
    );
    await page.evaluate(() => window.setQueueState("processing"));
    await hint.getByText("完成后继续，可先离开页面。").waitFor();
    assert.equal(await page.locator(".first-practice-spotlight").count(), 0);
    const before = await page.evaluate(() => scrollY);
    await page.evaluate(() => window.setQueueView("courses"));
    await hint.waitFor({ state: "detached" });
    await page.evaluate(() => window.setQueueView("processing"));
    await hint.waitFor();
    assert.equal(
      await page.evaluate(() => scrollY),
      before,
      "returning to the queue does not pull the page",
    );
  });
for (const width of [320, 390, 430, 1280, 1440])
  test(`queue never directs cancellation at ${width}`, async (t) => {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
    });
    t.after(() => context.close());
    await context.route("**/api/local/v2/learning/history", (r) =>
      r.fulfill({
        contentType: "application/json",
        body: '{"contractVersion":"unnc-stage2-v1","history":[]}',
      }),
    );
    const page = await context.newPage();
    await page.goto(
      `http://127.0.0.1:${server.httpServer.address().port}/queue-safety`,
    );
    await page.locator('.first-practice-guide[data-guide-step="3"]').waitFor();
    for (const state of ["queued", "processing"]) {
      await page.evaluate((value) => window.setQueueState(value), state);
      await page.getByRole("heading", { name: "等待资料处理与归档" }).waitFor();
      await page.waitForTimeout(200);
      assert.equal(
        await page
          .locator("#cancel-processing")
          .getAttribute("data-first-practice-target"),
        null,
      );
      assert.equal(await page.locator(".first-practice-spotlight").count(), 0);
      assert.equal(
        await page.getByRole("button", { name: "正在处理…" }).isDisabled(),
        true,
      );
    }
    for (const state of ["failed", "unknown", "needs_review"]) {
      await page.evaluate((value) => window.setQueueState(value), state);
      await page.locator("#view-processing").waitFor();
      await page.waitForFunction(() =>
        document
          .querySelector("#view-processing")
          ?.hasAttribute("data-first-practice-target"),
      );
      await page.locator(".first-practice-spotlight").waitFor();
      const highlighted = await page
        .locator(".first-practice-spotlight")
        .boundingBox();
      const intended = await page.locator("#view-processing").boundingBox();
      assert.ok(
        highlighted &&
          intended &&
          highlighted.x <= intended.x &&
          highlighted.y <= intended.y &&
          highlighted.x + highlighted.width >= intended.x + intended.width &&
          highlighted.y + highlighted.height >= intended.y + intended.height,
        `${state}: highlight surrounds the actual recovery action`,
      );
      if (state === "failed") {
        const frames = await page.evaluate(async () => {
          const values = [];
          for (let i = 0; i < 15; i++) {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            values.push({
              y: document
                .querySelector("#view-processing")
                .getBoundingClientRect().top,
              spotlight: Boolean(
                document.querySelector(".first-practice-spotlight"),
              ),
            });
          }
          return values;
        });
        assert.ok(
          frames.every((frame) => frame.spotlight && frame.y === frames[0].y),
          "recovery target and spotlight remain stable",
        );
      }
      assert.equal(
        await page
          .locator("#cancel-processing")
          .getAttribute("data-first-practice-target"),
        null,
      );
    }
    for (const state of ["cancelled", "deleted", "reclaimed"]) {
      await page.evaluate((value) => window.setQueueState(value), state);
      await page
        .getByRole("heading", {
          name: state === "deleted" ? "资料已移入回收站" : "这份资料已停止处理",
          exact: true,
        })
        .waitFor();
      const back = page.getByRole("button", {
        name: "返回课程资料",
        exact: true,
      });
      await back.waitFor();
      assert.equal(
        await page
          .locator("#cancel-processing")
          .getAttribute("data-first-practice-target"),
        null,
      );
      assert.equal(await page.locator(".first-practice-spotlight").count(), 0);
      if (state === "reclaimed") {
        await back.click();
        await page
          .getByRole("heading", { name: "上传一份课程资料", exact: true })
          .waitFor();
      }
    }
  });
