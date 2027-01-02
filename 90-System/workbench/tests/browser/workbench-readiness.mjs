// Built Worker and synthetic D1 only. No external accounts or model traffic.
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
// The parser may be present on disk but must not be a static dependency of
// either the browser runtime or the workbench route.
const client = new URL("../../dist/client/", import.meta.url);
const manifest = JSON.parse(
  fs.readFileSync(new URL(".vite/manifest.json", client), "utf8"),
);
const visited = new Set();
function checkEntry(key) {
  if (visited.has(key)) return;
  visited.add(key);
  const chunk = manifest[key];
  const js = fs.readFileSync(new URL(chunk.file, client), "utf8");
  assert.ok(!js.includes("UniGB-UCS2-H"), chunk.file);
  for (const dependency of chunk.imports ?? []) checkEntry(dependency);
}
checkEntry("virtual:vinext-app-browser-entry");
checkEntry("app/page.tsx");
const fixture = await startNativeFixture({
  usernames: ["ui_ready"],
  emptyAccounts: ["ui_ready"],
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const tab = (page, name) =>
  page.locator('.studio-nav-tab[aria-label="' + name + '"]');
function gate() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
try {
  const login = await browser.newPage();
  await fixture.login(login, "ui_ready");
  const cookies = await login.context().cookies();
  await login.close();
  for (const mode of ["delayed", "unavailable", "module", "denied"]) {
    const context = await browser.newContext({
      viewport: { width: mode === "module" ? 390 : 1366, height: 844 },
    });
    await context.addCookies(cookies);
    const page = await context.newPage();
    page.setDefaultTimeout(18000);
    const full = gate(),
      tasks = gate(),
      chunk = gate();
    let failChunk = mode === "module",
      authReads = 0;
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, fixture.url);
      if (url.pathname === "/auth/me") authReads++;
      if (url.pathname === "/api/local/data") {
        if (mode === "delayed" || mode === "denied") await full.promise;
        if (mode === "unavailable")
          return route.fulfill({ status: 503, json: {} });
      }
      if (url.pathname === "/api/local/tasks/data") {
        if (mode === "delayed" || mode === "denied") await tasks.promise;
        if (mode === "denied") return route.fulfill({ status: 403, json: {} });
      }
      if (failChunk && url.pathname.includes("/tasks-view-")) {
        await chunk.promise;
        return route.abort();
      }
      return route.continue();
    });
    try {
      const parallel = mode === "delayed" || mode === "denied";
      const started = parallel
        ? Promise.all(
            ["/api/local/data", "/api/local/tasks/data"].map((path) =>
              page.waitForRequest(fixture.url + path),
            ),
          )
        : null;
      await page.goto(fixture.url + "/", { waitUntil: "domcontentloaded" });
      if (started) {
        await started;
        if (mode === "denied") {
          full.resolve();
          await page.locator('.workbench-page[data-page^="today:"]').waitFor();
          tasks.resolve();
          await page.waitForURL("**/auth/login**");
          console.log(mode, "ok");
          continue;
        }
        tasks.resolve();
      }
      await page.locator('.workbench-page[data-page^="today:"]').waitFor();
      await tab(page, "任务中心").click();
      if (mode === "module") {
        await page
          .locator(".lazy-view-loading .content-loading-slow")
          .waitFor();
        chunk.resolve();
        await page.getByRole("button", { name: "重试加载" }).waitFor();
        assert.equal(await page.locator(".studio-nav-tab:visible").count(), 7);
        failChunk = false;
        await page.getByRole("button", { name: "重试加载" }).click();
      }
      await page
        .getByRole("button", { name: "新增任务", exact: true })
        .first()
        .waitFor();
      await tab(page, "练习记录").click();
      await page
        .getByText("暂无可见的练习记录。", { exact: true })
        .first()
        .waitFor();
      await tab(page, "课程与资料").click();
      await page
        .getByRole("heading", { name: "建一门课，开始整理资料" })
        .waitFor();
      await tab(page, "任务中心").click();
      await page
        .getByRole("button", { name: "新增任务", exact: true })
        .first()
        .waitFor();
      assert.equal(authReads, 1);
      const loaded =
        mode === "delayed"
          ? page.waitForResponse(
              (r) => new URL(r.url()).pathname === "/api/local/data" && r.ok(),
            )
          : null;
      full.resolve();
      if (loaded) await loaded;
      assert.deepEqual(errors, []);
      console.log(mode, "ok");
    } catch (e) {
      console.error(
        mode,
        page.url(),
        (await page.locator("body").innerText()).slice(0, 360),
        errors,
      );
      throw e;
    } finally {
      full.resolve();
      tasks.resolve();
      chunk.resolve();
      await context.close();
    }
  }
} finally {
  await browser.close();
  await fixture.close();
}
