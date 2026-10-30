// Actual FirstUseGuide with synthetic evidence; no Worker, user data or AI.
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
server.middlewares.use("/__guide-scopes", async (_req, res, next) => {
  try {
    res.setHeader("Content-Type", "text/html");
    res.end(
      await server.transformIndexHtml(
        "/__guide-scopes",
        '<!doctype html><meta name="viewport" content="width=device-width"><style>:root{--primary:#5f7259;--background:#faf8f3;--border:#ccd3c8;--muted-foreground:#576351;--ring:#5f7259;--primary-foreground:white}*{box-sizing:border-box}body{margin:0;padding:18px;font:16px system-ui}button{min-height:44px}</style><div id="root"></div><script type="module" src="/tests/browser/fixtures/guide-locate.tsx"></script>',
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
const url = `http://127.0.0.1:${server.httpServer.address().port}/__guide-scopes`;
async function ready(width = 390, reducedMotion = "no-preference") {
  const ctx = await browser.newContext({
    viewport: { width, height: 844 },
    reducedMotion,
  });
  await ctx.route("**/api/local/v2/learning/history", (r) =>
    r.fulfill({
      contentType: "application/json",
      body: '{"contractVersion":"unnc-stage2-v1","history":[]}',
    }),
  );
  const page = await ctx.newPage();
  await page.goto(url);
  await page.locator('.first-practice-guide[data-guide-step="1"]').waitFor();
  await page.waitForTimeout(250);
  return { ctx, page };
}
test(
  "Escape is reserved for the current dialog or editor, and pauses only from the guide",
  { timeout: 20000 },
  async (t) => {
    const { ctx, page } = await ready();
    t.after(() => ctx.close());
    await page.evaluate(() => {
      const d = document.createElement("dialog");
      d.id = "scope-dialog";
      d.innerHTML = "<label>Dialog draft<textarea></textarea></label>";
      document.body.append(d);
      d.showModal();
      d.querySelector("textarea").focus();
    });
    await page.keyboard.press("Escape");
    assert.equal(
      await page.locator("#scope-dialog").evaluate((el) => el.open),
      false,
      "native dialog closes",
    );
    assert.equal(
      await page.locator('.first-practice-guide[data-guide-step="1"]').count(),
      1,
      "guide remains active",
    );
    await page.locator("#draft").fill("synthetic retained");
    await page.keyboard.press("Escape");
    assert.equal(
      await page.locator("#draft").inputValue(),
      "synthetic retained",
    );
    assert.equal(
      await page.locator('.first-practice-guide[data-guide-step="1"]').count(),
      1,
      "editor Escape does not pause guide",
    );
    await page.getByRole("button", { name: "暂停引导", exact: true }).focus();
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "恢复本轮引导", exact: true })
      .waitFor();
  },
);
test("a locate cue is removed when the viewport changes", async (t) => {
  const { ctx, page } = await ready();
  t.after(() => ctx.close());
  await page.getByRole("button", { name: "定位当前操作" }).click();
  await page.locator(".guide-locate-cue").waitFor();
  await page.setViewportSize({ width: 430, height: 844 });
  await page.locator(".guide-locate-cue").waitFor({ state: "detached" });
});
test("the spotlight follows a target moved by a CSS transition", async (t) => {
  const { ctx, page } = await ready(390);
  t.after(() => ctx.close());
  await page.locator(".first-practice-spotlight").waitFor();
  await page.locator("#target-0").evaluate((el) => {
    el.style.transition = "transform 300ms linear";
    requestAnimationFrame(() => {
      el.style.transform = "translateX(100px)";
    });
  });
  await page.waitForTimeout(450);
  const target = await page.locator("#target-0").boundingBox();
  const spotlight = await page
    .locator(".first-practice-spotlight")
    .boundingBox();
  assert.ok(target && spotlight);
  assert.ok(
    Math.abs(
      spotlight.x + spotlight.width / 2 - (target.x + target.width / 2),
    ) < 1,
    `the bright area follows the real target: ${JSON.stringify({ target, spotlight })}`,
  );
});
for (const width of [320, 390, 430, 1280, 1440]) {
  test(`visible target has a usable spotlight at ${width}`, async (t) => {
    const { ctx, page } = await ready(width);
    t.after(() => ctx.close());
    await page.locator(".first-practice-spotlight").waitFor();
    assert.equal(
      await page.evaluate(
        () =>
          document.querySelector(".first-practice-overlay")?.parentElement ===
          document.body,
      ),
      true,
      "the mask covers the viewport across page stacking contexts",
    );
    assert.equal(
      await page
        .locator(".first-practice-overlay path")
        .getAttribute("fill-rule"),
      "evenodd",
    );
    const target = await page.locator("#target-0").boundingBox();
    const card = await page.locator(".first-practice-guide").boundingBox();
    assert.ok(target && card);
    assert.ok(
      card.y + card.height <= target.y ||
        card.y >= target.y + target.height ||
        card.x + card.width <= target.x ||
        card.x >= target.x + target.width,
      "guide never covers its target",
    );
    await page.locator("#target-0").click();
    assert.ok(
      await page.evaluate(() =>
        window.guideLocate.trace.some((item) => item.kind === "target-click"),
      ),
    );
  });
  for (const motion of ["no-preference", "reduce"]) {
    test(`confirmed steps never pull focus or scroll at ${width}, ${motion}`, async (t) => {
      const { ctx, page } = await ready(width, motion);
      t.after(() => ctx.close());
      await page.evaluate(() => {
        const action = document.createElement("button");
        action.id = "independent-action";
        action.textContent = "其他操作";
        action.style.cssText = "position:fixed;bottom:0;right:0";
        document.body.append(action);
        window.scrollTo(0, 900);
        action.focus({ preventScroll: true });
        window.guideLocate.trace.length = 0;
      });
      const before = await page.evaluate(() => scrollY);
      await page.evaluate(() => window.guideLocate.advance());
      const guide = page.locator('.first-practice-guide[data-guide-step="2"]');
      await guide.waitFor();
      await page.waitForTimeout(500);
      assert.equal(
        await page.evaluate(() => document.activeElement?.id),
        "independent-action",
      );
      assert.equal(await page.evaluate(() => scrollY), before);
      assert.equal(
        await page.evaluate(
          () =>
            window.guideLocate.trace.filter((x) => x.kind === "scroll").length,
        ),
        0,
      );
      assert.match(await guide.getByRole("status").innerText(), /选择资料/);
      await page.evaluate(() => window.guideLocate.rerender());
      await page.waitForTimeout(100);
      assert.equal(
        await page.evaluate(() => document.activeElement?.id),
        "independent-action",
      );
      assert.equal(
        await page.evaluate(
          () =>
            window.guideLocate.trace.filter((x) => x.kind === "scroll").length,
        ),
        0,
        "repeated evidence does not scroll",
      );
    });
  }
}

test("typing and dialog closure keep their own focus during a confirmed transition", async (t) => {
  const { ctx, page } = await ready();
  t.after(() => ctx.close());
  await page.locator("#draft").fill("synthetic draft");
  const y = await page.evaluate(() => scrollY);
  await page.evaluate(() => {
    window.guideLocate.trace.length = 0;
  });
  await page.evaluate(() => window.guideLocate.mode("upload"));
  await page.locator('.first-practice-guide[data-guide-step="2"]').waitFor();
  await page.waitForTimeout(300);
  assert.equal(await page.locator("#draft").inputValue(), "synthetic draft");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "draft");
  assert.equal(await page.evaluate(() => scrollY), y);
  assert.equal(
    await page.evaluate(
      () => window.guideLocate.trace.filter((x) => x.kind === "scroll").length,
    ),
    0,
  );
  await page.locator("#draft").evaluate((el) => el.blur());
  await page.waitForTimeout(300);
  assert.notEqual(
    await page
      .locator(".first-practice-guide h2")
      .evaluate((el) => el === document.activeElement),
    true,
  );
  assert.equal(
    await page.evaluate(
      () => window.guideLocate.trace.filter((x) => x.kind === "scroll").length,
    ),
    0,
  );
  await page.evaluate(() => {
    const d = document.createElement("dialog");
    d.id = "step-modal";
    d.innerHTML = '<textarea aria-label="Modal draft"></textarea>';
    document.body.append(d);
    d.showModal();
    d.querySelector("textarea").focus();
  });
  await page.keyboard.press("Escape");
  assert.equal(
    await page.locator("#step-modal").evaluate((el) => el.open),
    false,
  );
  assert.equal(
    await page.locator('.first-practice-guide[data-guide-step="2"]').count(),
    1,
  );
});

test("a transition while a modal is open neither steals focus nor scrolls after it closes", async (t) => {
  const { ctx, page } = await ready(1280);
  t.after(() => ctx.close());
  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.id = "transition-modal";
    dialog.innerHTML = '<textarea aria-label="Modal draft"></textarea>';
    document.body.append(dialog);
    dialog.showModal();
    dialog.querySelector("textarea").focus();
    window.guideLocate.trace.length = 0;
    window.guideLocate.advance();
  });
  await page.locator('.first-practice-guide[data-guide-step="2"]').waitFor();
  await page.waitForTimeout(300);
  assert.equal(
    await page.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    ),
    "Modal draft",
  );
  assert.equal(
    await page.evaluate(
      () => window.guideLocate.trace.filter((x) => x.kind === "scroll").length,
    ),
    0,
  );
  await page.keyboard.press("Escape");
  assert.equal(
    await page.locator("#transition-modal").evaluate((el) => el.open),
    false,
  );
  await page.waitForTimeout(300);
  assert.notEqual(
    await page
      .locator(".first-practice-guide h2")
      .evaluate((el) => el === document.activeElement),
    true,
  );
  assert.equal(
    await page.evaluate(
      () => window.guideLocate.trace.filter((x) => x.kind === "scroll").length,
    ),
    0,
  );
});

