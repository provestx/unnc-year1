import assert from "node:assert/strict";
import path from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
const root = path.resolve(import.meta.dirname, "../..");
const server = await createServer({
  root,
  configFile: false,
  appType: "custom",
  plugins: [react()],
  resolve: { alias: { "@": root } },
  server: { host: "127.0.0.1", port: 0 },
});
server.middlewares.use("/probe", async (_req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(
    await server.transformIndexHtml(
      "/probe",
      '<!doctype html><div id="root"></div><script type="module" src="/tests/browser/fixtures/history-search-debounce.tsx"></script>',
    ),
  );
});
await server.listen();
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  const calls = [],
    errors = [];
  await page.route("**/api/local/history?*", async (route) => {
    const u = new URL(route.request().url());
    const q = u.searchParams.get("q");
    calls.push(q);
    if (q === "slow") await new Promise((resolve) => setTimeout(resolve, 500));
    await route
      .fulfill({
        json: {
          records: [],
          questions: [],
          total: q === "slow" ? 7 : 0,
          nextCursor: null,
          pageNumber: 1,
          pageCount: 1,
        },
      })
      .catch(() => {}); // The superseded fetch may already be aborted.
  });
  await page.route("**/api/local/history/meta?*", (route) =>
    route.fulfill({ json: { courses: [], weeks: [], unreadable: 0 } }),
  );
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/probe`);
  const input = page.getByPlaceholder("搜索题号、题干、知识点");
  await input.waitFor();
  await page.waitForTimeout(300);
  calls.length = 0;
  await input.pressSequentially("abc", { delay: 25 });
  assert.deepEqual(calls, []);
  assert.equal(
    await page.locator(".history-list").getAttribute("aria-busy"),
    "true",
  );
  await page.waitForTimeout(350);
  assert.deepEqual(calls, ["abc"]);
  assert.equal(await input.inputValue(), "abc");
  await input.fill("");
  await page.waitForTimeout(350);
  assert.deepEqual(calls, ["abc", ""]);
  await input.fill("slow");
  await page.waitForTimeout(240);
  assert.equal(calls.at(-1), "slow");
  await input.fill("fast");
  await page.waitForTimeout(650);
  assert.equal(calls.at(-1), "fast");
  assert.equal(await page.getByText("找到 7", { exact: false }).count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS history: 3 rapid keystrokes cause one list request, clear causes one; input retained",
  );
} finally {
  await browser.close();
  await server.close();
}
