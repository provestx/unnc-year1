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
for (const timing of ["after", "during", "started-while-paused"]) {
  test(`pause and resume ${timing} moving content keeps the hint safe`, async (t) => {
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
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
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
    const rect = await hint.boundingBox();
    const resume = page.getByRole("button", { name: "恢复本轮引导" });
    if (timing === "started-while-paused") {
      await page
        .locator(".first-practice-heading button")
        .evaluate((button) => button.click());
      await resume.waitFor();
    }
    await page.evaluate(({ x, y }) => {
      const button = document.createElement("button");
      button.id = "resume-motion";
      button.textContent = "其他操作";
      button.style.cssText = `position:fixed;left:${x}px;top:${y}px;transform:translateX(360px);transition:transform 1100ms linear`;
      document.body.append(button);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          button.style.transform = "translateX(0)";
        }),
      );
    }, rect);
    await page.waitForFunction(() =>
      document
        .querySelector("#resume-motion")
        .getAnimations()
        .some((a) => a.playState === "running"),
    );
    if (timing !== "started-while-paused") {
      await hint.waitFor({ state: "detached" });
      await page
        .locator(".first-practice-heading button")
        .evaluate((button) => button.click());
      await resume.waitFor();
    }
    if (timing === "after")
      await page.waitForFunction(
        () =>
          !document
            .querySelector("#resume-motion")
            .getAnimations()
            .some((a) => a.playState === "running"),
      );
    const immediateHint = await resume.evaluate((button) => {
      button.click();
      return Boolean(
        document.querySelector(
          ".first-practice-context:not([data-guide-measure])",
        ),
      );
    });
    assert.equal(immediateHint, false);
    const samples = await page.evaluate(async () => {
      const rows = [];
      const start = performance.now();
      // The 1100ms transition is followed by the guide's 250ms safety settle.
      while (performance.now() - start < 1800) {
        await new Promise(requestAnimationFrame);
        const card = document
          .querySelector(".first-practice-context:not([data-guide-measure])")
          ?.getBoundingClientRect();
        const button = document
          .querySelector("#resume-motion")
          .getBoundingClientRect();
        rows.push({
          overlap:
            !!card &&
            !(
              card.right <= button.left ||
              card.left >= button.right ||
              card.bottom <= button.top ||
              card.top >= button.bottom
            ),
          visible: !!card,
          running: document
            .querySelector("#resume-motion")
            .getAnimations()
            .some((a) => a.playState === "running"),
        });
      }
      return rows;
    });
    assert.ok(samples.length >= 20, "collect multiple rendered frames");
    assert.equal(
      samples.some((row) => row.overlap),
      false,
      "hint never blocks the moving operation",
    );
    if (timing !== "after") {
      assert.ok(
        samples.some((row) => row.running),
        "capture frames during motion",
      );
      assert.equal(
        samples.some((row) => row.running && row.visible),
        false,
        "hint stays hidden during motion",
      );
    }
    assert.ok(
      samples.some((row) => row.visible),
      "hint returns after motion settles",
    );
    assert.deepEqual(pageErrors, []);
  });
}
test("rapid pause and resume keeps queue guidance and scroll stable", async (t) => {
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
  const before = await page.evaluate(() => scrollY);
  for (let i = 0; i < 3; i++) {
    await page
      .locator(".first-practice-heading button")
      .evaluate((button) => button.click());
    const resume = page.getByRole("button", { name: "恢复本轮引导" });
    await resume.waitFor();
    await resume.evaluate((button) => button.click());
    await page.locator('.first-practice-guide[data-guide-step="3"]').waitFor();
  }
  await hint.waitFor();
  assert.equal(await page.evaluate(() => scrollY), before);
  assert.match(await hint.innerText(), /资料处理中/);
});
test("queue hint stays put after a temporary collision clears", async (t) => {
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
  const initial = await hint.boundingBox();
  await page.evaluate(({ x, y, width, height }) => {
    const alert = document.createElement("div");
    alert.id = "temporary-status";
    alert.setAttribute("role", "alert");
    alert.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
    alert.textContent = "处理状态有更新";
    document.body.append(alert);
  }, initial);
  await page.waitForFunction(({ x, y }) => {
    const r = document
      .querySelector(".first-practice-context:not([data-guide-measure])")
      ?.getBoundingClientRect();
    return r && (Math.abs(r.left - x) > 1 || Math.abs(r.top - y) > 1);
  }, initial);
  const moved = await hint.boundingBox();
  if (process.env.GUIDE_STABILITY_SCREENSHOTS)
    await page.screenshot({ path: "/tmp/guide-stability-mobile.png" });
  const samples = await page.evaluate(async ({ x, y, width, height }) => {
    const result = [];
    document.querySelector("#temporary-status").remove();
    const start = performance.now();
    let sequence = -1;
    while (performance.now() - start < 800) {
      await new Promise(requestAnimationFrame);
      const next = Math.floor((performance.now() - start) / 120);
      if (sequence !== next) {
        sequence = next;
        document.querySelector("#temporary-status")?.remove();
        if (next % 2) {
          const alert = document.createElement("div");
          alert.id = "temporary-status";
          alert.setAttribute("role", "alert");
          alert.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
          document.body.append(alert);
        }
      }
      const r = document
        .querySelector(".first-practice-context:not([data-guide-measure])")
        ?.getBoundingClientRect();
      result.push(
        r ? [Math.round(r.left), Math.round(r.top), Math.round(scrollY)] : null,
      );
    }
    return result;
  }, initial);
  const unique = [...new Set(samples.map(JSON.stringify))];
  console.log(
    "queue hint samples",
    JSON.stringify({ initial, moved, unique, count: samples.length }),
  );
  assert.equal(unique.length, 1);
  assert.deepEqual(JSON.parse(unique[0]).slice(0, 2), [
    Math.round(moved.x),
    Math.round(moved.y),
  ]);
});
test("queue hint stays in the main pane at the reported desktop size", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 1496, height: 600 },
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
    const pane = document.querySelector("#root");
    pane.dataset.slot = "sidebar-inset";
    pane.style.marginLeft = "410px";
    window.setQueueFar(true);
  });
  await page.locator(".processing-item-heading").scrollIntoViewIfNeeded();
  const hint = page.locator(
    ".first-practice-context:not([data-guide-measure])",
  );
  await hint.waitFor();
  if (process.env.GUIDE_STABILITY_SCREENSHOTS)
    await page.screenshot({ path: "/tmp/guide-stability-desktop.png" });
  const result = await page.evaluate(async () => {
    const positions = [];
    const start = performance.now();
    while (performance.now() - start < 600) {
      await new Promise(requestAnimationFrame);
      const r = document
        .querySelector(".first-practice-context:not([data-guide-measure])")
        ?.getBoundingClientRect();
      positions.push(
        r ? [Math.round(r.left), Math.round(r.top), Math.round(scrollY)] : null,
      );
    }
    return {
      pane: document
        .querySelector('[data-slot="sidebar-inset"]')
        .getBoundingClientRect().left,
      positions,
    };
  });
  const positions = [...new Set(result.positions.map(JSON.stringify))];
  console.log(
    "desktop queue samples",
    JSON.stringify({
      pane: result.pane,
      positions,
      count: result.positions.length,
    }),
  );
  assert.equal(positions.length, 1);
  assert.ok(JSON.parse(positions[0])[0] >= result.pane);
});
test("alternating collisions do not make the queue hint chase the page", async (t) => {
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
  const initial = await hint.boundingBox();
  const samples = await page.evaluate(async ({ x, y, width, height }) => {
    const positions = [];
    const start = performance.now();
    let sequence = -1;
    while (performance.now() - start < 1100) {
      await new Promise(requestAnimationFrame);
      const next = Math.floor((performance.now() - start) / 100);
      if (next !== sequence) {
        sequence = next;
        document.querySelector("#alternating-alert")?.remove();
        if (next % 2 === 0) {
          const alert = document.createElement("div");
          alert.id = "alternating-alert";
          alert.setAttribute("role", "alert");
          alert.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
          document.body.append(alert);
        }
      }
      const r = document
        .querySelector(".first-practice-context:not([data-guide-measure])")
        ?.getBoundingClientRect();
      positions.push(r ? [Math.round(r.left), Math.round(r.top)] : null);
    }
    document.querySelector("#alternating-alert")?.remove();
    return positions;
  }, initial);
  const positions = [...new Set(samples.filter(Boolean).map(JSON.stringify))];
  console.log(
    "alternating queue samples",
    JSON.stringify({
      positions,
      hidden: samples.filter((x) => !x).length,
      count: samples.length,
    }),
  );
  assert.ok(positions.length <= 1, "no repeated shifts while geometry changes");
  await hint.waitFor();
  const final = await hint.boundingBox();
  assert.ok(final);
});
for (const action of ["pause", "navigate"]) {
  test(`pending queue placement is cancelled on ${action}`, async (t) => {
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
    await page.evaluate(({ x, y, width, height }) => {
      const alert = document.createElement("div");
      alert.setAttribute("role", "alert");
      alert.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
      document.body.append(alert);
    }, card);
    await hint.waitFor({ state: "detached" });
    if (action === "pause")
      await page
        .locator(".first-practice-heading button")
        .evaluate((button) => button.click());
    else await page.evaluate(() => window.setQueueView("courses"));
    await page.waitForTimeout(500);
    assert.equal(await hint.count(), 0);
    if (action === "pause")
      assert.equal(await page.locator(".first-practice-guide-idle").count(), 1);
  });
}
for (const width of [320, 390, 1280, 1496]) {
  test(`long queue names and list updates remain stable at ${width}`, async (t) => {
    const context = await browser.newContext({
      viewport: { width, height: width === 1496 ? 600 : 740 },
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
      document.body.style.zoom = "1.15";
      window.setQueueFar(true);
    });
    await page.locator(".processing-item-heading").scrollIntoViewIfNeeded();
    const hint = page.locator(
      ".first-practice-context:not([data-guide-measure])",
    );
    await hint.waitFor();
    const samples = await page.evaluate(async () => {
      const values = [];
      const start = performance.now();
      let previous = -1;
      while (performance.now() - start < 800) {
        await new Promise(requestAnimationFrame);
        const next = Math.floor((performance.now() - start) / 125);
        if (next !== previous) {
          previous = next;
          document.querySelector(".processing-item-heading p").textContent =
            next % 2
              ? "非常长的合成文件名称用于检查处理队列布局变化和换行.pdf"
              : "合成处理状态";
        }
        const card = document
          .querySelector(".first-practice-context:not([data-guide-measure])")
          ?.getBoundingClientRect();
        const control = document
          .querySelector("#cancel-processing")
          .getBoundingClientRect();
        values.push({
          card: card ? [Math.round(card.left), Math.round(card.top)] : null,
          y: Math.round(scrollY),
          overlaps: card
            ? !(
                card.right <= control.left ||
                card.left >= control.right ||
                card.bottom <= control.top ||
                card.top >= control.bottom
              )
            : false,
        });
      }
      return values;
    });
    const positions = [
      ...new Set(
        samples.filter((x) => x.card).map((x) => JSON.stringify(x.card)),
      ),
    ];
    console.log(
      "long-name samples",
      JSON.stringify({
        width,
        positions,
        scroll: [...new Set(samples.map((x) => x.y))],
        count: samples.length,
      }),
    );
    assert.ok(positions.length <= 1);
    assert.equal(
      samples.some((x) => x.overlaps),
      false,
    );
    await hint.waitFor();
    if (
      process.env.GUIDE_STABILITY_SCREENSHOTS &&
      (width === 320 || width === 1496)
    )
      await page.screenshot({
        path: `/tmp/guide-stability-scaled-${width}.png`,
      });
  });
}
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