test("partly clipped targets do not get a misleading spotlight", async (t) => {
  const { ctx, page } = await ready(390);
  t.after(() => ctx.close());
  await page.evaluate(() => {
    const target = document.querySelector("#target-0");
    const wrapper = document.createElement("div");
    wrapper.id = "clip-target";
    wrapper.style.cssText =
      "position:fixed;top:520px;left:20px;width:100px;height:16px;overflow:hidden";
    document.body.appendChild(wrapper);
    wrapper.appendChild(target);
  });
  await page.waitForTimeout(500);
  assert.equal(
    await page.locator("#target-0").getAttribute("data-first-practice-target"),
    "true",
  );
  assert.equal(await page.locator(".first-practice-spotlight").count(), 0);
  assert.equal(await page.getByText("请在亮起的位置操作").count(), 0);
  await page.locator("#clip-target").evaluate((el) => {
    el.style.height = "70px";
  });
  await page.waitForTimeout(500);
  assert.equal(await page.locator("#target-0").isVisible(), true);
});

test("an editing focus suppresses the overlay and is never interrupted", async (t) => {
  const { ctx, page } = await ready(390);
  t.after(() => ctx.close());
  await page.locator("#draft").focus();
  await page.waitForTimeout(300);
  assert.equal(await page.locator(".first-practice-spotlight").count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "draft");
});

test("a smaller visual viewport hides the spotlight until it recovers", async (t) => {
  const { ctx, page } = await ready(390);
  t.after(() => ctx.close());
  await page.locator(".first-practice-spotlight").waitFor();
  const focusedBefore = await page.evaluate(
    () => document.activeElement?.tagName,
  );
  await page.evaluate(() => {
    const viewport = window.visualViewport;
    Object.defineProperty(viewport, "height", {
      configurable: true,
      value: 400,
    });
    viewport.dispatchEvent(new Event("resize"));
  });
  await page
    .locator(".first-practice-spotlight")
    .waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(() => document.activeElement?.tagName),
    focusedBefore,
  );
  await page.evaluate(() => {
    const viewport = window.visualViewport;
    delete viewport.height;
    viewport.dispatchEvent(new Event("resize"));
  });
  await page.locator(".first-practice-spotlight").waitFor();
});
