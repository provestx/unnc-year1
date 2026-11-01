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
test("rotation and visual viewport changes keep the guided target clickable", async (t) => {
  const { ctx, page } = await ready(390);
  t.after(() => ctx.close());
  for (const size of [
    { width: 844, height: 390 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await page.locator("#target-0").scrollIntoViewIfNeeded();
    await page.waitForFunction(() => {
      const el = document.querySelector("#target-0"),
        r = el.getBoundingClientRect();
      return el.contains(
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
      );
    });
    await page.locator("#target-0").click();
  }
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, "height", {
      configurable: true,
      value: 400,
    });
    window.visualViewport.dispatchEvent(new Event("resize"));
  });
  await page.locator("#target-0").scrollIntoViewIfNeeded();
  await page.locator("#target-0").click();
  assert.equal(
    await page.evaluate(
      () =>
        window.guideLocate.trace.filter((item) => item.kind === "target-click")
          .length,
    ),
    3,
  );
});
test("resuming while content moves does not flash a stale spotlight", async (t) => {
  const { ctx, page } = await ready();
  t.after(() => ctx.close());
  await page.evaluate(() => window.guideLocate.far(true));
  await page.locator("#target-0").scrollIntoViewIfNeeded();
  const hint = page.locator(
    ".first-practice-context:not([data-guide-measure])",
  );
  await hint.waitFor();
  const rect = await hint.boundingBox();
  await page
    .locator(".first-practice-heading button")
    .evaluate((button) => button.click());
  const resume = page.getByRole("button", { name: "恢复本轮引导" });
  await resume.waitFor();
  await page.evaluate(({ x, y }) => {
    const button = document.createElement("button");
    button.id = "paused-motion";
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
      .querySelector("#paused-motion")
      .getAnimations()
      .some((a) => a.playState === "running"),
  );
  await resume.evaluate((button) => button.click());
  const samples = await page.evaluate(async () => {
    const rows = [];
    const start = performance.now();
    while (performance.now() - start < 1800) {
      await new Promise(requestAnimationFrame);
      rows.push({
        running: document
          .querySelector("#paused-motion")
          .getAnimations()
          .some((a) => a.playState === "running"),
        spotlight: !!document.querySelector(".first-practice-spotlight"),
      });
    }
    return rows;
  });
  assert.ok(samples.length >= 20, "collect multiple rendered frames");
  assert.ok(
    samples.some((row) => row.running),
    "capture frames during motion",
  );
  assert.equal(
    samples.some((row) => row.running && row.spotlight),
    false,
  );
  assert.ok(
    samples.some((row) => row.spotlight),
    "spotlight returns when motion settles",
  );
});
for (const width of [320, 390, 1280, 1496]) {
  test(`upload step stays stable during asynchronous page updates at ${width}`, async (t) => {
    const { ctx, page } = await ready(width);
    t.after(() => ctx.close());
    if (width === 1496) await page.setViewportSize({ width, height: 600 });
    await page.evaluate(() => {
      window.guideLocate.mode("upload");
      window.guideLocate.far(true);
    });
    await page.locator('.first-practice-guide[data-guide-step="2"]').waitFor();
    await page.locator("#upload-control").scrollIntoViewIfNeeded();
    const hint = page.locator(
      ".first-practice-context:not([data-guide-measure])",
    );
    await hint.waitFor();
    const samples = await page.evaluate(async () => {
      const result = [];
      const start = performance.now();
      let last = -1;
      while (performance.now() - start < 800) {
        await new Promise(requestAnimationFrame);
        const next = Math.floor((performance.now() - start) / 100);
        if (next !== last) {
          last = next;
          window.guideLocate.rerender();
        }
        const r = document
          .querySelector(".first-practice-context:not([data-guide-measure])")
          ?.getBoundingClientRect();
        result.push(
          r
            ? [Math.round(r.left), Math.round(r.top), Math.round(scrollY)]
            : null,
        );
      }
      return result;
    });
    const distinct = [...new Set(samples.map(JSON.stringify))];
    console.log(
      "upload samples",
      JSON.stringify({ width, count: samples.length, distinct }),
    );
    assert.equal(distinct.length, 1);
    const card = await hint.boundingBox();
    const target = await page.locator("#upload-control").boundingBox();
    assert.ok(
      card &&
        target &&
        (card.x + card.width <= target.x ||
          card.x >= target.x + target.width ||
          card.y + card.height <= target.y ||
          card.y >= target.y + target.height),
    );
    await page.locator("#upload-control").click();
  });
}
for (const width of [390, 1280]) {
  for (const scope of ["body", "root"])
    test(`scaled ${scope} keeps spotlight aligned at ${width}`, async (t) => {
      const { ctx, page } = await ready(width);
      t.after(() => ctx.close());
      await page.evaluate((scope) => {
        (scope === "body"
          ? document.body
          : document.querySelector("#root")
        ).style.zoom = "1.15";
        window.guideLocate.far(true);
      }, scope);
      await page.locator("#target-0").scrollIntoViewIfNeeded();
      const spotlight = page.locator(".first-practice-spotlight");
      const hint = page.locator(
        ".first-practice-context:not([data-guide-measure])",
      );
      await hint.waitFor();
      const target = await page.locator("#target-0").boundingBox();
      const light = await spotlight.boundingBox();
      const card = await hint.boundingBox();
      assert.ok(target && light && card);
      assert.ok(
        Math.abs(target.x + target.width / 2 - light.x - light.width / 2) < 1,
      );
      assert.ok(
        Math.abs(target.y + target.height / 2 - light.y - light.height / 2) < 1,
      );
      assert.ok(
        card.x + card.width <= target.x ||
          card.x >= target.x + target.width ||
          card.y + card.height <= target.y ||
          card.y >= target.y + target.height,
      );
    });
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
test("skipping a compact guide for an input restores a visible prior button", async (t) => {
  const { ctx, page } = await ready(390);
  t.after(() => ctx.close());
  await page.evaluate(() => window.guideLocate.far(true));
  await page.locator("#target-0").scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const old = document.querySelector("#target-0");
    const input = document.createElement("input");
    input.id = "input-target";
    input.setAttribute("data-first-practice", "open-course");
    old.replaceWith(input);
    const prior = document.createElement("button");
    prior.id = "prior-action";
    prior.textContent = "之前的操作";
    prior.style.cssText = "position:fixed;bottom:0;right:0";
    document.body.append(prior);
    prior.focus({ preventScroll: true });
  });
  const context = page.locator(
    ".first-practice-context:not([data-guide-measure])",
  );
  await context.waitFor();
  await context.getByRole("button", { name: "暂停引导" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "恢复本轮引导" }).waitFor();
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    "prior-action",
  );
});
test("a moving nearby button cannot be covered by the contextual guide", async (t) => {
  const { ctx, page } = await ready(390);
  t.after(() => ctx.close());
  await page.evaluate(() => window.guideLocate.far(true));
  await page.locator("#target-0").scrollIntoViewIfNeeded();
  const hint = page.locator(
    ".first-practice-context:not([data-guide-measure])",
  );
  await hint.waitFor();
  const card = await hint.boundingBox();
  await page.evaluate((top) => {
    const control = document.createElement("button");
    control.id = "moving-neighbour";
    control.textContent = "其他操作";
    control.style.cssText = `position:fixed;left:390px;top:${top}px;transition:transform 350ms linear`;
    document.body.append(control);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        control.style.transform = "translateX(-220px)";
      }),
    );
  }, card.y + 20);
  await hint.waitFor({ state: "detached" });
  await hint.waitFor();
  const moving = await page.locator("#moving-neighbour").boundingBox();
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
    await page.locator("#moving-neighbour").evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
      );
    }),
    true,
  );
});
test("larger text is measured without clipping the contextual prompt", async (t) => {
  const { ctx, page } = await ready(390);
  t.after(() => ctx.close());
  await page.evaluate(() => window.guideLocate.far(true));
  await page.locator("#target-0").scrollIntoViewIfNeeded();
  const hint = page.locator(
    ".first-practice-context:not([data-guide-measure])",
  );
  await hint.waitFor();
  await page.addStyleTag({
    content: ".first-practice-context { font-size: 26px !important; }",
  });
  await page.waitForFunction(() => {
    const card = document.querySelector(
      ".first-practice-context:not([data-guide-measure])",
    );
    return card && card.getBoundingClientRect().height > 112;
  });
  const bounds = await hint.evaluate((el) => {
    const outer = el.getBoundingClientRect(),
      title = el.querySelector("strong").getBoundingClientRect(),
      instruction = el
        .querySelector(".first-practice-context-message span")
        .getBoundingClientRect();
    return {
      outer: { top: outer.top, bottom: outer.bottom },
      title: { top: title.top, bottom: title.bottom, height: title.height },
      instruction: { bottom: instruction.bottom },
    };
  });
  assert.ok(
    bounds.title.height >= 30 &&
      bounds.title.top >= bounds.outer.top &&
      bounds.instruction.bottom <= bounds.outer.bottom,
    "larger text remains readable within the card",
  );
});
for (const width of [320, 390, 430, 1280, 1440]) {
  test(`offscreen guide keeps a nonblocking contextual prompt at ${width}`, async (t) => {
    const { ctx, page } = await ready(width);
    t.after(() => ctx.close());
    await page.evaluate(() => window.guideLocate.far(true));
    await page.locator("#target-0").scrollIntoViewIfNeeded();
    const context = page.locator(
      ".first-practice-context:not([data-guide-measure])",
    );
    await context.waitFor();
    const guide = await page.locator(".first-practice-guide").boundingBox();
    const target = await page.locator("#target-0").boundingBox();
    const card = await context.boundingBox();
    assert.ok(guide && target && card && guide.y + guide.height < 0);
    assert.ok(
      card.x + card.width <= target.x ||
        card.x >= target.x + target.width ||
        card.y + card.height <= target.y ||
        card.y >= target.y + target.height,
      "compact guide does not cover the target",
    );
    const editor = await page.locator("#draft").boundingBox();
    assert.ok(
      editor &&
        (card.x + card.width <= editor.x ||
          card.x >= editor.x + editor.width ||
          card.y + card.height <= editor.y ||
          card.y >= editor.y + editor.height),
      "compact guide does not cover another control",
    );
    assert.ok(
      card.height >= 72,
      "compact card has sufficient room for its contents",
    );
    const skip = await context
      .getByRole("button", { name: "暂停引导" })
      .boundingBox();
    assert.ok(
      skip && skip.width >= 44 && skip.height >= 44,
      "skip has a usable touch target",
    );
    assert.match(await context.innerText(), /建一门课程/);
    if (width === 390) {
      await page
        .locator("#draft")
        .evaluate((el) => el.focus({ preventScroll: true }));
      await context.waitFor({ state: "detached" });
      assert.equal(
        await page.locator(".first-practice-spotlight").count(),
        0,
        "editing hides contextual guidance",
      );
      await page.locator("#draft").evaluate((el) => el.blur());
      await context.waitFor();
      await page.evaluate(() => {
        Object.defineProperty(window.visualViewport, "height", {
          configurable: true,
          value: 400,
        });
        window.visualViewport.dispatchEvent(new Event("resize"));
      });
      await context.waitFor({ state: "detached" });
      await page.evaluate(() => {
        delete window.visualViewport.height;
        window.visualViewport.dispatchEvent(new Event("resize"));
      });
      await context.waitFor();
      await page.evaluate(() => {
        const control = document.createElement("button");
        control.id = "crowded-space";
        control.style.cssText =
          "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none";
        document.body.append(control);
      });
      await context.waitFor({ state: "detached" });
      await page.locator("#crowded-space").evaluate((el) => el.remove());
      await context.waitFor();
    }
    await page.locator("#target-0").click();
    assert.ok(
      await page.evaluate(() =>
        window.guideLocate.trace.some((item) => item.kind === "target-click"),
      ),
    );
    await context.getByRole("button", { name: "暂停引导" }).focus();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "恢复本轮引导" }).waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "target-0",
    );
  });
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
