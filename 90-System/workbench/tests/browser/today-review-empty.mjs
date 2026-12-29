// Actual TodayCalendar review module; synthetic data, no accounts or writes.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../.."),
  req = createRequire(root + "/package.json");
const { build } = createRequire(req.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = req("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "today-review-empty-"));
const today = "2026-10-30";
const calendar = {
  range: { from: "2026-10-01", to: "2026-11-30" },
  provenance: {
    ownerId: "11111111-1111-4111-8111-111111111111",
    materials: [
      { materialVersionId: "m1", title: "Synthetic source", courseId: null },
    ],
    activeSessionIds: ["s1"],
    taskSources: [],
  },
  coverage: "partial",
  reviewCoverage: "partial",
  reviews: [],
  activity: {},
};
const open = {
  ...calendar,
  reviewCoverage: "complete",
  reviews: [
    {
      id: "review-1",
      title: "Synthetic review",
      reason: "巩固薄弱点",
      date: today,
      originalDate: today,
      deferred: false,
      deferReason: null,
      scheduled: false,
      attemptOpen: true,
      materialVersionId: "m1",
      sessionId: "s1",
      answerId: "a1",
    },
  ],
};
await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `import{createRoot}from'react-dom/client';import{useState}from'react';import{TodayCalendar}from'./app/account/TodayCalendar';function App(){const[mode,setMode]=useState('empty');window.setMode=setMode;return <TodayCalendar today='${today}' tasks={[]} calendar={mode==='open'?${JSON.stringify(open)}:${JSON.stringify(calendar)}} initialView={{selected:'${today}',module:'review'}} onTask={()=>{}} onReview={()=>{}}/>};createRoot(document.querySelector('#root')).render(<App/>);`,
  },
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  alias: { "@": root },
  outfile: dir + "/app.js",
});
const server = http.createServer((request, response) => {
  response.setHeader(
    "Content-Type",
    request.url.endsWith(".js")
      ? "text/javascript"
      : "text/html; charset=utf-8",
  );
  response.end(
    request.url.endsWith(".js")
      ? fs.readFileSync(dir + "/app.js")
      : "<!doctype html><div id=root></div><script src=/app.js></script>",
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/local/bin/chrome",
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const review = page.getByRole("region", { name: "复习详情" });
  await review
    .getByText("部分记录暂时不可用，暂未找到复习建议。", { exact: true })
    .waitFor();
  const detect = review.getByRole("link", { name: "去检测", exact: true });
  const recall = review.getByRole("link", {
    name: "去做回忆练习",
    exact: true,
  });
  await detect.waitFor();
  await recall.waitFor();
  assert.equal(await detect.getAttribute("href"), "/courses/monitor");
  assert.equal(await recall.getAttribute("href"), "/practice/recall");
  await page.evaluate(() => window.setMode("open"));
  await review.getByRole("button", { name: "继续", exact: true }).waitFor();
  await review.getByText("继续", { exact: true }).first().waitFor();
  console.log(
    JSON.stringify({
      status: "PASS",
      checks: ["empty next-step links", "continue on open attempt"],
    }),
  );
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
