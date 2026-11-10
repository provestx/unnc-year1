import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = await import("playwright");
const chrome =
  process.env.CHROMIUM_EXECUTABLE ||
  (fs.existsSync("/usr/bin/chromium")
    ? "/usr/bin/chromium"
    : "/usr/local/bin/google-chrome");

const hitSize = (style) => {
  const width = Number.parseFloat(style.width);
  const height = Number.parseFloat(style.height);
  return { width, height };
};

test("frontend interaction audit regressions", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-ui-audit-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  await build({
    entryPoints: [
      path.join(app, "tests/browser/fixtures/frontend-interaction-audit.tsx"),
    ],
    outfile: path.join(temp, "harness.js"),
    bundle: true,
    jsx: "automatic",
    platform: "browser",
    format: "iife",
    alias: { "@": app },
    nodePaths: [path.join(app, "node_modules")],
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const server = http.createServer((req, res) => {
    const file = req.url === "/harness.js";
    res.setHeader(
      "Content-Type",
      file ? "text/javascript" : "text/html; charset=utf-8",
    );
    res.end(
      file
        ? fs.readFileSync(path.join(temp, "harness.js"))
        : '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*,*::before,*::after{animation:none!important;transition:none!important}.touch-hit-area{position:relative;isolation:isolate}.touch-hit-area::after{content:"";position:absolute;z-index:-1;top:50%;left:50%;width:44px;height:44px;transform:translate(-50%,-50%)}</style><div id="root"></div><script src="/harness.js"></script>',
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const browser = await chromium.launch({
    executablePath: chrome,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.getByRole("button", { name: "Open command" }).waitFor();

  await t.test(
    "2.1 CommandDialog title lives inside DialogContent",
    async () => {
      await page.getByRole("button", { name: "Open command" }).click();
      await page.locator('[data-slot="command"]').waitFor();
      const inside = await page
        .locator('[data-slot="dialog-content"] [data-slot="dialog-title"]')
        .count();
      const outside = await page.evaluate(
        () =>
          [...document.querySelectorAll('[data-slot="dialog-title"]')].filter(
            (node) => !node.closest('[data-slot="dialog-content"]'),
          ).length,
      );
      assert.equal(inside, 1);
      assert.equal(outside, 0);
      await page.keyboard.press("Escape");
    },
  );

  await t.test(
    "2.2 CoursePicker uses heading role and closes on outside click",
    async () => {
      const headings = page.locator(
        ".course-picker-card [role='heading'][aria-level='2']",
      );
      assert.equal(await headings.count(), 2);
      assert.equal(await page.locator(".course-picker-card h2").count(), 0);
      const details = page.locator(".course-picker-disclosure");
      await details.locator("summary").click();
      assert.equal(await details.evaluate((el) => el.open), true);
      await page.mouse.click(4, 4);
      assert.equal(await details.evaluate((el) => el.open), false);
      await details.locator("summary").click();
      await page.keyboard.press("Escape");
      assert.equal(await details.evaluate((el) => el.open), false);
    },
  );

  await t.test(
    "2.3 upload card does not close when a text drag ends on the backdrop",
    async () => {
      await page.getByRole("button", { name: "Open upload card" }).click();
      const body = page.getByTestId("upload-card-body");
      const dialog = page.locator("dialog.practice-upload-card");
      const box = await dialog.boundingBox();
      const text = await body.boundingBox();
      assert.ok(box && text);
      await page.mouse.move(text.x + 8, text.y + 8);
      await page.mouse.down();
      await page.mouse.move(box.x - 8, box.y + box.height / 2, { steps: 6 });
      await page.mouse.up();
      assert.equal(await dialog.evaluate((el) => el.open), true);
      await page.getByRole("button", { name: "关闭上传卡片" }).click();
    },
  );

  await t.test(
    "2.4 search debounce ignores IME composition and focused external writes",
    async () => {
      const input = page.getByRole("textbox", { name: "搜索文件名" });
      await input.click();
      await input.pressSequentially("abc", { delay: 20 });
      assert.equal(await page.getByTestId("search-committed").innerText(), "");
      await page.waitForTimeout(320);
      assert.equal(
        await page.getByTestId("search-committed").innerText(),
        "abc",
      );
      await input.evaluate((el) => {
        el.dispatchEvent(
          new CompositionEvent("compositionstart", { bubbles: true }),
        );
        el.value = "jisu";
        el.dispatchEvent(
          new InputEvent("input", { bubbles: true, data: "jisu" }),
        );
      });
      await page.waitForTimeout(320);
      assert.equal(await input.inputValue(), "jisu");
      assert.equal(
        await page.getByTestId("search-committed").innerText(),
        "abc",
      );
      await input.evaluate((el) => {
        el.value = "计算";
        el.dispatchEvent(
          new InputEvent("input", { bubbles: true, data: "计算" }),
        );
        el.dispatchEvent(
          new CompositionEvent("compositionend", {
            bubbles: true,
            data: "计算",
          }),
        );
      });
      await page.waitForTimeout(320);
      assert.equal(
        await page.getByTestId("search-committed").innerText(),
        "计算",
      );
      await input.focus();
      await page.getByTestId("search-external").evaluate((el) => el.click());
      assert.equal(await input.inputValue(), "external");
      await input.evaluate((el) => {
        el.dispatchEvent(
          new CompositionEvent("compositionstart", { bubbles: true }),
        );
        el.value = "jisuan";
        el.dispatchEvent(
          new InputEvent("input", { bubbles: true, data: "jisuan" }),
        );
      });
      await page.getByTestId("search-external").evaluate((el) => el.click());
      assert.equal(await input.inputValue(), "jisuan");
      await input.evaluate((el) => {
        el.dispatchEvent(
          new CompositionEvent("compositionend", {
            bubbles: true,
            data: "jisuan",
          }),
        );
      });
    },
  );

  await t.test(
    "2.5 name form submits on Enter and near-limit hint stays quiet",
    async () => {
      const field = page.getByRole("textbox", { name: "资料显示名称" });
      await field.click();
      await field.evaluate((el) => {
        el.dispatchEvent(
          new CompositionEvent("compositionstart", { bubbles: true }),
        );
      });
      await page.keyboard.press("Enter");
      assert.equal(
        await page
          .getByTestId("name-form")
          .evaluate((form) => form.dataset.saved ?? ""),
        "",
      );
      await field.evaluate((el) => {
        el.dispatchEvent(
          new CompositionEvent("compositionend", { bubbles: true }),
        );
      });
      await page.keyboard.press("Enter");
      assert.equal(
        await page
          .getByTestId("name-form")
          .evaluate((form) => form.dataset.saved ?? ""),
        "1",
      );
      const hint = page.locator(".char-limit-hint");
      assert.equal(await hint.count(), 0);
      const followup = page.getByRole("textbox", { name: "继续追问" });
      await followup.fill("x".repeat(900));
      assert.equal(
        await page.locator(".char-limit-hint").innerText(),
        "900/1000",
      );
      await followup.press("Control+Enter");
      await followup.press("Control+Enter");
      assert.equal(await page.getByTestId("followup-submits").innerText(), "1");
    },
  );

  await t.test(
    "2.6 drop uses the file input change path and window drop is cancelled",
    async () => {
      const picker = page.locator(".upload-file-picker");
      const dropped = await picker.evaluate((root) => {
        const input = root.querySelector("input[type=file]");
        const transfer = new DataTransfer();
        transfer.items.add(
          new File(["pdf"], "notes.pdf", { type: "application/pdf" }),
        );
        const event = new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
        });
        root.dispatchEvent(event);
        return input?.files?.[0]?.name ?? "";
      });
      assert.equal(dropped, "notes.pdf");
      assert.equal(
        await page.locator(".upload-file-name span").innerText(),
        "notes.pdf",
      );
      const rejected = await picker.evaluate((root) => {
        const input = root.querySelector("input[type=file]");
        const transfer = new DataTransfer();
        transfer.items.add(new File(["exe"], "virus.exe", { type: "application/x-msdownload" }));
        root.dispatchEvent(
          new DragEvent("drop", {
            bubbles: true,
            cancelable: true,
            dataTransfer: transfer,
          }),
        );
        return input?.files?.[0]?.name ?? "";
      });
      assert.equal(rejected, "notes.pdf");
      const cancelled = await page.evaluate(() => {
        const transfer = new DataTransfer();
        transfer.items.add(new File(["x"], "slide.pptx"));
        const event = new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
        });
        const blocked = !window.dispatchEvent(event);
        return blocked || event.defaultPrevented;
      });
      assert.equal(cancelled, true);
      const textDragAllowed = await page.evaluate(() => {
        const transfer = new DataTransfer();
        transfer.setData("text/plain", "hello");
        const event = new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
        });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      });
      assert.equal(textDragAllowed, false);
      const inputDropAllowed = await page.evaluate(() => {
        const input = document.querySelector("[data-testid=standalone-file]");
        const transfer = new DataTransfer();
        transfer.items.add(
          new File(["pdf"], "other.pdf", { type: "application/pdf" }),
        );
        const event = new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
        });
        input.dispatchEvent(event);
        return event.defaultPrevented;
      });
      assert.equal(inputDropAllowed, false);
    },
  );

  await t.test(
    "2.7 delete confirm is not nested inside the practice dialog content",
    async () => {
      await page.getByRole("button", { name: "Open saved practice" }).click();
      await page.getByRole("button", { name: "删除该练习" }).click();
      const nested = await page.evaluate(
        () =>
          !!document.querySelector(
            '[data-slot="dialog-content"] [data-slot="alert-dialog-content"]',
          ),
      );
      assert.equal(nested, false);
      assert.equal(
        await page.locator('[data-slot="alert-dialog-content"]').count(),
        1,
      );
    },
  );

  await t.test("2.8 root layout mounts Toaster", async () => {
    const layout = fs.readFileSync(path.join(app, "app/layout.tsx"), "utf8");
    assert.match(layout, /<Toaster/);
    assert.match(layout, /<FileDropGuard/);
    const toasterCount = await page.locator("[data-sonner-toaster]").count();
    assert.equal(toasterCount, 1);
    assert.equal(
      await page.locator(".toaster.group, .toaster").count(),
      1,
    );
  });

  await t.test(
    "2.9 switch and combobox clear keep a 44px hit layer",
    async () => {
      const switchHit = hitSize(
        await page
          .locator('[data-slot="switch"]')
          .evaluate((el) => getComputedStyle(el, "::after")),
      );
      const clearHit = hitSize(
        await page
          .locator('[data-slot="combobox-clear"]')
          .evaluate((el) => getComputedStyle(el, "::after")),
      );
      const switchBox = await page
        .locator('[data-slot="switch"]')
        .boundingBox();
      const clearBox = await page
        .locator('[data-slot="combobox-clear"]')
        .boundingBox();
      assert.ok(switchHit.width >= 44 && switchHit.height >= 44);
      assert.ok(clearHit.width >= 44 && clearHit.height >= 44);
      assert.ok(switchBox && switchBox.height < 32 && switchBox.width < 40);
      assert.ok(clearBox && clearBox.height <= 28 && clearBox.width <= 28);
      const gapOwner = await page.evaluate(() => {
        const switchBox = document
          .querySelector('[data-slot="switch"]')
          .getBoundingClientRect();
        const clearBox = document
          .querySelector('[data-slot="combobox-clear"]')
          .getBoundingClientRect();
        const x = (switchBox.right + clearBox.left) / 2;
        const y = switchBox.top + switchBox.height / 2;
        const node = document.elementFromPoint(x, y);
        return {
          gap: clearBox.left - switchBox.right,
          slot: node?.closest("[data-slot]")?.getAttribute("data-slot") ?? "",
        };
      });
      assert.ok(gapOwner.gap >= 24);
      assert.equal(["switch", "combobox-clear"].includes(gapOwner.slot), false);
      assert.match(
        fs.readFileSync(path.join(app, "components/ui/combobox.tsx"), "utf8"),
        /touch-hit-area/,
      );
      assert.match(
        fs.readFileSync(path.join(app, "components/ui/switch.tsx"), "utf8"),
        /touch-hit-area/,
      );
    },
  );

  assert.deepEqual(errors, []);
});
