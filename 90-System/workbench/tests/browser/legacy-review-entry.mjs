import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../.."),
  require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "legacy-review-")),
  owner = randomUUID(),
  answer = randomUUID(),
  session = randomUUID(),
  material = randomUUID();
const code = `import{createRoot}from'react-dom/client';import{ReviewTaskStart}from'./app/learning/ReviewTaskStart';createRoot(document.getElementById('root')).render(<ReviewTaskStart accountId='${owner}' csrfToken='fixture' answerId='${answer}' onOpen={()=>{}} onHistory={()=>window.__history=true}/>);`;
await build({
  stdin: { contents: code, resolveDir: app, loader: "tsx" },
  outfile: temp + "/app.js",
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  alias: { "@": app },
  define: { "process.env.NODE_ENV": '"production"' },
});
let status = 200,
  reads = 0;
const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(fs.readFileSync(temp + "/app.js"));
  }
  if (req.url?.startsWith("/api/")) {
    reads++;
    res.writeHead(status, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify(
        status === 200
          ? {
              sessionId: session,
              source: {
                materialVersionId: material,
                setId: randomUUID(),
                setRevision: "one",
                questionIds: ["Q1"],
              },
            }
          : status === 403
            ? { error: { code: "SOURCE_UNAVAILABLE" } }
            : {},
      ),
    );
  }
  res.setHeader("Content-Type", "text/html");
  res.end('<div id="root"></div><script src="/app.js"></script>');
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  for (const initial of [404, 409, 403, 503, 200]) {
    status = initial;
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.waitForTimeout(300);
    if (initial === 200) {
      await page.getByRole("button", { name: "开始复测" }).waitFor();
      assert.equal(
        await page.getByRole("button", { name: "重试读取" }).count(),
        0,
      );
    } else if (initial === 403) {
      await page
        .getByText("对应练习或资料当前不可用于复测，请查看练习记录。")
        .waitFor();
      assert.equal(
        await page.getByRole("button", { name: "重试读取" }).count(),
        0,
      );
      await page.getByRole("button", { name: "查看练习记录" }).click();
      assert.equal(await page.evaluate(() => window.__history), true);
    } else if (initial === 503 || initial === 409) {
      assert.equal(
        await page.getByRole("button", { name: "开始复测" }).count(),
        0,
      );
      status = 200;
      await page.getByRole("button", { name: "重试读取" }).click();
      await page.getByRole("button", { name: "开始复测" }).waitFor();
    } else {
      await page
        .getByText("无法确认这项旧复测的原题，未开启其他练习。")
        .waitFor();
      assert.equal(
        await page.getByRole("button", { name: "开始复测" }).count(),
        0,
      );
      await page.getByRole("button", { name: "查看练习记录" }).click();
      assert.equal(await page.evaluate(() => window.__history), true);
    }
    await page.close();
  }
  console.log(
    `legacy entry 404 explained, 409/503 retry, verified enables: ${reads} reads`,
  );
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
  fs.rmSync(temp, { recursive: true, force: true });
}
