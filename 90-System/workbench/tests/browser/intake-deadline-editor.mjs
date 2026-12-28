// Actual deadline editor React/Chromium; synthetic draft retained by its host.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-deadline-editor-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `
import { createRoot } from "react-dom/client";
import { TaskDeadlineEditor } from ${JSON.stringify(path.join(app, "app/intake/TaskDeadlineEditor.tsx"))};
import ${JSON.stringify(path.join(app, "app/intake/intake.css"))};
const root = createRoot(document.getElementById("root"));
const original = { basis: "source", value: "2026-10-20T18:00:00+08:00" };
window.__deadline = { ...original }; let mounted = true;
const render = () => root.render(<section className="intake-panel"><div className="intake-fields">{mounted && <TaskDeadlineEditor original={original} deadline={window.__deadline} onChange={(value) => { window.__deadline = value; render(); }} />}</div></section>);
window.__mount = (value) => { mounted = value; render(); }; render();
`,
);
await build({
  entryPoints: [path.join(temp, "harness.tsx")],
  outfile: path.join(temp, "harness.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  nodePaths: [path.join(app, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = http.createServer((req, res) => {
  if (["/harness.js", "/harness.css"].includes(req.url)) {
    res.writeHead(200, {
      "Content-Type": req.url.endsWith("js")
        ? "application/javascript"
        : "text/css",
    });
    return res.end(fs.readFileSync(path.join(temp, req.url.slice(1))));
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>body{margin:0;padding:12px}</style><div id="root"></div><script src="/harness.js"></script>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});
test("partial controls survive editor remount, original evidence basis can be restored, and mobile fields fit", async () => {
  const context = await browser.newContext({
    viewport: { width: 360, height: 800 },
    timezoneId: "America/New_York",
  });
  const external = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== origin) {
      external.push(route.request().url());
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(origin);
    await page.getByLabel("截止时间", { exact: true }).fill("");
    await page.getByLabel("截止日期", { exact: true }).fill("2026-12-31");
    await page.locator(".intake-deadline-zone > summary").click();
    await page
      .getByLabel("截止时区（UTC 偏移）", { exact: true })
      .selectOption("+05:45");
    await page
      .getByText("请补全有效的日期与时间后保存。", { exact: false })
      .waitFor();
    const partial = await page.evaluate(() => window.__deadline.value);
    assert.equal(partial, "2026-12-31||+05:45");
    await page.evaluate(() => window.__mount(false));
    await page
      .getByLabel("截止日期", { exact: true })
      .waitFor({ state: "detached" });
    await page.evaluate(() => window.__mount(true));
    assert.equal(
      await page.getByLabel("截止日期", { exact: true }).inputValue(),
      "2026-12-31",
    );
    assert.equal(
      await page.getByLabel("截止时间", { exact: true }).inputValue(),
      "",
    );
    assert.equal(
      await page
        .getByLabel("截止时区（UTC 偏移）", { exact: true })
        .inputValue(),
      "+05:45",
    );
    await page.getByLabel("时间类型", { exact: true }).selectOption("source");
    assert.deepEqual(await page.evaluate(() => window.__deadline), {
      basis: "source",
      value: "2026-10-20T18:00:00+08:00",
    });
    assert.equal(
      await page.getByLabel("截止日期", { exact: true }).inputValue(),
      "2026-10-20",
    );
    await page.locator(".intake-deadline-zone > summary").click();
    await page
      .getByLabel("截止时区（UTC 偏移）", { exact: true })
      .selectOption("+01:00");
    assert.deepEqual(await page.evaluate(() => window.__deadline), {
      basis: "proposed",
      value: "2026-10-20T18:00:00+01:00",
    });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("minute controls preserve existing seconds and offset until the time is edited", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(origin);
    await page.evaluate(() => window.__mount(false));
    await page
      .getByLabel("截止时间", { exact: true })
      .waitFor({ state: "detached" });
    await page.evaluate(() => {
      window.__deadline = {
        basis: "proposed",
        value: "2026-10-20T18:12:59.125+05:45",
      };
      window.__mount(true);
    });
    const input = page.getByLabel("截止时间", { exact: true });
    assert.equal(await input.inputValue(), "18:12");
    assert.equal(await input.getAttribute("step"), "60");
    await page.getByLabel("截止日期", { exact: true }).fill("2026-10-21");
    assert.equal(
      await page.evaluate(() => window.__deadline.value),
      "2026-10-21T18:12:59.125+05:45",
    );
    await input.fill("18:13");
    assert.equal(
      await page.evaluate(() => window.__deadline.value),
      "2026-10-21T18:13:00+05:45",
    );
  } finally {
    await page.close();
  }
});
